import { checkReadOnly } from '../readonly.js';
import { stripComments } from '../lex.js';
import type { Rule, Violation } from './types.js';

export const execReadOnly: Rule = {
  id: 'exec.read-only',
  severity: 'error',
  check({ sql }) {
    const r = checkReadOnly(sql);
    return r.ok ? [] : [{ ruleId: 'exec.read-only', severity: 'error', message: `not a single read-only SELECT/WITH statement: ${r.reason}` }];
  },
};

export const execExplain: Rule = {
  id: 'exec.explain',
  severity: 'error',
  check({ sql, db }) {
    if (!db) return [];
    const ro = checkReadOnly(sql);
    if (!ro.ok) return [];
    try {
      db.prepare(`EXPLAIN ${stripComments(ro.sql)}`).all();
      return [];
    } catch (e) {
      const v: Violation = { ruleId: 'exec.explain', severity: 'error', message: `EXPLAIN failed: ${e instanceof Error ? e.message : String(e)}` };
      return [v];
    }
  },
};
