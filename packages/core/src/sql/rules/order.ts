import { findColumn, findTable } from '../schema.js';
import { maskQuoted } from '../lex.js';
import type { Extraction } from '../identifiers.js';
import type { SchemaInfo } from '../schema.js';
import type { Rule, Violation } from './types.js';
import { selects, type N } from './util.js';

function isAggregateOnly(sel: N): boolean {
  return !sel.groupby && sel.columns.length > 0 && sel.columns.every((c: N) => c.expr?.type === 'aggr_func');
}

export const orderLimitWithoutOrderBy: Rule = {
  id: 'order.limit-without-order-by',
  severity: 'warn',
  check({ extraction, sql }) {
    const mk = (): Violation => ({
      ruleId: 'order.limit-without-order-by',
      severity: 'warn',
      message: 'LIMIT without ORDER BY returns arbitrary rows; add an ORDER BY.',
    });
    if (!extraction.ast) {
      const m = maskQuoted(sql);
      return /\bLIMIT\b/i.test(m) && !/\bORDER\s+BY\b/i.test(m) ? [mk()] : [];
    }
    const out: Violation[] = [];
    for (const s of selects(extraction.ast)) {
      if (s.limit && Array.isArray(s.limit.value) && s.limit.value.length > 0 && !s.orderby && !isAggregateOnly(s)) out.push(mk());
    }
    return out;
  },
};

function keyIsUnique(key: N, ex: Extraction, schema: SchemaInfo): boolean {
  const e = key?.expr;
  if (e?.type !== 'column_ref') return false;
  const ref = ex.bindings.get(e);
  if (!ref || ref.source !== 'base' || !ref.table) return false;
  const t = findTable(schema, ref.table);
  const c = t && findColumn(t, ref.column);
  return !!c && c.unique;
}

export const orderNoTiebreaker: Rule = {
  id: 'order.no-tiebreaker',
  severity: 'warn',
  check({ extraction, schema }) {
    if (!extraction.ast) return [];
    const out: Violation[] = [];
    for (const s of selects(extraction.ast)) {
      if (!s.limit || !Array.isArray(s.orderby) || s.orderby.length !== 1) continue;
      if (keyIsUnique(s.orderby[0], extraction, schema)) continue;
      out.push({
        ruleId: 'order.no-tiebreaker',
        severity: 'warn',
        message: 'ORDER BY ... LIMIT on a single non-unique key: ties make the result non-deterministic. Add a unique tiebreaker column (or return all tied rows).',
      });
    }
    return out;
  },
};
