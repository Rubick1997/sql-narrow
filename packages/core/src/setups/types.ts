import { config } from '../../../../config.js';
import type { EventEmitter, Totals, ViolationInfo } from '../agent/events.js';
import type { TranscriptEntry } from '../agent/loop.js';
import type { BenchQuestion } from '../data/types.js';
import type { DecisionProvider } from '../decision/provider.js';
import type { LlmProvider } from '../llm/provider.js';
import type { Playbook } from '../playbook/index.js';
import type { Sandbox } from '../sql/sandbox.js';
import type { SchemaInfo } from '../sql/schema.js';

export type SetupName = 'A' | 'B' | 'C' | 'D' | (string & {});

export interface DbHandle {
  sandbox: Sandbox;
  /** Full schema with sample values. */
  schema: SchemaInfo;
}

/** Per-run knobs; defaults come from config.ts. */
export interface RunConfig {
  model: string;
  maxSteps: number;
  maxRepairs: number;
  pickAt: number;
  acceptAt: number;
  rejectAt: number;
  maxPatterns: number;
  contextBudgetChars: number;
  contextReserveChars: number;
  decisionTimeoutMs: number;
  /** Final-answer row cap for execution. */
  finalMaxRows: number;
  /** Test hook: no real sleeping between rate-limit retries. */
  backoff?: { sleep?: (ms: number) => Promise<void>; baseMs?: number };
}

export function defaultRunConfig(overrides: Partial<RunConfig> = {}): RunConfig {
  return {
    model: config.models.writer,
    maxSteps: config.agent.maxSteps,
    maxRepairs: config.agent.maxRepairs,
    pickAt: config.thresholds.pick_at,
    acceptAt: config.thresholds.accept_at,
    rejectAt: config.thresholds.reject_at,
    maxPatterns: config.thresholds.maxPatterns,
    contextBudgetChars: config.session.contextBudgetChars,
    contextReserveChars: config.session.contextReserveChars,
    decisionTimeoutMs: config.eval.decisionTimeoutMs,
    finalMaxRows: config.sql.finalMaxRows,
    ...overrides,
  };
}

export interface SessionState {
  sessionId: string;
  /** 1-based position of the question within the session. */
  position: number;
  /** Transcript of all earlier questions in this session. */
  history: TranscriptEntry[];
}

export interface SetupContext {
  llm: LlmProvider;
  decision: DecisionProvider;
  emitter: EventEmitter;
  dbFor(q: BenchQuestion): DbHandle | Promise<DbHandle>;
  playbook: Playbook;
  cfg: RunConfig;
  /** Setup A only. */
  session?: SessionState;
  signal?: AbortSignal;
}

export interface StageRecord {
  stage: 'scout' | 'picker' | 'writer' | 'execute' | 'gate' | 'repair' | 'reviewer';
  costUsd: number;
  latencyMs: number;
  llmCalls: number;
  detail?: Record<string, unknown>;
}

export interface QuestionResult {
  setup: SetupName;
  questionId: string;
  predictedSql: string | null;
  /** Set when the agent produced no answer. */
  failure?: 'max_steps' | 'format' | 'aborted' | 'no_answer';
  steps: number;
  repairs: number;
  formatFailures: number;
  /** LLM totals over every stage (not the decision model). */
  totals: Totals;
  decisionCostUsd: number;
  decisionCalls: number;
  /** Wall-clock for the whole question. */
  wallMs: number;
  /** Deterministic-rule violations left on the submitted answer. */
  unresolvedViolations: number;
  /** This question's transcript (stored for setup A so history can be replayed on resume). */
  transcript: TranscriptEntry[];
  promptHash: string;
  playbookHash: string | null;
  model: string;
  // Setup D only
  stages?: StageRecord[];
  gateProb?: number | null;
  /** Gate probability re-checked after a repair or reviewer rewrite. */
  gateProbFinal?: number | null;
  /** e.g. ['gate:accept'] or ['gate:reject', 'repair'] or ['gate:unsure', 'reviewer:rewrite']. */
  escalation?: string[];
  pickedPatterns?: string[];
  pickScores?: Record<string, number>;
  scout?: { tables: string[]; unknownTables: string[]; fallbackAllTables: boolean; reason?: string };
  /** Setup A: set when the session must stop before running this question. */
  sessionStop?: { reason: 'context_budget'; historyChars: number };
  /** Violations the agent's own gate reported at submission (D). */
  gateViolations?: ViolationInfo[];
}

export interface Setup {
  /** Row name: A, B, C, D, D-nopicker, ... */
  readonly name: SetupName;
  /** Prompt files and playbook usage; used for the row's prompt hash. */
  readonly promptHash: string;
  readonly playbookHash: string | null;
  run(q: BenchQuestion, ctx: SetupContext): Promise<QuestionResult>;
}
