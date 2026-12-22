import {
  zeroUsage,
  type CompleteRequest,
  type CompleteResult,
  type LlmProvider,
} from './provider.js';

export type FakeScript =
  | Array<unknown | ((req: CompleteRequest) => unknown)>
  | ((req: CompleteRequest, callIndex: number) => unknown);

/**
 * Scripted provider for tests. Each response is the structured object (or a function of the
 * request). Returning `null` simulates a missing structured output; returning an Error throws it.
 * Costs $0, no network.
 */
export class FakeProvider implements LlmProvider {
  readonly name = 'fake';
  readonly calls: CompleteRequest[] = [];

  constructor(private readonly script: FakeScript = []) {}

  async complete(req: CompleteRequest): Promise<CompleteResult> {
    const i = this.calls.length;
    this.calls.push(req);
    let out: unknown;
    if (typeof this.script === 'function') {
      out = this.script(req, i);
    } else {
      if (i >= this.script.length) throw new Error(`FakeProvider: script exhausted at call ${i}`);
      const item = this.script[i];
      out = typeof item === 'function' ? (item as (r: CompleteRequest) => unknown)(req) : item;
    }
    if (out instanceof Error) throw out;
    return {
      structured: out ?? null,
      rawText: out == null ? '' : JSON.stringify(out),
      usage: { ...zeroUsage(), inputTokens: 10, outputTokens: 5 },
      costUsd: 0,
      model: req.model,
      latencyMs: 0,
      provider: this.name,
    };
  }
}
