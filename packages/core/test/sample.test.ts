import { describe, expect, it } from 'vitest';
import type { BenchQuestion } from '../src/data/types.js';
import { mulberry32, sessionsFor, shuffle, stratifiedSample, stratumOf } from '../src/eval/sample.js';

function pool(): BenchQuestion[] {
  const out: BenchQuestion[] = [];
  const dbs: Array<[string, number]> = [['db_a', 60], ['db_b', 45], ['db_c', 20]];
  const diffs = ['simple', 'moderate', 'challenging'];
  for (const [db, n] of dbs) {
    for (let i = 0; i < n; i++) {
      out.push({ id: `bird:${db}:${i}`, source: 'bird', dbId: db, dbPath: `/x/${db}.sqlite`, question: `q${i}`, evidence: '', goldSql: 'SELECT 1', difficulty: diffs[i % 3]! });
    }
  }
  return out;
}

describe('mulberry32', () => {
  it('is deterministic per seed and differs across seeds', () => {
    const a = Array.from({ length: 5 }, mulberry32(7));
    const b = Array.from({ length: 5 }, mulberry32(7));
    const c = Array.from({ length: 5 }, mulberry32(8));
    expect(a).toEqual(b);
    expect(a).not.toEqual(c);
    for (const x of a) expect(x).toBeGreaterThanOrEqual(0), expect(x).toBeLessThan(1);
  });
  it('shuffle is a permutation', () => {
    const s = shuffle([1, 2, 3, 4, 5, 6], mulberry32(1));
    expect([...s].sort()).toEqual([1, 2, 3, 4, 5, 6]);
  });
});

describe('stratifiedSample', () => {
  const qs = pool();
  it('is deterministic and independent of input order', () => {
    const a = stratifiedSample(qs, 50, 11).map((q) => q.id);
    const b = stratifiedSample([...qs].reverse(), 50, 11).map((q) => q.id);
    expect(a).toEqual(b);
    expect(a).not.toEqual(stratifiedSample(qs, 50, 12).map((q) => q.id));
  });
  it('returns exactly n unique questions', () => {
    const s = stratifiedSample(qs, 50, 3);
    expect(s).toHaveLength(50);
    expect(new Set(s.map((q) => q.id)).size).toBe(50);
  });
  it('allocates proportionally by difficulty x db (within 1 of the exact share)', () => {
    const s = stratifiedSample(qs, 50, 3);
    const total = new Map<string, number>();
    const got = new Map<string, number>();
    for (const q of qs) total.set(stratumOf(q), (total.get(stratumOf(q)) ?? 0) + 1);
    for (const q of s) got.set(stratumOf(q), (got.get(stratumOf(q)) ?? 0) + 1);
    for (const [k, n] of total) {
      const exact = (n * 50) / qs.length;
      expect(Math.abs((got.get(k) ?? 0) - exact)).toBeLessThan(1);
    }
    // every database and difficulty is represented
    expect(new Set(s.map((q) => q.dbId)).size).toBe(3);
    expect(new Set(s.map((q) => q.difficulty)).size).toBe(3);
  });
  it('returns everything when n >= total', () => {
    expect(stratifiedSample(qs, 1000, 1)).toHaveLength(qs.length);
  });
});

describe('sessionsFor', () => {
  const qs = pool();
  it('draws every session from exactly one db, with length questions and no repeats', () => {
    const ss = sessionsFor(qs, { sessions: 5, length: 40, seed: 5 });
    expect(ss).toHaveLength(5);
    for (const s of ss) {
      expect(s.questions).toHaveLength(40);
      expect(new Set(s.questions.map((q) => q.dbId))).toEqual(new Set([s.dbId]));
      expect(new Set(s.questions.map((q) => q.id)).size).toBe(40);
    }
    // only dbs with >= 40 questions qualify; each is used before any is reused
    expect(ss.map((s) => s.dbId).slice(0, 2).sort()).toEqual(['db_a', 'db_b']);
    expect(new Set(ss.map((s) => s.dbId))).toEqual(new Set(['db_a', 'db_b']));
  });
  it('uses a different seeded shuffle per session, even on the same db', () => {
    const ss = sessionsFor(qs, { sessions: 4, length: 40, seed: 5 });
    const same = ss.filter((s) => s.dbId === ss[0]!.dbId);
    expect(same.length).toBeGreaterThan(1);
    expect(same[0]!.questions.map((q) => q.id)).not.toEqual(same[1]!.questions.map((q) => q.id));
    const ids = new Set(ss.map((s) => s.sessionId));
    expect(ids.size).toBe(4);
  });
  it('is deterministic for a seed', () => {
    const a = sessionsFor(qs, { sessions: 3, length: 40, seed: 9 });
    const b = sessionsFor([...qs].reverse(), { sessions: 3, length: 40, seed: 9 });
    expect(a.map((s) => s.questions.map((q) => q.id))).toEqual(b.map((s) => s.questions.map((q) => q.id)));
    expect(a.map((s) => s.questions.map((q) => q.id))).not.toEqual(sessionsFor(qs, { sessions: 3, length: 40, seed: 10 }).map((s) => s.questions.map((q) => q.id)));
  });
  it('falls back to the largest db when none has enough questions', () => {
    const ss = sessionsFor(qs, { sessions: 2, length: 100, seed: 1 });
    expect(ss).toHaveLength(2);
    expect(ss[0]!.dbId).toBe('db_a');
    expect(ss[0]!.questions).toHaveLength(60);
  });
});
