// One real CLI round-trip through the agent loop on the fixture DB. Needs RUN_OK=1.
import { readFileSync } from 'node:fs';
import { EventEmitter, recordEvents } from '../packages/core/src/agent/events.js';
import { rulesGate } from '../packages/core/src/agent/gates.js';
import { runAgent } from '../packages/core/src/agent/loop.js';
import { attachPrinter } from '../packages/core/src/agent/printer.js';
import { ClaudeCliProvider } from '../packages/core/src/llm/claude-cli.js';
import { Sandbox } from '../packages/core/src/sql/sandbox.js';
import { loadSchema, schemaSlice, tableList } from '../packages/core/src/sql/schema.js';
import { makeFixtureDb } from '../packages/core/test/fixtures/make-db.js';

if (process.env.RUN_OK !== '1') { console.error('Set RUN_OK=1 to make a real claude call.'); process.exit(1); }
const fx = makeFixtureDb();
const sb = new Sandbox(fx.path);
const schema = loadSchema(sb.db);
const emitter = new EventEmitter();
attachPrinter(emitter);
const events = recordEvents(emitter);
const res = await runAgent({
  provider: new ClaudeCliProvider(),
  limits: { model: process.env.SMOKE_MODEL ?? 'claude-haiku-5-5' },
  system: readFileSync('prompts/generalist.md', 'utf8'),
  question: 'How many users have never placed an order?',
  tools: { inspectSchema: (t) => (t && t.length ? schemaSlice(schema, t) : tableList(schema)), runSql: (sql) => sb.tryQuery(sql, { maxRows: 21 }) },
  emitter,
  gate: rulesGate(schema, sb.db),
});
console.log(JSON.stringify({ finalSql: res.finalSql, steps: res.steps, repairs: res.repairs, totals: res.totals, events: events.length }, null, 2));
await sb.close(); fx.cleanup();
