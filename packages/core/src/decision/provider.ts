/**
 * Decision-provider interface.
 *
 * Adapted from the shadowmod project (local copy at
 * fun-projects/shadowmod/src/types.ts, same author): `Question`, `Usage`, `DecisionOutput` and
 * `DecisionProvider` keep their shape. `DecisionInput` is generalised from
 * `{ post: { body, context } }` to `{ text, context? }`.
 */

/** A yes/no question asked of each input. */
export interface Question {
  /** Stable key, e.g. a pattern id or "gate.plausible". */
  key: string;
  /** One sentence; may refer to the input as "the text" and "the context". */
  text: string;
}

export interface DecisionInput {
  text: string;
  context?: string;
}

export interface Usage {
  inputTokens?: number;
  outputTokens?: number;
  /** Estimated list-price cost in USD. */
  costUsd?: number;
}

export interface DecisionOutput {
  /** Probability per answered question key, 0..1. */
  probabilities: Record<string, number>;
  /** Question keys the model refused to answer. */
  refused: string[];
  model: string;
  usage?: Usage;
}

export interface DecisionProvider {
  name: string;
  model: string;
  decide(input: DecisionInput, questions: Question[], signal: AbortSignal): Promise<DecisionOutput>;
}
