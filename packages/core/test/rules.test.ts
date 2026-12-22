import Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadSchema, type SchemaInfo } from '../src/sql/schema.js';
import { activeRules, allRules, inventedCount, loadRuleEntries, makeContext, runRules } from '../src/sql/rules/index.js';
import { makeFixtureDb, type FixtureDb } from './fixtures/make-db.js';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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

function run(id: string, sql: string) {
  const rule = allRules.find((r) => r.id === id)!;
  return rule.check(makeContext(sql, schema, db));
}

describe('schema.exists', () => {
  it('passes valid SQL', () => {
    expect(run('schema.exists', 'SELECT u.name FROM users u JOIN orders o ON o.user_id = u.id')).toEqual([]);
  });
  it('counts each distinct invented identifier once', () => {
    const v = run('schema.exists', 'SELECT u.email, u.email, o.amount FROM users u JOIN orders o ON o.user_id = u.id JOIN refunds r ON r.id = o.id');
    expect(v.map((x) => x.identifier).sort()).toEqual(['o.amount', 'refunds', 'u.email']);
    expect(inventedCount(v)).toBe(3);
  });
  it('works through the fallback path', () => {
    const v = run('schema.exists', 'SELECT id, SUM(nope) OVER w FROM orders WINDOW w AS (ORDER BY id)');
    expect(v).toHaveLength(1);
    expect(v[0]!.identifier).toBe('nope');
  });
});

describe('join.qualified-columns', () => {
  it('flags unqualified columns in joins only', () => {
    expect(run('join.qualified-columns', 'SELECT name, total FROM users u JOIN orders o ON o.user_id = u.id').map((v) => v.identifier).sort()).toEqual(['name', 'total']);
    expect(run('join.qualified-columns', 'SELECT name FROM users WHERE age > 3')).toEqual([]);
    expect(run('join.qualified-columns', 'SELECT u.name, o.total FROM users u JOIN orders o ON o.user_id = u.id')).toEqual([]);
  });
  it('does not flag select-list aliases', () => {
    expect(run('join.qualified-columns', 'SELECT u.name AS n FROM users u JOIN orders o ON o.user_id = u.id ORDER BY n')).toEqual([]);
  });
});

describe('null.not-in-nullable', () => {
  it('flags NOT IN over a nullable column', () => {
    const v = run('null.not-in-nullable', 'SELECT name FROM users WHERE id NOT IN (SELECT user_id FROM orders)');
    expect(v).toHaveLength(1);
    expect(v[0]!.identifier).toBe('orders.user_id');
  });
  it('passes NOT NULL / primary-key columns, IS NOT NULL guards, NOT EXISTS and IN', () => {
    expect(run('null.not-in-nullable', 'SELECT id FROM orders WHERE id NOT IN (SELECT order_id FROM order_items)')).toEqual([]);
    expect(run('null.not-in-nullable', 'SELECT name FROM users WHERE id NOT IN (SELECT user_id FROM orders WHERE user_id IS NOT NULL)')).toEqual([]);
    expect(run('null.not-in-nullable', 'SELECT name FROM users u WHERE NOT EXISTS (SELECT 1 FROM orders o WHERE o.user_id = u.id)')).toEqual([]);
    expect(run('null.not-in-nullable', 'SELECT name FROM users WHERE id IN (SELECT user_id FROM orders)')).toEqual([]);
  });
});

describe('math.integer-division', () => {
  it('flags int/int columns, literals and COUNT/SUM', () => {
    expect(run('math.integer-division', 'SELECT total / id FROM orders')).toHaveLength(1);
    expect(run('math.integer-division', 'SELECT total / 2 FROM orders')).toHaveLength(1);
    expect(run('math.integer-division', 'SELECT SUM(total) / COUNT(*) FROM orders')).toHaveLength(1);
    expect(run('math.integer-division', 'SELECT 100 * SUM(qty) / COUNT(*) FROM order_items')).toHaveLength(1);
    expect(run('math.integer-division', 'SELECT a.total / b.total FROM orders a JOIN orders b ON a.id = b.id')).toHaveLength(1);
  });
  it('passes CAST AS REAL, * 1.0 first, real columns and AVG', () => {
    expect(run('math.integer-division', 'SELECT CAST(total AS REAL) / id FROM orders')).toEqual([]);
    expect(run('math.integer-division', 'SELECT 1.0 * total / id FROM orders')).toEqual([]);
    expect(run('math.integer-division', 'SELECT price / 2 FROM products')).toEqual([]);
    expect(run('math.integer-division', 'SELECT total / 2.0 FROM orders')).toEqual([]);
    expect(run('math.integer-division', 'SELECT CAST(SUM(total) AS REAL) / COUNT(*) FROM orders')).toEqual([]);
  });
  it('flags a late cast: the truncation happens first', () => {
    expect(run('math.integer-division', 'SELECT CAST(total / id AS REAL) FROM orders')).toHaveLength(1);
  });
});

describe('exec rules', () => {
  it('exec.explain passes valid and reports failures', () => {
    expect(run('exec.explain', 'SELECT * FROM users')).toEqual([]);
    const v = run('exec.explain', 'SELECT nope FROM users');
    expect(v).toHaveLength(1);
    expect(v[0]!.message).toMatch(/no such column/);
  });
  it('exec.read-only', () => {
    expect(run('exec.read-only', 'SELECT 1')).toEqual([]);
    expect(run('exec.read-only', 'SELECT 1; SELECT 2')).toHaveLength(1);
    expect(run('exec.read-only', 'WITH a AS (SELECT 1) DELETE FROM users')).toHaveLength(1);
  });
});

describe('warn rules', () => {
  it('order.limit-without-order-by', () => {
    expect(run('order.limit-without-order-by', 'SELECT name FROM users LIMIT 2')).toHaveLength(1);
    expect(run('order.limit-without-order-by', 'SELECT name FROM users ORDER BY id LIMIT 2')).toEqual([]);
    expect(run('order.limit-without-order-by', 'SELECT COUNT(*) FROM users LIMIT 1')).toEqual([]);
    expect(run('order.limit-without-order-by', 'SELECT name FROM users')).toEqual([]);
  });
  it('order.no-tiebreaker', () => {
    expect(run('order.no-tiebreaker', 'SELECT name FROM users ORDER BY age DESC LIMIT 1')).toHaveLength(1);
    expect(run('order.no-tiebreaker', 'SELECT name FROM users ORDER BY id LIMIT 1')).toEqual([]);
    expect(run('order.no-tiebreaker', 'SELECT name FROM users ORDER BY age DESC, id LIMIT 1')).toEqual([]);
    expect(run('order.no-tiebreaker', 'SELECT user_id, COUNT(*) c FROM orders GROUP BY user_id ORDER BY c DESC LIMIT 3')).toHaveLength(1);
    expect(run('order.no-tiebreaker', 'SELECT name FROM users ORDER BY age')).toEqual([]);
  });
  it('select.star', () => {
    expect(run('select.star', 'SELECT * FROM users')).toHaveLength(1);
    expect(run('select.star', 'SELECT u.* FROM users u')).toHaveLength(1);
    expect(run('select.star', 'SELECT COUNT(*) FROM users')).toEqual([]);
    expect(run('select.star', 'SELECT name FROM users')).toEqual([]);
  });
});

describe('rule loading and running', () => {
  it('uses code defaults when playbook/rules.yaml is absent', () => {
    const entries = loadRuleEntries('/nonexistent/rules.yaml');
    expect(entries.map((e) => e.id).sort()).toEqual(allRules.map((r) => r.id).sort());
    expect(activeRules(entries)).toHaveLength(allRules.length);
  });
  it('loads ids, severities and skips gate / postgres entries from YAML', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rules-'));
    const p = join(dir, 'rules.yaml');
    writeFileSync(
      p,
      `- id: schema.exists\n  description: x\n  check: deterministic\n  severity: error\n  dialect: any\n` +
        `- id: select.star\n  check: deterministic\n  severity: error\n  dialect: sqlite\n` +
        `- id: gate.plausible\n  check: gate\n  severity: warn\n  dialect: any\n` +
        `- id: math.integer-division\n  check: deterministic\n  severity: error\n  dialect: postgres\n`,
    );
    const rules = activeRules(loadRuleEntries(p));
    expect(rules.map((r) => `${r.rule.id}:${r.severity}`)).toEqual(['schema.exists:error', 'select.star:error']);
  });
  it('runRules applies configured severity and returns all violations', () => {
    const v = runRules(makeContext('SELECT * FROM nope', schema, db));
    expect(v.map((x) => x.ruleId).sort()).toEqual(['exec.explain', 'schema.exists', 'select.star']);
    expect(inventedCount(v)).toBe(1);
  });
});
