import { findColumn, findTable } from '../schema.js';
import type { Rule, Violation } from './types.js';
import { walk, type N } from './util.js';

function hasIsNotNull(where: N, column: string): boolean {
  let found = false;
  walk(where, (n) => {
    if (n.type === 'binary_expr' && n.operator === 'IS NOT' && n.right?.type === 'null' && n.left?.type === 'column_ref') {
      const c = typeof n.left.column === 'string' ? n.left.column : n.left.column?.expr?.value;
      if (String(c).toLowerCase() === column.toLowerCase()) found = true;
    }
  });
  return found;
}

/** `x NOT IN (SELECT col ...)` returns no rows when col contains a NULL. */
export const nullNotInNullable: Rule = {
  id: 'null.not-in-nullable',
  severity: 'error',
  check({ extraction, schema }) {
    if (!extraction.ast) return [];
    const out: Violation[] = [];
    walk(extraction.ast, (n) => {
      if (n.type !== 'binary_expr' || n.operator !== 'NOT IN') return;
      const sub = n.right?.value?.[0]?.ast;
      if (!sub || sub.type !== 'select' || !Array.isArray(sub.columns) || sub.columns.length !== 1) return;
      const expr = sub.columns[0].expr;
      if (expr?.type !== 'column_ref') return;
      const ref = extraction.bindings.get(expr);
      if (!ref || ref.source !== 'base' || !ref.table) return;
      const t = findTable(schema, ref.table);
      const col = t && findColumn(t, ref.column);
      if (!col || col.notnull || col.pk) return;
      if (sub.where && hasIsNotNull(sub.where, ref.column)) return;
      out.push({
        ruleId: 'null.not-in-nullable',
        severity: 'error',
        message: `NOT IN (SELECT ${ref.table}.${col.name}): the column is nullable, so one NULL makes the whole predicate match nothing. Use NOT EXISTS, or add "${col.name} IS NOT NULL" to the subquery.`,
        identifier: `${ref.table}.${col.name}`,
        kind: 'column',
      });
    });
    return out;
  },
};
