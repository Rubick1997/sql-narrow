import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CachedDecisionProvider, decisionCacheKey } from '../src/decision/cache.js';
import { CliGateProvider } from '../src/decision/cli-gate.js';
import { fakeDecisionProvider } from '../src/decision/fake.js';
import type { Question } from '../src/decision/provider.js';
import { FakeProvider } from '../src/llm/fake.js';

const tmp = mkdtempSync(join(tmpdir(), 'narrow-sql-cache-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const signal = new AbortController().signal;
const qs: Question[] = [
  { key: 'ratio', text: 'Does answering require computing a ratio or percentage?' },
  { key: 'dates', text: 'Does the question filter on dates?' },
];

describe('fake decision provider', () => {
  it('scores by overlap and honours scripted values', async () => {
    const p = fakeDecisionProvider({ scripted: { dates: 0.9 } });
    const out = await p.decide({ text: 'What percentage of orders were large? ratio please' }, qs, signal);
    expect(out.probabilities['dates']).toBe(0.9);
    expect(out.probabilities['ratio']).toBeGreaterThan(0.3);
    expect(out.usage?.costUsd).toBe(0);
  });
});

describe('CliGateProvider', () => {
  it('makes one batched call with a per-key schema and parses probabilities', async () => {
    const llm = new FakeProvider([{ probabilities: { ratio: 0.9, dates: 1.4 } }]);
    const gate = new CliGateProvider(llm);
    const out = await gate.decide({ text: 'q', context: 'schema' }, qs, signal);
    expect(llm.calls).toHaveLength(1);
    expect(llm.calls[0]!.model).toBe('claude-haiku-5-5');
    const schema = llm.calls[0]!.jsonSchema as { properties: { probabilities: { required: string[] } } };
    expect(schema.properties.probabilities.required).toEqual(['ratio', 'dates']);
    expect(out.probabilities).toEqual({ ratio: 0.9, dates: 1 }); // clamped
    expect(out.refused).toEqual([]);
    expect(gate.name).toBe('cli-gate');
  });
  it('marks missing keys as refused and tolerates garbage', async () => {
    const out = await new CliGateProvider(new FakeProvider([{ probabilities: { ratio: 0.2 } }])).decide({ text: 'q' }, qs, signal);
    expect(out.refused).toEqual(['dates']);
    const bad = await new CliGateProvider(new FakeProvider([{ nope: 1 }])).decide({ text: 'q' }, qs, signal);
    expect(bad.refused).toEqual(['ratio', 'dates']);
  });
  it('skips the call for zero questions', async () => {
    const llm = new FakeProvider([]);
    expect((await new CliGateProvider(llm).decide({ text: 'q' }, [], signal)).probabilities).toEqual({});
    expect(llm.calls).toHaveLength(0);
  });
});

describe('CachedDecisionProvider', () => {
  it('hits the cache on an identical request, misses on any change', async () => {
    const inner = fakeDecisionProvider();
    const cached = new CachedDecisionProvider(inner, join(tmp, 'a'));
    const a = await cached.decide({ text: 'hello world' }, qs, signal);
    const b = await cached.decide({ text: 'hello world' }, qs, signal);
    expect(inner.calls).toBe(1);
    expect([cached.hits, cached.misses]).toEqual([1, 1]);
    expect(b.probabilities).toEqual(a.probabilities);
    expect(b.usage?.costUsd).toBe(0);
    await cached.decide({ text: 'hello world!' }, qs, signal);
    await cached.decide({ text: 'hello world' }, [qs[0]!], signal);
    expect(inner.calls).toBe(3);
    expect(readdirSync(join(tmp, 'a'))).toHaveLength(3);
  });
  it('persists across instances (reruns cost nothing)', async () => {
    const dir = join(tmp, 'b');
    await new CachedDecisionProvider(fakeDecisionProvider(), dir).decide({ text: 'x' }, qs, signal);
    const inner = fakeDecisionProvider();
    await new CachedDecisionProvider(inner, dir).decide({ text: 'x' }, qs, signal);
    expect(inner.calls).toBe(0);
  });
  it('keys on provider name, model, input and questions', () => {
    const k = decisionCacheKey('p', 'm', { text: 't' }, qs);
    expect(decisionCacheKey('p2', 'm', { text: 't' }, qs)).not.toBe(k);
    expect(decisionCacheKey('p', 'm2', { text: 't' }, qs)).not.toBe(k);
    expect(decisionCacheKey('p', 'm', { text: 't', context: 'c' }, qs)).not.toBe(k);
    expect(decisionCacheKey('p', 'm', { text: 't' }, qs)).toBe(k);
  });
});
