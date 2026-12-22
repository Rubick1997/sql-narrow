import { describe, expect, it } from 'vitest';
import { actionJsonSchema } from '../src/agent/actions.js';
import { AnthropicApiProvider } from '../src/llm/anthropic-api.js';
import { FormatError, ProviderError, RateLimitError, type CompleteRequest } from '../src/llm/provider.js';
import { FakeProvider } from '../src/llm/fake.js';
import { providerFromEnv } from '../src/llm/index.js';
import { ClaudeCliProvider } from '../src/llm/claude-cli.js';

const req = { system: 'SYS', prompt: 'hi', jsonSchema: actionJsonSchema as unknown as Record<string, unknown>, model: 'claude-haiku-5-5' };

function mockFetch(status: number, body: unknown, headers: Record<string, string> = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
  }) as typeof fetch;
  return { f, calls };
}

describe('AnthropicApiProvider (mocked fetch)', () => {
  it('forces a tool call with the JSON schema and parses tool_use input', async () => {
    const { f, calls } = mockFetch(200, {
      model: 'claude-haiku-5-5',
      content: [{ type: 'tool_use', name: 'respond', input: { action: 'run_sql', sql: 'SELECT 1', purpose: 'p' } }],
      usage: { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    });
    const r = await new AnthropicApiProvider({ apiKey: 'k', fetch: f }).complete(req);
    expect(r.structured).toEqual({ action: 'run_sql', sql: 'SELECT 1', purpose: 'p' });
    expect(r.usage.inputTokens).toBe(1000);
    expect(r.costUsd).toBeCloseTo((1000 * 1 + 200 * 5) / 1e6);
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(calls[0]!.url).toBe('https://api.anthropic.com/v1/messages');
    expect(body.tool_choice).toEqual({ type: 'tool', name: 'respond' });
    expect(body.tools[0].input_schema.type).toBe('object');
    expect(body.system).toBe('SYS');
    expect((calls[0]!.init.headers as Record<string, string>)['x-api-key']).toBe('k');
  });
  it('maps 429 to RateLimitError (with retry-after) and other errors to ProviderError', async () => {
    const err = await new AnthropicApiProvider({ apiKey: 'k', fetch: mockFetch(429, 'slow down', { 'retry-after': '7' }).f }).complete(req).catch((e) => e);
    expect(err).toBeInstanceOf(RateLimitError);
    expect((err as RateLimitError).retryAfterMs).toBe(7000);
    await expect(new AnthropicApiProvider({ apiKey: 'k', fetch: mockFetch(400, 'bad').f }).complete(req)).rejects.toBeInstanceOf(ProviderError);
  });
  it('missing tool_use is a FormatError; missing key is a ProviderError', async () => {
    const f = mockFetch(200, { content: [{ type: 'text', text: 'hi' }], usage: {} }).f;
    await expect(new AnthropicApiProvider({ apiKey: 'k', fetch: f }).complete(req)).rejects.toBeInstanceOf(FormatError);
    const saved = process.env['ANTHROPIC_API_KEY'];
    delete process.env['ANTHROPIC_API_KEY'];
    await expect(new AnthropicApiProvider({ fetch: f }).complete(req)).rejects.toThrow(/ANTHROPIC_API_KEY/);
    if (saved) process.env['ANTHROPIC_API_KEY'] = saved;
  });
});

describe('FakeProvider and providerFromEnv', () => {
  it('replays a script, records calls, costs $0', async () => {
    const fake = new FakeProvider([{ a: 1 }, (r: CompleteRequest) => ({ echo: r.prompt })]);
    expect((await fake.complete(req)).structured).toEqual({ a: 1 });
    const second = await fake.complete(req);
    expect(second.structured).toEqual({ echo: 'hi' });
    expect(second.costUsd).toBe(0);
    expect(fake.calls).toHaveLength(2);
    await expect(fake.complete(req)).rejects.toThrow(/exhausted/);
  });
  it('can simulate a missing structured output and thrown errors', async () => {
    const fake = new FakeProvider([null, new RateLimitError('x')]);
    expect((await fake.complete(req)).structured).toBeNull();
    await expect(fake.complete(req)).rejects.toBeInstanceOf(RateLimitError);
  });
  it('uses the real CLI only when RUN_OK=1', () => {
    expect(providerFromEnv({})).toBeInstanceOf(FakeProvider);
    expect(providerFromEnv({ RUN_OK: '0' })).toBeInstanceOf(FakeProvider);
    expect(providerFromEnv({ RUN_OK: '1' })).toBeInstanceOf(ClaudeCliProvider);
  });
});
