import { z } from 'zod';
import { config } from '../../../../config.js';
import { emptyTotals, type Totals } from '../agent/events.js';
import { formatResult } from '../agent/format.js';
import { noGate, rulesGate } from '../agent/gates.js';
import { runAgent, type AgentResult } from '../agent/loop.js';
import type { BenchQuestion } from '../data/types.js';
import { FormatError, withBackoff, type CompleteResult } from '../llm/provider.js';
import { loadPlaybook, renderRules, type PatternEntry } from '../playbook/index.js';
import { fillTemplate, loadPromptSource, playbookHeader, promptHash, stripVersion } from '../prompts.js';
import { activeRules } from '../sql/rules/index.js';
import type { QueryResult } from '../sql/sandbox.js';
import { findTable, schemaSlice, tableList } from '../sql/schema.js';
import { addTotals, agentLimits, agentTools, applyAgentResult, baseResult, decide } from './common.js';
import type { DbHandle, QuestionResult, Setup, SetupContext, StageRecord } from './types.js';

export interface SpecialistOptions {
  /** Give the writer every pattern instead of picking (ablation `D-nopicker`). */
  noPicker?: boolean;
  /** Skip the gate, repair and reviewer (ablation `D-nogate`). */
  noGate?: boolean;
  /** Skip the deterministic rule checks on the writer's final answer (ablation `D-nochecks`). */
  noChecks?: boolean;
}

export function specialistName(o: SpecialistOptions = {}): string {
  return ['D', o.noPicker && 'nopicker', o.noGate && 'nogate', o.noChecks && 'nochecks'].filter(Boolean).join('-');
}

const SCOUT_SYSTEM = 'You are a precise assistant. Reply with exactly the JSON object that is requested, and nothing else.';
const REVIEWER_SYSTEM = 'You are a precise SQL reviewer. Reply with exactly the JSON object that is requested, and nothing else.';
const GATE_QUESTION_KEY = 'gate.plausible';

const scoutSchema = {
  type: 'object',
  properties: {
    tables: { type: 'array', items: { type: 'string' } },
    columns: { type: 'array', items: { type: 'string' } },
    reason: { type: 'string' },
  },
  required: ['tables', 'columns', 'reason'],
  additionalProperties: false,
} as const;
const ScoutOut = z.object({ tables: z.array(z.string()), columns: z.array(z.string()).default([]), reason: z.string().default('') });

const reviewerSchema = {
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: ['accept', 'rewrite'] },
    sql: { type: 'string' },
    reason: { type: 'string' },
  },
  required: ['verdict', 'reason'],
  additionalProperties: false,
} as const;
const ReviewerOut = z.object({ verdict: z.enum(['accept', 'rewrite']), sql: z.string().optional(), reason: z.string().default('') });

interface Acc {
  totals: Totals;
  formatFailures: number;
}

function addCall(t: Totals, r: Pick<CompleteResult, 'usage' | 'costUsd' | 'latencyMs'>): void {
  addTotals(t, { ...r.usage, costUsd: r.costUsd, latencyMs: r.latencyMs, llmCalls: 1 });
}

/** One structured LLM call with backoff and format retries. Null after the retries are used up. */
async function structuredCall<T>(
  ctx: SetupContext,
  call: { system: string; prompt: string; jsonSchema: Record<string, unknown>; parse: (raw: unknown) => T | null },
  acc: Acc,
): Promise<T | null> {
  for (let attempt = 0; attempt <= config.agent.maxFormatRetries; attempt++) {
    const prompt = attempt > 0 ? `${call.prompt}\n\n[SYSTEM NOTE]\nYour previous reply was not valid JSON for the requested shape. Reply with exactly that JSON object.` : call.prompt;
    try {
      const res = await withBackoff(
        () => ctx.llm.complete({ system: call.system, prompt, jsonSchema: call.jsonSchema, model: ctx.cfg.model, ...(ctx.signal ? { signal: ctx.signal } : {}) }),
        { ...config.backoff, ...ctx.cfg.backoff },
      );
      addCall(acc.totals, res);
      const v = call.parse(res.structured);
      if (v !== null) return v;
    } catch (err) {
      if (!(err instanceof FormatError)) throw err;
      if (err.partial) addCall(acc.totals, err.partial);
    }
    acc.formatFailures++;
  }
  return null;
}

/** writer.md has `## System` and `## User` sections; fill each separately. */
export function splitWriterTemplate(src: string): { system: string; user: string } {
  const m = /^## User\s*$/m.exec(src);
  if (!m) throw new Error('writer.md: missing "## User" section');
  const system = src.slice(0, m.index).replace(/^<!--[\s\S]*?-->\s*/, '').replace(/^## System\s*$/m, '').trim();
  const user = src.slice(m.index + m[0].length).trim();
  return { system, user };
}

/** gate.md starts with the yes/no question, then a body with the placeholders. */
export function splitGateTemplate(src: string): { question: string; body: string } {
  const s = stripVersion(src).trim();
  const i = s.search(/\r?\n\s*\r?\n/);
  if (i < 0) throw new Error('gate.md: expected a question line followed by a body');
  return { question: s.slice(0, i).trim(), body: s.slice(i).trim() };
}

export function previewOf(r: QueryResult): string {
  return formatResult({ columns: r.columns, rows: r.rows, rowCount: r.rowCount, truncated: r.truncated }, 10, 4096);
}

type ExecOutcome = ({ ok: true } & QueryResult) | { ok: false; error: string };

/** Setup D: scout -> picker -> writer (+ deterministic checks) -> execute -> gate -> repair / reviewer. */
export function makeSpecialist(opts: SpecialistOptions = {}): Setup {
  const name = specialistName(opts);
  const pb = loadPlaybook();
  const writerTpl = splitWriterTemplate(loadPromptSource('writer'));
  const gateTpl = splitGateTemplate(loadPromptSource('gate'));
  const scoutTpl = loadPromptSource('scout');
  const reviewerTpl = loadPromptSource('reviewer');
  const names = ['scout', 'writer', 'playbook-header'] as Array<'scout' | 'writer' | 'playbook-header' | 'gate' | 'reviewer'>;
  if (!opts.noGate) names.push('gate', 'reviewer');
  const extra = [SCOUT_SYSTEM, REVIEWER_SYSTEM, GATE_QUESTION_KEY];
  const hash = promptHash(names, { playbookHash: pb.hash, extra });
  const rules = activeRules(pb.rules);

  return {
    name,
    promptHash: hash,
    playbookHash: pb.hash,
    async run(q: BenchQuestion, ctx: SetupContext): Promise<QuestionResult> {
      const t0 = performance.now();
      const res = baseResult(name, q, ctx, { promptHash: hash, playbookHash: pb.hash });
      const stages: StageRecord[] = [];
      res.stages = stages;
      const db = await ctx.dbFor(q);
      const evidence = q.evidence.trim() || '(none)';
      const acc: Acc = { totals: res.totals, formatFailures: 0 };
      const done = (): QuestionResult => {
        res.formatFailures += acc.formatFailures;
        res.wallMs = performance.now() - t0;
        return res;
      };

      const finishStage = (s: StageRecord) => {
        stages.push(s);
        ctx.emitter.emit({ type: 'stage.finished', stage: s.stage, costUsd: s.costUsd, latencyMs: s.latencyMs, llmCalls: s.llmCalls, ...(s.detail ? { detail: s.detail } : {}) });
      };

      // 1. Scout
      let ts = performance.now();
      let before = res.totals.costUsd;
      let beforeCalls = res.totals.llmCalls;
      const scoutOut = await structuredCall(
        ctx,
        {
          system: SCOUT_SYSTEM,
          prompt: stripVersion(fillTemplate(scoutTpl, { table_list: tableList(db.schema), question: q.question, evidence })),
          jsonSchema: scoutSchema as unknown as Record<string, unknown>,
          parse: (raw) => {
            const r = ScoutOut.safeParse(raw);
            return r.success ? r.data : null;
          },
        },
        acc,
      );
      const allTables = db.schema.tables.map((t) => t.name);
      const wanted = new Set<string>();
      const unknown: string[] = [];
      for (const n of scoutOut?.tables ?? []) {
        const t = findTable(db.schema, n);
        if (t) wanted.add(t.name);
        else unknown.push(n);
      }
      for (const c of scoutOut?.columns ?? []) {
        const t = c.includes('.') ? findTable(db.schema, c.split('.')[0]!) : undefined;
        if (t) wanted.add(t.name);
      }
      const fallbackAll = scoutOut === null || unknown.length > 0 || wanted.size === 0;
      const sliceTables = fallbackAll ? allTables : allTables.filter((t) => wanted.has(t));
      const slice = schemaSlice(db.schema, sliceTables);
      res.scout = { tables: sliceTables, unknownTables: unknown, fallbackAllTables: fallbackAll, ...(scoutOut?.reason ? { reason: scoutOut.reason } : {}) };
      finishStage({
        stage: 'scout',
        costUsd: res.totals.costUsd - before,
        latencyMs: performance.now() - ts,
        llmCalls: res.totals.llmCalls - beforeCalls,
        detail: { tables: sliceTables, unknownTables: unknown, fallbackAllTables: fallbackAll, formatFailed: scoutOut === null },
      });

      // 2. Pattern picker (decision model)
      let picked: PatternEntry[];
      if (opts.noPicker) {
        picked = pb.patterns;
      } else {
        ts = performance.now();
        const { out } = await decide(
          ctx,
          { text: `Question: ${q.question}\nEvidence: ${evidence}`, context: `Schema slice:\n${slice}` },
          pb.patterns.map((p) => ({ key: p.id, text: p.when })),
        );
        res.decisionCalls++;
        res.decisionCostUsd += out.usage?.costUsd ?? 0;
        const ranked = pb.patterns
          .map((p) => ({ p, s: out.probabilities[p.id] }))
          .filter((x): x is { p: PatternEntry; s: number } => typeof x.s === 'number' && x.s >= ctx.cfg.pickAt)
          .sort((a, b) => b.s - a.s || a.p.id.localeCompare(b.p.id))
          .slice(0, ctx.cfg.maxPatterns);
        picked = ranked.map((x) => x.p);
        res.pickScores = Object.fromEntries(Object.entries(out.probabilities).map(([k, v]) => [k, Math.round(v * 1000) / 1000]));
        finishStage({ stage: 'picker', costUsd: out.usage?.costUsd ?? 0, latencyMs: performance.now() - ts, llmCalls: 0, detail: { picked: picked.map((p) => p.id) } });
      }
      res.pickedPatterns = picked.map((p) => p.id);

      // 3. Writer (+ deterministic checks, up to maxRepairs repairs inside the loop)
      const system = fillTemplate(writerTpl.system, { playbook_header: playbookHeader(pb.rules, picked) });
      const userMessage = fillTemplate(writerTpl.user, { question: q.question, evidence, schema_slice: slice });
      const gate = opts.noChecks ? noGate : rulesGate(db.schema, db.sandbox.db, rules);
      const writer = async (message: string): Promise<AgentResult> =>
        runAgent({
          provider: ctx.llm,
          system,
          question: q.question,
          firstUserMessage: message,
          tools: agentTools(db),
          emitter: ctx.emitter,
          gate,
          limits: agentLimits(ctx),
        });

      ts = performance.now();
      before = res.totals.costUsd;
      beforeCalls = res.totals.llmCalls;
      const w = await writer(userMessage);
      applyAgentResult(res, w);
      finishStage({
        stage: 'writer',
        costUsd: res.totals.costUsd - before,
        latencyMs: performance.now() - ts,
        llmCalls: res.totals.llmCalls - beforeCalls,
        detail: { steps: w.steps, repairs: w.repairs, failure: w.failure ?? null },
      });
      res.escalation = [];
      if (w.finalSql === null || opts.noGate) return done();

      // 4. Execute + gate
      let sql = w.finalSql;
      const execute = async (s: string): Promise<ExecOutcome> => {
        const t = performance.now();
        const out = await db.sandbox.tryQuery(s, { maxRows: ctx.cfg.finalMaxRows });
        finishStage({ stage: 'execute', costUsd: 0, latencyMs: performance.now() - t, llmCalls: 0, detail: { ok: out.ok } });
        return out;
      };
      const gateOnce = async (s: string, ex: ExecOutcome): Promise<{ p: number | null; preview: string }> => {
        const t = performance.now();
        if (!ex.ok) {
          finishStage({ stage: 'gate', costUsd: 0, latencyMs: 0, llmCalls: 0, detail: { skipped: 'exec_error', p: 0 } });
          return { p: 0, preview: `ERROR: ${ex.error}` };
        }
        const preview = previewOf(ex);
        const { out } = await decide(
          ctx,
          { text: fillTemplate(gateTpl.body, { question: q.question, evidence, sql: s, result_preview: preview }) },
          [{ key: GATE_QUESTION_KEY, text: gateTpl.question }],
        );
        res.decisionCalls++;
        res.decisionCostUsd += out.usage?.costUsd ?? 0;
        const p = out.probabilities[GATE_QUESTION_KEY];
        const prob = typeof p === 'number' ? p : null;
        finishStage({ stage: 'gate', costUsd: out.usage?.costUsd ?? 0, latencyMs: performance.now() - t, llmCalls: 0, detail: { p: prob } });
        return { p: prob, preview };
      };

      let ex = await execute(sql);
      const g = await gateOnce(sql, ex);
      res.gateProb = g.p;
      if (g.p !== null && g.p >= ctx.cfg.acceptAt) {
        res.escalation.push('gate:accept');
      } else if (g.p !== null && g.p < ctx.cfg.rejectAt) {
        res.escalation.push('gate:reject', 'repair');
        ts = performance.now();
        before = res.totals.costUsd;
        beforeCalls = res.totals.llmCalls;
        const feedback =
          `${userMessage}\n\n[Previous attempt, rejected by an automated result check]\nSQL:\n${sql}\n\nResult:\n${g.preview}\n\n` +
          `A checker judged it unlikely (probability ${g.p.toFixed(2)}) that this result answers the question. ` +
          'Re-check granularity (one row per the thing asked about), the requested columns, empty or implausible values, and whether the filters, values and formulas from the evidence were applied literally. ' +
          'Submit a corrected final_answer; do not resubmit the same query.';
        const w2 = await writer(feedback);
        res.steps += w2.steps;
        res.repairs += w2.repairs + 1;
        res.formatFailures += w2.formatFailures;
        res.unresolvedViolations = w2.unresolvedViolations;
        addTotals(res.totals, w2.totals);
        finishStage({
          stage: 'repair',
          costUsd: res.totals.costUsd - before,
          latencyMs: performance.now() - ts,
          llmCalls: res.totals.llmCalls - beforeCalls,
          detail: { steps: w2.steps, failure: w2.failure ?? null },
        });
        if (w2.finalSql !== null) {
          sql = w2.finalSql;
          ex = await execute(sql);
          res.gateProbFinal = (await gateOnce(sql, ex)).p;
        }
      } else {
        res.escalation.push('gate:unsure');
        ts = performance.now();
        before = res.totals.costUsd;
        beforeCalls = res.totals.llmCalls;
        const review = await structuredCall(
          ctx,
          {
            system: REVIEWER_SYSTEM,
            prompt: stripVersion(
              fillTemplate(reviewerTpl, {
                question: q.question,
                evidence,
                schema_slice: slice,
                sql,
                result_preview: g.preview,
                gate_reason: g.p === null ? 'the gate gave no probability' : `the gate was unsure (probability ${g.p.toFixed(2)})`,
                rules: renderRules(pb.rules),
              }),
            ),
            jsonSchema: reviewerSchema as unknown as Record<string, unknown>,
            parse: (raw) => {
              const r = ReviewerOut.safeParse(raw);
              if (!r.success) return null;
              return r.data.verdict === 'rewrite' && !r.data.sql?.trim() ? null : r.data;
            },
          },
          acc,
        );
        finishStage({
          stage: 'reviewer',
          costUsd: res.totals.costUsd - before,
          latencyMs: performance.now() - ts,
          llmCalls: res.totals.llmCalls - beforeCalls,
          detail: { verdict: review?.verdict ?? 'format_failure', reason: review?.reason ?? '' },
        });
        if (review === null) {
          res.escalation.push('reviewer:format-failure');
        } else if (review.verdict === 'accept') {
          res.escalation.push('reviewer:accept');
        } else {
          const rewrite = review.sql!.trim();
          const rex = await execute(rewrite);
          if (rex.ok) {
            sql = rewrite;
            ex = rex;
            res.escalation.push('reviewer:rewrite');
            res.gateProbFinal = (await gateOnce(sql, ex)).p;
          } else {
            res.escalation.push('reviewer:rewrite-failed');
          }
        }
      }
      res.predictedSql = sql;
      return done();
    },
  };
}
