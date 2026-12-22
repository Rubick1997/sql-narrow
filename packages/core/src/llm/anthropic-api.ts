import { estimateCostUsd } from '../../../../config.js';
import {
  FormatError,
  ProviderError,
  RateLimitError,
  UsageLimitError,
  requestToPrompt,
  type CompleteRequest,
  type CompleteResult,
  type LlmProvider,
} from './provider.js';

export interface AnthropicApiOptions {
  apiKey?: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  maxTokens?: number;
}

const TOOL_NAME = 'respond';

/** Plain-fetch Messages API provider. A single forced tool carries the JSON schema as input_schema. */
export class AnthropicApiProvider implements LlmProvider {
  readonly name = 'anthropic-api';
  private readonly fetchFn: typeof fetch;
  private readonly baseUrl: string;
  private readonly maxTokens: number;

  constructor(private readonly opts: AnthropicApiOptions = {}) {
    this.fetchFn = opts.fetch ?? fetch;
    this.baseUrl = opts.baseUrl ?? 'https://api.anthropic.com';
    this.maxTokens = opts.maxTokens ?? 4096;
  }

  async complete(req: CompleteRequest): Promise<CompleteResult> {
    const apiKey = this.opts.apiKey ?? process.env['ANTHROPIC_API_KEY'];
    if (!apiKey) throw new ProviderError('ANTHROPIC_API_KEY is not set');
    const t0 = Date.now();
    const messages =
      req.messages && req.messages.length > 0
        ? [...req.messages, ...(req.prompt ? [{ role: 'user' as const, content: req.prompt }] : [])]
        : [{ role: 'user' as const, content: requestToPrompt(req) }];
    const body = {
      model: req.model,
      max_tokens: this.maxTokens,
      system: req.system,
      messages,
      tools: [{ name: TOOL_NAME, description: 'Return the structured answer.', input_schema: req.jsonSchema }],
      tool_choice: { type: 'tool', name: TOOL_NAME },
    };
    const init: RequestInit = {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(body),
    };
    if (req.signal) init.signal = req.signal;
    const res = await this.fetchFn(`${this.baseUrl}/v1/messages`, init);
    const text = await res.text();
    if (!res.ok) {
      const detail = { status: res.status, stderr: text.slice(0, 500) };
      if (res.status === 429 || res.status === 529 || res.status === 503) {
        const ra = Number(res.headers.get('retry-after'));
        throw new RateLimitError(`API ${res.status}: ${text.slice(0, 200)}`, detail, Number.isFinite(ra) && ra > 0 ? ra * 1000 : undefined);
      }
      if (/usage limit|limit reached/i.test(text)) throw new UsageLimitError(`API ${res.status}: ${text.slice(0, 200)}`, undefined, detail);
      throw new ProviderError(`API ${res.status}: ${text.slice(0, 200)}`, detail);
    }
    let json: {
      content?: Array<{ type: string; name?: string; input?: unknown; text?: string }>;
      usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
      model?: string;
    };
    try {
      json = JSON.parse(text);
    } catch {
      throw new FormatError('API response was not JSON', text);
    }
    const usage = {
      inputTokens: json.usage?.input_tokens ?? 0,
      outputTokens: json.usage?.output_tokens ?? 0,
      cacheRead: json.usage?.cache_read_input_tokens ?? 0,
      cacheWrite: json.usage?.cache_creation_input_tokens ?? 0,
    };
    const model = json.model ?? req.model;
    const costUsd = estimateCostUsd(model, usage) || estimateCostUsd(req.model, usage);
    const latencyMs = Date.now() - t0;
    const block = json.content?.find((c) => c.type === 'tool_use' && c.name === TOOL_NAME);
    const rawText = json.content?.map((c) => c.text ?? '').join('') ?? '';
    if (!block || block.input === undefined) {
      throw new FormatError('no tool_use block in API response', rawText || text, { usage, costUsd, latencyMs, model, provider: this.name });
    }
    return { structured: block.input, rawText: JSON.stringify(block.input), usage, costUsd, model, latencyMs, provider: this.name };
  }
}

