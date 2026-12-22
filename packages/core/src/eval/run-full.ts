import { loadBird, loadCustom, datasetInfo } from '../data/index.js';
import { decisionFromEnv } from '../decision/index.js';
import { providerFromEnv } from '../llm/index.js';
import { argNum, argStr, exitCodeFor, loadDotEnv, parseArgs } from './cli.js';
import { fullPlan } from './plans.js';
import { readRows, rowsFile } from './record.js';
import { runPlan } from './run.js';
import { formatReport, summarize } from './summary.js';

/** The full run. Refuses unless RUN_OK=1 and --approved. */
async function main(): Promise<void> {
  loadDotEnv();
  const args = parseArgs(process.argv.slice(2));
  if (process.env['RUN_OK'] !== '1' || args['approved'] !== true) {
    console.error('Refusing to start the full run: it needs RUN_OK=1 in the environment and the --approved flag.');
    console.error('Run the pilot first (RUN_OK=1 pnpm pilot), review its projection, then: RUN_OK=1 pnpm run:full --approved [--run-id full-1]');
    process.exit(2);
  }
  const runId = argStr(args, 'run-id') ?? 'full-1';
  const concurrency = argNum(args, 'concurrency');
  const seed = argNum(args, 'seed');
  const bird = loadBird();
  const custom = loadCustom();
  if (custom.warning) console.warn(`warning: ${custom.warning}`);
  const plan = fullPlan(bird, custom.questions, { runId, ...(seed !== undefined ? { seed } : {}) });
  plan.dataset = datasetInfo();
  const llm = providerFromEnv();
  const decision = decisionFromEnv();
  console.log(`full run ${runId}: ${plan.questions.length} questions x ${plan.setups.length - 1} setups + ${plan.sessions.length} A sessions; llm=${llm.name} decision=${decision.name}/${decision.model}`);
  const outcome = await runPlan(plan, { llm, decision, log: (s) => console.log(s), ...(concurrency ? { concurrency } : {}) });
  const rows = plan.setups.flatMap((s) => readRows(rowsFile(outcome.runDir, s)));
  console.log(`\n${formatReport(summarize(rows), { processWallMs: outcome.wallMs })}`);
  process.exit(exitCodeFor(outcome));
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
