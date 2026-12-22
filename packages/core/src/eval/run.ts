import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '../../../../config.js';
import { EventEmitter } from '../agent/events.js';
import type { TranscriptEntry } from '../agent/loop.js';
import type { BenchQuestion, DatasetInfo } from '../data/types.js';
import type { DecisionProvider } from '../decision/provider.js';
import type { LlmProvider } from '../llm/provider.js';
import { loadPlaybook, REPO_ROOT, type Playbook } from '../playbook/index.js';
import { activeRules } from '../sql/rules/index.js';
import { DbPool } from '../setups/common.js';
import { setupByName } from '../setups/index.js';
import { defaultRunConfig, type QuestionResult, type RunConfig, type Setup } from '../setups/types.js';
import { buildRow, JsonlRecorder } from './record.js';
import {
  clearStopped,
  completedKeys,
  isStopError,
  readSessionStops,
  recordSessionStop,
  rowKey,
  sessionProgress,
  stopMessage,
  writeStopped,
  type StoppedInfo,
} from './resume.js';
import type { Session } from './sample.js';
import { scoreAnswer } from './score.js';

export interface RunPlan {
  runId: string;
  kind: 'pilot' | 'full' | 'demo' | 'test';
  /** Setup row names, run in this order: A, B, C, D, D-nopicker, ... */
  setups: string[];
  /** Questions for every setup except A. */
  questions: BenchQuestion[];
  /** Sessions for setup A (each one database, ordered). */
  sessions: Session[];
  seed: number;
  dataset?: DatasetInfo | null;
  /** Defaults to <repo>/runs. */
  runsDir?: string;
}

export interface RunDeps {
  llm: LlmProvider;
  decision: DecisionProvider;
  cfg?: Partial<RunConfig>;
  concurrency?: number;
  signal?: AbortSignal;
  emitter?: EventEmitter;
  /** Progress lines. Default: silent. */
  log?: (line: string) => void;
  pool?: DbPool;
}

export interface RunOutcome {
  runId: string;
  runDir: string;
  /** Set when the run stopped on a usage/rate limit; rerun the same command to resume. */
  stopped: StoppedInfo | null;
  written: number;
  skipped: number;
  wallMs: number;
  /** Sessions that stopped early because of the context budget. */
  sessionStops: number;
}

export const DEFAULT_RUNS_DIR = join(REPO_ROOT, 'runs');

interface SessionArg {
  sessionId: string;
  position: number;
  history: TranscriptEntry[];
}

function gitSha(): string | null {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() || null;
  } catch {
    return null;
  }
}

function writeMeta(runDir: string, plan: RunPlan, deps: RunDeps, cfg: RunConfig, setups: Setup[], playbook: Playbook): void {
  const file = join(runDir, 'meta.json');
  const prev = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { startedAt?: string; resumedAt?: string[]; llmProvider?: string }) : null;
  if (prev?.llmProvider && prev.llmProvider !== deps.llm.name) {
    throw new Error(`run ${plan.runId} was started with llm provider "${prev.llmProvider}", not "${deps.llm.name}"; use a new --run-id (fake and real rows must not mix)`);
  }
  const meta = {
    runId: plan.runId,
    kind: plan.kind,
    startedAt: prev?.startedAt ?? new Date().toISOString(),
    resumedAt: prev ? [...(prev.resumedAt ?? []), new Date().toISOString()] : [],
    gitSha: gitSha(),
    seed: plan.seed,
    models: { writer: cfg.model, decision: deps.decision.model },
    llmProvider: deps.llm.name,
    decisionProvider: deps.decision.name,
    dataset: plan.dataset ?? null,
    setups: setups.map((s) => ({ name: s.name, promptHash: s.promptHash, playbookHash: s.playbookHash })),
    playbookHash: playbook.hash,
    counts: { questions: plan.questions.length, sessions: plan.sessions.map((s) => ({ id: s.sessionId, dbId: s.dbId, length: s.questions.length })) },
    runConfig: cfg,
    config,
    nodeVersion: process.version,
  };
  writeFileSync(file, `${JSON.stringify(meta, null, 2)}\n`);
}

/**
 * Run a plan. Safe to call again after an interruption with the same plan: completed
 * (setup, question[, session]) rows are skipped, and setup A sessions replay stored transcripts
 * and continue at the next position. A usage/rate limit writes STOPPED.json and returns
 * `stopped` instead of throwing.
 */
export async function runPlan(plan: RunPlan, deps: RunDeps): Promise<RunOutcome> {
  const t0 = performance.now();
  const runDir = join(plan.runsDir ?? DEFAULT_RUNS_DIR, plan.runId);
  mkdirSync(runDir, { recursive: true });
  clearStopped(runDir);
  const cfg = defaultRunConfig(deps.cfg);
  const playbook = loadPlaybook();
  const rules = activeRules(playbook.rules);
  const setups = plan.setups.map((n) => setupByName(n));
  const recorder = new JsonlRecorder(runDir);
  const pool = deps.pool ?? new DbPool();
  const emitter = deps.emitter ?? new EventEmitter();
  const log = deps.log ?? (() => {});
  writeMeta(runDir, plan, deps, cfg, setups, playbook);

  let written = 0;
  let skipped = 0;
  let sessionStops = 0;
  let stopped: StoppedInfo | null = null;
  let fatal: unknown = null;
  const baseCtx = { llm: deps.llm, decision: deps.decision, emitter, dbFor: (q: BenchQuestion) => pool.get(q), playbook, cfg, ...(deps.signal ? { signal: deps.signal } : {}) };
  const rowCtx = {
    runId: plan.runId,
    llmProvider: deps.llm.name,
    decisionProvider: deps.decision.name,
    decisionModel: deps.decision.model,
    dataset: plan.dataset ?? null,
  };

  /** Run + score + record one question. A session stop is returned without a row. */
  const runOne = async (setup: Setup, q: BenchQuestion, session?: SessionArg): Promise<QuestionResult> => {
    const result = await setup.run(q, { ...baseCtx, ...(session ? { session } : {}) });
    if (result.sessionStop) return result;
    const db = await pool.get(q);
    const score = await scoreAnswer({ question: q, predictedSql: result.predictedSql, failure: result.failure, db, finalMaxRows: cfg.finalMaxRows, rules });
    recorder.append(buildRow(q, result, score, { ...rowCtx, ...(session ? { session: { sessionId: session.sessionId, position: session.position } } : {}) }));
    written++;
    log(
      `[${setup.name}${session ? ` ${session.sessionId}#${session.position}` : ''}] ${q.id} ${score.correct ? 'ok' : (score.errorCategory ?? 'wrong')} ` +
        `$${(result.totals.costUsd + result.decisionCostUsd).toFixed(4)} ${Math.round(result.wallMs)}ms`,
    );
    return result;
  };

  const runOneGuarded = async (setup: Setup, q: BenchQuestion, session?: SessionArg): Promise<QuestionResult | null> => {
    try {
      return await runOne(setup, q, session);
    } catch (e) {
      if (isStopError(e)) stopped ??= writeStopped(runDir, plan.runId, e, { setup: setup.name, questionId: q.id });
      else fatal ??= e;
      return null;
    }
  };

  const tasks: Array<() => Promise<void>> = [];
  for (const setup of setups) {
    const existing = recorder.rows(setup.name);
    if (setup.name === 'A') {
      const stops = readSessionStops(runDir);
      for (const session of plan.sessions) {
        const prog = sessionProgress(existing, session);
        skipped += prog.done.length;
        tasks.push(async () => {
          if (stops.some((s) => s.sessionId === session.sessionId)) return;
          const history = prog.history;
          for (let i = prog.nextIndex; i < session.questions.length; i++) {
            if (stopped || fatal) return;
            const result = await runOneGuarded(setup, session.questions[i]!, { sessionId: session.sessionId, position: i + 1, history });
            if (!result) return;
            if (result.sessionStop) {
              sessionStops++;
              recordSessionStop(runDir, { sessionId: session.sessionId, position: i + 1, reason: result.sessionStop.reason, historyChars: result.sessionStop.historyChars });
              log(`[A ${session.sessionId}] stopped before position ${i + 1}: context budget (${result.sessionStop.historyChars} chars of history)`);
              return;
            }
            history.push(...result.transcript);
          }
        });
      }
    } else {
      const done = completedKeys(existing);
      for (const q of plan.questions) {
        if (done.has(rowKey({ questionId: q.id, sessionId: null }))) {
          skipped++;
          continue;
        }
        tasks.push(async () => {
          if (!stopped && !fatal) await runOneGuarded(setup, q);
        });
      }
    }
  }

  const workers = Math.max(1, deps.concurrency ?? config.cli.concurrency);
  let next = 0;
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (!stopped && !fatal) {
        const i = next++;
        if (i >= tasks.length) return;
        await tasks[i]!();
      }
    }),
  );
  if (!deps.pool) await pool.close();
  if (fatal) throw fatal;
  const s = stopped as StoppedInfo | null;
  if (s) log(`stopped: ${s.message}\n${stopMessage(s)}`);
  return { runId: plan.runId, runDir, stopped: s, written, skipped, wallMs: performance.now() - t0, sessionStops };
}
