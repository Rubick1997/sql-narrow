/**
 * Single place for model IDs, thresholds, limits and the price table.
 * Costs are client-side estimates at list price, not a bill.
 */
export const config = {
  models: {
    writer: 'claude-sonnet-5-5',
    decision: 'claude-haiku-5-5',
  },
  thresholds: {
    /** Pattern picker: select patterns scoring at or above this. */
    pick_at: 0.5,
    /** Gate: accept without escalation at or above this. */
    accept_at: 0.8,
    /** Gate: below this triggers a repair round; between reject_at and accept_at goes to the reviewer. */
    reject_at: 0.3,
    maxPatterns: 3,
  },
  agent: {
    maxSteps: 8,
    maxRepairs: 2,
    maxFormatRetries: 1,
  },
  explore: {
    maxRows: 20,
    maxBytes: 2048,
  },
  sql: {
    queryTimeoutMs: 10_000,
    /** Row cap for non-exploratory execution (final answer). */
    finalMaxRows: 100_000,
  },
  cli: {
    concurrency: 1,
    maxSystemPromptBytes: 200 * 1024,
    callTimeoutMs: 5 * 60_000,
  },
  backoff: {
    maxRetries: 5,
    baseMs: 2_000,
    factor: 2,
    maxMs: 120_000,
    jitter: 0.2,
  },
  session: {
    /** Setup A stops a session when the serialised history (plus reserve) would exceed this many chars. */
    contextBudgetChars: 600_000,
    /** Room kept free for the next question's own prompts. */
    contextReserveChars: 20_000,
    length: 40,
    fullSessions: 5,
  },
  eval: {
    seed: 20261214,
    decisionTimeoutMs: 60_000,
    pilotQuestions: 50,
    fullBird: 300,
    /** Gold SQL times out (>30 s) in `pnpm data:stats` (2026-12-14); excluded from sampling, see docs/NOTES.md. */
    excludeQuestionIds: ['bird:518', 'bird:701'] as readonly string[],
  },
  /** USD per million tokens. Label: estimated list price. */
  priceLabel: 'estimated list price',
  prices: {
    'claude-sonnet-5-5': { inPerMTok: 3, outPerMTok: 15, cacheReadPerMTok: 0.3, cacheWritePerMTok: 3.75 },
    'claude-haiku-5-5': { inPerMTok: 1, outPerMTok: 5, cacheReadPerMTok: 0.1, cacheWritePerMTok: 1.25 },
  } as Record<string, { inPerMTok: number; outPerMTok: number; cacheReadPerMTok: number; cacheWritePerMTok: number }>,
} as const;

export type Config = typeof config;

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheRead: number;
  cacheWrite: number;
}

export function estimateCostUsd(model: string, u: TokenUsage): number {
  const p = config.prices[model];
  if (!p) return 0;
  return (
    (u.inputTokens * p.inPerMTok +
      u.outputTokens * p.outPerMTok +
      u.cacheRead * p.cacheReadPerMTok +
      u.cacheWrite * p.cacheWritePerMTok) /
    1_000_000
  );
}
