import { rmSync } from 'node:fs';
import { config } from '../../../../config.js';
import { loadQuestions, datasetInfo } from '../data/index.js';
import type { BenchQuestion, DatasetInfo } from '../data/types.js';
import { decisionFromEnv } from '../decision/index.js';
import { providerFromEnv } from '../llm/index.js';
import type { LlmProvider } from '../llm/provider.js';
import type { DecisionProvider } from '../decision/provider.js';
import { argNum, argStr, exitCodeFor, loadDotEnv, parseArgs } from './cli.js';
import { plumbingLlm } from './fakes.js';
import { pilotPlan } from './plans.js';
import { readRows, rowsFile } from './record.js';
import { DEFAULT_RUNS_DIR, runPlan, type RunOutcome } from './run.js';
import { formatReport, projectFullRun, summarize } from './summary.js';
import { join } from 'node:path';

export type QuestionSource = (opts: { sources?: ('bird' | 'custom')[] }) => Promise<BenchQuestion[]> | BenchQuestion[];

export interface PilotArgs {
  runId?: string;
  dbFilter?: string[];
  seed?: number;
  concurrency?: number;
  /** Smaller smoke runs: total questions and setup A session length. */
  total?: number;
  sessionLength?: number;
  runsDir?: string;
  source?: QuestionSource;
  dataset?: DatasetInfo | null;
  llm?: LlmProvider;
  decision?: DecisionProvider;
  env?: NodeJS.ProcessEnv;
  log?: (s: string) => void;
}

/**
 * Run the pilot (50 questions x A/B/C/D), print accuracy, est. $, wall time, CLI calls and the
 * full-run projection, then stop. Real calls only with RUN_OK=1; otherwise fakes and a `-dryrun` run id.
 */
export async function runPilot(a: PilotArgs = {}): Promise<{ outcome: RunOutcome; exitCode: number }> {
  const env = a.env ?? process.env;
  const log = a.log ?? ((s: string) => console.log(s));
  const real = env['RUN_OK'] === '1';
  const baseId = a.runId ?? 'pilot-1';
  const runId = real || baseId.endsWith('-dryrun') ? baseId : `${baseId}-dryrun`;
  const runsDir = a.runsDir ?? DEFAULT_RUNS_DIR;
  if (!real) {
    log('RUN_OK is not 1: using fake providers (plumbing check only, results are meaningless). No real calls are made.');
    rmSync(join(runsDir, runId), { recursive: true, force: true });
  }
  const llm = a.llm ?? (real ? providerFromEnv(env) : plumbingLlm());
  const decision = a.decision ?? decisionFromEnv(env);
  const source: QuestionSource = a.source ?? ((o) => loadQuestions(o));
  const questions = await source({ sources: ['bird'] });
  let dataset: DatasetInfo | null = a.dataset ?? null;
  if (!a.dataset && !a.source) {
    try {
      dataset = datasetInfo();
    } catch {
      dataset = null;
    }
  }
  const plan = pilotPlan(questions, { runId, runsDir, ...(a.seed !== undefined ? { seed: a.seed } : {}), ...(a.dbFilter ? { dbFilter: a.dbFilter } : {}), ...(a.total ? { total: a.total } : {}), ...(a.sessionLength ? { sessionLength: a.sessionLength } : {}) });
  plan.dataset = dataset;
  log(`pilot ${runId}: A = 1 session of ${plan.sessions[0]?.questions.length ?? 0} from ${plan.sessions[0]?.dbId}, B/C/D = ${plan.questions.length} questions; llm=${llm.name} decision=${decision.name}/${decision.model}`);
  const outcome = await runPlan(plan, { llm, decision, log, ...(a.concurrency ? { concurrency: a.concurrency } : {}) });
  const rows = plan.setups.flatMap((s) => readRows(rowsFile(outcome.runDir, s)));
  const stats = summarize(rows);
  log('');
  log(formatReport(stats, { processWallMs: outcome.wallMs, projection: projectFullRun(stats) }));
  log(`\nrows: ${outcome.runDir}/*.jsonl  (${outcome.written} written, ${outcome.skipped} already done)`);
  const exitCode = exitCodeFor(outcome, log);
  if (!exitCode) log(`\nPilot finished. Stopping here: the full run (pnpm run:full) needs your approval. Prices are ${config.priceLabel}, not a bill.`);
  return { outcome, exitCode };
}

async function main(): Promise<void> {
  loadDotEnv();
  const args = parseArgs(process.argv.slice(2));
  const db = argStr(args, 'db-filter');
  const runId = argStr(args, 'run-id');
  const seed = argNum(args, 'seed');
  const concurrency = argNum(args, 'concurrency');
  const total = argNum(args, 'total');
  const sessionLength = argNum(args, 'session-length');
  const { exitCode } = await runPilot({
    ...(runId ? { runId } : {}),
    ...(db ? { dbFilter: db.split(',').map((s) => s.trim()).filter(Boolean) } : {}),
    ...(seed !== undefined ? { seed } : {}),
    ...(concurrency !== undefined ? { concurrency } : {}),
    ...(total !== undefined ? { total } : {}),
    ...(sessionLength !== undefined ? { sessionLength } : {}),
  });
  process.exit(exitCode);
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('/eval/pilot.ts')) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
