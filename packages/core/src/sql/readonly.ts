import { keywords, maskQuoted, stripComments } from './lex.js';

export class ReadOnlyError extends Error {
  override name = 'ReadOnlyError';
}

export type ReadOnlyCheck = { ok: true; sql: string } | { ok: false; reason: string };

// Only words that could make a statement that begins with SELECT/WITH write or change connection state.
// (BEGIN/COMMIT/RELEASE etc. are omitted: they cannot follow SELECT/WITH and are common column names.)
const FORBIDDEN = new Set(['INSERT', 'UPDATE', 'DELETE', 'DROP', 'CREATE', 'ALTER', 'ATTACH', 'DETACH', 'PRAGMA', 'VACUUM']);

/**
 * Exactly one statement, starting with SELECT or WITH, no DML/DDL/PRAGMA/ATTACH anywhere
 * (so `WITH x AS (...) DELETE ...` is rejected). Comments are stripped and one trailing
 * semicolon is allowed. Returns the cleaned statement.
 */
export function checkReadOnly(sql: string): ReadOnlyCheck {
  let s = stripComments(sql).trim();
  while (s.endsWith(';')) s = s.slice(0, -1).trimEnd();
  if (s === '') return { ok: false, reason: 'empty statement' };
  if (maskQuoted(s).includes(';')) return { ok: false, reason: 'multiple statements are not allowed' };
  const kws = keywords(s);
  const first = kws[0];
  if (first !== 'SELECT' && first !== 'WITH') return { ok: false, reason: `statement must start with SELECT or WITH, got ${first ?? 'nothing'}` };
  const masked = maskQuoted(s);
  for (const kw of kws) {
    if (FORBIDDEN.has(kw)) return { ok: false, reason: `forbidden keyword ${kw}` };
  }
  // REPLACE is a legal scalar function, but REPLACE INTO is DML.
  if (/\bREPLACE\s+INTO\b/i.test(masked)) return { ok: false, reason: 'forbidden keyword REPLACE' };
  return { ok: true, sql: s };
}

export function assertReadOnly(sql: string): string {
  const r = checkReadOnly(sql);
  if (!r.ok) throw new ReadOnlyError(r.reason);
  return r.sql;
}
