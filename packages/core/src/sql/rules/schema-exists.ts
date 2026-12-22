import type { Rule, Violation } from './types.js';

/** Counts invented identifiers: tables, columns and qualifiers that do not exist in the schema. */
export const schemaExists: Rule = {
  id: 'schema.exists',
  severity: 'error',
  check({ extraction }) {
    const out: Violation[] = [];
    const seen = new Set<string>();
    for (const t of extraction.tables) {
      if (t.status !== 'unknown_table') continue;
      const key = `t:${t.name.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ ruleId: 'schema.exists', severity: 'error', message: `no such table: ${t.name}`, identifier: t.name, kind: 'table' });
    }
    for (const c of extraction.columns) {
      if (c.status !== 'unknown_column' && c.status !== 'unknown_qualifier') continue;
      const id = c.qualifier ? `${c.qualifier}.${c.column}` : c.column;
      const key = `c:${id.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        ruleId: 'schema.exists',
        severity: 'error',
        message: c.status === 'unknown_qualifier' ? `no such table or alias: ${c.qualifier}` : `no such column: ${id}`,
        identifier: id,
        kind: 'column',
      });
    }
    return out;
  },
};
