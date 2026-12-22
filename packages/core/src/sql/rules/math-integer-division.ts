import { findColumn, findTable } from '../schema.js';
import type { Extraction } from '../identifiers.js';
import type { SchemaInfo } from '../schema.js';
import type { Rule, Violation } from './types.js';
import { walk, type N } from './util.js';

const INT_TYPE = /INT/i; // SQLite affinity rule: any declared type containing "INT" is INTEGER affinity.
const REAL_TYPE = /REAL|FLOA|DOUB|NUMERIC|DECIMAL/i;

function castTarget(n: N): string {
  const t = Array.isArray(n.target) ? n.target[0] : n.target;
  return String(t?.dataType ?? t ?? '');
}

/** True when the expression is statically known to be an integer. Conservative: unknown => false. */
function isInt(n: N, ex: Extraction, schema: SchemaInfo): boolean {
  if (!n || typeof n !== 'object') return false;
  switch (n.type) {
    case 'number':
      return !/[.eE]/.test(String(n.value));
    case 'column_ref': {
      const ref = ex.bindings.get(n);
      if (!ref || ref.source !== 'base' || !ref.table) return false;
      const t = findTable(schema, ref.table);
      const c = t && findColumn(t, ref.column);
      return !!c && INT_TYPE.test(c.type);
    }
    case 'cast': {
      const target = castTarget(n);
      return INT_TYPE.test(target) && !REAL_TYPE.test(target);
    }
    case 'unary_expr':
      return isInt(n.expr, ex, schema);
    case 'binary_expr':
      return ['+', '-', '*', '/', '%'].includes(n.operator) && isInt(n.left, ex, schema) && isInt(n.right, ex, schema);
    case 'aggr_func': {
      const name = String(n.name).toUpperCase();
      if (name === 'COUNT') return true;
      if (name === 'SUM' || name === 'MIN' || name === 'MAX') return isInt(n.args?.expr, ex, schema);
      return false;
    }
    default:
      return false;
  }
}

/** SQLite truncates int/int. Flag `/` whose operands are both statically integer. */
export const mathIntegerDivision: Rule = {
  id: 'math.integer-division',
  severity: 'error',
  check({ extraction, schema }) {
    if (!extraction.ast) return [];
    const out: Violation[] = [];
    walk(extraction.ast, (n) => {
      if (n.type === 'binary_expr' && n.operator === '/' && isInt(n.left, extraction, schema) && isInt(n.right, extraction, schema)) {
        out.push({
          ruleId: 'math.integer-division',
          severity: 'error',
          message: 'integer / integer truncates in SQLite. Use CAST(x AS REAL) / y or 1.0 * x / y.',
        });
      }
    });
    return out;
  },
};
