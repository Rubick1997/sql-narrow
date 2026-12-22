import Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { actionJsonSchema, parseAction } from '../src/agent/actions.js';
import { EventEmitter, recordEvents } from '../src/agent/events.js';
import { rulesGate } from '../src/agent/gates.js';
import { runAgent, serializeTranscript, type AgentTools } from '../src/agent/loop.js';
import { attachPrinter } from '../src/agent/printer.js';
import { FakeProvider } from '../src/llm/fake.js';
import { RateLimitError, UsageLimitError } from '../src/llm/provider.js';
import { Sandbox } from '../src/sql/sandbox.js';
import { loadSchema, schemaSlice, tableList, type SchemaInfo } from '../src/sql/schema.js';
import { makeFixtureDb, type FixtureDb } from './fixtures/make-db.js';
import { readFileSync } from 'node:fs';

let fx: FixtureDb;
let sb: Sandbox;
let schema: SchemaInfo;
let tools: AgentTools;
beforeAll(() => {
  fx = makeFixtureDb();
  sb = new Sandbox(fx.path);
  schema = loadSchema(sb.db);
  tools = {
    inspectSchema: (t) => (t && t.length ? schemaSlice(schema, t) : tableList(schema)),
    runSql: (sql) => sb.tryQuery(sql, { maxRows: 21 }),
  };
});
afterAll(async () => {
  await sb.close();
  fx.cleanup();
});

const fastBackoff = { sleep: async () => {}, baseMs: 1 };

describe('actions', () => {
  it('has an object-only top-level JSON schema (no oneOf/anyOf)', () => {
    expect(actionJsonSchema.type).toBe('object');
    expect(JSON.stringify(actionJsonSchema)).not.toMatch(/oneOf|anyOf|allOf/);
  });
  it('validates per action', () => {
    expect(parseAction({ action: 'inspect_schema' }).ok).toBe(true);
    expect(parseAction({ action: 'inspect_schema', tables: ['users'] }).ok).toBe(true);
    expect(parseAction({ action: 'run_sql', sql: 'SELECT 1' }).ok).toBe(false); // purpose required
    expect(parseAction({ action: 'run_sql', sql: 'SELECT 1', purpose: 'p' }).ok).toBe(true);
    expect(parseAction({ action: 'final_answer' }).ok).toBe(false);
    expect(parseAction({ action: 'dance' }).ok).toBe(false);
    expect(parseAction(null).ok).toBe(false);
  });
});

describe('runAgent', () => {
  it('emits the expected event sequence: inspect -> run_sql -> final (violation) -> repair -> final', async () => {
    const provider = new FakeProvider([
      { action: 'inspect_schema', tables: ['users'] },
      { action: 'run_sql', sql: 'SELECT COUNT(*) FROM users', purpose: 'count users' },
      { action: 'final_answer', sql: 'SELECT COUNT(*) FROM customers' },
      { action: 'final_answer', sql: 'SELECT COUNT(*) FROM users' },
    ]);
    const emitter = new EventEmitter();
    const events = recordEvents(emitter);
    const res = await runAgent({
      provider,
      system: 'sys',
      question: 'How many users?',
      tools,
      emitter,
      gate: rulesGate(schema, sb.db),
    });
    expect(res.finalSql).toBe('SELECT COUNT(*) FROM users');
    expect(res.steps).toBe(4);
    expect(res.repairs).toBe(1);
    expect(res.formatFailures).toBe(0);
    expect(events.map((e) => e.type)).toEqual([
      'run.started',
      'step.started', 'llm.request', 'llm.response',
      'step.started', 'llm.request', 'llm.response', 'sql.proposed', 'sql.executed',
      'step.started', 'llm.request', 'llm.response', 'sql.proposed', 'sql.checked', 'gate.checked',
      'step.started', 'llm.request', 'llm.response', 'sql.proposed', 'sql.checked', 'gate.checked', 'answer.submitted',
      'run.finished',
    ]);
    const checked = events.filter((e) => e.type === 'sql.checked');
    expect(checked[0]!.type === 'sql.checked' && checked[0]!.violations.some((v) => v.ruleId === 'schema.exists')).toBe(true);
    const gates = events.filter((e) => e.type === 'gate.checked');
    expect(gates.map((g) => g.type === 'gate.checked' && [g.ok, g.willRepair])).toEqual([[false, true], [true, false]]);
    // The repair feedback reaches the model as a tool result in the next prompt.
    expect(provider.calls[3]!.prompt).toContain('no such table: customers');
    expect(provider.calls[3]!.prompt).toContain('[TOOL RESULT]');
    expect(res.totals.llmCalls).toBe(4);
    expect(res.transcript.map((t) => t.role)).toEqual(['user', 'assistant', 'tool', 'assistant', 'tool', 'assistant', 'tool', 'assistant']);
  });

  it('stops repairing after maxRepairs and submits with unresolved violations', async () => {
    const bad = { action: 'final_answer', sql: 'SELECT x FROM nope' };
    const provider = new FakeProvider([bad, bad, bad]);
    const emitter = new EventEmitter();
    const events = recordEvents(emitter);
    const res = await runAgent({ provider, system: 's', question: 'q', tools, emitter, gate: rulesGate(schema, sb.db), limits: { maxRepairs: 2 } });
    expect(res.repairs).toBe(2);
    expect(res.finalSql).toBe('SELECT x FROM nope');
    expect(res.unresolvedViolations).toBeGreaterThan(0);
    expect(events.at(-2)).toMatchObject({ type: 'answer.submitted' });
  });

  it('retries once on a format failure, then fails', async () => {
    const emitter = new EventEmitter();
    const events = recordEvents(emitter);
    const ok = await runAgent({ provider: new FakeProvider([null, { action: 'final_answer', sql: 'SELECT 1' }]), system: 's', question: 'q', tools, emitter });
    expect(ok.finalSql).toBe('SELECT 1');
    expect(ok.formatFailures).toBe(1);
    expect(events.filter((e) => e.type === 'llm.response').map((e) => e.type === 'llm.response' && e.formatOk)).toEqual([false, true]);

    const emitter2 = new EventEmitter();
    const ev2 = recordEvents(emitter2);
    const failed = await runAgent({ provider: new FakeProvider([null, { action: 'nope' }]), system: 's', question: 'q', tools, emitter: emitter2 });
    expect(failed.finalSql).toBeNull();
    expect(failed.failure).toBe('format');
    expect(failed.formatFailures).toBe(2);
    expect(ev2.at(-1)).toMatchObject({ type: 'run.failed', reason: 'format' });
    expect(ev2.some((e) => e.type === 'run.finished')).toBe(false);
  });

  it('fails with max_steps when the model never answers', async () => {
    const emitter = new EventEmitter();
    const events = recordEvents(emitter);
    const res = await runAgent({ provider: new FakeProvider(() => ({ action: 'inspect_schema' })), system: 's', question: 'q', tools, emitter, limits: { maxSteps: 3 } });
    expect(res.failure).toBe('max_steps');
    expect(res.steps).toBe(3);
    expect(events.at(-1)).toMatchObject({ type: 'run.failed', reason: 'max_steps' });
  });

  it('reports SQL errors and truncates exploratory results to 20 rows / 2KB', async () => {
    const provider = new FakeProvider([
      { action: 'run_sql', sql: 'SELECT nope FROM users', purpose: 'p' },
      { action: 'run_sql', sql: 'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c LIMIT 100) SELECT x FROM c', purpose: 'many' },
      { action: 'final_answer', sql: 'SELECT 1' },
    ]);
    const res = await runAgent({ provider, system: 's', question: 'q', tools, emitter: new EventEmitter() });
    const toolMsgs = res.transcript.filter((t) => t.role === 'tool').map((t) => t.content);
    expect(toolMsgs[0]).toMatch(/^ERROR: .*no such column/);
    expect(toolMsgs[1]!.split('\n').length).toBeLessThanOrEqual(23);
    expect(toolMsgs[1]).toMatch(/truncated/);
  });

  it('serialises history (setup A) into every prompt and returns the transcript for the next question', async () => {
    const p1 = new FakeProvider([{ action: 'final_answer', sql: 'SELECT 1' }]);
    const r1 = await runAgent({ provider: p1, system: 's', question: 'first?', tools, emitter: new EventEmitter() });
    const p2 = new FakeProvider([{ action: 'final_answer', sql: 'SELECT 2' }]);
    await runAgent({ provider: p2, system: 's', question: 'second?', tools, emitter: new EventEmitter(), history: r1.transcript });
    const prompt = p2.calls[0]!.prompt!;
    expect(prompt.indexOf('first?')).toBeGreaterThan(-1);
    expect(prompt.indexOf('first?')).toBeLessThan(prompt.indexOf('second?'));
    expect(prompt).toContain(serializeTranscript(r1.transcript));
    expect(p2.calls[0]!.messages).toBeUndefined();
  });

  it('emits run.failed and rethrows provider errors (usage limit; rate limit after backoff)', async () => {
    const emitter = new EventEmitter();
    const events = recordEvents(emitter);
    await expect(runAgent({ provider: new FakeProvider([new UsageLimitError('limit', new Date(0))]), system: 's', question: 'q', tools, emitter })).rejects.toBeInstanceOf(UsageLimitError);
    expect(events.at(-1)).toMatchObject({ type: 'run.failed', reason: 'provider_error' });

    const rl = new FakeProvider([new RateLimitError('429'), { action: 'final_answer', sql: 'SELECT 1' }]);
    const res = await runAgent({ provider: rl, system: 's', question: 'q', tools, emitter: new EventEmitter(), limits: { backoff: fastBackoff } });
    expect(res.finalSql).toBe('SELECT 1');
  });

  it('never uses console.* in the loop (printer is the only place)', () => {
    for (const f of ['loop.ts', 'events.ts', 'actions.ts', 'gates.ts', 'format.ts']) {
      expect(readFileSync(new URL(`../src/agent/${f}`, import.meta.url), 'utf8'), f).not.toMatch(/console\.\w+\(/);
    }
  });

  it('printer subscribes to events and prints lines', async () => {
    const lines: string[] = [];
    const emitter = new EventEmitter();
    attachPrinter(emitter, (l) => lines.push(l));
    await runAgent({ provider: new FakeProvider([{ action: 'final_answer', sql: 'SELECT 1' }]), system: 's', question: 'q?', tools, emitter });
    expect(lines[0]).toBe('> q?');
    expect(lines.some((l) => l.startsWith('= done'))).toBe(true);
  });
});

void Database;
