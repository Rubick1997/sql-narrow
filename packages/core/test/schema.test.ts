import Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findColumn, findTable, loadSchema, schemaSlice, tableList, type SchemaInfo } from '../src/sql/schema.js';
import { makeFixtureDb, type FixtureDb } from './fixtures/make-db.js';

describe('schema', () => {
  let fx: FixtureDb;
  let schema: SchemaInfo;
  beforeAll(() => {
    fx = makeFixtureDb();
    const db = new Database(fx.path, { readonly: true });
    schema = loadSchema(db);
    db.close();
  });
  afterAll(() => fx.cleanup());

  it('reads columns with types, notnull, pk', () => {
    const orders = findTable(schema, 'ORDERS')!;
    expect(orders.columns.map((c) => c.name)).toEqual(['id', 'user_id', 'total', 'created']);
    expect(findColumn(orders, 'user_id')).toMatchObject({ type: 'INTEGER', notnull: false, pk: false });
    expect(findColumn(orders, 'id')).toMatchObject({ pk: true, unique: true });
    expect(findColumn(findTable(schema, 'users')!, 'name')).toMatchObject({ notnull: true });
  });
  it('reads foreign keys and samples (<=3 distinct non-null)', () => {
    expect(findTable(schema, 'order_items')!.foreignKeys.map((f) => `${f.from}->${f.table}`).sort()).toEqual(['order_id->orders', 'product_id->products']);
    const country = findColumn(findTable(schema, 'users')!, 'country')!;
    expect(country.samples.sort()).toEqual(['DE', 'US']);
    expect(findColumn(findTable(schema, 'products')!, 'title')!.samples.length).toBe(3);
  });
  it('renders the table list and a slice', () => {
    expect(tableList(schema)).toContain('orders(id, user_id, total, created)');
    const slice = schemaSlice(schema, ['orders', 'nope']);
    expect(slice).toContain('CREATE TABLE orders');
    expect(slice).toContain('sample values');
    expect(slice).toContain('orders.user_id -> users.id');
    expect(slice).toContain('no such table: nope');
  });
});
