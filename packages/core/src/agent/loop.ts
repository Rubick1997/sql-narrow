import { config } from '../../../../config.js';
import {
  FormatError,
  withBackoff,
  type BackoffOptions,
  type LlmProvider,
} from '../llm/provider.js';
import { actionJsonSchema, parseAction } from './actions.js';
import { emptyTotals, type EventEmitter, type Totals } from './events.js';
import { formatResult, type TabularResult } from './format.js';
import { formatViolations, noGate, type Gate } from './gates.js';

export type RunSqlOutcome = ({ ok: true } & TabularResult & { ms?: number }) | { ok: false; error: string };

export interface AgentTools {
  /** Text describing the named tables, or the table list when `tables` is undefined/empty. */
  inspectSchema(tables?: string[]): string | Promise<string>;
  /** Execute an exploratory read-only query. */
  runSql(sql: string): RunSqlOutcome | Promise<RunSqlOutcome>;
}

export interface TranscriptEntry {
  role: 'user' | 'assistant' | 'tool';
  content: string;
}

export interface AgentLimits {
  maxSteps: number;
  maxRepairs: number;
  maxFormatRetries: number;
  exploreMaxRows: number;
  exploreMaxBytes: number;
  model: string;
  signal?: AbortSignal;
  backoff?: Partial<BackoffOptions>;
}

export const defaultLimits = (): AgentLimits => ({
  maxSteps: config.agent.maxSteps,
  maxRepairs: config.agent.maxRepairs,
  maxFormatRetries: config.agent.maxFormatRetries,
  exploreMaxRows: config.explore.maxRows,
  exploreMaxBytes: config.explore.maxBytes,
  model: config.models.writer,
});

export interface RunAgentArgs {
  provider: LlmProvider;
  system: string;
  question: string;
  tools: AgentTools;
  /** Prior transcript (setup A): serialised into the prompt of every call. */
  history?: TranscriptEntry[];
  emitter: EventEmitter;
  limits?: Partial<AgentLimits>;
  gate?: Gate;
  /** Extra context shown with the question (evidence, schema slice). */
  context?: string;
  /** Replaces the default first user message (`Question: ...` + context) verbatim. */
  firstUserMessage?: string;
}

export interface AgentResult {
  finalSql: string | null;
  notes?: string | undefined;
  steps: number;
  repairs: number;
  formatFailures: number;
  unresolvedViolations: number;
  /** This question's own transcript; append to `history` for the next question in setup A. */
  transcript: TranscriptEntry[];
  totals: Totals;
  failure?: 'max_steps' | 'format' | 'aborted';
}

const LABEL = { user: 'USER', assistant: 'ASSISTANT', tool: 'TOOL RESULT' } as const;

export function serializeTranscript(entries: TranscriptEntry[]): string {
  return entries.map((e) => `[${LABEL[e.role]}]\n${e.content}`).join('\n\n');
}

/**
 * The agent loop. It never touches console.*; everything observable goes through `emitter`.
 * Provider errors (rate limit after backoff, usage limit) are emitted as run.failed and rethrown.
 */
export async function runAgent(args: RunAgentArgs): Promise<AgentResult> {
  const limits: AgentLimits = { ...defaultLimits(), ...args.limits };
  const gate = args.gate ?? noGate;
  const { emitter } = args;
  const history = args.history ?? [];
  const totals = emptyTotals();
  const transcript: TranscriptEntry[] = [
    {
      role: 'user',
      content: args.firstUserMessage ?? `Question: ${args.question}` + (args.context ? `\n\n${args.context}` : ''),
    },
  ];
  let repairs = 0;
  let formatFailures = 0;
  let unresolved = 0;
  let step = 0;

  emitter.emit({
    type: 'run.started',
    question: args.question,
    model: limits.model,
    historyChars: serializeTranscript(history).length,
  });

  const build = (finalSql: string | null, notes?: string, failure?: AgentResult['failure']): AgentResult => ({
    finalSql,
    notes,
    steps: step,
    repairs,
    formatFailures,
    unresolvedViolations: unresolved,
    transcript,
    totals,
    ...(failure ? { failure } : {}),
  });
  const finish = (finalSql: string, notes?: string): AgentResult => {
    emitter.emit({ type: 'run.finished', finalSql, steps: step, repairs, formatFailures, totals });
    return build(finalSql, notes);
  };
  const fail = (reason: 'max_steps' | 'format' | 'aborted', message: string): AgentResult => {
    emitter.emit({ type: 'run.failed', reason, message, steps: step, totals });
    return build(null, undefined, reason);
  };

  while (step < limits.maxSteps) {
    if (limits.signal?.aborted) return fail('aborted', 'aborted');
    step++;
    emitter.emit({ type: 'step.started', step });

    // One call, with up to maxFormatRetries retries on malformed output.
    let action: ReturnType<typeof parseAction> | undefined;
    for (let attempt = 0; attempt <= limits.maxFormatRetries; attempt++) {
      const prompt = [serializeTranscript(history), serializeTranscript(transcript)]
        .filter((s) => s.length > 0)
        .join('\n\n') +
        (attempt > 0 ? '\n\n[SYSTEM NOTE]\nYour previous reply was not a valid action object. Reply with exactly one valid action.' : '');
      emitter.emit({ type: 'llm.request', step, promptChars: prompt.length, attempt });
      let raw: unknown = null;
      let formatOk = true;
      try {
        const res = await withBackoff(
          () =>
            args.provider.complete({
              system: args.system,
              prompt,
              jsonSchema: actionJsonSchema as unknown as Record<string, unknown>,
              model: limits.model,
              ...(limits.signal ? { signal: limits.signal } : {}),
            }),
          { ...config.backoff, ...limits.backoff },
        );
        addTotals(totals, res.usage, res.costUsd, res.latencyMs);
        raw = res.structured;
        const parsed = parseAction(raw);
        formatOk = parsed.ok;
        emitter.emit({ type: 'llm.response', step, usage: res.usage, costUsd: res.costUsd, latencyMs: res.latencyMs, model: res.model, formatOk });
        action = parsed;
      } catch (err) {
        if (err instanceof FormatError) {
          if (err.partial) addTotals(totals, err.partial.usage, err.partial.costUsd, err.partial.latencyMs);
          emitter.emit({
            type: 'llm.response',
            step,
            usage: err.partial?.usage ?? { inputTokens: 0, outputTokens: 0, cacheRead: 0, cacheWrite: 0 },
            costUsd: err.partial?.costUsd ?? 0,
            latencyMs: err.partial?.latencyMs ?? 0,
            model: err.partial?.model ?? limits.model,
            formatOk: false,
          });
          action = { ok: false, error: err.message };
        } else {
          emitter.emit({ type: 'run.failed', reason: 'provider_error', message: err instanceof Error ? err.message : String(err), steps: step, totals });
          throw err;
        }
      }
      if (action.ok) break;
      formatFailures++;
    }
    if (!action || !action.ok) return fail('format', action && !action.ok ? action.error : 'no action');

    const a = action.action;
    transcript.push({ role: 'assistant', content: JSON.stringify(a) });

    if (a.action === 'inspect_schema') {
      const text = await args.tools.inspectSchema(a.tables);
      transcript.push({ role: 'tool', content: text });
      continue;
    }

    if (a.action === 'run_sql') {
      emitter.emit({ type: 'sql.proposed', step, kind: 'explore', sql: a.sql });
      const out = await args.tools.runSql(a.sql);
      if (out.ok) {
        emitter.emit({ type: 'sql.executed', step, sql: a.sql, ok: true, rowCount: out.rowCount, truncated: out.truncated, ...(out.ms !== undefined ? { ms: out.ms } : {}) });
        transcript.push({ role: 'tool', content: formatResult(out, limits.exploreMaxRows, limits.exploreMaxBytes) });
      } else {
        emitter.emit({ type: 'sql.executed', step, sql: a.sql, ok: false, error: out.error });
        transcript.push({ role: 'tool', content: `ERROR: ${out.error}` });
      }
      continue;
    }

    // final_answer
    emitter.emit({ type: 'sql.proposed', step, kind: 'final', sql: a.sql });
    const g = await gate.checkFinal(a.sql);
    emitter.emit({ type: 'sql.checked', step, sql: a.sql, violations: g.violations });
    const willRepair = !g.ok && repairs < limits.maxRepairs;
    emitter.emit({ type: 'gate.checked', step, ok: g.ok, repairsUsed: repairs, willRepair });
    if (willRepair) {
      repairs++;
      transcript.push({ role: 'tool', content: formatViolations(g.violations) });
      continue;
    }
    if (!g.ok) unresolved = g.violations.filter((v) => v.severity === 'error').length || g.violations.length;
    emitter.emit({ type: 'answer.submitted', step, sql: a.sql, notes: a.notes, unresolvedViolations: unresolved });
    return finish(a.sql, a.notes);
  }
  return fail('max_steps', `no final_answer within ${limits.maxSteps} steps`);
}

function addTotals(t: Totals, u: { inputTokens: number; outputTokens: number; cacheRead: number; cacheWrite: number }, cost: number, latency: number): void {
  t.inputTokens += u.inputTokens;
  t.outputTokens += u.outputTokens;
  t.cacheRead += u.cacheRead;
  t.cacheWrite += u.cacheWrite;
  t.costUsd += cost;
  t.latencyMs += latency;
  t.llmCalls++;
}
