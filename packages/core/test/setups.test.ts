import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EventEmitter, recordEvents } from '../src/agent/events.js';
import { demoBehaviors } from '../src/eval/fixture-run.js';
import { scriptedDecision, scriptedLlm } from '../src/eval/fakes.js';
import { FakeProvider } from '../src/llm/fake.js';
import { loadPlaybook } from '../src/playbook/index.js';
import { makeLongSession } from '../src/setups/a-long-session.js';
import { makeFresh } from '../src/setups/b-fresh.js';
import { makePlaybook } from '../src/setups/c-playbook.js';
import { makeSpecialist, specialistName, splitGateTemplate, splitWriterTemplate } from '../src/setups/d-specialist.js';
import { loadPromptSource } from '../src/prompts.js';
import { fastCfg, makeCtx, makeEnv, type Env } from './eval-helpers.js';

let env: Env;
beforeAll(() => {
  env = makeEnv();
});
afterAll(async () => {
  await env.cleanup();
});

const { behavior } = demoBehaviors();
const q = (i: number) => env.questions[i - 1]!; // 1-based, matches fixture:NN
const stageNames = (r: { stages?: Array<{ stage: string }> }) => r.stages!.map((s) => s.stage);

describe('B fresh / C playbook', () => {
  it('emits the loop event sequence and uses a fresh prompt', async () => {
    const llm = scriptedLlm(behavior);
    const emitter = new EventEmitter();
    const events = recordEvents(emitter);
    const r = await makeFresh().run(q(1), makeCtx(env, llm, { emitter }));
    expect(events.map((e) => e.type)).toEqual([
      'run.started', 'step.started', 'llm.request', 'llm.response',
      'step.started', 'llm.request', 'llm.response',
      'sql.proposed', 'sql.checked', 'gate.checked', 'answer.submitted', 'run.finished',
    ]);
    expect(r.predictedSql).toBe(q(1).goldSql);
    expect(r.setup).toBe('B');
    expect(r.stages).toBeUndefined();
    expect(llm.calls[0]!.system).not.toContain('SQL rules');
    expect(llm.calls[0]!.prompt).toContain(q(1).question);
  });
  it('B and C differ only by the playbook in the system prompt', async () => {
    const lb = scriptedLlm(behavior);
    const lc = scriptedLlm(behavior);
    await makeFresh().run(q(2), makeCtx(env, lb));
    const rc = await makePlaybook().run(q(2), makeCtx(env, lc));
    expect(lb.calls[0]!.prompt).toBe(lc.calls[0]!.prompt);
    const pb = loadPlaybook();
    expect(lc.calls[0]!.system.startsWith(lb.calls[0]!.system)).toBe(true);
    for (const p of pb.patterns) expect(lc.calls[0]!.system).toContain(`### Pattern: ${p.id}`);
    expect(lc.calls[0]!.system).not.toContain('pg-latest-row-lateral');
    expect(rc.playbookHash).toBe(pb.hash);
    expect(rc.promptHash).not.toBe((await makeFresh().run(q(2), makeCtx(env, scriptedLlm(behavior)))).promptHash);
  });
  it('does not gate on rules: an invented table is submitted as is', async () => {
    const r = await makeFresh().run(q(5), makeCtx(env, scriptedLlm(behavior)));
    expect(r.predictedSql).toBe('SELECT COUNT(*) FROM customers');
    expect(r.repairs).toBe(0);
  });
});

describe('A long session', () => {
  it('serialises the session history into every prompt and keeps same prompt as B', async () => {
    const llm = scriptedLlm(behavior);
    const a = makeLongSession();
    expect(a.promptHash).toBe(makeFresh().promptHash);
    const r1 = await a.run(q(1), makeCtx(env, llm, { session: { sessionId: 's1', position: 1, history: [] } }));
    const history = [...r1.transcript];
    expect(history.at(-1)!.content).toContain('Your final answer was executed');
    const r2 = await a.run(q(2), makeCtx(env, llm, { session: { sessionId: 's1', position: 2, history } }));
    const second = llm.calls.at(-1)!.prompt!;
    expect(second).toContain(q(1).goldSql);
    expect(second).toContain(q(1).question);
    expect(r2.transcript[0]!.content).toContain(q(2).question);
    expect(r2.predictedSql).toBe(q(2).goldSql);
  });
  it('stops the session when the history nears the context budget', async () => {
    const llm = scriptedLlm(behavior);
    const history = [{ role: 'user' as const, content: 'x'.repeat(5000) }];
    const ctx = makeCtx(env, llm, { session: { sessionId: 's1', position: 7, history }, cfg: fastCfg({ contextBudgetChars: 5100, contextReserveChars: 500 }) });
    const r = await makeLongSession().run(q(3), ctx);
    expect(r.sessionStop).toMatchObject({ reason: 'context_budget' });
    expect(r.sessionStop!.historyChars).toBeGreaterThan(5000);
    expect(llm.calls).toHaveLength(0);
    // with room it runs
    const ok = await makeLongSession().run(q(3), makeCtx(env, llm, { session: { sessionId: 's1', position: 7, history }, cfg: fastCfg({ contextBudgetChars: 100000 }) }));
    expect(ok.sessionStop).toBeUndefined();
  });
  it('requires a session', async () => {
    await expect(makeLongSession().run(q(1), makeCtx(env, scriptedLlm(behavior)))).rejects.toThrow(/session/);
  });
});

describe('D specialist', () => {
  const stageEvents = (events: ReturnType<typeof recordEvents>) => events.filter((e) => e.type === 'stage.finished').map((e) => (e as { stage: string }).stage);

  it('accept path: scout, picker, writer, execute, gate', async () => {
    const emitter = new EventEmitter();
    const events = recordEvents(emitter);
    const decision = scriptedDecision();
    const r = await makeSpecialist().run(q(1), makeCtx(env, scriptedLlm(behavior), { emitter, decision }));
    expect(stageNames(r)).toEqual(['scout', 'picker', 'writer', 'execute', 'gate']);
    expect(stageEvents(events)).toEqual(stageNames(r));
    expect(r.escalation).toEqual(['gate:accept']);
    expect(r.gateProb).toBe(0.95);
    expect(r.predictedSql).toBe(q(1).goldSql);
    expect(r.decisionCalls).toBe(2);
    expect(decision.calls).toBe(2);
    expect(r.scout).toMatchObject({ fallbackAllTables: false, unknownTables: [] });
    expect(r.scout!.tables.sort()).toEqual(['orders', 'users']);
    expect(r.pickedPatterns!.length).toBeLessThanOrEqual(3);
    for (const s of r.stages!) expect(s.latencyMs).toBeGreaterThanOrEqual(0);
    expect(r.totals.llmCalls).toBe(3); // scout + inspect + final
  });
  it('writer sees only the picked patterns and the scouted slice', async () => {
    const llm = scriptedLlm(behavior);
    const r = await makeSpecialist().run(q(1), makeCtx(env, llm));
    const writerCall = llm.calls.find((c) => 'action' in ((c.jsonSchema['properties'] ?? {}) as object))!;
    const pb = loadPlaybook();
    for (const id of r.pickedPatterns!) expect(writerCall.system).toContain(`### Pattern: ${id}`);
    const notPicked = pb.patterns.filter((p) => !r.pickedPatterns!.includes(p.id));
    for (const p of notPicked) expect(writerCall.system).not.toContain(`### Pattern: ${p.id}`);
    expect(writerCall.prompt).toContain('CREATE TABLE users');
    expect(writerCall.prompt).not.toContain('CREATE TABLE products');
  });
  it('reject path: gate < reject_at -> one repair round with the gate feedback', async () => {
    const llm = scriptedLlm(behavior);
    const r = await makeSpecialist().run(q(4), makeCtx(env, llm));
    expect(stageNames(r)).toEqual(['scout', 'picker', 'writer', 'execute', 'gate', 'repair', 'execute', 'gate']);
    expect(r.escalation).toEqual(['gate:reject', 'repair']);
    expect(r.gateProb).toBe(0.1);
    expect(r.gateProbFinal).toBe(0.95);
    expect(r.predictedSql).toBe(q(4).goldSql);
    expect(r.repairs).toBe(1);
    const repairPrompt = llm.calls.at(-1)!.prompt!;
    expect(repairPrompt).toContain('Previous attempt');
    expect(repairPrompt).toContain('SELECT 0');
  });
  it('reviewer path: unsure -> reviewer accepts', async () => {
    const llm = scriptedLlm(behavior);
    const r = await makeSpecialist().run(q(6), makeCtx(env, llm));
    expect(stageNames(r)).toEqual(['scout', 'picker', 'writer', 'execute', 'gate', 'reviewer']);
    expect(r.escalation).toEqual(['gate:unsure', 'reviewer:accept']);
    expect(r.gateProb).toBe(0.55);
    expect(r.predictedSql).toContain('AS unsure');
    expect(llm.calls.at(-1)!.prompt).toContain('the gate was unsure');
  });
  it('reviewer path: unsure -> reviewer rewrites, the rewrite is executed and re-gated', async () => {
    const r = await makeSpecialist().run(q(12), makeCtx(env, scriptedLlm(behavior)));
    expect(stageNames(r)).toEqual(['scout', 'picker', 'writer', 'execute', 'gate', 'reviewer', 'execute', 'gate']);
    expect(r.escalation).toEqual(['gate:unsure', 'reviewer:rewrite']);
    expect(r.predictedSql).toBe(q(12).goldSql);
    expect(r.gateProbFinal).toBe(0.95);
  });
  it('a reviewer rewrite that does not execute is dropped', async () => {
    const b = (t: string) => (t === q(6).question ? { first: `SELECT * FROM (${q(6).goldSql}) AS unsure`, rewrite: 'SELECT nope FROM nowhere' } : behavior(t));
    const r = await makeSpecialist().run(q(6), makeCtx(env, scriptedLlm(b)));
    expect(r.escalation).toEqual(['gate:unsure', 'reviewer:rewrite-failed']);
    expect(r.predictedSql).toContain('AS unsure');
  });
  it('scout naming an unknown table falls back to all tables and records it', async () => {
    const r = await makeSpecialist().run(q(12), makeCtx(env, scriptedLlm(behavior)));
    expect(r.scout).toMatchObject({ fallbackAllTables: true, unknownTables: ['nonexistent_table'] });
    expect(r.scout!.tables.sort()).toEqual(['order_items', 'orders', 'products', 'users']);
  });
  it('scout format failure falls back to all tables and counts format failures', async () => {
    const llm = new FakeProvider((req) => {
      const props = (req.jsonSchema['properties'] ?? {}) as object;
      if ('columns' in props) return null;
      const seen = (req.prompt ?? '').includes('[ASSISTANT]');
      return seen ? { action: 'final_answer', sql: q(1).goldSql } : { action: 'inspect_schema' };
    });
    const r = await makeSpecialist().run(q(1), makeCtx(env, llm));
    expect(r.scout).toMatchObject({ fallbackAllTables: true });
    expect(r.formatFailures).toBe(2);
    expect(r.predictedSql).toBe(q(1).goldSql);
  });
  it('deterministic checks repair an invented table inside the writer (<= 2 repairs)', async () => {
    const r = await makeSpecialist().run(q(5), makeCtx(env, scriptedLlm(behavior)));
    expect(r.repairs).toBe(1);
    expect(r.predictedSql).toBe(q(5).goldSql);
    expect(r.escalation).toEqual(['gate:accept']);
  });

  it('names ablations', () => {
    expect(specialistName()).toBe('D');
    expect(specialistName({ noPicker: true })).toBe('D-nopicker');
    expect(specialistName({ noGate: true })).toBe('D-nogate');
    expect(specialistName({ noChecks: true })).toBe('D-nochecks');
    expect(specialistName({ noPicker: true, noChecks: true })).toBe('D-nopicker-nochecks');
  });
  it('D-nopicker gives the writer every pattern and skips the picker call', async () => {
    const decision = scriptedDecision();
    const llm = scriptedLlm(behavior);
    const r = await makeSpecialist({ noPicker: true }).run(q(1), makeCtx(env, llm, { decision }));
    const pb = loadPlaybook();
    expect(r.setup).toBe('D-nopicker');
    expect(stageNames(r)).toEqual(['scout', 'writer', 'execute', 'gate']);
    expect(r.pickedPatterns).toEqual(pb.patterns.map((p) => p.id));
    expect(decision.calls).toBe(1); // gate only
  });
  it('D-nogate stops after the writer: no execute, gate, repair or reviewer', async () => {
    const decision = scriptedDecision();
    const r = await makeSpecialist({ noGate: true }).run(q(4), makeCtx(env, scriptedLlm(behavior), { decision }));
    expect(r.setup).toBe('D-nogate');
    expect(stageNames(r)).toEqual(['scout', 'picker', 'writer']);
    expect(r.predictedSql).toBe('SELECT 0'); // wrong answer accepted: nothing checks it
    expect(r.escalation).toEqual([]);
    expect(r.gateProb).toBeUndefined();
    expect(decision.calls).toBe(1); // picker only
  });
  it('D-nochecks skips the rule gate: the invented table reaches the gate instead', async () => {
    const r = await makeSpecialist({ noChecks: true }).run(q(5), makeCtx(env, scriptedLlm(behavior)));
    expect(r.setup).toBe('D-nochecks');
    const writer = r.stages!.find((s) => s.stage === 'writer')!;
    expect(writer.detail).toMatchObject({ repairs: 0 });
    expect(r.escalation).toEqual(['gate:reject', 'repair']); // exec error -> gate probability 0
    expect(r.gateProb).toBe(0);
    expect(r.predictedSql).toBe(q(5).goldSql);
  });
  it('splits writer.md and gate.md templates', () => {
    const w = splitWriterTemplate(loadPromptSource('writer'));
    expect(w.system).toContain('{{playbook_header}}');
    expect(w.system).not.toContain('## System');
    expect(w.user).toContain('{{schema_slice}}');
    const g = splitGateTemplate(loadPromptSource('gate'));
    expect(g.question).toMatch(/plausibly answer/);
    expect(g.body).toContain('{{result_preview}}');
  });
});
