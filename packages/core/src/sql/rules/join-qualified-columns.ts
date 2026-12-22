import type { Rule, Violation } from './types.js';

/** In multi-source SELECTs every column should carry a table/alias qualifier. */
export const joinQualifiedColumns: Rule = {
  id: 'join.qualified-columns',
  severity: 'warn',
  check({ extraction }) {
    if (extraction.method !== 'parser') return [];
    const out: Violation[] = [];
    const seen = new Set<string>();
    for (const c of extraction.columns) {
      if (!c.multiSource || c.qualifier !== null || c.source === 'alias') continue;
      const k = c.column.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({
        ruleId: 'join.qualified-columns',
        severity: 'warn',
        message: `column ${c.column} is not qualified in a multi-table query; write alias.${c.column}`,
        identifier: c.column,
        kind: 'column',
      });
    }
    return out;
  },
};
