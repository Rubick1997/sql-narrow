/**
 * Gemini Decisions API provider (POST v1beta/decisions, model gemini-decision-1).
 *
 * Adapted from the shadowmod project (fun-projects/shadowmod/src/providers/gemini.ts, same author).
 * Every question is a `noul` question, and the answer comes back in answers[key].noul.
 * The API clamps probabilities to 0.01..0.99.
 * A safety block (HTTP 400 with a safety error code) counts as "every question refused",
 * not as an error. HTTP 429/503 throw RateLimitError, so callers can back off with withBackoff().
 * Re-checked with a live call on 2026-12-14.
 */
import { ProviderError, RateLimitError } from '../llm/provider.js';
import type { DecisionOutput, DecisionProvider } from './provider.js';

const SAFETY_CODES = new Set(['safety', 'prohibited_content', 'blocklist', 'image_safety', 'content_blocked']);

export interface GeminiDecisionOptions {
  apiKey?: string;
  model?: string;
  baseUrl?: string;
  /** Estimated list price in $/MTok input; output tokens are 0 for decisions. */
  inputPricePerMTok?: number;
  fetch?: typeof fetch;
}

const clamp01 = (x: unknown): number | undefined =>
  typeof x === 'number' && Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : undefined;

export class GeminiDecisionProvider implements DecisionProvider {
  readonly name = 'gemini';
  readonly model: string;
  private readonly apiKey: string;
  private readonly url: string;
  private readonly price: number;
  private readonly fetchFn: typeof fetch;

  constructor(opts: GeminiDecisionOptions = {}) {
    const apiKey = opts.apiKey ?? process.env.GEMINI_API_KEY;
    if (!apiKey) throw new Error('GeminiDecisionProvider: GEMINI_API_KEY is not set');
    this.apiKey = apiKey;
    this.model = opts.model ?? 'gemini-decision-1';
    this.url = `${opts.baseUrl ?? 'https://generativelanguage.googleapis.com'}/v1beta/decisions`;
    this.price = opts.inputPricePerMTok ?? 0.1;
    this.fetchFn = opts.fetch ?? fetch;
  }

  async decide(input: Parameters<DecisionProvider['decide']>[0], questions: Parameters<DecisionProvider['decide']>[1], signal: AbortSignal): Promise<DecisionOutput> {
    const res = await this.fetchFn(this.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': this.apiKey },
      body: JSON.stringify({
        model: this.model,
        input: [{ type: 'text', text: JSON.stringify(input) }],
        // The API requires IDs matching [A-Za-z0-9_-]{1,64}; send q0..qN and map back.
        questions: Object.fromEntries(questions.map((q, i) => [`q${i}`, { type: 'noul', instructions: q.text }])),
      }),
      signal,
    });
    const text = await res.text();
    let json: any;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = text;
    }
    if (!res.ok) {
      if (res.status === 400 && SAFETY_CODES.has(json?.error?.code)) {
        return { probabilities: {}, refused: questions.map((q) => q.key), model: this.model };
      }
      const msg = `gemini ${res.status}: ${String(json?.error?.message ?? res.statusText).slice(0, 300)}`;
      if (res.status === 429 || res.status === 503) {
        const after = Number(res.headers.get('retry-after'));
        throw new RateLimitError(msg, { status: res.status }, Number.isFinite(after) && after > 0 ? after * 1000 : undefined);
      }
      throw new ProviderError(msg, { status: res.status });
    }
    const probabilities: Record<string, number> = {};
    const refused: string[] = [];
    for (const [i, q] of questions.entries()) {
      const a = json?.answers?.[`q${i}`];
      const p = a?.type === 'noul' ? clamp01(a.noul) : undefined;
      if (p === undefined) refused.push(q.key);
      else probabilities[q.key] = p;
    }
    const inputTokens = json?.usage?.total_input_tokens;
    return {
      probabilities,
      refused,
      model: this.model,
      usage: {
        inputTokens,
        outputTokens: json?.usage?.total_output_tokens,
        costUsd: typeof inputTokens === 'number' ? (inputTokens * this.price) / 1e6 : undefined,
      },
    };
  }
}
