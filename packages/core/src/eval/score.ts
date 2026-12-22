import type { BenchQuestion } from '../data/types.js';
import { compareResults, hasTopLevelOrderBy } from '../sql/compare.js';
import { activeRules, loadRuleEntries, makeContext, runRules, type ActiveRule } from '../sql/rules/index.js';
import type { Sandbox } from '../sql/sandbox.js';
import type { SchemaInfo } from '../sql/schema.js';

export type ErrorCategory = 'no_answer' | 'exec_error' | 'wrong_result' | 'format' | 'max_steps' | 'gold_error';

export interface Score {
  correct: boolean;
  errorCategory: ErrorCategory | null;
  /** Distinct invented tables/columns (schema.exists violations). */
  invented: number;
  inventedIdentifiers: string[];
  /** Violation counts by rule id (all deterministic rules, errors and warnings). */
  violations: Record<string, number>;
  /** Execution error text, if any. */
  error?: string;
  /** Why the comparator said no. */
  reason?: string;
}

export interface ScoreInput {
  question: Pick<BenchQuestion, 'goldSql'>;
  predictedSql: string | null;
  failure?: 'max_steps' | 'format' | 'aborted' | 'no_answer' | undefined;
  db: { sandbox: Sandbox; schema: SchemaInfo };
  finalMaxRows: number;
  rules?: ActiveRule[];
}

/** Gold results are executed once per (sandbox, sql). */
const goldCache = new WeakMap<Sandbox, Map<string, Promise<Awaited<ReturnType<Sandbox['tryQuery']>>>>>();

function goldResult(sb: Sandbox, sql: string, maxRows: number) {
  let m = goldCache.get(sb);
  if (!m) goldCache.set(sb, (m = new Map()));
  const key = `${maxRows}\n${sql}`;
  let p = m.get(key);
  if (!p) m.set(key, (p = sb.tryQuery(sql, { maxRows })));
  return p;
}

export async function scoreAnswer(input: ScoreInput): Promise<Score> {
  const { db, predictedSql } = input;
  const empty = { invented: 0, inventedIdentifiers: [] as string[], violations: {} as Record<string, number> };
  if (predictedSql === null) {
    const cat: ErrorCategory = input.failure === 'max_steps' ? 'max_steps' : input.failure === 'format' ? 'format' : 'no_answer';
    return { correct: false, errorCategory: cat, ...empty };
  }
  const rules = input.rules ?? activeRules(loadRuleEntries());
  const vs = runRules(makeContext(predictedSql, db.schema, db.sandbox.db), rules);
  const violations: Record<string, number> = {};
  for (const v of vs) violations[v.ruleId] = (violations[v.ruleId] ?? 0) + 1;
  const inventedIdentifiers = [...new Set(vs.filter((v) => v.ruleId === 'schema.exists').map((v) => v.identifier ?? v.message))];
  const base = { invented: inventedIdentifiers.length, inventedIdentifiers, violations };

  const gold = await goldResult(db.sandbox, input.question.goldSql, input.finalMaxRows);
  if (!gold.ok) return { correct: false, errorCategory: 'gold_error', ...base, error: `gold SQL failed: ${gold.error}` };
  const pred = await db.sandbox.tryQuery(predictedSql, { maxRows: input.finalMaxRows });
  if (!pred.ok) return { correct: false, errorCategory: 'exec_error', ...base, error: pred.error };
  const cmp = compareResults(gold.rows, pred.rows, { orderSensitive: hasTopLevelOrderBy(input.question.goldSql) });
  return cmp.match
    ? { correct: true, errorCategory: null, ...base }
    : { correct: false, errorCategory: 'wrong_result', ...base, ...(cmp.reason ? { reason: cmp.reason } : {}) };
}
