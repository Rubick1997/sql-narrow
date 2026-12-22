import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertReadOnly, checkReadOnly, ReadOnlyError, Sandbox, SqlExecError, SqlTimeoutError } from '../src/sql/sandbox.js';
import { makeFixtureDb, type FixtureDb } from './fixtures/make-db.js';

describe('assertReadOnly', () => {
  it('accepts SELECT and WITH, with comments and a trailing semicolon', () => {
    expect(assertReadOnly('SELECT 1;')).toBe('SELECT 1');
    expect(assertReadOnly('-- hi\nSELECT 1 /* x */ ;  ')).toBe('SELECT 1');
    expect(assertReadOnly('WITH a AS (SELECT 1) SELECT * FROM a')).toContain('WITH');
    expect(assertReadOnly("SELECT REPLACE(name, 'a', 'b'), 'x;y' FROM users")).toContain('REPLACE');
  });
  it('rejects multi-statement input', () => {
    expect(checkReadOnly('SELECT 1; SELECT 2').ok).toBe(false);
    expect(checkReadOnly('SELECT 1; DROP TABLE users').ok).toBe(false);
    expect(checkReadOnly('SELECT 1 -- ; \n; DELETE FROM users').ok).toBe(false);
  });
  it('rejects non-SELECT statements', () => {
    for (const s of ['DELETE FROM users', 'UPDATE users SET age=1', 'INSERT INTO users VALUES (9,"x",NULL,1)', 'DROP TABLE users', 'PRAGMA table_info(users)', "ATTACH DATABASE 'x' AS y", 'CREATE TABLE t(a)', 'VACUUM', '']) {
      expect(checkReadOnly(s).ok, s).toBe(false);
    }
  });
  it('rejects WITH ... DML', () => {
    expect(checkReadOnly('WITH a AS (SELECT 1) DELETE FROM users').ok).toBe(false);
    expect(checkReadOnly('WITH a AS (SELECT 1) INSERT INTO users SELECT * FROM a').ok).toBe(false);
    expect(checkReadOnly('WITH a AS (SELECT 1) UPDATE users SET age = 1').ok).toBe(false);
    expect(checkReadOnly('WITH a AS (SELECT 1) REPLACE INTO users SELECT 1').ok).toBe(false);
  });
  it('is not fooled by keywords inside strings or comments', () => {
    expect(checkReadOnly("SELECT 'DELETE; DROP' AS x").ok).toBe(true);
    expect(checkReadOnly('SELECT 1 /* DELETE */').ok).toBe(true);
  });
  it('throws ReadOnlyError', () => {
    expect(() => assertReadOnly('DELETE FROM users')).toThrow(ReadOnlyError);
  });
});

describe('Sandbox', () => {
  let fx: FixtureDb;
  let sb: Sandbox;
  beforeAll(() => {
    fx = makeFixtureDb();
    sb = new Sandbox(fx.path, { timeoutMs: 10_000, maxRows: 1000 });
  });
  afterAll(async () => {
    await sb.close();
    fx.cleanup();
  });

  it('returns columns, rows and timing', async () => {
    const r = await sb.query('SELECT id, name FROM users ORDER BY id');
    expect(r.columns).toEqual(['id', 'name']);
    expect(r.rows).toHaveLength(4);
    expect(r.rows[0]).toEqual([1, 'Ann']);
    expect(r.truncated).toBe(false);
  });
  it('caps rows and reports truncation', async () => {
    const r = await sb.query('SELECT * FROM users', { maxRows: 2 });
    expect(r.rowCount).toBe(2);
    expect(r.truncated).toBe(true);
  });
  it('rejects writes before execution and surfaces SQL errors', async () => {
    await expect(sb.query('DELETE FROM users')).rejects.toThrow(ReadOnlyError);
    await expect(sb.query('SELECT nope FROM users')).rejects.toThrow(SqlExecError);
  });
  it('tryQuery never throws', async () => {
    const bad = await sb.tryQuery('DROP TABLE users');
    expect(bad.ok).toBe(false);
    const ok = await sb.tryQuery('SELECT count(*) AS n FROM users');
    expect(ok.ok && ok.rows[0]).toEqual([4]);
  });
  it('the database file really is read-only', () => {
    expect(() => sb.db.exec('DELETE FROM users')).toThrow(/readonly/i);
  });
  it('cancels a never-ending recursive CTE on timeout and recovers', async () => {
    const forever = 'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c) SELECT count(*) FROM c';
    const t0 = Date.now();
    await expect(sb.query(forever, { timeoutMs: 300 })).rejects.toThrow(SqlTimeoutError);
    expect(Date.now() - t0).toBeLessThan(5000);
    const r = await sb.query('SELECT 1 AS one');
    expect(r.rows).toEqual([[1]]);
  });
  it('refuses to open a missing file', () => {
    expect(() => new Sandbox('/nonexistent/x.sqlite')).toThrow();
  });
});
