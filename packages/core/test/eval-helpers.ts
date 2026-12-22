import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from '../src/agent/events.js';
import type { BenchQuestion } from '../src/data/types.js';
import { demoBehaviors } from '../src/eval/fixture-run.js';
import { scriptedDecision } from '../src/eval/fakes.js';
import { loadPlaybook } from '../src/playbook/index.js';
import { DbPool } from '../src/setups/common.js';
import { defaultRunConfig, type RunConfig, type SetupContext } from '../src/setups/types.js';
import type { DecisionProvider } from '../src/decision/provider.js';
import type { LlmProvider } from '../src/llm/provider.js';
import { makeFixtureDb, type FixtureDb } from './fixtures/make-db.js';

export interface Env {
  fx: FixtureDb;
  pool: DbPool;
  questions: BenchQuestion[];
  tmp: string;
  cleanup(): Promise<void>;
}

export function makeEnv(): Env {
  const fx = makeFixtureDb();
  const pool = new DbPool();
  const tmp = mkdtempSync(join(tmpdir(), 'narrow-sql-run-'));
  const questions: BenchQuestion[] = demoBehaviors().questions.map((g, i) => ({
    id: `fixture:${String(i + 1).padStart(2, '0')}`,
    source: 'fixture',
    dbId: 'shop',
    dbPath: fx.path,
    question: g.q,
    evidence: g.evidence ?? '',
    goldSql: g.sql,
    difficulty: g.difficulty,
  }));
  return {
    fx,
    pool,
    questions,
    tmp,
    cleanup: async () => {
      await pool.close();
      fx.cleanup();
      rmSync(tmp, { recursive: true, force: true });
    },
  };
}

export const fastCfg = (o: Partial<RunConfig> = {}): RunConfig => defaultRunConfig({ backoff: { sleep: async () => {}, baseMs: 1 }, ...o });

export function makeCtx(env: Env, llm: LlmProvider, extra: Partial<SetupContext> & { decision?: DecisionProvider } = {}): SetupContext {
  return {
    llm,
    decision: extra.decision ?? scriptedDecision(),
    emitter: extra.emitter ?? new EventEmitter(),
    dbFor: (q) => env.pool.get(q),
    playbook: loadPlaybook(),
    cfg: extra.cfg ?? fastCfg(),
    ...(extra.session ? { session: extra.session } : {}),
  };
}
