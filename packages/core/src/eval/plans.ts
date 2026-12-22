import { config } from '../../../../config.js';
import type { BenchQuestion } from '../data/types.js';
import type { RunPlan } from './run.js';
import { sessionsFor, stratifiedSample } from './sample.js';

export interface PilotOptions {
  runId: string;
  seed?: number;
  /** Keep only these dbIds (exact match). */
  dbFilter?: string[];
  runsDir?: string;
  total?: number;
  sessionLength?: number;
}

/**
 * Pilot: 50 questions. Setup A = one session of 40 from one db; 10 more questions (stratified)
 * are for B/C/D only. B/C/D run all 50 (the 40 session questions plus the 10 extras).
 */
export function pilotPlan(questions: readonly BenchQuestion[], o: PilotOptions): RunPlan {
  const seed = o.seed ?? config.eval.seed;
  const total = o.total ?? config.eval.pilotQuestions;
  const length = o.sessionLength ?? config.session.length;
  const usable = questions.filter((q) => !config.eval.excludeQuestionIds.includes(q.id));
  const pool = o.dbFilter?.length ? usable.filter((q) => o.dbFilter!.includes(q.dbId)) : usable;
  if (pool.length === 0) throw new Error('no questions left after the db filter');
  const sessions = sessionsFor(pool, { sessions: 1, length, seed });
  const inSession = new Set(sessions.flatMap((s) => s.questions.map((q) => q.id)));
  const extras = stratifiedSample(
    pool.filter((q) => !inSession.has(q.id)),
    Math.max(0, total - inSession.size),
    seed,
  );
  return {
    runId: o.runId,
    kind: 'pilot',
    setups: ['A', 'B', 'C', 'D'],
    questions: [...sessions.flatMap((s) => s.questions), ...extras],
    sessions,
    seed,
    ...(o.runsDir ? { runsDir: o.runsDir } : {}),
  };
}

export interface FullOptions {
  runId: string;
  seed?: number;
  birdN?: number;
  sessions?: number;
  sessionLength?: number;
  runsDir?: string;
}

/**
 * Full run: A = 5 sessions x 40 (each one db, different shuffles) drawn from the BIRD pool; B/C/D and
 * the three D ablations run `birdN` BIRD questions (the A session questions plus a stratified fill,
 * so A is paired with B/C/D) and every custom question.
 */
export function fullPlan(allBird: readonly BenchQuestion[], custom: readonly BenchQuestion[], o: FullOptions): RunPlan {
  const bird = allBird.filter((q) => !config.eval.excludeQuestionIds.includes(q.id));
  const seed = o.seed ?? config.eval.seed;
  const birdN = o.birdN ?? config.eval.fullBird;
  const sessions = sessionsFor(bird, { sessions: o.sessions ?? config.session.fullSessions, length: o.sessionLength ?? config.session.length, seed });
  const inSession = new Map<string, BenchQuestion>();
  for (const s of sessions) for (const q of s.questions) inSession.set(q.id, q);
  const fill = stratifiedSample(
    bird.filter((q) => !inSession.has(q.id)),
    Math.max(0, birdN - inSession.size),
    seed,
  );
  return {
    runId: o.runId,
    kind: 'full',
    setups: ['A', 'B', 'C', 'D', 'D-nopicker', 'D-nogate', 'D-nochecks'],
    questions: [...inSession.values(), ...fill, ...custom],
    sessions,
    seed,
    ...(o.runsDir ? { runsDir: o.runsDir } : {}),
  };
}
