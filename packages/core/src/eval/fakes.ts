import { fakeDecisionProvider } from '../decision/fake.js';
import type { DecisionInput, DecisionOutput, DecisionProvider, Question } from '../decision/provider.js';
import { FakeProvider } from '../llm/fake.js';
import type { CompleteRequest } from '../llm/provider.js';

/** What a scripted fake model does for one question. */
export interface FakeBehavior {
  /** SQL submitted on the first attempt. */
  first: string;
  /** SQL submitted after a rejection (rule violations or gate feedback). Defaults to `first`. */
  repair?: string;
  /** SQL the reviewer rewrites to; omitted means the reviewer accepts. */
  rewrite?: string;
  /** Tables the scout names. Default: none (the setup falls back to all tables). */
  scoutTables?: string[];
}

export type BehaviorFn = (questionText: string) => FakeBehavior;

export function lastQuestion(prompt: string): string {
  const all = [...prompt.matchAll(/Question:\s*([^\n]+)/g)];
  return all.length ? all[all.length - 1]![1]!.trim() : '';
}

/**
 * A FakeProvider that answers every call type (agent action, scout, reviewer) from a per-question
 * behaviour. It reads the request, so it works for any setup. Zero network, $0.
 */
export function scriptedLlm(behavior: BehaviorFn): FakeProvider {
  return new FakeProvider((req: CompleteRequest) => {
    const props = (req.jsonSchema['properties'] ?? {}) as Record<string, unknown>;
    const prompt = req.prompt ?? '';
    const b = behavior(lastQuestion(prompt));
    if ('verdict' in props) {
      return b.rewrite ? { verdict: 'rewrite', sql: b.rewrite, reason: 'fake reviewer rewrite' } : { verdict: 'accept', reason: 'fake reviewer accept' };
    }
    if ('columns' in props && 'reason' in props) {
      return { tables: b.scoutTables ?? [], columns: [], reason: 'fake scout' };
    }
    const marker = prompt.lastIndexOf('[USER]\nQuestion:');
    const segment = marker >= 0 ? prompt.slice(marker) : prompt;
    if (!segment.includes('[ASSISTANT]')) return { action: 'inspect_schema' };
    const repairing = /rejected|previous attempt/i.test(segment);
    return { action: 'final_answer', sql: repairing ? (b.repair ?? b.first) : b.first };
  });
}

/** A llm for dry runs without RUN_OK: inspects the schema once, then submits `SELECT 1`. */
export const plumbingLlm = (): FakeProvider => scriptedLlm(() => ({ first: 'SELECT 1' }));

/**
 * Fake decision provider: pattern questions use the word-overlap fake; the gate question is scored
 * from the SQL in its input (`AS unsure` -> 0.55, `SELECT 0` -> 0.1, anything else -> 0.95) so tests and
 * the demo can reach every gate branch.
 */
export function scriptedDecision(): DecisionProvider & { calls: number } {
  const base = fakeDecisionProvider({ fallback: 0.01 });
  const p = {
    name: 'fake',
    model: 'overlap-v1',
    calls: 0,
    async decide(input: DecisionInput, questions: Question[], signal: AbortSignal): Promise<DecisionOutput> {
      p.calls++;
      if (questions.length === 1 && questions[0]!.key.startsWith('gate.')) {
        const prob = /AS unsure/.test(input.text) ? 0.55 : /SELECT 0\b/.test(input.text) ? 0.1 : 0.95;
        return { probabilities: { [questions[0]!.key]: prob }, refused: [], model: 'overlap-v1', usage: { costUsd: 0 } };
      }
      return base.decide(input, questions, signal);
    },
  };
  return p;
}
