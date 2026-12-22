import { existsSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { actionJsonSchema } from '../src/agent/actions.js';
import { ClaudeCliProvider, parseResetAt, type SpawnFn } from '../src/llm/claude-cli.js';
import { FormatError, ProviderError, RateLimitError, UsageLimitError, withBackoff } from '../src/llm/provider.js';

const ok = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: '',
    structured_output: { action: 'final_answer', sql: 'SELECT 1' },
    total_cost_usd: 0.0123,
    usage: { input_tokens: 100, output_tokens: 20, cache_creation_input_tokens: 5, cache_read_input_tokens: 7 },
    modelUsage: { 'claude-sonnet-5-5': { costUSD: 0.0123 } },
    ...extra,
  });

function harness(result: { stdout: string; stderr?: string; exitCode?: number | null }) {
  const seen: { command: string; args: string[]; cwd: string; input: string; cwdEntries: string[] }[] = [];
  const spawn: SpawnFn = async (command, args, opts) => {
    seen.push({ command, args, cwd: opts.cwd, input: opts.input, cwdEntries: readdirSync(opts.cwd) });
    return { stdout: result.stdout, stderr: result.stderr ?? '', exitCode: result.exitCode ?? 0 };
  };
  return { seen, provider: new ClaudeCliProvider({ spawn }) };
}

const req = { system: 'SYS', prompt: 'hello', jsonSchema: actionJsonSchema as unknown as Record<string, unknown>, model: 'claude-sonnet-5-5' };

describe('ClaudeCliProvider', () => {
  it('parses a successful result and reports usage and cost', async () => {
    const h = harness({ stdout: ok() });
    const r = await h.provider.complete(req);
    expect(r.structured).toEqual({ action: 'final_answer', sql: 'SELECT 1' });
    expect(r.usage).toEqual({ inputTokens: 100, outputTokens: 20, cacheRead: 7, cacheWrite: 5 });
    expect(r.costUsd).toBeCloseTo(0.0123);
    expect(r.model).toBe('claude-sonnet-5-5');
    expect(r.provider).toBe('claude-cli');
  });

  it('spawns with the verified flags, stdin prompt, and an empty temp cwd that is removed afterwards', async () => {
    const h = harness({ stdout: ok() });
    await h.provider.complete({ ...req, messages: [{ role: 'user', content: 'q1' }, { role: 'assistant', content: 'a1' }] });
    const s = h.seen[0]!;
    expect(s.command).toBe('claude');
    const a = s.args;
    expect(a).toContain('-p');
    expect(a[a.indexOf('--tools') + 1]).toBe('');
    expect(a).toContain('--strict-mcp-config');
    expect(a[a.indexOf('--setting-sources') + 1]).toBe('');
    expect(a).toContain('--no-session-persistence');
    expect(a[a.indexOf('--system-prompt') + 1]).toBe('SYS');
    expect(a[a.indexOf('--output-format') + 1]).toBe('json');
    expect(JSON.parse(a[a.indexOf('--json-schema') + 1]!)).toMatchObject({ type: 'object' });
    expect(a[a.indexOf('--model') + 1]).toBe('claude-sonnet-5-5');
    for (const bad of ['--bare', '--continue', '--resume', '-c', '-r']) expect(a).not.toContain(bad);
    expect(a.join(' ')).not.toContain('hello'); // prompt goes over stdin, not argv
    expect(s.input).toContain('[USER]\nq1');
    expect(s.input).toContain('[ASSISTANT]\na1');
    expect(s.cwdEntries).toEqual([]);
    expect(s.cwd).not.toBe(process.cwd());
    expect(existsSync(s.cwd)).toBe(false);
  });

  it('removes the temp dir even when the call fails', async () => {
    const h = harness({ stdout: '', exitCode: 1, stderr: 'boom' });
    await expect(h.provider.complete(req)).rejects.toBeInstanceOf(ProviderError);
    expect(existsSync(h.seen[0]!.cwd)).toBe(false);
  });

  it('missing structured_output is a FormatError (with usage attached)', async () => {
    const h = harness({ stdout: ok({ structured_output: undefined, result: 'free text' }) });
    const err = await h.provider.complete(req).catch((e) => e);
    expect(err).toBeInstanceOf(FormatError);
    expect((err as FormatError).partial?.usage.inputTokens).toBe(100);
  });

  it('non-JSON stdout on exit 0 is a FormatError', async () => {
    const h = harness({ stdout: 'not json' });
    await expect(h.provider.complete(req)).rejects.toBeInstanceOf(FormatError);
  });

  it('maps rate limit / overloaded to RateLimitError', async () => {
    for (const body of [
      { stdout: JSON.stringify({ is_error: true, api_error_status: 429, result: 'rate_limit_error' }), exitCode: 1 },
      { stdout: JSON.stringify({ is_error: true, result: 'API Error: overloaded_error' }), exitCode: 0 },
      { stdout: '', stderr: 'Error: Overloaded', exitCode: 1 },
      { stdout: JSON.stringify({ is_error: true, api_error_status: 529, result: 'x' }), exitCode: 1 },
    ]) {
      await expect(harness(body).provider.complete(req)).rejects.toBeInstanceOf(RateLimitError);
    }
  });

  it('maps usage-limit text to UsageLimitError with resetAt when parseable', async () => {
    const reset = Math.floor(Date.UTC(2026, 11, 14, 18, 0, 0) / 1000);
    const h = harness({ stdout: JSON.stringify({ is_error: true, result: `Claude AI usage limit reached|${reset}` }), exitCode: 1 });
    const err = await h.provider.complete(req).catch((e) => e);
    expect(err).toBeInstanceOf(UsageLimitError);
    expect((err as UsageLimitError).resetAt?.toISOString()).toBe('2026-12-14T18:00:00.000Z');
    const h2 = harness({ stdout: JSON.stringify({ is_error: true, result: "You've hit your limit" }), stderr: 'limit reached', exitCode: 1 });
    const e2 = await h2.provider.complete(req).catch((e) => e);
    expect(e2).toBeInstanceOf(UsageLimitError);
    expect((e2 as UsageLimitError).resetAt).toBeUndefined();
  });

  it('usage limit wins over rate_limit wording', async () => {
    const h = harness({ stdout: JSON.stringify({ is_error: true, api_error_status: 429, result: 'rate_limit: usage limit reached, resets 3pm' }), exitCode: 1 });
    await expect(h.provider.complete(req)).rejects.toBeInstanceOf(UsageLimitError);
  });

  it('other non-zero exits are plain ProviderError', async () => {
    const err = await harness({ stdout: '', stderr: 'segfault', exitCode: 139 }).provider.complete(req).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err).not.toBeInstanceOf(RateLimitError);
  });

  it('throws before spawning when the system prompt is over 200 KB', async () => {
    const h = harness({ stdout: ok() });
    await expect(h.provider.complete({ ...req, system: 'x'.repeat(200 * 1024 + 1) })).rejects.toThrow(/200|argv/);
    expect(h.seen).toHaveLength(0);
  });
});

describe('parseResetAt', () => {
  it('parses epoch, ISO and clock formats', () => {
    expect(parseResetAt('limit|1800000000')?.getTime()).toBe(1800000000 * 1000);
    expect(parseResetAt('resets at 2026-12-14T18:00:00Z')?.toISOString()).toBe('2026-12-14T18:00:00.000Z');
    const d = parseResetAt('resets 3pm', new Date(2026, 11, 14, 10, 0, 0))!;
    expect([d.getDate(), d.getHours()]).toEqual([14, 15]);
    const next = parseResetAt('resets 3pm', new Date(2026, 11, 14, 16, 0, 0))!;
    expect(next.getDate()).toBe(15);
    expect(parseResetAt('no time here')).toBeUndefined();
  });
});

describe('withBackoff', () => {
  const base = { maxRetries: 3, baseMs: 100, factor: 2, maxMs: 1000, jitter: 0 };
  it('retries RateLimitError with exponential delays', async () => {
    const delays: number[] = [];
    let n = 0;
    const r = await withBackoff(async () => {
      if (++n < 4) throw new RateLimitError('429');
      return 'done';
    }, { ...base, sleep: async (ms) => void delays.push(ms) });
    expect(r).toBe('done');
    expect(delays).toEqual([100, 200, 400]);
  });
  it('gives up after maxRetries and never retries a usage limit', async () => {
    let n = 0;
    await expect(withBackoff(async () => { n++; throw new RateLimitError('x'); }, { ...base, sleep: async () => {} })).rejects.toBeInstanceOf(RateLimitError);
    expect(n).toBe(4);
    let m = 0;
    await expect(withBackoff(async () => { m++; throw new UsageLimitError('x'); }, { ...base, sleep: async () => {} })).rejects.toBeInstanceOf(UsageLimitError);
    expect(m).toBe(1);
  });
  it('caps the delay at maxMs', async () => {
    const delays: number[] = [];
    let n = 0;
    await withBackoff(async () => { if (++n < 4) throw new RateLimitError('x'); }, { ...base, maxMs: 150, sleep: async (ms) => void delays.push(ms) });
    expect(delays).toEqual([100, 150, 150]);
  });
});
