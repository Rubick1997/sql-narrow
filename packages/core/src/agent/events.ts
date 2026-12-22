import type { TokenUsage } from '../llm/provider.js';

export interface Totals {
  inputTokens: number;
  outputTokens: number;
  cacheRead: number;
  cacheWrite: number;
  costUsd: number;
  latencyMs: number;
  llmCalls: number;
}

export const emptyTotals = (): Totals => ({
  inputTokens: 0,
  outputTokens: 0,
  cacheRead: 0,
  cacheWrite: 0,
  costUsd: 0,
  latencyMs: 0,
  llmCalls: 0,
});

export interface ViolationInfo {
  ruleId: string;
  severity: 'error' | 'warn';
  message: string;
}

export type AgentEvent =
  | { type: 'run.started'; question: string; model: string; historyChars: number }
  | { type: 'step.started'; step: number }
  | { type: 'llm.request'; step: number; promptChars: number; attempt: number }
  | { type: 'llm.response'; step: number; usage: TokenUsage; costUsd: number; latencyMs: number; model: string; formatOk: boolean }
  | { type: 'sql.proposed'; step: number; kind: 'explore' | 'final'; sql: string }
  | { type: 'sql.checked'; step: number; sql: string; violations: ViolationInfo[] }
  | { type: 'sql.executed'; step: number; sql: string; ok: boolean; rowCount?: number; truncated?: boolean; ms?: number; error?: string }
  | { type: 'gate.checked'; step: number; ok: boolean; repairsUsed: number; willRepair: boolean }
  | { type: 'answer.submitted'; step: number; sql: string; notes?: string | undefined; unresolvedViolations: number }
  | { type: 'stage.finished'; stage: string; costUsd: number; latencyMs: number; llmCalls: number; detail?: Record<string, unknown> }
  | { type: 'run.finished'; finalSql: string; steps: number; repairs: number; formatFailures: number; totals: Totals }
  | { type: 'run.failed'; reason: 'max_steps' | 'format' | 'provider_error' | 'aborted'; message: string; steps: number; totals: Totals };

export type AgentEventType = AgentEvent['type'];
export type EventOf<T extends AgentEventType> = Extract<AgentEvent, { type: T }>;
export type Listener = (e: AgentEvent) => void;

/** Tiny synchronous emitter. The loop only ever talks to this, never to console. */
export class EventEmitter {
  private readonly listeners = new Set<Listener>();

  /** Subscribe to every event. Returns an unsubscribe function. */
  subscribe(l: Listener): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  /** Subscribe to one event type with a narrowed payload. */
  on<T extends AgentEventType>(type: T, l: (e: EventOf<T>) => void): () => void {
    return this.subscribe((e) => {
      if (e.type === type) l(e as EventOf<T>);
    });
  }

  emit(e: AgentEvent): void {
    for (const l of [...this.listeners]) l(e);
  }
}

/** Collects events in memory (tests, recorders). */
export function recordEvents(emitter: EventEmitter): AgentEvent[] {
  const events: AgentEvent[] = [];
  emitter.subscribe((e) => events.push(e));
  return events;
}
