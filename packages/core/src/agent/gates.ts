import type Database from 'better-sqlite3';
import { makeContext, runRules, type ActiveRule } from '../sql/rules/index.js';
import type { SchemaInfo } from '../sql/schema.js';
import type { ViolationInfo } from './events.js';

export interface GateResult {
  ok: boolean;
  violations: ViolationInfo[];
}

/**
 * Hook the loop calls before accepting a final_answer. `ok: false` sends the violations back
 * to the model as a tool error (up to limits.maxRepairs times).
 */
export interface Gate {
  checkFinal(sql: string): GateResult | Promise<GateResult>;
}

export const noGate: Gate = { checkFinal: () => ({ ok: true, violations: [] }) };

/** Render violations as the repair message shown to the model. */
export function formatViolations(violations: ViolationInfo[]): string {
  return (
    'Your final_answer was rejected. Fix these problems and submit a corrected final_answer:\n' +
    violations.map((v) => `- [${v.severity}] ${v.ruleId}: ${v.message}`).join('\n')
  );
}

/** Gate backed by the deterministic rules: blocks on `error` violations, reports warnings too. */
export function rulesGate(schema: SchemaInfo, db?: Database.Database, rules?: ActiveRule[]): Gate {
  return {
    checkFinal(sql) {
      const violations = runRules(makeContext(sql, schema, db), rules);
      return { ok: !violations.some((v) => v.severity === 'error'), violations };
    },
  };
}
