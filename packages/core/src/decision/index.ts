import { ClaudeCliProvider } from '../llm/claude-cli.js';
import { CachedDecisionProvider } from './cache.js';
import { CliGateProvider } from './cli-gate.js';
import { fakeDecisionProvider } from './fake.js';
import { GeminiDecisionProvider } from './gemini.js';
import type { DecisionProvider } from './provider.js';

/**
 * Decision provider chosen by DECISION_PROVIDER: gemini | cli | fake. The default is gemini
 * when GEMINI_API_KEY is set, otherwise cli. Real providers are used only when RUN_OK=1;
 * otherwise this returns the fake. Real providers are always wrapped in the hash cache.
 */
export function decisionFromEnv(env: NodeJS.ProcessEnv = process.env): DecisionProvider {
  if (env['RUN_OK'] !== '1') return fakeDecisionProvider();
  const name = env['DECISION_PROVIDER'] ?? (env['GEMINI_API_KEY'] ? 'gemini' : 'cli');
  switch (name) {
    case 'gemini':
      return new CachedDecisionProvider(new GeminiDecisionProvider({ apiKey: env['GEMINI_API_KEY'] }));
    case 'cli':
      return new CachedDecisionProvider(new CliGateProvider(new ClaudeCliProvider()));
    case 'fake':
      return fakeDecisionProvider();
    default:
      throw new Error(`Unknown DECISION_PROVIDER ${name}`);
  }
}
