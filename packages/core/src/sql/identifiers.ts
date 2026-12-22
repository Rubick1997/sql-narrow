/**
 * Identifier extraction for SQLite queries.
 *
 * Primary path: node-sql-parser (`database: 'sqlite'`), walked by hand (its own
 * `columnList` is lossy: it loses alias resolution and mixes CTE names with tables).
 * The walk resolves table aliases, excludes CTE names from the table list, excludes select-list
 * aliases from the column list, and binds unqualified columns to a source using the schema.
 *
 * node-sql-parser gaps found while testing (see test/identifiers.test.ts):
 *  - `OVER (ORDER BY x)` without PARTITION BY, window frames (ROWS BETWEEN ...), named WINDOW,
 *    FILTER (WHERE ...), EXCEPT/INTERSECT, NATURAL JOIN and [bracket] identifiers do not parse.
 *  - We retry once on a normalised copy of the SQL (rewrites those constructs into forms the
 *    parser accepts, which is fine because only identifiers matter here). `normalized: true`.
 *  - If that fails too, we fall back to EXPLAIN (first "no such column/table" error) + regex.
 */
import sqlParser from 'node-sql-parser';
import type Database from 'better-sqlite3';
import { findColumn, findTable, type SchemaInfo, type TableInfo } from './schema.js';
import { maskQuoted, stripComments } from './lex.js';

// The parser's AST is untyped JSON; we treat nodes as loose records.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

export type ColumnStatus = 'ok' | 'unknown_column' | 'unknown_qualifier' | 'ambiguous' | 'unchecked';

export interface ColumnRef {
  column: string;
  /** Qualifier as written (alias or table name), or null. */
  qualifier: string | null;
  /** Real base-table name when the column binds to a base table. */
  table: string | null;
  source: 'base' | 'derived' | 'alias' | 'unresolved';
  status: ColumnStatus;
  /** True when the enclosing SELECT has more than one source (join / multiple FROM items). */
  multiSource: boolean;
}

export interface TableRef {
  name: string;
  status: 'ok' | 'unknown_table' | 'unchecked';
}

export interface Extraction {
  method: 'parser' | 'fallback';
  /** The parse needed the normalised SQL (see header). */
  normalized: boolean;
  tables: TableRef[];
  columns: ColumnRef[];
  cteNames: string[];
  ast: N | null;
  /** column_ref AST node -> its binding. Lets rules type expressions. */
  bindings: WeakMap<object, ColumnRef>;
  parseError?: string;
  /** Fallback only: raw EXPLAIN error, if any. */
  explainError?: string;
}

export interface ExtractOptions {
  schema?: SchemaInfo | undefined;
  /** Read-only handle used for the EXPLAIN fallback. */
  db?: Database.Database | undefined;
}

const { Parser } = sqlParser;
const parser = new Parser();
const IMPLICIT = new Set(['rowid', 'oid', '_rowid_']);

export function normalizeForParser(sql: string): string {
  return stripComments(sql)
    .replace(/\bOVER\s*\(\s*ORDER\s+BY/gi, 'OVER (PARTITION BY 1 ORDER BY')
    .replace(
      /\b(?:ROWS|RANGE|GROUPS)\s+(?:BETWEEN\s+(?:UNBOUNDED\s+PRECEDING|CURRENT\s+ROW|\d+\s+(?:PRECEDING|FOLLOWING))\s+AND\s+(?:UNBOUNDED\s+FOLLOWING|CURRENT\s+ROW|\d+\s+(?:PRECEDING|FOLLOWING))|UNBOUNDED\s+PRECEDING|CURRENT\s+ROW|\d+\s+PRECEDING)/gi,
      '',
    )
    .replace(/\bFILTER\s*\(\s*WHERE\s+(?:[^()]|\([^()]*\))*\)/gi, '')
    .replace(/\b(?:EXCEPT|INTERSECT)\b/gi, 'UNION')
    .replace(/\bNATURAL\s+(?:LEFT\s+|INNER\s+)?JOIN\b/gi, 'CROSS JOIN')
    .replace(/\[([^\]]+)\]/g, '`$1`');
}

function tryParse(sql: string): N | null {
  const r = parser.astify(sql, { database: 'sqlite' }) as N;
  return Array.isArray(r) ? (r.length === 1 ? r[0] : null) : r;
}

export function extractIdentifiers(sql: string, opts: ExtractOptions = {}): Extraction {
  let ast: N | null = null;
  let normalized = false;
  let parseError: string | undefined;
  try {
    ast = tryParse(stripComments(sql));
  } catch (e) {
    parseError = e instanceof Error ? e.message.slice(0, 200) : String(e);
    try {
      ast = tryParse(normalizeForParser(sql));
      normalized = true;
    } catch (e2) {
      ast = null;
      parseError = e2 instanceof Error ? e2.message.slice(0, 200) : String(e2);
    }
  }
  if (!ast || ast.type !== 'select') return fallbackExtract(sql, opts, parseError ?? 'not a select');
  const w = new Walker(opts.schema);
  w.analyzeSelect(ast, { ctes: new Map(), outer: [] });
  return {
    method: 'parser',
    normalized,
    tables: w.tables,
    columns: w.columns,
    cteNames: [...w.cteNames],
    ast,
    bindings: w.bindings,
    ...(parseError && !normalized ? { parseError } : {}),
  };
}

// ---------------------------------------------------------------------------------------------

interface Source {
  alias: string; // lower-case
  kind: 'base' | 'derived';
  table?: string;
  info?: TableInfo | undefined;
  /** derived: output column names (lower-case) or null if unknowable (SELECT * from unknown). */
  outputs?: string[] | null;
}
interface Scope {
  sources: Source[];
  aliases: Set<string>;
}
interface Env {
  ctes: Map<string, { outputs: string[] | null }>;
  outer: Scope[];
}

const colName = (c: N): string | null => {
  if (typeof c === 'string') return c;
  if (c && typeof c === 'object') {
    if (typeof c.value === 'string') return c.value;
    if (c.expr && typeof c.expr.value === 'string') return c.expr.value;
    if (typeof c.column === 'string') return c.column;
  }
  return null;
};

class Walker {
  tables: TableRef[] = [];
  columns: ColumnRef[] = [];
  cteNames = new Set<string>();
  bindings = new WeakMap<object, ColumnRef>();
  private seenTables = new Set<string>();

  constructor(private readonly schema: SchemaInfo | undefined) {}

  /** Returns this SELECT's output column names (lower-case), or null when unknown. */
  analyzeSelect(node: N, env: Env): string[] | null {
    const ctes = new Map(env.ctes);
    if (Array.isArray(node.with)) {
      for (const cte of node.with) {
        const name = String(colName(cte.name) ?? '').toLowerCase();
        this.cteNames.add(name);
        const declared = Array.isArray(cte.columns) ? cte.columns.map((c: N) => (colName(c) ?? '').toLowerCase()) : null;
        if (node.with.some((c: N) => c.recursive) || cte.recursive) ctes.set(name, { outputs: declared });
        const stmt = cte.stmt?.ast ?? cte.stmt;
        const outputs = stmt ? this.analyzeSelect(stmt, { ctes, outer: [] }) : null;
        ctes.set(name, { outputs: declared ?? outputs });
      }
    }

    const scope: Scope = { sources: [], aliases: new Set() };
    const onClauses: N[] = [];
    for (const item of Array.isArray(node.from) ? node.from : []) {
      if (item.expr?.ast || item.expr?.type === 'select') {
        const outputs = this.analyzeSelect(item.expr.ast ?? item.expr, { ctes, outer: [] });
        scope.sources.push({ alias: String(item.as ?? '').toLowerCase(), kind: 'derived', outputs });
      } else if (typeof item.table === 'string') {
        const lower = item.table.toLowerCase();
        const alias = String(item.as ?? item.table).toLowerCase();
        const cte = !item.db ? ctes.get(lower) : undefined;
        if (cte) {
          scope.sources.push({ alias, kind: 'derived', outputs: cte.outputs });
        } else {
          const info = this.schema ? findTable(this.schema, item.table) : undefined;
          if (!this.seenTables.has(lower)) {
            this.seenTables.add(lower);
            this.tables.push({ name: item.table, status: !this.schema ? 'unchecked' : info ? 'ok' : 'unknown_table' });
          }
          scope.sources.push({ alias, kind: 'base', table: info?.name ?? item.table, info });
        }
      }
      if (item.on) onClauses.push(item.on);
    }

    for (const c of Array.isArray(node.columns) ? node.columns : []) {
      if (typeof c?.as === 'string') scope.aliases.add(c.as.toLowerCase());
    }

    const full: Env = { ctes, outer: env.outer };
    const chain = [scope, ...env.outer];
    for (const on of onClauses) this.visit(on, chain, full);
    for (const [k, v] of Object.entries(node)) {
      if (k === 'with' || k === 'from' || k === '_next' || k === 'type' || k === 'options') continue;
      if (k === 'columns' && Array.isArray(v)) {
        for (const c of v) this.visit(c?.expr, chain, full);
      } else {
        this.visit(v, chain, full);
      }
    }

    const outputs = this.outputsOf(node, scope);
    if (node._next) this.analyzeSelect(node._next, { ctes, outer: env.outer });
    return outputs;
  }

  private outputsOf(node: N, scope: Scope): string[] | null {
    if (!Array.isArray(node.columns)) return null;
    const out: string[] = [];
    for (const c of node.columns) {
      const e = c?.expr;
      if (typeof c?.as === 'string') out.push(c.as.toLowerCase());
      else if (e?.type === 'column_ref' && e.column === '*') {
        const targets = e.table ? scope.sources.filter((s) => s.alias === String(e.table).toLowerCase()) : scope.sources;
        for (const s of targets) {
          const cols = s.kind === 'base' ? s.info?.columns.map((x) => x.name.toLowerCase()) : s.outputs;
          if (!cols) return null;
          out.push(...cols);
        }
      } else if (e?.type === 'column_ref') out.push(String(colName(e.column) ?? '').toLowerCase());
      else out.push('');
    }
    return out;
  }

  private visit(n: N, chain: Scope[], env: Env): void {
    if (n === null || typeof n !== 'object') return;
    if (Array.isArray(n)) {
      for (const x of n) this.visit(x, chain, env);
      return;
    }
    if (n.type === 'column_ref') {
      this.addRef(n, chain);
      return;
    }
    if (n.type === 'double_quote_string') {
      // SQLite: "x" is an identifier if it resolves to a column, otherwise a string literal.
      const ref = this.bind(String(n.value), null, chain, true);
      if (ref) {
        this.columns.push(ref);
        this.bindings.set(n, ref);
      }
      return;
    }
    if (n.ast && typeof n.ast === 'object' && n.ast.type === 'select') {
      this.analyzeSelect(n.ast, { ctes: env.ctes, outer: chain });
      return;
    }
    if (n.type === 'select') {
      this.analyzeSelect(n, { ctes: env.ctes, outer: chain });
      return;
    }
    for (const v of Object.values(n)) this.visit(v, chain, env);
  }

  private addRef(n: N, chain: Scope[]): void {
    const column = colName(n.column);
    if (column === null || column === '*') {
      // `t.*` with unknown t is still an unknown qualifier.
      if (column === '*' && n.table) {
        const q = String(n.table).toLowerCase();
        if (!chain.some((s) => s.sources.some((x) => x.alias === q))) {
          const ref: ColumnRef = { column: '*', qualifier: String(n.table), table: null, source: 'unresolved', status: 'unknown_qualifier', multiSource: false };
          this.columns.push(ref);
        }
      }
      return;
    }
    const ref = this.bind(column, n.table ? String(n.table) : null, chain, false)!;
    this.columns.push(ref);
    this.bindings.set(n, ref);
  }

  private bind(column: string, qualifier: string | null, chain: Scope[], quiet: boolean): ColumnRef | null {
    const lc = column.toLowerCase();
    const cur = chain[0]!;
    const mk = (p: Partial<ColumnRef>): ColumnRef => ({
      column,
      qualifier,
      table: null,
      source: 'unresolved',
      status: 'unchecked',
      multiSource: cur.sources.length > 1,
      ...p,
    });
    const has = (s: Source): boolean | 'maybe' => {
      if (s.kind === 'base') {
        if (!s.info) return 'maybe';
        return !!findColumn(s.info, column) || IMPLICIT.has(lc);
      }
      if (s.outputs === null || s.outputs === undefined) return 'maybe';
      return s.outputs.includes(lc);
    };

    if (qualifier) {
      const ql = qualifier.toLowerCase();
      for (const scope of chain) {
        const s = scope.sources.find((x) => x.alias === ql);
        if (!s) continue;
        const h = has(s);
        if (s.kind === 'base') {
          if (!this.schema || !s.info) return quiet ? null : mk({ table: s.table ?? null, source: 'base', status: 'unchecked' });
          return h === true
            ? mk({ table: s.table ?? null, source: 'base', status: 'ok' })
            : quiet ? null : mk({ table: s.table ?? null, source: 'base', status: 'unknown_column' });
        }
        return h === false
          ? quiet ? null : mk({ source: 'derived', status: 'unknown_column' })
          : mk({ source: 'derived', status: h === 'maybe' ? 'unchecked' : 'ok' });
      }
      return quiet ? null : mk({ status: 'unknown_qualifier' });
    }

    for (const scope of chain) {
      const hits = scope.sources.map((s) => ({ s, h: has(s) })).filter((x) => x.h !== false);
      const sure = hits.filter((x) => x.h === true);
      if (sure.length >= 1 || hits.length >= 1) {
        const pick = (sure[0] ?? hits[0])!.s;
        const ambiguous = sure.length > 1;
        const unchecked = sure.length === 0;
        return mk({
          table: pick.kind === 'base' ? (pick.table ?? null) : null,
          source: pick.kind,
          status: ambiguous ? 'ambiguous' : unchecked ? 'unchecked' : 'ok',
        });
      }
      if (scope.aliases.has(lc)) return quiet ? null : mk({ source: 'alias', status: 'ok' });
    }
    if (quiet) return null;
    // No source anywhere has it. Without a schema, a lone base source is still the best guess.
    return mk({ status: this.schema ? 'unknown_column' : 'unchecked', table: cur.sources.length === 1 && cur.sources[0]!.kind === 'base' ? (cur.sources[0]!.table ?? null) : null });
  }
}

// ---------------------------------------------------------------------------------------------

function stripIdent(s: string): string {
  const t = s.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith('`') && t.endsWith('`'))) return t.slice(1, -1);
  if (t.startsWith('[') && t.endsWith(']')) return t.slice(1, -1);
  return t;
}

function fallbackExtract(sql: string, opts: ExtractOptions, parseError: string): Extraction {
  const text = stripComments(sql);
  const ident = '(?:"[^"]+"|`[^`]+`|\\[[^\\]]+\\]|[A-Za-z_][A-Za-z0-9_]*)';
  const ctes = new Set<string>();
  for (const m of text.matchAll(new RegExp(`(?:\\bWITH\\s+(?:RECURSIVE\\s+)?|,\\s*)(${ident})\\s*(?:\\([^)]*\\))?\\s+AS\\s*\\(`, 'gi'))) {
    ctes.add(stripIdent(m[1]!).toLowerCase());
  }
  const tables: TableRef[] = [];
  const seen = new Set<string>();
  const masked = maskQuoted(text); // only to keep positions sane; names come from `text`
  void masked;
  for (const m of text.matchAll(new RegExp(`\\b(?:FROM|JOIN)\\s+(${ident})(?:\\s*\\.\\s*(${ident}))?`, 'gi'))) {
    const name = stripIdent(m[2] ?? m[1]!);
    const lower = name.toLowerCase();
    if (ctes.has(lower) || seen.has(lower) || name === '') continue;
    seen.add(lower);
    const info = opts.schema ? findTable(opts.schema, name) : undefined;
    tables.push({ name, status: !opts.schema ? 'unchecked' : info ? 'ok' : 'unknown_table' });
  }
  const columns: ColumnRef[] = [];
  let explainError: string | undefined;
  if (opts.db) {
    try {
      opts.db.prepare(`EXPLAIN ${stripComments(sql).trim().replace(/;+\s*$/, '')}`).all();
    } catch (e) {
      explainError = e instanceof Error ? e.message : String(e);
      const col = /no such column: (.+)$/i.exec(explainError);
      if (col?.[1]) {
        const parts = col[1].split('.');
        const column = stripIdent(parts[parts.length - 1]!);
        columns.push({ column, qualifier: parts.length > 1 ? stripIdent(parts[0]!) : null, table: null, source: 'unresolved', status: 'unknown_column', multiSource: false });
      }
      const tbl = /no such table: (.+)$/i.exec(explainError);
      if (tbl?.[1]) {
        const name = stripIdent(tbl[1].split('.').pop()!);
        const existing = tables.find((t) => t.name.toLowerCase() === name.toLowerCase());
        if (existing) existing.status = 'unknown_table';
        else tables.push({ name, status: 'unknown_table' });
      }
    }
  }
  return {
    method: 'fallback',
    normalized: false,
    tables,
    columns,
    cteNames: [...ctes],
    ast: null,
    bindings: new WeakMap(),
    parseError,
    ...(explainError ? { explainError } : {}),
  };
}
