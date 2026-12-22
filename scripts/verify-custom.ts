/**
 * Verifies the custom held-out set (custom-set/questions.jsonl + traps.json), read-only.
 *   pnpm custom:verify                 check every item
 *   pnpm custom:verify --write-hashes  recompute goldHash and rewrite questions.jsonl (run once, then review)
 * Fails (exit 1) when: gold errors, result is empty (unless "allowEmpty": true), hash differs from goldHash,
 * gold takes > 2 s, or the item's wrongSqlExample returns the SAME result as gold (the trap would not be real).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, birdPaths } from '../packages/core/src/data/bird.js';
import { hasTopLevelOrderBy, resultHash } from '../packages/core/src/sql/compare.js';
import { Sandbox } from '../packages/core/src/sql/sandbox.js';

const MAX_MS = 2000;
const dir = path.join(REPO_ROOT, 'custom-set');
const qFile = path.join(dir, 'questions.jsonl');
const writeHashes = process.argv.includes('--write-hashes');

interface Item {
  id: string;
  dbId: string;
  question: string;
  evidence: string;
  goldSql: string;
  goldHash: string;
  allowEmpty?: boolean;
}
interface Trap {
  trap: string;
  wrongSqlExample: string;
}

const items = readFileSync(qFile, 'utf8')
  .split('\n')
  .filter((l) => l.trim())
  .map((l) => JSON.parse(l) as Item);
const traps = JSON.parse(readFileSync(path.join(dir, 'traps.json'), 'utf8')) as Record<string, Trap>;
const dbs = birdPaths(REPO_ROOT).databases;

const sandboxes = new Map<string, Sandbox>();
const sb = (dbId: string): Sandbox => {
  let s = sandboxes.get(dbId);
  if (!s) sandboxes.set(dbId, (s = new Sandbox(path.join(dbs, dbId, `${dbId}.sqlite`), { timeoutMs: 20_000, maxRows: 1_000_000 })));
  return s;
};

const problems: string[] = [];
const fail = (id: string, msg: string): void => void problems.push(`${id}: ${msg}`);
const rows: string[][] = [];

const seen = new Set<string>();
for (const it of items) {
  if (seen.has(it.id)) fail(it.id, 'duplicate id');
  seen.add(it.id);
}
if (items.length !== 40) problems.push(`expected 40 items, found ${items.length}`);

for (const it of items) {
  const trap = traps[it.id];
  const status: string[] = [];
  let n = '-';
  let ms = '-';
  let wrongCell = '-';
  try {
    const t0 = performance.now();
    const r = await sb(it.dbId).query(it.goldSql);
    const took = performance.now() - t0;
    ms = took.toFixed(0);
    n = String(r.rowCount);
    const ordered = hasTopLevelOrderBy(it.goldSql);
    const hash = resultHash(r.rows as unknown[][], { orderSensitive: ordered });
    if (r.truncated) fail(it.id, 'result truncated');
    if (r.rowCount === 0 && !it.allowEmpty) fail(it.id, 'empty result');
    if (took > MAX_MS) fail(it.id, `gold took ${ms} ms (> ${MAX_MS})`);
    if (writeHashes) it.goldHash = hash;
    else if (hash !== it.goldHash) fail(it.id, `hash mismatch (stored ${it.goldHash.slice(0, 10)}, got ${hash.slice(0, 10)})`);
    else status.push('hash');

    if (!trap?.wrongSqlExample || !trap.trap) fail(it.id, 'missing traps.json entry');
    else {
      try {
        const w = await sb(it.dbId).query(trap.wrongSqlExample);
        const wh = resultHash(w.rows as unknown[][], { orderSensitive: ordered });
        wrongCell = `${w.rowCount}r`;
        if (wh === hash) fail(it.id, 'wrongSqlExample returns the SAME result as gold (trap not real)');
        else status.push('trap');
      } catch (e) {
        fail(it.id, `wrongSqlExample failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  } catch (e) {
    fail(it.id, `gold failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  rows.push([it.id, it.dbId, n, ms, wrongCell, status.join('+')]);
}

for (const s of sandboxes.values()) await s.close();

if (writeHashes) {
  writeFileSync(qFile, items.map((i) => JSON.stringify(i)).join('\n') + '\n');
  console.log(`wrote goldHash for ${items.length} items to ${qFile}`);
}

const head = ['id', 'db', 'rows', 'ms', 'wrong', 'checks'];
const w = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)));
const line = (r: string[]): string => r.map((c, i) => c.padEnd(w[i]!)).join('  ');
console.log(line(head));
for (const r of rows) console.log(line(r));
if (problems.length) {
  console.error(`\n${problems.length} problem(s):\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  process.exit(1);
}
console.log(`\nall ${items.length} items OK`);
