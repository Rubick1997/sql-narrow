/**
 * Result-set comparator (execution accuracy), per brief section 7.
 *
 * Two results match when:
 *  1. They have the same number of columns. Column NAMES are ignored (aliases are free).
 *  2. They have the same number of rows.
 *  3. Rows match as a MULTISET (duplicates count; row order is ignored) unless
 *     `orderSensitive` is true, in which case rows must match position by position.
 *     Callers set `orderSensitive` only when the gold SQL has a top-level ORDER BY and the
 *     question implies an order (see `hasTopLevelOrderBy`). Cell order inside a row always matters.
 *  4. Cells match when: both NULL (NULL == NULL here, unlike SQL); both numbers within
 *     `tolerance` (default 1e-6, absolute for |x| <= 1, relative above) -- an integer and a float
 *     with the same value are equal (JS numbers do not distinguish 1 from 1.0, and bigint is
 *     converted); or both strings that are exactly equal. A number never equals a string
 *     ("1" != 1), and strings are compared case- and whitespace-sensitively.
 *
 * Multiset matching is bucketed by a "shape" key (the non-numeric cells plus numeric positions),
 * then matched on a rounded key (fast path) and finally greedily with the tolerance (slow path
 * on the leftovers only).
 */
import { createHash } from 'node:crypto';
import { maskQuoted } from './lex.js';

export type Cell = string | number | bigint | null | Uint8Array | boolean;
export type Row = readonly unknown[];

export interface CompareOptions {
  orderSensitive?: boolean;
  tolerance?: number;
}

export interface CompareResult {
  match: boolean;
  reason?: string;
}

const DEFAULT_TOL = 1e-6;
const SLOW_PATH_LIMIT = 3000;

function norm(v: unknown): string | number | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'number') return Object.is(v, -0) ? 0 : v;
  if (v instanceof Uint8Array) return `<blob:${Buffer.from(v).toString('hex')}>`;
  return String(v);
}

function cellEq(a: string | number | null, b: string | number | null, tol: number): boolean {
  if (a === null || b === null) return a === b;
  if (typeof a === 'number' && typeof b === 'number') {
    if (a === b) return true;
    if (Number.isNaN(a) || Number.isNaN(b)) return false;
    return Math.abs(a - b) <= tol * Math.max(1, Math.abs(a), Math.abs(b));
  }
  return a === b;
}

const rowEq = (a: Row, b: Row, tol: number): boolean => a.every((v, i) => cellEq(norm(v), norm(b[i]), tol));

function shapeKey(r: Row): string {
  return JSON.stringify(r.map((v) => {
    const n = norm(v);
    return typeof n === 'number' ? '#' : n;
  }));
}
function roundedKey(r: Row): string {
  return JSON.stringify(r.map((v) => {
    const n = norm(v);
    return typeof n === 'number' ? Number(n.toPrecision(10)) : n;
  }));
}

export function compareResults(gold: readonly Row[], pred: readonly Row[], opts: CompareOptions = {}): CompareResult {
  const tol = opts.tolerance ?? DEFAULT_TOL;
  const gw = gold[0]?.length;
  const pw = pred[0]?.length;
  if (gw !== undefined && pw !== undefined && gw !== pw) return { match: false, reason: `column count differs: gold ${gw}, predicted ${pw}` };
  if (gold.length !== pred.length) return { match: false, reason: `row count differs: gold ${gold.length}, predicted ${pred.length}` };
  if (gold.length === 0) return { match: true };

  if (opts.orderSensitive) {
    for (let i = 0; i < gold.length; i++) {
      if (!rowEq(gold[i]!, pred[i]!, tol)) return { match: false, reason: `row ${i} differs (order-sensitive)` };
    }
    return { match: true };
  }

  // Bucket by shape, then fast-path exact (rounded) matches.
  const buckets = new Map<string, { g: Row[]; p: Row[] }>();
  const bucket = (k: string) => {
    let b = buckets.get(k);
    if (!b) buckets.set(k, (b = { g: [], p: [] }));
    return b;
  };
  for (const r of gold) bucket(shapeKey(r)).g.push(r);
  for (const r of pred) bucket(shapeKey(r)).p.push(r);

  for (const [, b] of buckets) {
    if (b.g.length !== b.p.length) return { match: false, reason: 'rows differ (multiset mismatch)' };
    const counts = new Map<string, number>();
    for (const r of b.g) counts.set(roundedKey(r), (counts.get(roundedKey(r)) ?? 0) + 1);
    const leftoverP: Row[] = [];
    for (const r of b.p) {
      const k = roundedKey(r);
      const c = counts.get(k) ?? 0;
      if (c > 0) counts.set(k, c - 1);
      else leftoverP.push(r);
    }
    if (leftoverP.length === 0) continue;
    const leftoverG = b.g.filter((r) => {
      const k = roundedKey(r);
      const c = counts.get(k) ?? 0;
      if (c > 0) {
        counts.set(k, c - 1);
        return true;
      }
      return false;
    });
    if (leftoverG.length !== leftoverP.length) return { match: false, reason: 'rows differ (multiset mismatch)' };
    if (leftoverG.length > SLOW_PATH_LIMIT) return { match: false, reason: 'rows differ (too many near-misses to match)' };
    const used = new Array<boolean>(leftoverP.length).fill(false);
    for (const g of leftoverG) {
      const j = leftoverP.findIndex((p, i) => !used[i] && rowEq(g, p, tol));
      if (j === -1) return { match: false, reason: 'rows differ (multiset mismatch)' };
      used[j] = true;
    }
  }
  return { match: true };
}

/** True when the SQL has an ORDER BY outside any parentheses (i.e. on the outermost query). */
export function hasTopLevelOrderBy(sql: string): boolean {
  const s = maskQuoted(sql);
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (depth === 0 && /^ORDER\s+BY\b/i.test(s.slice(i, i + 12)) && (i === 0 || /\W/.test(s[i - 1]!))) return true;
  }
  return false;
}

/**
 * Stable hash of a result set. Numbers are rounded to 10 significant digits, NULL is encoded
 * distinctly, rows are sorted unless `orderSensitive`. Column names are not part of the hash.
 */
export function resultHash(rows: readonly Row[], opts: { orderSensitive?: boolean } = {}): string {
  const enc = rows.map((r) =>
    JSON.stringify(r.map((v) => {
      const n = norm(v);
      if (n === null) return { n: 1 };
      return typeof n === 'number' ? Number(n.toPrecision(10)) : n;
    })),
  );
  if (!opts.orderSensitive) enc.sort();
  return createHash('sha256').update(`${opts.orderSensitive ? 'o' : 'u'}\n${enc.join('\n')}`).digest('hex');
}
