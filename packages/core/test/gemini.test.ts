import { describe, expect, it } from 'vitest';
import { GeminiDecisionProvider } from '../src/decision/gemini.js';
import { decisionFromEnv } from '../src/decision/index.js';
import { RateLimitError } from '../src/llm/provider.js';

const qs = [{ key: 'ratio', text: 'Ratio?' }, { key: 'anti', text: 'Anti-join?' }];
const mk = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  (async () => new Response(JSON.stringify(body), { status, headers })) as unknown as typeof fetch;

describe('GeminiDecisionProvider', () => {
  it('parses noul answers, refuses missing keys, estimates cost', async () => {
    const p = new GeminiDecisionProvider({ apiKey: 'k', fetch: mk(200, {
      answers: { q0: { type: 'noul', noul: 0.85 } }, usage: { total_input_tokens: 1000, total_output_tokens: 0 } }) });
    const out = await p.decide({ text: 'q' }, qs, new AbortController().signal);
    expect(out.probabilities).toEqual({ ratio: 0.85 });
    expect(out.refused).toEqual(['anti']);
    expect(out.usage?.costUsd).toBeCloseTo(0.0001);
  });
  it('sends API-safe ids for keys with dots and maps answers back', async () => {
    let sent: any;
    const f = (async (_u: string, init: RequestInit) => { sent = JSON.parse(String(init.body)); return new Response(JSON.stringify({ answers: { q0: { type: 'noul', noul: 0.4 } } }), { status: 200 }); }) as unknown as typeof fetch;
    const out = await new GeminiDecisionProvider({ apiKey: 'k', fetch: f }).decide({ text: 'q' }, [{ key: 'gate.plausible', text: 'ok?' }], new AbortController().signal);
    expect(Object.keys(sent.questions)).toEqual(['q0']);
    expect(out.probabilities).toEqual({ 'gate.plausible': 0.4 });
  });
  it('maps a safety block to all-refused', async () => {
    const p = new GeminiDecisionProvider({ apiKey: 'k', fetch: mk(400, { error: { code: 'safety', message: 'x' } }) });
    const out = await p.decide({ text: 'q' }, qs, new AbortController().signal);
    expect(out.refused).toEqual(['ratio', 'anti']);
  });
  it('throws RateLimitError on 429 with retry-after', async () => {
    const p = new GeminiDecisionProvider({ apiKey: 'k', fetch: mk(429, { error: { message: 'quota' } }, { 'retry-after': '7' }) });
    const err = await p.decide({ text: 'q' }, qs, new AbortController().signal).catch((e) => e);
    expect(err).toBeInstanceOf(RateLimitError);
    expect(err.retryAfterMs).toBe(7000);
  });
  it('decisionFromEnv is fake without RUN_OK, gemini when a key is set', () => {
    expect(decisionFromEnv({ GEMINI_API_KEY: 'k' }).name).not.toBe('gemini');
    expect(decisionFromEnv({ RUN_OK: '1', GEMINI_API_KEY: 'k' }).model).toBe('gemini-decision-1');
  });
});
