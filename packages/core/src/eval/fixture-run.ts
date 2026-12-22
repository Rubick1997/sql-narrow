import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { makeFixtureDb } from '../../test/fixtures/make-db.js';
import type { BenchQuestion } from '../data/types.js';
import { exitCodeFor, parseArgs } from './cli.js';
import { scriptedDecision, scriptedLlm, type FakeBehavior } from './fakes.js';
import { readRows, rowsFile } from './record.js';
import { DEFAULT_RUNS_DIR, runPlan, type RunOutcome, type RunPlan } from './run.js';
import { formatReport, summarize } from './summary.js';
import type { Session } from './sample.js';

const GOLD: Array<{ q: string; sql: string; evidence?: string; difficulty: string }> = [
  { q: 'How many users are there?', sql: 'SELECT COUNT(*) FROM users', difficulty: 'simple' },
  { q: 'List the names of users from the US.', sql: "SELECT name FROM users WHERE country = 'US'", evidence: "US refers to country = 'US'", difficulty: 'simple' },
  { q: 'What is the total of all orders?', sql: 'SELECT SUM(total) FROM orders', difficulty: 'simple' },
  { q: 'Which product has the highest price?', sql: 'SELECT title FROM products ORDER BY price DESC LIMIT 1', difficulty: 'simple' },
  { q: 'How many orders did each user place? Show user name and count.', sql: 'SELECT u.name, COUNT(o.id) FROM users u LEFT JOIN orders o ON o.user_id = u.id GROUP BY u.id', difficulty: 'moderate' },
  { q: 'What is the average age of users whose age is known?', sql: 'SELECT AVG(age) FROM users WHERE age IS NOT NULL', difficulty: 'simple' },
  { q: 'List the titles of office products.', sql: "SELECT title FROM products WHERE category = 'office'", difficulty: 'simple' },
  { q: 'How many orders were created in February 2024?', sql: "SELECT COUNT(*) FROM orders WHERE strftime('%Y-%m', created) = '2024-02'", difficulty: 'moderate' },
  { q: 'Which users have never placed an order?', sql: 'SELECT name FROM users u WHERE NOT EXISTS (SELECT 1 FROM orders o WHERE o.user_id = u.id)', difficulty: 'moderate' },
  { q: 'What is the total quantity sold per product title?', sql: 'SELECT p.title, SUM(i.qty) FROM order_items i JOIN products p ON p.id = i.product_id GROUP BY p.id', difficulty: 'moderate' },
  { q: 'What fraction of products are in the office category?', sql: "SELECT CAST(SUM(CASE WHEN category = 'office' THEN 1 ELSE 0 END) AS REAL) / COUNT(*) FROM products", difficulty: 'challenging' },
  { q: 'Which user spent the most across all their orders?', sql: 'SELECT u.name FROM users u JOIN orders o ON o.user_id = u.id GROUP BY u.id ORDER BY SUM(o.total) DESC LIMIT 1', difficulty: 'challenging' },
];

/** Scripted behaviour per question: right, repaired by the gate, repaired by checks, or sent to the reviewer. */
export function demoBehaviors(): { questions: Array<{ q: string; sql: string; evidence?: string; difficulty: string }>; behavior: (q: string) => FakeBehavior } {
  const behavior = (text: string): FakeBehavior => {
    const i = GOLD.findIndex((g) => g.q === text);
    if (i < 0) return { first: 'SELECT 1' };
    const gold = GOLD[i]!.sql;
    switch (i % 6) {
      case 3: return { first: 'SELECT 0', repair: gold, scoutTables: ['products'] }; // gate rejects -> repair
      case 4: return { first: 'SELECT COUNT(*) FROM customers', repair: gold, scoutTables: ['users', 'orders'] }; // invented table -> checks repair
      case 5:
        return Math.floor(i / 6) % 2 === 0
          ? { first: `SELECT * FROM (${gold}) AS unsure`, scoutTables: ['users', 'orders', 'order_items', 'products'] } // gate unsure -> reviewer accepts
          : { first: 'SELECT * FROM (SELECT 0) AS unsure', rewrite: gold, scoutTables: ['users', 'nonexistent_table'] }; // unsure -> reviewer rewrites; scout names an unknown table
      default: return { first: gold, scoutTables: ['users', 'orders'] };
    }
  };
  return { questions: GOLD, behavior };
}

export interface DemoResult {
  outcome: RunOutcome;
  plan: RunPlan;
  report: string;
}

/** Every setup on the fixture DB, end to end, with fake providers. Always starts fresh. */
export async function runDemo(opts: { runId?: string; runsDir?: string; log?: (s: string) => void; sessionLength?: number } = {}): Promise<DemoResult> {
  const log = opts.log ?? ((s: string) => console.log(s));
  const runsDir = opts.runsDir ?? DEFAULT_RUNS_DIR;
  const runId = opts.runId ?? 'demo';
  rmSync(join(runsDir, runId), { recursive: true, force: true });
  const fx = makeFixtureDb();
  try {
    const { questions: gold, behavior } = demoBehaviors();
    const questions: BenchQuestion[] = gold.map((g, i) => ({
      id: `fixture:${String(i + 1).padStart(2, '0')}`,
      source: 'fixture',
      dbId: 'shop',
      dbPath: fx.path,
      question: g.q,
      evidence: g.evidence ?? '',
      goldSql: g.sql,
      difficulty: g.difficulty,
    }));
    const sessions: Session[] = [{ sessionId: 's1', dbId: 'shop', questions: questions.slice(0, opts.sessionLength ?? 8) }];
    const plan: RunPlan = {
      runId,
      kind: 'demo',
      setups: ['A', 'B', 'C', 'D', 'D-nopicker', 'D-nogate', 'D-nochecks'],
      questions,
      sessions,
      seed: 1,
      runsDir,
      dataset: { name: 'fixture-shop', version: '1', license: 'n/a', url: 'n/a' },
    };
    const outcome = await runPlan(plan, { llm: scriptedLlm(behavior), decision: scriptedDecision(), log: () => {} });
    const rows = plan.setups.flatMap((s) => readRows(rowsFile(outcome.runDir, s)));
    const report = formatReport(summarize(rows), { processWallMs: outcome.wallMs });
    log(`demo ${runId}: ${plan.setups.join(', ')} on the fixture DB (${questions.length} questions; A = 1 session of ${sessions[0]!.questions.length}); fake providers, $0, no network`);
    log(report);
    log(`\nrows: ${outcome.runDir}/*.jsonl`);
    return { outcome, plan, report };
  } finally {
    fx.cleanup();
  }
}

if (process.argv[1]?.endsWith('/eval/fixture-run.ts')) {
  parseArgs(process.argv.slice(2));
  runDemo()
    .then(({ outcome }) => process.exit(exitCodeFor(outcome)))
    .catch((e) => {
      console.error(e instanceof Error ? e.stack : e);
      process.exit(1);
    });
}
