import type { TokenUsage } from '../../../../config.js';

export type { TokenUsage };

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface CompleteRequest {
  system: string;
  /** Either a single prompt or a message list. Providers are stateless: callers serialise history. */
  prompt?: string;
  messages?: ChatMessage[];
  /** JSON Schema; the top level must be an object. */
  jsonSchema: Record<string, unknown>;
  model: string;
  signal?: AbortSignal;
}

export interface CompleteResult {
  /** Parsed structured output, or null if the provider returned none. */
  structured: unknown | null;
  rawText: string;
  usage: TokenUsage;
  /** Estimated list-price cost in USD. */
  costUsd: number;
  model: string;
  latencyMs: number;
  provider: string;
}

export interface LlmProvider {
  readonly name: string;
  complete(req: CompleteRequest): Promise<CompleteResult>;
}

export class ProviderError extends Error {
  override name = 'ProviderError';
  constructor(
    message: string,
    readonly detail?: { exitCode?: number | null; status?: number; stderr?: string },
  ) {
    super(message);
  }
}

/** Transient: rate limited or overloaded. Callers back off and retry. */
export class RateLimitError extends ProviderError {
  override name = 'RateLimitError';
  constructor(
    message: string,
    detail?: { exitCode?: number | null; status?: number; stderr?: string },
    readonly retryAfterMs?: number,
  ) {
    super(message, detail);
  }
}

/** Subscription/usage window exhausted. Callers checkpoint and stop. */
export class UsageLimitError extends ProviderError {
  override name = 'UsageLimitError';
  constructor(
    message: string,
    readonly resetAt?: Date,
    detail?: { exitCode?: number | null; status?: number; stderr?: string },
  ) {
    super(message, detail);
  }
}

/** The model answered but not in the required structured shape. */
export class FormatError extends ProviderError {
  override name = 'FormatError';
  constructor(
    message: string,
    readonly rawText: string = '',
    readonly partial?: Pick<CompleteResult, 'usage' | 'costUsd' | 'latencyMs' | 'model' | 'provider'>,
  ) {
    super(message);
  }
}

/** Flatten a request into one prompt string. */
export function requestToPrompt(req: Pick<CompleteRequest, 'prompt' | 'messages'>): string {
  if (req.messages && req.messages.length > 0) {
    const parts = req.messages.map((m) => `[${m.role === 'user' ? 'USER' : 'ASSISTANT'}]\n${m.content}`);
    if (req.prompt) parts.push(`[USER]\n${req.prompt}`);
    return parts.join('\n\n');
  }
  return req.prompt ?? '';
}

export const zeroUsage = (): TokenUsage => ({ inputTokens: 0, outputTokens: 0, cacheRead: 0, cacheWrite: 0 });

export interface BackoffOptions {
  maxRetries: number;
  baseMs: number;
  factor: number;
  maxMs: number;
  jitter: number;
  /** Injected for tests. */
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  onRetry?: (attempt: number, delayMs: number, err: RateLimitError) => void;
}

/**
 * Retry `fn` on RateLimitError with exponential backoff. UsageLimitError and everything
 * else propagate immediately.
 */
export async function withBackoff<T>(fn: () => Promise<T>, opts: BackoffOptions): Promise<T> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const random = opts.random ?? Math.random;
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (!(err instanceof RateLimitError) || attempt >= opts.maxRetries) throw err;
      const exp = Math.min(opts.maxMs, opts.baseMs * opts.factor ** attempt);
      const base = err.retryAfterMs !== undefined ? Math.max(exp, err.retryAfterMs) : exp;
      const delay = Math.round(base * (1 + opts.jitter * (random() * 2 - 1)));
      opts.onRetry?.(attempt + 1, delay, err);
      await sleep(delay);
    }
  }
}
