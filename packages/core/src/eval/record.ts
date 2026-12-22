import { appendFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { config } from '../../../../config.js';
import type { TranscriptEntry } from '../agent/loop.js';
import type { BenchQuestion, DatasetInfo } from '../data/types.js';
import type { QuestionResult, StageRecord } from '../setups/types.js';
import type { Score } from './score.js';

export interface ResultRow {
  runId: string;
  setup: string;
  questionId: string;
  dbId: string;
  source: string;
  difficulty: string | null;
  /** Setup A only. */
  position: number | null;
  sessionId: string | null;
  correct: boolean;
  predictedSql: string | null;
  goldSql: string;
  errorCategory: Score['errorCategory'];
  error: string | null;
  invented: number;
  inventedIdentifiers: string[];
  violations: Record<string, number>;
  steps: number;
  repairs: number;
  /** Setup D. */
  stages: StageRecord[] | null;
  gateProb: number | null;
  gateProbFinal: number | null;
  escalation: string[] | null;
  pickedPatterns: string[] | null;
  pickScores: Record<string, number> | null;
  scout: QuestionResult['scout'] | null;
  tokensIn: number;
  tokensOut: number;
  tokensCacheRead: number;
  tokensCacheWrite: number;
  /** in + out + cacheRead + cacheWrite: the CLI reports almost all input as cache tokens. */
  tokensTotal: number;
  /** Estimated list-price USD: LLM calls plus decision-model calls. */
  estUsd: number;
  decisionUsd: number;
  priceLabel: string;
  latencyMs: number;
  llmCalls: number;
  decisionCalls: number;
  formatFailures: number;
  model: string;
  llmProvider: string;
  decisionProvider: string;
  decisionModel: string;
  promptHash: string;
  playbookHash: string | null;
  dataset: DatasetInfo | null;
  /** Setup A: this question's transcript, replayed on resume to rebuild the session history. */
  transcript: TranscriptEntry[] | null;
  finishedAt: string;
}

export interface RowContext {
  runId: string;
  llmProvider: string;
  decisionProvider: string;
  decisionModel: string;
  dataset: DatasetInfo | null;
  session?: { sessionId: string; position: number };
  now?: () => Date;
}

export function buildRow(q: BenchQuestion, r: QuestionResult, score: Score, rc: RowContext): ResultRow {
  const t = r.totals;
  return {
    runId: rc.runId,
    setup: r.setup,
    questionId: q.id,
    dbId: q.dbId,
    source: q.source,
    difficulty: q.difficulty ?? null,
    position: rc.session?.position ?? null,
    sessionId: rc.session?.sessionId ?? null,
    correct: score.correct,
    predictedSql: r.predictedSql,
    goldSql: q.goldSql,
    errorCategory: score.errorCategory,
    error: score.error ?? null,
    invented: score.invented,
    inventedIdentifiers: score.inventedIdentifiers,
    violations: score.violations,
    steps: r.steps,
    repairs: r.repairs,
    stages: r.stages ?? null,
    gateProb: r.gateProb ?? null,
    gateProbFinal: r.gateProbFinal ?? null,
    escalation: r.escalation ?? null,
    pickedPatterns: r.pickedPatterns ?? null,
    pickScores: r.pickScores ?? null,
    scout: r.scout ?? null,
    tokensIn: t.inputTokens,
    tokensOut: t.outputTokens,
    tokensCacheRead: t.cacheRead,
    tokensCacheWrite: t.cacheWrite,
    tokensTotal: t.inputTokens + t.outputTokens + t.cacheRead + t.cacheWrite,
    estUsd: t.costUsd + r.decisionCostUsd,
    decisionUsd: r.decisionCostUsd,
    priceLabel: config.priceLabel,
    latencyMs: Math.round(r.wallMs),
    llmCalls: t.llmCalls,
    decisionCalls: r.decisionCalls,
    formatFailures: r.formatFailures,
    model: r.model,
    llmProvider: rc.llmProvider,
    decisionProvider: rc.decisionProvider,
    decisionModel: rc.decisionModel,
    promptHash: r.promptHash,
    playbookHash: r.playbookHash,
    dataset: rc.dataset,
    transcript: rc.session ? r.transcript : null,
    finishedAt: (rc.now?.() ?? new Date()).toISOString(),
  };
}

export const rowsFile = (runDir: string, setup: string): string => join(runDir, `${setup}.jsonl`);

/** Read rows from a JSONL file, skipping blank and corrupt lines (e.g. a write cut off by a kill). */
export function readRows(file: string): ResultRow[] {
  if (!existsSync(file)) return [];
  const out: ResultRow[] = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as ResultRow);
    } catch {
      // partial last line from an interrupted run
    }
  }
  return out;
}

/** Appends one JSON line per completed question to runs/<runId>/<setup>.jsonl. */
export class JsonlRecorder {
  constructor(private readonly runDir: string) {
    mkdirSync(runDir, { recursive: true });
  }

  append(row: ResultRow): void {
    const file = rowsFile(this.runDir, row.setup);
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, `${JSON.stringify(row)}\n`);
  }

  rows(setup: string): ResultRow[] {
    return readRows(rowsFile(this.runDir, setup));
  }
}
