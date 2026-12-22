/** Counts per db x difficulty, then executes every gold SQL read-only (30 s timeout each). Usage: pnpm data:stats [--skip-exec] */
import { loadBird } from '../packages/core/src/data/bird.js';
import { Sandbox } from '../packages/core/src/sql/sandbox.js';
import type { BenchQuestion } from '../packages/core/src/data/types.js';

const TIMEOUT_MS = 30_000;
const qs = loadBird();
const dbs = [...new Set(qs.map((q) => q.dbId))].sort();
const diffs = ['simple', 'moderate', 'challenging', 'unknown'];

console.log(`\n${qs.length} questions, ${dbs.length} databases\n`);
console.log(['db'.padEnd(26), ...diffs.map((d) => d.padStart(12)), 'total'.padStart(7)].join(' '));
const tot: Record<string, number> = {};
for (const db of dbs) {
  const row = diffs.map((d) => qs.filter((q) => q.dbId === db && (q.difficulty ?? 'unknown') === d).length);
  diffs.forEach((d, i) => (tot[d] = (tot[d] ?? 0) + row[i]!));
  console.log([db.padEnd(26), ...row.map((n) => String(n).padStart(12)), String(row.reduce((a, b) => a + b, 0)).padStart(7)].join(' '));
}
console.log(['TOTAL'.padEnd(26), ...diffs.map((d) => String(tot[d] ?? 0).padStart(12)), String(qs.length).padStart(7)].join(' '));

if (process.argv.includes('--skip-exec')) process.exit(0);

console.log(`\nGold SQL execution check (read-only, ${TIMEOUT_MS / 1000}s timeout)\n`);
interface Stat { n: number; ok: number; empty: number; fail: number; ms: number; slowest: number }
const stats = new Map<string, Stat>();
const problems: { q: BenchQuestion; kind: string; msg: string }[] = [];
for (const db of dbs) {
  const sb = new Sandbox(qs.find((q) => q.dbId === db)!.dbPath, { timeoutMs: TIMEOUT_MS, maxRows: 100_000 });
  const st: Stat = { n: 0, ok: 0, empty: 0, fail: 0, ms: 0, slowest: 0 };
  for (const q of qs.filter((x) => x.dbId === db)) {
    st.n++;
    const t0 = Date.now();
    const r = await sb.tryQuery(q.goldSql, { timeoutMs: TIMEOUT_MS, maxRows: 100_000 });
    const ms = Date.now() - t0;
    st.ms += ms;
    st.slowest = Math.max(st.slowest, ms);
    if (!r.ok) {
      st.fail++;
      problems.push({ q, kind: 'ERROR', msg: r.error });
    } else if (r.rowCount === 0) {
      st.empty++;
      problems.push({ q, kind: 'EMPTY', msg: '0 rows' });
    } else st.ok++;
  }
  await sb.close();
  stats.set(db, st);
}
console.log(['db'.padEnd(26), 'n'.padStart(4), 'ok'.padStart(4), 'empty'.padStart(6), 'fail'.padStart(5), 'total s'.padStart(8), 'slowest s'.padStart(10)].join(' '));
let sum = { n: 0, ok: 0, empty: 0, fail: 0, ms: 0 };
for (const [db, s] of stats) {
  console.log([db.padEnd(26), String(s.n).padStart(4), String(s.ok).padStart(4), String(s.empty).padStart(6), String(s.fail).padStart(5), (s.ms / 1000).toFixed(1).padStart(8), (s.slowest / 1000).toFixed(2).padStart(10)].join(' '));
  sum = { n: sum.n + s.n, ok: sum.ok + s.ok, empty: sum.empty + s.empty, fail: sum.fail + s.fail, ms: sum.ms + s.ms };
}
console.log(`TOTAL: ${sum.n} gold SQLs, ${sum.ok} ok, ${sum.empty} empty, ${sum.fail} failed, ${(sum.ms / 1000).toFixed(1)} s`);
for (const p of problems) console.log(`  ${p.kind} ${p.q.id} [${p.q.dbId}]: ${p.msg.slice(0, 160)}`);
process.exit(sum.fail ? 1 : 0);
