import type { AgentTools, AgentResult, TranscriptEntry } from '../agent/loop.js';
import { emptyTotals, type Totals } from '../agent/events.js';
import { formatResult } from '../agent/format.js';
import type { BenchQuestion } from '../data/types.js';
import { config } from '../../../../config.js';
import { Sandbox } from '../sql/sandbox.js';
import { loadSchema, schemaSlice, tableList, type SchemaInfo } from '../sql/schema.js';
import type { DbHandle, QuestionResult, SetupContext, SetupName } from './types.js';
import { withBackoff } from '../llm/provider.js';
import type { DecisionInput, DecisionOutput, Question } from '../decision/provider.js';

/** Opens each database once (read-only sandbox + schema) and shares it. */
export class DbPool {
  private readonly handles = new Map<string, Promise<DbHandle>>();

  get(q: Pick<BenchQuestion, 'dbPath'>): Promise<DbHandle> {
    let h = this.handles.get(q.dbPath);
    if (!h) {
      h = Promise.resolve().then(() => {
        const sandbox = new Sandbox(q.dbPath);
        return { sandbox, schema: loadSchema(sandbox.db) };
      });
      this.handles.set(q.dbPath, h);
    }
    return h;
  }

  async close(): Promise<void> {
    const all = [...this.handles.values()];
    this.handles.clear();
    for (const h of all) await (await h).sandbox.close();
  }
}

export function agentTools(db: DbHandle): AgentTools {
  return {
    inspectSchema: (t) => (t && t.length ? schemaSlice(db.schema, t) : tableList(db.schema)),
    runSql: (sql) => db.sandbox.tryQuery(sql, { maxRows: config.explore.maxRows + 1 }),
  };
}

export function evidenceContext(q: BenchQuestion): string | undefined {
  return q.evidence.trim() ? `Evidence: ${q.evidence.trim()}` : undefined;
}

export function addTotals(into: Totals, from: Totals): void {
  into.inputTokens += from.inputTokens;
  into.outputTokens += from.outputTokens;
  into.cacheRead += from.cacheRead;
  into.cacheWrite += from.cacheWrite;
  into.costUsd += from.costUsd;
  into.latencyMs += from.latencyMs;
  into.llmCalls += from.llmCalls;
}

export function baseResult(setup: SetupName, q: BenchQuestion, ctx: SetupContext, meta: { promptHash: string; playbookHash: string | null }): QuestionResult {
  return {
    setup,
    questionId: q.id,
    predictedSql: null,
    steps: 0,
    repairs: 0,
    formatFailures: 0,
    totals: emptyTotals(),
    decisionCostUsd: 0,
    decisionCalls: 0,
    wallMs: 0,
    unresolvedViolations: 0,
    transcript: [],
    promptHash: meta.promptHash,
    playbookHash: meta.playbookHash,
    model: ctx.cfg.model,
  };
}

/** Copy a finished agent run into a result. */
export function applyAgentResult(r: QuestionResult, a: AgentResult): void {
  r.predictedSql = a.finalSql;
  if (a.failure) r.failure = a.failure;
  else if (a.finalSql === null) r.failure = 'no_answer';
  r.steps += a.steps;
  r.repairs += a.repairs;
  r.formatFailures += a.formatFailures;
  r.unresolvedViolations = a.unresolvedViolations;
  r.transcript = a.transcript;
  addTotals(r.totals, a.totals);
}

/** Run the final answer and describe the outcome as a transcript entry (what an analyst would see). */
export async function describeFinalExecution(db: DbHandle, sql: string | null): Promise<TranscriptEntry> {
  if (sql === null) return { role: 'tool', content: 'No answer was submitted for this question.' };
  const out = await db.sandbox.tryQuery(sql, { maxRows: 6 });
  if (!out.ok) return { role: 'tool', content: `Your final answer was executed and failed: ${out.error}` };
  return { role: 'tool', content: `Your final answer was executed:\n${formatResult(out, 5, config.explore.maxBytes)}` };
}

export async function decide(ctx: SetupContext, input: DecisionInput, questions: Question[]): Promise<{ out: DecisionOutput; ms: number }> {
  const t0 = performance.now();
  const out = await withBackoff(
    () => {
      const signal = ctx.signal ? AbortSignal.any([ctx.signal, AbortSignal.timeout(ctx.cfg.decisionTimeoutMs)]) : AbortSignal.timeout(ctx.cfg.decisionTimeoutMs);
      return ctx.decision.decide(input, questions, signal);
    },
    { ...config.backoff, ...ctx.cfg.backoff },
  );
  return { out, ms: performance.now() - t0 };
}

export const agentLimits = (ctx: SetupContext) => ({
  model: ctx.cfg.model,
  maxSteps: ctx.cfg.maxSteps,
  maxRepairs: ctx.cfg.maxRepairs,
  ...(ctx.signal ? { signal: ctx.signal } : {}),
  ...(ctx.cfg.backoff ? { backoff: ctx.cfg.backoff } : {}),
});

export type { SchemaInfo };
