import { ClaudeCliProvider } from './claude-cli.js';
import { FakeProvider } from './fake.js';
import type { LlmProvider } from './provider.js';

export * from './provider.js';
export { ClaudeCliProvider, buildArgs, parseResetAt, defaultSpawn } from './claude-cli.js';
export type { SpawnFn, SpawnOptions, SpawnResult, ClaudeCliOptions } from './claude-cli.js';
export { FakeProvider } from './fake.js';
export { AnthropicApiProvider } from './anthropic-api.js';

/** Real CLI only when RUN_OK=1; otherwise a (empty-script) fake. */
export function providerFromEnv(env: NodeJS.ProcessEnv = process.env): LlmProvider {
  if (env['RUN_OK'] === '1') return new ClaudeCliProvider();
  return new FakeProvider([]);
}
