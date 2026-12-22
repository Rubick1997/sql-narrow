import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EventEmitter } from '../src/agent/events.js';
import { scriptedDecision, scriptedLlm } from '../src/eval/fakes.js';
import { demoBehaviors, runDemo } from '../src/eval/fixture-run.js';
import { pilotPlan } from '../src/eval/plans.js';
import { runPilot } from '../src/eval/pilot.js';
import { buildRow, JsonlRecorder, readRows, rowsFile } from '../src/eval/record.js';
import { EXIT_STOPPED, readStopped, stoppedFile } from '../src/eval/resume.js';
import { exitCodeFor } from '../src/eval/cli.js';
import { runPlan, type RunPlan } from '../src/eval/run.js';
import { scoreAnswer } from '../src/eval/score.js';
import type { Session } from '../src/eval/sample.js';
import { formatReport, projectFullRun, summarize } from '../src/eval/summary.js';
import { FakeProvider } from '../src/llm/fake.js';
import { UsageLimitError, type CompleteRequest, type LlmProvider } from '../src/llm/provider.js';
import { makeFresh } from '../src/setups/b-fresh.js';
import { makeCtx, makeEnv, type Env } from './eval-helpers.js';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

let env: Env;
beforeAll(() => {
  env = makeEnv();
});
afterAll(async () => {
  await env.cleanup();
});
const { behavior } = demoBehaviors();

describe('scoreAnswer', () => {
  const score = async (gold: string, pred: string | null, failure?: 'max_steps' | 'format' | 'aborted' | 'no_answer') => {
    const db = await env.pool.get(env.questions[0]!);
    return scoreAnswer({ question: { goldSql: gold }, predictedSql: pred, failure, db, finalMaxRows: 1000 });
  };
  it('correct when the result sets match, regardless of aliases and (unordered) row order', async () => {
    const r = await score('SELECT name FROM users', 'SELECT u.name AS n FROM users u ORDER BY u.id DESC');
    expect(r).toMatchObject({ correct: true, errorCategory: null, invented: 0 });
  });
  it('wrong_result', async () => {
    const r = await score('SELECT COUNT(*) FROM users', 'SELECT COUNT(*) FROM products');
    expect(r).toMatchObject({ correct: false, errorCategory: 'wrong_result' });
    expect(r.reason).toBeTruthy();
  });
  it('exec_error with invented identifiers and violations by id', async () => {
    const r = await score('SELECT name FROM users', 'SELECT nme, foo FROM users');
    expect(r.correct).toBe(false);
    expect(r.errorCategory).toBe('exec_error');
    expect(r.invented).toBe(2);
    expect(r.inventedIdentifiers.sort()).toEqual(['foo', 'nme']);
    expect(r.violations['schema.exists']).toBe(2);
    expect(r.error).toMatch(/no such column/i);
  });
  it('is order-sensitive only when the gold has a top-level ORDER BY', async () => {
    const asc = 'SELECT name FROM users ORDER BY age ASC';
    const desc = 'SELECT name FROM users ORDER BY age DESC';
    expect((await score(asc, desc)).correct).toBe(false);
    expect((await score(asc, asc)).correct).toBe(true);
    expect((await score('SELECT name FROM users', desc)).correct).toBe(true);
    // ORDER BY only inside a subquery does not make the gold order-sensitive
    expect((await score('SELECT name FROM (SELECT name FROM users ORDER BY age ASC)', desc)).correct).toBe(true);
  });
  it('categorises missing answers', async () => {
    expect((await score('SELECT 1', null, 'max_steps')).errorCategory).toBe('max_steps');
    expect((await score('SELECT 1', null, 'format')).errorCategory).toBe('format');
    expect((await score('SELECT 1', null, 'no_answer')).errorCategory).toBe('no_answer');
    expect((await score('SELECT 1', null)).errorCategory).toBe('no_answer');
  });
  it('flags a broken gold query instead of blaming the answer', async () => {
    expect((await score('SELECT * FROM nowhere', 'SELECT 1')).errorCategory).toBe('gold_error');
  });
  it('counts non-schema rule violations by id', async () => {
    const r = await score('SELECT COUNT(*) FROM users', 'SELECT * FROM users LIMIT 1');
    expect(r.violations['select.star']).toBe(1);
    expect(r.violations['order.limit-without-order-by']).toBe(1);
  });
});

describe('recorder', () => {
  it('writes one JSON line per question with the full row shape', async () => {
    const q = env.questions[3]!;
    const emitter = new EventEmitter();
    const result = await (await import('../src/setups/d-specialist.js')).makeSpecialist().run(q, makeCtx(env, scriptedLlm(behavior), { emitter }));
    const db = await env.pool.get(q);
    const sc = await scoreAnswer({ question: q, predictedSql: result.predictedSql, db, finalMaxRows: 1000 });
    const row = buildRow(q, result, sc, { runId: 'r1', llmProvider: 'fake', decisionProvider: 'fake', decisionModel: 'overlap-v1', dataset: { name: 'd', version: '1', license: 'l', url: 'u' } });
    const rec = new JsonlRecorder(join(env.tmp, 'rec'));
    rec.append(row);
    rec.append({ ...row, questionId: 'other' });
    const file = rowsFile(join(env.tmp, 'rec'), 'D');
    const lines = readFileSync(file, 'utf8').trim().split('\n');
    expect(lines).toHaveLength(2);
    const parsed = JSON.parse(lines[0]!);
    for (const k of [
      'runId', 'setup', 'questionId', 'dbId', 'source', 'difficulty', 'position', 'sessionId', 'correct', 'predictedSql', 'goldSql', 'errorCategory',
      'invented', 'inventedIdentifiers', 'violations', 'steps', 'repairs', 'stages', 'gateProb', 'escalation', 'pickedPatterns',
      'tokensIn', 'tokensOut', 'tokensCacheRead', 'tokensCacheWrite', 'tokensTotal', 'estUsd', 'latencyMs', 'llmCalls', 'formatFailures',
      'model', 'llmProvider', 'decisionProvider', 'decisionModel', 'promptHash', 'playbookHash', 'dataset',
    ]) expect(parsed, k).toHaveProperty(k);
    expect(parsed).toMatchObject({ runId: 'r1', setup: 'D', questionId: q.id, dbId: 'shop', source: 'fixture', difficulty: 'simple', correct: true, position: null, sessionId: null, transcript: null });
    expect(parsed.tokensTotal).toBe(parsed.tokensIn + parsed.tokensOut + parsed.tokensCacheRead + parsed.tokensCacheWrite);
    expect(parsed.tokensTotal).toBeGreaterThan(0);
    expect(parsed.escalation).toEqual(['gate:reject', 'repair']);
    expect(parsed.stages.map((s: { stage: string }) => s.stage)).toContain('repair');
  });
  it('tokensTotal includes cache tokens; estUsd includes decision cost', async () => {
    const q = env.questions[0]!;
    const base = await makeFresh().run(q, makeCtx(env, scriptedLlm(behavior)));
    base.totals.cacheRead = 1000;
    base.totals.cacheWrite = 200;
    base.totals.costUsd = 0.5;
    base.decisionCostUsd = 0.01;
    const row = buildRow(q, base, { correct: true, errorCategory: null, invented: 0, inventedIdentifiers: [], violations: {} }, { runId: 'r', llmProvider: 'fake', decisionProvider: 'fake', decisionModel: 'm', dataset: null });
    expect(row.tokensTotal).toBe(base.totals.inputTokens + base.totals.outputTokens + 1200);
    expect(row.estUsd).toBeCloseTo(0.51);
    expect(row.stages).toBeNull();
  });
  it('readRows skips a corrupt trailing line', () => {
    const f = join(env.tmp, 'corrupt.jsonl');
    writeFileSync(f, '{"a":1}\n{"a":2}\n{"a":');
    expect(readRows(f)).toHaveLength(2);
    expect(readRows(join(env.tmp, 'missing.jsonl'))).toEqual([]);
  });
});

/** Wrap a provider so that call number `failAt` (1-based) throws a usage-limit error. */
function limitedLlm(inner: FakeProvider, failAt: number, resetAt: Date): LlmProvider & { n: number } {
  const p = {
    name: inner.name,
    n: 0,
    async complete(req: CompleteRequest) {
      p.n++;
      if (p.n === failAt) throw new UsageLimitError('Claude usage limit reached', resetAt);
      return inner.complete(req);
    },
  };
  return p;
}

function resumePlan(runsDir: string, runId: string): RunPlan {
  const qs = env.questions.slice(0, 4);
  const sessions: Session[] = [{ sessionId: 's1', dbId: 'shop', questions: qs }];
  return { runId, kind: 'test', setups: ['A', 'B'], questions: qs, sessions, seed: 1, runsDir };
}

describe('resume', () => {
  it('stops cleanly on a usage limit, writes STOPPED.json, and a rerun skips done rows and replays session history', async () => {
    const runId = 'resume-1';
    const resetAt = new Date('2026-12-15T09:00:00Z');
    // A: 2 calls per question (inspect + final). Fail on call 5 = first call of A position 3.
    const first = limitedLlm(scriptedLlm(behavior), 5, resetAt);
    const out1 = await runPlan(resumePlan(env.tmp, runId), { llm: first, decision: scriptedDecision() });
    expect(out1.stopped).not.toBeNull();
    const runDir = join(env.tmp, runId);
    const stopped = readStopped(runDir)!;
    expect(stopped.resetAt).toBe('2026-12-15T09:00:00.000Z');
    expect(stopped.kind).toBe('usage_limit');
    expect(stopped.setup).toBe('A');
    expect(stopped.questionId).toBe('fixture:03');
    expect(stopped.hint).toMatch(/resume after .* by re-running the same command/);
    expect(exitCodeFor(out1, () => {})).toBe(EXIT_STOPPED);
    expect(existsSync(stoppedFile(runDir))).toBe(true);
    expect(readRows(rowsFile(runDir, 'A')).map((r) => r.questionId)).toEqual(['fixture:01', 'fixture:02']);
    expect(existsSync(rowsFile(runDir, 'B'))).toBe(false);

    // Rerun with a healthy provider that records its prompts.
    const llm2 = scriptedLlm(behavior);
    const out2 = await runPlan(resumePlan(env.tmp, runId), { llm: llm2, decision: scriptedDecision() });
    expect(out2.stopped).toBeNull();
    expect(out2.skipped).toBe(2);
    expect(existsSync(stoppedFile(runDir))).toBe(false);
    expect(exitCodeFor(out2, () => {})).toBe(0);

    const a = readRows(rowsFile(runDir, 'A'));
    expect(a.map((r) => [r.position, r.questionId])).toEqual([[1, 'fixture:01'], [2, 'fixture:02'], [3, 'fixture:03'], [4, 'fixture:04']]);
    expect(new Set(a.map((r) => r.sessionId))).toEqual(new Set(['s1']));
    // The first prompt of the resumed run is position 3 and carries positions 1 and 2 (their SQL and results).
    const firstPrompt = llm2.calls[0]!.prompt!;
    expect(firstPrompt).toContain(env.questions[0]!.goldSql);
    expect(firstPrompt).toContain(env.questions[1]!.goldSql);
    expect(firstPrompt).toContain('Your final answer was executed');
    expect(firstPrompt.lastIndexOf(env.questions[2]!.question)).toBeGreaterThan(firstPrompt.lastIndexOf(env.questions[1]!.goldSql));
    expect(firstPrompt).not.toContain(env.questions[3]!.question);
    // 2 A questions x 2 calls + 4 B questions x 2 calls; nothing re-run
    expect(llm2.calls).toHaveLength(2 * 2 + 4 * 2);
    expect(readRows(rowsFile(runDir, 'B'))).toHaveLength(4);

    // A third run is a no-op.
    const llm3 = scriptedLlm(behavior);
    const out3 = await runPlan(resumePlan(env.tmp, runId), { llm: llm3, decision: scriptedDecision() });
    expect(out3.written).toBe(0);
    expect(out3.skipped).toBe(8);
    expect(llm3.calls).toHaveLength(0);
  });

  it('resumes B/C/D rows by question id, with a corrupt trailing line', async () => {
    const runId = 'resume-2';
    const plan: RunPlan = { ...resumePlan(env.tmp, runId), setups: ['B', 'D'], sessions: [] };
    const out1 = await runPlan(plan, { llm: limitedLlm(scriptedLlm(behavior), 9, new Date('2026-12-15T09:00:00Z')), decision: scriptedDecision() });
    expect(out1.stopped).not.toBeNull();
    const runDir = join(env.tmp, runId);
    appendFileSync(rowsFile(runDir, 'B'), '{"half":'); // a write cut off by the kill
    const doneB = readRows(rowsFile(runDir, 'B')).length;
    expect(doneB).toBe(4);
    const out2 = await runPlan(plan, { llm: scriptedLlm(behavior), decision: scriptedDecision() });
    expect(out2.stopped).toBeNull();
    for (const s of ['B', 'D']) {
      const ids = readRows(rowsFile(runDir, s)).map((r) => r.questionId);
      expect(ids.sort()).toEqual(['fixture:01', 'fixture:02', 'fixture:03', 'fixture:04']);
    }
  });

  it('refuses to resume a session whose stored rows do not match the plan, and fake/real mixing', async () => {
    const runId = 'resume-3';
    await runPlan({ ...resumePlan(env.tmp, runId), setups: ['A'] }, { llm: scriptedLlm(behavior), decision: scriptedDecision() });
    const other = resumePlan(env.tmp, runId);
    other.setups = ['A'];
    other.sessions = [{ sessionId: 's1', dbId: 'shop', questions: [...env.questions.slice(0, 4)].reverse() }];
    await expect(runPlan(other, { llm: scriptedLlm(behavior), decision: scriptedDecision() })).rejects.toThrow(/does not match the planned/);
    const real: LlmProvider = { name: 'claude-cli', complete: async () => { throw new Error('must not be called'); } };
    await expect(runPlan(resumePlan(env.tmp, runId), { llm: real, decision: scriptedDecision() })).rejects.toThrow(/fake and real rows must not mix/);
  });

  it('stops a session at the context budget, records the position, and does not retry it on resume', async () => {
    const runId = 'budget-1';
    const plan: RunPlan = { ...resumePlan(env.tmp, runId), setups: ['A'] };
    const deps = { llm: scriptedLlm(behavior), decision: scriptedDecision(), cfg: { contextBudgetChars: 1500, contextReserveChars: 300 } };
    const out = await runPlan(plan, deps);
    expect(out.sessionStops).toBe(1);
    const rows = readRows(rowsFile(join(env.tmp, runId), 'A'));
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThan(4);
    const stops = readFileSync(join(env.tmp, runId, 'A.session-stops.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(stops).toEqual([expect.objectContaining({ sessionId: 's1', position: rows.length + 1, reason: 'context_budget' })]);
    const llm2 = scriptedLlm(behavior);
    const out2 = await runPlan(plan, { ...deps, llm: llm2 });
    expect(out2.written).toBe(0);
    expect(llm2.calls).toHaveLength(0);
  });

  it('concurrency > 1 gives the same rows', async () => {
    const runId = 'conc-1';
    const plan: RunPlan = { ...resumePlan(env.tmp, runId), setups: ['B', 'C', 'D'] };
    const out = await runPlan(plan, { llm: scriptedLlm(behavior), decision: scriptedDecision(), concurrency: 3 });
    expect(out.written).toBe(12);
    for (const s of ['B', 'C', 'D']) expect(readRows(rowsFile(join(env.tmp, runId), s))).toHaveLength(4);
  });

  it('writes meta.json with config, providers, dataset and hashes', async () => {
    const runId = 'meta-1';
    await runPlan({ ...resumePlan(env.tmp, runId), setups: ['B'], dataset: { name: 'ds', version: '2', license: 'x', url: 'u' } }, { llm: scriptedLlm(behavior), decision: scriptedDecision() });
    const meta = JSON.parse(readFileSync(join(env.tmp, runId, 'meta.json'), 'utf8'));
    expect(meta).toMatchObject({ runId, llmProvider: 'fake', decisionProvider: 'fake', dataset: { name: 'ds' }, models: { writer: 'claude-sonnet-5-5' } });
    expect(meta.startedAt).toBeTruthy();
    expect(meta.config.thresholds.accept_at).toBe(0.8);
    expect(meta.setups[0].promptHash).toBe(makeFresh().promptHash);
    expect('gitSha' in meta).toBe(true);
  });
});

describe('demo', () => {
  it('runs every setup end to end and shows D ahead of B on the scripted behaviours', async () => {
    const res = await runDemo({ runsDir: env.tmp, runId: 'demo-t', log: () => {} });
    expect(res.outcome.stopped).toBeNull();
    const rows = res.plan.setups.flatMap((s) => readRows(rowsFile(res.outcome.runDir, s)));
    const stats = summarize(rows);
    const acc = Object.fromEntries(stats.map((s) => [s.setup, s]));
    expect(Object.keys(acc)).toEqual(['A', 'B', 'C', 'D', 'D-nopicker', 'D-nogate', 'D-nochecks']);
    expect(acc['A']!.n).toBe(8);
    expect(acc['B']!.n).toBe(12);
    expect(acc['D']!.accuracy).toBe(1);
    expect(acc['B']!.accuracy).toBeLessThan(acc['D']!.accuracy);
    expect(acc['D-nogate']!.accuracy).toBeLessThan(acc['D']!.accuracy);
    expect(acc['B']!.invented).toBeGreaterThan(0);
    expect(acc['D']!.invented).toBe(0);
    expect(res.report).toContain('estimated list price');
  });
});

describe('pilot', () => {
  it('plans 40 session questions from one db plus 10 extras; B/C/D run all 50', () => {
    const qs = Array.from({ length: 150 }, (_, i) => ({
      id: `bird:${i}`, source: 'bird' as const, dbId: i < 70 ? 'big' : i < 110 ? 'mid' : 'small', dbPath: '/x', question: `q${i}`, evidence: '', goldSql: 'SELECT 1',
      difficulty: ['simple', 'moderate', 'challenging'][i % 3]!,
    }));
    const plan = pilotPlan(qs, { runId: 'p', seed: 3 });
    expect(plan.setups).toEqual(['A', 'B', 'C', 'D']);
    expect(plan.sessions).toHaveLength(1);
    expect(plan.sessions[0]!.questions).toHaveLength(40);
    expect(new Set(plan.sessions[0]!.questions.map((q) => q.dbId)).size).toBe(1);
    expect(plan.questions).toHaveLength(50);
    expect(new Set(plan.questions.map((q) => q.id)).size).toBe(50);
    const sessionIds = new Set(plan.sessions[0]!.questions.map((q) => q.id));
    expect(plan.questions.slice(0, 40).every((q) => sessionIds.has(q.id))).toBe(true);
    expect(plan.questions.slice(40).some((q) => sessionIds.has(q.id))).toBe(false);
    // db filter
    const f = pilotPlan(qs, { runId: 'p', seed: 3, dbFilter: ['mid'] });
    expect(f.questions.every((q) => q.dbId === 'mid')).toBe(true);
    expect(() => pilotPlan(qs, { runId: 'p', dbFilter: ['nope'] })).toThrow();
  });

  it('without RUN_OK uses fakes under a -dryrun id and prints the report with a projection', async () => {
    const lines: string[] = [];
    const { outcome, exitCode } = await runPilot({ runId: 'pilot-t', runsDir: env.tmp, source: () => env.questions, env: {}, log: (s) => lines.push(s) });
    expect(exitCode).toBe(0);
    expect(outcome.runId).toBe('pilot-t-dryrun');
    const text = lines.join('\n');
    expect(text).toContain('RUN_OK is not 1');
    expect(text).toContain('Projection for the full run');
    expect(text).toContain('estimated list price');
    expect(text).toContain('Stopping here');
    const meta = JSON.parse(readFileSync(join(outcome.runDir, 'meta.json'), 'utf8'));
    expect(meta.llmProvider).toBe('fake');
  });

  it('projects the full run from measured per-question means', () => {
    const row = (setup: string, usd: number, ms: number, calls: number) => ({ setup, correct: true, estUsd: usd, latencyMs: ms, llmCalls: calls, decisionCalls: setup.startsWith('D') ? 2 : 0, invented: 0, tokensTotal: 100 }) as never;
    const stats = summarize([row('A', 0.1, 10_000, 2), row('B', 0.1, 10_000, 2), row('C', 0.2, 20_000, 2), row('D', 0.3, 30_000, 4)]);
    const p = projectFullRun(stats);
    const line = (s: string) => p.lines.find((l) => l.setup === s)!;
    expect(line('A').questions).toBe(200);
    expect(line('B').questions).toBe(340);
    expect(line('B').usd).toBeCloseTo(34);
    expect(line('D').calls).toBe(1360);
    expect(line('D-nogate').basis).toBe('from D');
    expect(line('D-nogate').usd).toBeCloseTo(line('D').usd);
    expect(p.hours).toBeCloseTo(p.lines.reduce((s, l) => s + l.hours, 0));
    expect(line('B').hours).toBeCloseTo((340 * 10) / 3600);
    expect(formatReport(stats, { projection: p })).toContain('TOTAL');
  });
});

describe('run-full guard', () => {
  const script = resolve(__dirname, '../src/eval/run-full.ts');
  const tsx = resolve(__dirname, '../../../node_modules/.bin/tsx');
  it('refuses without RUN_OK=1 and --approved', () => {
    const noEnv = spawnSync(tsx, [script, '--approved'], { env: { ...process.env, RUN_OK: '' }, encoding: 'utf8' });
    expect(noEnv.status).toBe(2);
    expect(noEnv.stderr).toContain('Refusing');
    const noFlag = spawnSync(tsx, [script], { env: { ...process.env, RUN_OK: '1' }, encoding: 'utf8' });
    expect(noFlag.status).toBe(2);
    expect(noFlag.stderr).toContain('Refusing');
  });
});
