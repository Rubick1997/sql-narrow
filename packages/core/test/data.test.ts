import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { datasetInfo, loadBird, loadQuestions } from '../src/data/index.js';
import { DataMissingError } from '../src/data/bird.js';
import { makeFixtureDb, type FixtureDb } from './fixtures/make-db.js';

let root: string;
let emptyRoot: string;
let db: FixtureDb;

beforeAll(() => {
  db = makeFixtureDb();
  root = mkdtempSync(path.join(tmpdir(), 'narrow-sql-data-'));
  emptyRoot = mkdtempSync(path.join(tmpdir(), 'narrow-sql-empty-'));
  const bird = path.join(root, 'data', 'bird');
  mkdirSync(path.join(bird, 'questions'), { recursive: true });
  mkdirSync(path.join(bird, 'databases', 'shop'), { recursive: true });
  copyFileSync(db.path, path.join(bird, 'databases', 'shop', 'shop.sqlite'));
  writeFileSync(
    path.join(bird, 'questions', 'arcwise_plat_full_with_diff.json'),
    JSON.stringify([
      { question_id: '11', question: 'How many users?', evidence: 'users = rows in users', SQL: 'SELECT COUNT(*) FROM users', db_id: 'shop' },
      { question_id: 12, question: 'List titles', SQL: 'SELECT title FROM products', db_id: 'shop' },
    ]),
  );
  writeFileSync(path.join(bird, 'questions', 'difficulty.json'), JSON.stringify({ '11': 'simple' }));
  writeFileSync(
    path.join(bird, 'manifest.json'),
    JSON.stringify({ dataset: 'Arcwise-Plat (test)', commit: 'abc123', license: 'CC BY-SA 4.0', questionsUrl: 'https://example.invalid/q.json' }),
  );
  mkdirSync(path.join(root, 'custom-set'), { recursive: true });
  writeFileSync(
    path.join(root, 'custom-set', 'questions.jsonl'),
    [
      JSON.stringify({ id: '07', dbId: 'shop', question: 'Count orders', evidence: '', goldSql: 'SELECT COUNT(*) FROM orders', goldHash: 'x' }),
      '',
      '{not json',
      JSON.stringify({ id: 8, dbId: 'shop', question: 'Sum totals', goldSql: 'SELECT SUM(total) FROM orders' }),
    ].join('\n'),
  );
});

afterAll(() => {
  db.cleanup();
  rmSync(root, { recursive: true, force: true });
  rmSync(emptyRoot, { recursive: true, force: true });
});

describe('loadBird', () => {
  it('maps fields, ids, absolute dbPath, difficulty and missing evidence', () => {
    const qs = loadBird({ root });
    expect(qs).toHaveLength(2);
    expect(qs[0]).toMatchObject({ id: 'bird:11', source: 'bird', dbId: 'shop', difficulty: 'simple', evidence: 'users = rows in users', goldSql: 'SELECT COUNT(*) FROM users' });
    expect(path.isAbsolute(qs[0]!.dbPath)).toBe(true);
    expect(qs[0]!.dbPath.endsWith(path.join('databases', 'shop', 'shop.sqlite'))).toBe(true);
    expect(qs[1]!.id).toBe('bird:12');
    expect(qs[1]!.evidence).toBe('');
    expect(qs[1]!.difficulty).toBeUndefined();
  });
  it('fails clearly when data is missing', () => {
    expect(() => loadBird({ root: emptyRoot })).toThrow(DataMissingError);
    expect(() => loadBird({ root: emptyRoot })).toThrow(/pnpm data:download/);
  });
  it('fails clearly when a database file is missing', () => {
    const r = mkdtempSync(path.join(tmpdir(), 'narrow-sql-nodb-'));
    try {
      mkdirSync(path.join(r, 'data', 'bird', 'questions'), { recursive: true });
      writeFileSync(path.join(r, 'data', 'bird', 'questions', 'arcwise_plat_full_with_diff.json'), JSON.stringify([{ question_id: 1, question: 'q', SQL: 'SELECT 1', db_id: 'nope' }]));
      expect(() => loadBird({ root: r })).toThrow(/pnpm data:download/);
    } finally {
      rmSync(r, { recursive: true, force: true });
    }
  });
});

describe('loadQuestions', () => {
  it('parses custom jsonl, skipping bad lines with a warning', () => {
    const warnings: string[] = [];
    const qs = loadQuestions({ sources: ['custom'], root, warnings });
    expect(qs.map((q) => q.id)).toEqual(['custom:07', 'custom:8']);
    expect(qs[0]).toMatchObject({ source: 'custom', dbId: 'shop', evidence: '', goldSql: 'SELECT COUNT(*) FROM orders' });
    expect(warnings.join()).toMatch(/skipped 1/);
  });
  it('returns [] with a warning when the custom set is absent', () => {
    const warnings: string[] = [];
    expect(loadQuestions({ sources: ['custom'], root: emptyRoot, warnings })).toEqual([]);
    expect(warnings[0]).toMatch(/custom set not found/);
  });
  it('combines sources, bird first, ids unique', () => {
    const qs = loadQuestions({ root });
    expect(qs.map((q) => q.id)).toEqual(['bird:11', 'bird:12', 'custom:07', 'custom:8']);
    expect(new Set(qs.map((q) => q.id)).size).toBe(qs.length);
  });
});

describe('datasetInfo', () => {
  it('reads the manifest', () => {
    expect(datasetInfo(root)).toEqual({ name: 'Arcwise-Plat (test)', version: 'abc123', license: 'CC BY-SA 4.0', url: 'https://example.invalid/q.json' });
  });
  it('fails clearly without a manifest', () => {
    expect(() => datasetInfo(emptyRoot)).toThrow(/pnpm data:download/);
  });
});
