/**
 * Minimal SQLite lexical helpers. They only need to be right about comments and quoting:
 * '...' strings, "..." / `...` / [...] identifiers, -- line comments, block comments.
 */

/** Remove comments (replaced by a space), keeping quoted text intact. */
export function stripComments(sql: string): string {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    const c = sql[i]!;
    const n = sql[i + 1];
    if (c === '-' && n === '-') {
      while (i < sql.length && sql[i] !== '\n') i++;
      out += ' ';
    } else if (c === '/' && n === '*') {
      const end = sql.indexOf('*/', i + 2);
      i = end === -1 ? sql.length : end + 2;
      out += ' ';
    } else if (c === "'" || c === '"' || c === '`') {
      const j = skipQuoted(sql, i, c);
      out += sql.slice(i, j);
      i = j;
    } else if (c === '[') {
      const end = sql.indexOf(']', i + 1);
      const j = end === -1 ? sql.length : end + 1;
      out += sql.slice(i, j);
      i = j;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

function skipQuoted(sql: string, start: number, q: string): number {
  let i = start + 1;
  while (i < sql.length) {
    if (sql[i] === q) {
      if (sql[i + 1] === q) {
        i += 2;
        continue;
      }
      return i + 1;
    }
    i++;
  }
  return sql.length;
}

/** Comments removed and the *inside* of every quoted token blanked (quotes kept). Same length minus comments. */
export function maskQuoted(sql: string): string {
  const s = stripComments(sql);
  let out = '';
  let i = 0;
  while (i < s.length) {
    const c = s[i]!;
    if (c === "'" || c === '"' || c === '`') {
      const j = skipQuoted(s, i, c);
      out += c + ' '.repeat(Math.max(0, j - i - 2)) + (j - i >= 2 ? c : '');
      i = j;
    } else if (c === '[') {
      const end = s.indexOf(']', i + 1);
      const j = end === -1 ? s.length : end + 1;
      out += '[' + ' '.repeat(Math.max(0, j - i - 2)) + ']';
      i = j;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** Upper-case bare words outside quotes/comments. */
export function keywords(sql: string): string[] {
  return (maskQuoted(sql).match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []).map((w) => w.toUpperCase());
}
