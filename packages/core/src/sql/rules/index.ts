import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import type Database from 'better-sqlite3';
import { extractIdentifiers } from '../identifiers.js';
import type { SchemaInfo } from '../schema.js';
import { execExplain, execReadOnly } from './exec.js';
import { joinQualifiedColumns } from './join-qualified-columns.js';
import { mathIntegerDivision } from './math-integer-division.js';
import { nullNotInNullable } from './null-not-in.js';
import { orderLimitWithoutOrderBy, orderNoTiebreaker } from './order.js';
import { schemaExists } from './schema-exists.js';
import { selectStar } from './select-star.js';
import type { Rule, RuleContext, Severity, Violation } from './types.js';

export type { Rule, RuleContext, Severity, Violation } from './types.js';

export const allRules: Rule[] = [
  execReadOnly,
  execExplain,
  schemaExists,
  joinQualifiedColumns,
  nullNotInNullable,
  mathIntegerDivision,
  orderLimitWithoutOrderBy,
  orderNoTiebreaker,
  selectStar,
];

export interface RuleEntry {
  id: string;
  description?: string;
  check: 'deterministic' | 'gate';
  severity: Severity;
  dialect: 'any' | 'sqlite' | 'postgres';
}

const here = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_RULES_YAML = resolve(here, '../../../../../playbook/rules.yaml');

/**
 * Load rule ids/severities from playbook/rules.yaml. Missing file => defaults from the code.
 * Accepts either a top-level list or `{ rules: [...] }`. Only `check: deterministic` entries
 * with a dialect usable on SQLite and a matching implementation are enabled.
 */
export function loadRuleEntries(path: string = DEFAULT_RULES_YAML): RuleEntry[] {
  if (!existsSync(path)) {
    return allRules.map((r) => ({ id: r.id, check: 'deterministic', severity: r.severity, dialect: 'any' }));
  }
  const doc = parseYaml(readFileSync(path, 'utf8')) as unknown;
  const list = (Array.isArray(doc) ? doc : (doc as { rules?: unknown })?.rules) as Array<Record<string, unknown>> | undefined;
  if (!Array.isArray(list)) throw new Error(`${path}: expected a list of rules`);
  return list.map((e) => ({
    id: String(e['id']),
    ...(e['description'] ? { description: String(e['description']) } : {}),
    check: e['check'] === 'gate' ? 'gate' : 'deterministic',
    severity: e['severity'] === 'warn' ? 'warn' : e['severity'] === 'error' ? 'error' : (allRules.find((r) => r.id === e['id'])?.severity ?? 'error'),
    dialect: e['dialect'] === 'postgres' ? 'postgres' : e['dialect'] === 'sqlite' ? 'sqlite' : 'any',
  }));
}

export interface ActiveRule {
  rule: Rule;
  severity: Severity;
}

export function activeRules(entries: RuleEntry[] = loadRuleEntries()): ActiveRule[] {
  const out: ActiveRule[] = [];
  for (const e of entries) {
    if (e.check !== 'deterministic' || e.dialect === 'postgres') continue;
    const rule = allRules.find((r) => r.id === e.id);
    if (rule) out.push({ rule, severity: e.severity });
  }
  return out;
}

export function makeContext(sql: string, schema: SchemaInfo, db?: Database.Database): RuleContext {
  return { sql, schema, db, extraction: extractIdentifiers(sql, { schema, db }) };
}

export function runRules(ctx: RuleContext, rules: ActiveRule[] = activeRules()): Violation[] {
  const out: Violation[] = [];
  for (const { rule, severity } of rules) {
    for (const v of rule.check(ctx)) out.push({ ...v, severity });
  }
  return out;
}

/** The key metric: number of distinct invented tables/columns. */
export function inventedCount(violations: Violation[]): number {
  return violations.filter((v) => v.ruleId === 'schema.exists').length;
}
