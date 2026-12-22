import Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { extractIdentifiers, normalizeForParser } from '../src/sql/identifiers.js';
import { loadSchema, type SchemaInfo } from '../src/sql/schema.js';
import { makeFixtureDb, type FixtureDb } from './fixtures/make-db.js';

let fx: FixtureDb;
let db: Database.Database;
let schema: SchemaInfo;
beforeAll(() => {
  fx = makeFixtureDb();
  db = new Database(fx.path, { readonly: true });
  schema = loadSchema(db);
});
afterAll(() => {
  db.close();
  fx.cleanup();
});

const names = (r: ReturnType<typeof extractIdentifiers>) => ({
  tables: r.tables.map((t) => t.name).sort(),
  bad: [
    ...r.tables.filter((t) => t.status === 'unknown_table').map((t) => `table:${t.name}`),
    ...r.columns.filter((c) => c.status === 'unknown_column' || c.status === 'unknown_qualifier').map((c) => `col:${c.qualifier ? c.qualifier + '.' : ''}${c.column}`),
  ],
});

describe('extractIdentifiers (parser)', () => {
  it('resolves table aliases and binds columns to base tables', () => {
    const r = extractIdentifiers('SELECT u.name, o.total FROM users u JOIN orders o ON o.user_id = u.id', { schema });
    expect(r.method).toBe('parser');
    expect(names(r).tables).toEqual(['orders', 'users']);
    expect(names(r).bad).toEqual([]);
    expect(r.columns.find((c) => c.column === 'name')).toMatchObject({ table: 'users', qualifier: 'u', source: 'base', status: 'ok' });
  });

  it('excludes CTE names from tables and validates CTE output columns', () => {
    const sql = `WITH big AS (SELECT user_id, SUM(total) AS spent FROM orders GROUP BY user_id)
                 SELECT u.name, big.spent FROM users u JOIN big ON big.user_id = u.id WHERE big.spent > 10 ORDER BY big.spent DESC`;
    const r = extractIdentifiers(sql, { schema });
    expect(r.method).toBe('parser');
    expect(names(r).tables).toEqual(['orders', 'users']);
    expect(r.cteNames).toEqual(['big']);
    expect(names(r).bad).toEqual([]);
    const bad = extractIdentifiers(sql.replace('big.spent >', 'big.nope >'), { schema });
    expect(names(bad).bad).toEqual(['col:big.nope']);
  });

  it('handles recursive CTEs with a declared column list', () => {
    const r = extractIdentifiers('WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c WHERE x < 5) SELECT x FROM c', { schema });
    expect(r.method).toBe('parser');
    expect(r.tables).toEqual([]);
    expect(names(r).bad).toEqual([]);
  });

  it('handles window functions with PARTITION BY and excludes select aliases', () => {
    const sql = 'SELECT name, ROW_NUMBER() OVER (PARTITION BY country ORDER BY age DESC) AS rn FROM users WHERE age > 1 ORDER BY rn';
    const r = extractIdentifiers(sql, { schema });
    expect(r.method).toBe('parser');
    expect(r.normalized).toBe(false);
    expect(names(r).bad).toEqual([]);
    expect(r.columns.find((c) => c.column === 'rn')).toMatchObject({ source: 'alias' });
  });

  it('parses window functions without PARTITION BY / with frames only after normalisation', () => {
    const sql = 'SELECT id, SUM(total) OVER (ORDER BY id ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS running FROM orders';
    const r = extractIdentifiers(sql, { schema });
    expect(r.method).toBe('parser');
    expect(r.normalized).toBe(true);
    expect(normalizeForParser(sql)).toContain('PARTITION BY 1 ORDER BY');
    expect(names(r).bad).toEqual([]);
  });

  it('handles subqueries, including correlated references to the outer alias', () => {
    const sql = `SELECT u.name FROM users u WHERE u.id IN (SELECT o.user_id FROM orders o WHERE o.total > 5)
                 AND EXISTS (SELECT 1 FROM orders o2 WHERE o2.user_id = u.id)`;
    const r = extractIdentifiers(sql, { schema });
    expect(names(r).tables).toEqual(['orders', 'users']);
    expect(names(r).bad).toEqual([]);
  });

  it('handles derived tables (FROM subquery) and their output columns', () => {
    const ok = extractIdentifiers('SELECT s.n FROM (SELECT COUNT(*) AS n FROM orders) AS s', { schema });
    expect(names(ok).bad).toEqual([]);
    const bad = extractIdentifiers('SELECT s.m FROM (SELECT COUNT(*) AS n FROM orders) AS s', { schema });
    expect(names(bad).bad).toEqual(['col:s.m']);
  });

  it('expands SELECT * in derived tables using the schema', () => {
    const ok = extractIdentifiers('SELECT t.total FROM (SELECT * FROM orders) t', { schema });
    expect(names(ok).bad).toEqual([]);
    const bad = extractIdentifiers('SELECT t.nope FROM (SELECT * FROM orders) t', { schema });
    expect(names(bad).bad).toEqual(['col:t.nope']);
  });

  it('counts invented tables, columns and qualifiers', () => {
    expect(names(extractIdentifiers('SELECT x FROM customers', { schema })).bad).toEqual(['table:customers']);
    expect(names(extractIdentifiers('SELECT u.email FROM users u', { schema })).bad).toEqual(['col:u.email']);
    expect(names(extractIdentifiers('SELECT email FROM users', { schema })).bad).toEqual(['col:email']);
    expect(names(extractIdentifiers('SELECT z.name FROM users u', { schema })).bad).toEqual(['col:z.name']);
  });

  it('does not flag implicit rowid or valid case differences', () => {
    expect(names(extractIdentifiers('SELECT ROWID, NAME FROM Users', { schema })).bad).toEqual([]);
  });

  it('treats an unresolvable double-quoted token as a string literal but a resolvable one as a column', () => {
    expect(names(extractIdentifiers('SELECT "hello" FROM users', { schema })).bad).toEqual([]);
    expect(extractIdentifiers('SELECT "name" FROM users', { schema }).columns.map((c) => c.column)).toContain('name');
  });

  it('marks unqualified columns in multi-table selects', () => {
    const r = extractIdentifiers('SELECT name, total FROM users u JOIN orders o ON o.user_id = u.id', { schema });
    expect(r.columns.filter((c) => c.qualifier === null).every((c) => c.multiSource)).toBe(true);
  });

  it('flags ambiguous unqualified columns', () => {
    const r = extractIdentifiers('SELECT id FROM users u JOIN orders o ON o.user_id = u.id', { schema });
    expect(r.columns.find((c) => c.column === 'id' && c.qualifier === null)?.status).toBe('ambiguous');
  });

  it('works without a schema (unchecked, tables still listed)', () => {
    const r = extractIdentifiers('SELECT a FROM t1 JOIN t2 ON 1=1');
    expect(r.tables.map((t) => t.status)).toEqual(['unchecked', 'unchecked']);
  });

  it('handles set operations, backticks and EXCEPT after normalisation', () => {
    const r = extractIdentifiers('SELECT name FROM users EXCEPT SELECT `name` FROM users WHERE age > 30', { schema });
    expect(r.method).toBe('parser');
    expect(r.normalized).toBe(true);
    expect(names(r).bad).toEqual([]);
  });
});

describe('extractIdentifiers (fallback)', () => {
  it('falls back to EXPLAIN + regex when the parser cannot cope (named WINDOW)', () => {
    const sql = 'SELECT id, SUM(total) OVER w AS s FROM orders WINDOW w AS (ORDER BY id)';
    const r = extractIdentifiers(sql, { schema, db });
    expect(r.method).toBe('fallback');
    expect(r.parseError).toBeTruthy();
    expect(r.tables.map((t) => t.name)).toEqual(['orders']);
    expect(r.columns).toEqual([]);
  });

  it('parses "no such column" out of the EXPLAIN error', () => {
    const r = extractIdentifiers('SELECT id, SUM(nope) OVER w AS s FROM orders WINDOW w AS (ORDER BY id)', { schema, db });
    expect(r.method).toBe('fallback');
    expect(r.columns).toMatchObject([{ column: 'nope', status: 'unknown_column' }]);
  });

  it('parses "no such table" and excludes CTE names via regex', () => {
    const r = extractIdentifiers('WITH c AS (SELECT 1 AS x) SELECT c.x, SUM(total) OVER w FROM c JOIN ghosts ON 1=1 WINDOW w AS (ORDER BY c.x)', { schema, db });
    expect(r.method).toBe('fallback');
    expect(r.tables.map((t) => `${t.name}:${t.status}`)).toEqual(['ghosts:unknown_table']);
  });

  it('falls back on non-SELECT input rather than throwing', () => {
    expect(extractIdentifiers('DELETE FROM users', { schema }).method).toBe('fallback');
    expect(extractIdentifiers('this is not sql', { schema }).method).toBe('fallback');
  });
});
