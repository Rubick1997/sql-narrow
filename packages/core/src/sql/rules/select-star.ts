import { maskQuoted } from '../lex.js';
import type { Rule, Violation } from './types.js';
import { selects } from './util.js';

export const selectStar: Rule = {
  id: 'select.star',
  severity: 'warn',
  check({ extraction, sql }) {
    const v = (): Violation => ({ ruleId: 'select.star', severity: 'warn', message: 'SELECT * returns every column; list only the columns the question asks for.' });
    if (!extraction.ast) return /\bSELECT\s+(?:DISTINCT\s+)?(?:\w+\.)?\*/i.test(maskQuoted(sql)) ? [v()] : [];
    const out: Violation[] = [];
    for (const s of selects(extraction.ast)) {
      if (s.columns.some((c: { expr?: { type?: string; column?: unknown } }) => c.expr?.type === 'column_ref' && c.expr.column === '*')) out.push(v());
    }
    return out;
  },
};
