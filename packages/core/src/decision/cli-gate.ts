import { z } from 'zod';
import { config } from '../../../../config.js';
import type { LlmProvider } from '../llm/provider.js';
import { withBackoff } from '../llm/provider.js';
import type { DecisionInput, DecisionOutput, DecisionProvider, Question } from './provider.js';

export const DEFAULT_GATE_SYSTEM =
  'You are a calibrated yes/no classifier. For each numbered question, output the probability (0 to 1) that the ' +
  'answer is YES, given the input. Use the full range; 0.5 means genuinely unsure. Answer every question key. ' +
  'Reply only with the JSON object requested.';

export function gateSchema(keys: string[]): Record<string, unknown> {
  return {
    type: 'object',
    properties: {
      probabilities: {
        type: 'object',
        properties: Object.fromEntries(keys.map((k) => [k, { type: 'number', minimum: 0, maximum: 1 }])),
        required: keys,
        additionalProperties: false,
      },
    },
    required: ['probabilities'],
    additionalProperties: false,
  };
}

const Out = z.object({ probabilities: z.record(z.string(), z.number()) });

export interface CliGateOptions {
  /** Defaults to config.models.decision. */
  model?: string;
  system?: string;
  name?: string;
}

/** Decision provider backed by any LlmProvider (normally the Claude CLI) and a small model. One batched call. */
export class CliGateProvider implements DecisionProvider {
  readonly name: string;
  readonly model: string;
  private readonly system: string;

  constructor(private readonly llm: LlmProvider, opts: CliGateOptions = {}) {
    this.model = opts.model ?? config.models.decision;
    this.system = opts.system ?? DEFAULT_GATE_SYSTEM;
    this.name = opts.name ?? 'cli-gate';
  }

  async decide(input: DecisionInput, questions: Question[], signal: AbortSignal): Promise<DecisionOutput> {
    if (questions.length === 0) return { probabilities: {}, refused: [], model: this.model, usage: { costUsd: 0 } };
    const keys = questions.map((q) => q.key);
    const prompt = [
      `Input:\n${input.text}`,
      input.context ? `Context:\n${input.context}` : '',
      `Questions (answer each by key):\n${questions.map((q, i) => `${i + 1}. [${q.key}] ${q.text}`).join('\n')}`,
    ]
      .filter(Boolean)
      .join('\n\n');
    const res = await withBackoff(
      () => this.llm.complete({ system: this.system, prompt, jsonSchema: gateSchema(keys), model: this.model, signal }),
      config.backoff,
    );
    const parsed = Out.safeParse(res.structured);
    const probabilities: Record<string, number> = {};
    const refused: string[] = [];
    for (const k of keys) {
      const v = parsed.success ? parsed.data.probabilities[k] : undefined;
      if (typeof v === 'number' && Number.isFinite(v)) probabilities[k] = Math.min(1, Math.max(0, v));
      else refused.push(k);
    }
    return {
      probabilities,
      refused,
      model: res.model,
      usage: { inputTokens: res.usage.inputTokens, outputTokens: res.usage.outputTokens, costUsd: res.costUsd },
    };
  }
}
