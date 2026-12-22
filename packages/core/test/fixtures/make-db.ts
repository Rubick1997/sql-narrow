import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface FixtureDb {
  path: string;
  cleanup(): void;
}

/** Tiny shop database. orders.user_id is nullable and has a NULL row on purpose. */
export function makeFixtureDb(): FixtureDb {
  const dir = mkdtempSync(join(tmpdir(), 'narrow-sql-fixture-'));
  const path = join(dir, 'shop.sqlite');
  const db = new Database(path);
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, country TEXT, age INTEGER);
    CREATE TABLE products (id INTEGER PRIMARY KEY, title TEXT NOT NULL, price REAL, stock INTEGER, category TEXT);
    CREATE TABLE orders (id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id), total INTEGER, created TEXT);
    CREATE TABLE order_items (id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id), product_id INTEGER NOT NULL REFERENCES products(id), qty INTEGER NOT NULL);
    INSERT INTO users VALUES (1,'Ann','US',30),(2,'Bob','DE',25),(3,'Cy','US',41),(4,'Di',NULL,NULL);
    INSERT INTO products VALUES (1,'Pen',1.5,100,'office'),(2,'Ink',7.25,20,'office'),(3,'Desk',150,3,'furniture');
    INSERT INTO orders VALUES (1,1,10,'2024-01-05'),(2,1,20,'2024-02-10'),(3,2,5,'2024-02-11'),(4,NULL,7,'2024-03-01');
    INSERT INTO order_items VALUES (1,1,1,2),(2,1,2,1),(3,2,3,1),(4,3,1,5),(5,4,2,2);
  `);
  db.close();
  return { path, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
