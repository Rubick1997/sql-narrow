import type { BenchQuestion } from '../data/types.js';

/** Small seeded PRNG (mulberry32). Same seed, same sequence. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Derive an independent seed from a base seed and a label (FNV-1a mix). */
export function deriveSeed(seed: number, label: string | number): number {
  let h = 2166136261 ^ (seed >>> 0);
  for (const c of String(label)) {
    h ^= c.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Fisher-Yates; returns a new array. */
export function shuffle<T>(items: readonly T[], rng: () => number): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

export const stratumOf = (q: BenchQuestion): string => `${q.difficulty ?? 'unknown'}|${q.dbId}`;

/**
 * Stratified sample of `n` questions by difficulty x dbId: each stratum gets a share proportional
 * to its size (largest-remainder rounding, ties by stratum key), then questions within a stratum
 * are chosen by a seeded shuffle. Deterministic for a given (questions, n, seed). The result is
 * ordered by stratum, then shuffle order.
 */
export function stratifiedSample(questions: readonly BenchQuestion[], n: number, seed: number): BenchQuestion[] {
  const total = questions.length;
  if (n >= total) return [...questions];
  const groups = new Map<string, BenchQuestion[]>();
  for (const q of [...questions].sort((a, b) => a.id.localeCompare(b.id))) {
    const k = stratumOf(q);
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(q);
  }
  const keys = [...groups.keys()].sort();
  const quota = keys.map((k) => {
    const exact = (groups.get(k)!.length * n) / total;
    return { k, base: Math.floor(exact), frac: exact - Math.floor(exact) };
  });
  let left = n - quota.reduce((s, x) => s + x.base, 0);
  for (const x of [...quota].sort((a, b) => b.frac - a.frac || a.k.localeCompare(b.k))) {
    if (left <= 0) break;
    if (x.base < groups.get(x.k)!.length) {
      x.base++;
      left--;
    }
  }
  const out: BenchQuestion[] = [];
  for (const x of quota) {
    out.push(...shuffle(groups.get(x.k)!, mulberry32(deriveSeed(seed, `stratum:${x.k}`))).slice(0, x.base));
  }
  return out;
}

export interface Session {
  sessionId: string;
  dbId: string;
  questions: BenchQuestion[];
}

export interface SessionOptions {
  sessions: number;
  length: number;
  seed: number;
}

/**
 * Setup A sessions: every session draws all its questions from ONE database, in a different
 * seeded order. Databases with at least `length` questions are used first (largest first, one
 * session per db before any db is reused); a reused db gets a different shuffle. If no db is
 * big enough, the largest db is used with its whole question list.
 */
export function sessionsFor(questions: readonly BenchQuestion[], opts: SessionOptions): Session[] {
  const byDb = new Map<string, BenchQuestion[]>();
  for (const q of [...questions].sort((a, b) => a.id.localeCompare(b.id))) (byDb.get(q.dbId) ?? byDb.set(q.dbId, []).get(q.dbId)!).push(q);
  const dbs = [...byDb.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  if (dbs.length === 0) return [];
  const big = dbs.filter(([, qs]) => qs.length >= opts.length);
  const pool = big.length > 0 ? big : dbs.slice(0, 1);
  const out: Session[] = [];
  for (let i = 0; i < opts.sessions; i++) {
    const [dbId, qs] = pool[i % pool.length]!;
    const order = shuffle(qs, mulberry32(deriveSeed(opts.seed, `session:${i + 1}`)));
    out.push({ sessionId: `s${i + 1}`, dbId, questions: order.slice(0, opts.length) });
  }
  return out;
}
