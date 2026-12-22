/**
 * Deterministic fake decision provider. Adapted from shadowmod's `src/providers/fake.ts`
 * (same author): same shape, but instead of keyword scorers for moderation it scores each
 * question by word overlap between the question text and the input, or by a scripted table.
 */
import type { DecisionOutput, DecisionProvider } from './provider.js';

export interface FakeDecisionOptions {
  delayMs?: number;
  /** Fixed probabilities by question key; wins over the overlap heuristic. */
  scripted?: Record<string, number>;
  /** Used for keys that are neither scripted nor overlap-scored. Default 0.01. */
  fallback?: number;
}

const STOP = new Set(['the', 'a', 'an', 'of', 'to', 'is', 'are', 'does', 'do', 'it', 'or', 'and', 'in', 'on', 'for', 'this', 'that', 'question', 'require', 'answering', 'compute']);
const words = (s: string) => new Set((s.toLowerCase().match(/[a-z]{3,}/g) ?? []).filter((w) => !STOP.has(w)));

export function fakeDecisionProvider(opts: FakeDecisionOptions = {}): DecisionProvider & { calls: number } {
  const p = {
    name: 'fake',
    model: 'overlap-v1',
    calls: 0,
    async decide(input: { text: string; context?: string }, questions: { key: string; text: string }[], signal: AbortSignal): Promise<DecisionOutput> {
      p.calls++;
      if (opts.delayMs) {
        await new Promise<void>((resolve, reject) => {
          const t = setTimeout(resolve, opts.delayMs);
          signal.addEventListener('abort', () => {
            clearTimeout(t);
            reject(signal.reason);
          });
        });
      }
      const have = words(`${input.text} ${input.context ?? ''}`);
      const probabilities: Record<string, number> = {};
      for (const q of questions) {
        const scripted = opts.scripted?.[q.key];
        if (scripted !== undefined) {
          probabilities[q.key] = scripted;
          continue;
        }
        const qw = [...words(q.text)];
        const hit = qw.filter((w) => have.has(w)).length;
        probabilities[q.key] = qw.length === 0 || hit === 0 ? (opts.fallback ?? 0.01) : Math.min(0.97, 0.3 + (0.67 * hit) / qw.length);
      }
      return { probabilities, refused: [], model: 'overlap-v1', usage: { costUsd: 0 } };
    },
  };
  return p;
}
