# 30 — narrow-sql: build handoff for Claude Code

*Written 12 Dec 2026. Working name `narrow-sql`; rename freely.*

You're building an open-source TypeScript benchmark + pipeline that answers one question: **do AI agents get worse at writing SQL the longer a session runs, and does a narrow "specialist" pipeline with a written SQL playbook and a decision-model gate fix it?**

Before starting, read `docs/codebase-answers.md`. It holds my answers to a question list I ran against a real codebase: SQL conventions, correctness patterns and real bugs with their fixes. It is the main source for the playbook (section 4). It may contain wording close to private code, so **it is gitignored and nothing from it is committed verbatim.** Only the generic, rewritten playbook is committed.

---

## 1. Goal and hypothesis

**What I've seen:** in long sessions, coding agents start inventing tables and columns and writing worse SQL.

**What we measure:** four setups, same model, same questions, each adding one thing:

| Setup | Description | What it isolates |
|---|---|---|
| **A. Long session** | One generalist agent answers questions back to back in one conversation. History (questions, SQL, results, errors) accumulates. | The decay curve: accuracy by question position |
| **B. Fresh** | Same agent and prompt, new context for every question | How much of A's decay is just context buildup |
| **C. Fresh + full playbook** | B plus the whole playbook (rules + all patterns) in the system prompt | Does written SQL knowledge help at all |
| **D. Specialist pipeline** | Schema scout → decision model picks relevant patterns → writer sees only that schema slice + those patterns + rules → script checks → run → decision-model gate → retry/reviewer only if unsure | Does *focused* knowledge plus checking beat dumping everything in |

Either outcome is publishable. If B alone fixes most of A's decay, that's the headline. Don't tune anything toward a preferred result.

## 2. Model access: Claude Code CLI as the provider

We run on my Claude subscription through `claude -p`, not the API. Slower is fine.

**`ClaudeCliProvider`** (`packages/core/src/llm/claude-cli.ts`):
- Spawns `claude -p` as a child process. Prompt goes over stdin, not argv (long prompts, escaping).
- **Do not pass `--bare`**: bare mode ignores the subscription login and needs an API key.
- Because we're not in bare mode, Claude Code would load CLAUDE.md, hooks and MCP config from the working directory. **Always spawn with `cwd` set to an empty temp directory** created by the harness, never the repo.
- `--system-prompt <text or file>` to **replace** Claude Code's default system prompt, so we test our agent, not Claude Code.
- Disable all built-in tools (Bash, Read, Edit, …). The model must never touch the filesystem or run SQL itself. Check `claude --help` on build day for the current flag (`--tools`, `--disallowedTools` or a settings JSON) and verify via the `system/init` event or a test that no tools are available.
- `--output-format json` + `--json-schema <schema>`: every call returns one structured action (see 3.2). Read `structured_output`; if it's missing, count the call as a format failure (one retry, then fail the question).
- `--model <id>` from `config.ts`. Use one model across A–D. Record the exact model ID in every result row.
- Read `total_cost_usd`, the per-model cost breakdown and `usage` from the JSON. Report them as **estimated list-price cost** (client-side estimates, not a bill).
- **Never use `--continue` / `--resume`.** Resumed sessions auto-compact, which would hide the decay we're measuring. The harness owns the conversation: for setup A it serialises the full history into each call's prompt.
- Handle failures: non-zero exit, `rate_limit` / `overloaded` errors → exponential backoff; usage-limit errors → checkpoint and stop cleanly with a message saying when to resume.
- Concurrency: default 1, configurable.

Also implement:
- **`FakeProvider`** for tests (scripted responses, $0, no network).
- **`AnthropicApiProvider`** (plain `fetch` to the Messages API) behind the same interface, so readers with an API key can reproduce. Not used for my runs unless I say so.

**Resumability is required.** Runs will span several usage windows. Write one JSONL line per completed question per setup (`runs/<runId>/<setup>.jsonl`). Re-running the same command skips completed rows. Setup A sessions resume from the last completed position by replaying the stored history.

**Run guard:** real CLI calls only when `RUN_OK=1`. Otherwise use the fake provider.

## 3. The agent

### 3.1 Loop
Reuse the hand-built agent core from my earlier project if available: typed event emitter, gate points, step limits, no `console.log` in the loop. If it isn't in this repo, write a minimal version with the same rules: the loop only emits typed events (`run.started`, `step.started`, `llm.request`, `llm.response` (usage, est. $), `sql.proposed`, `sql.checked`, `sql.executed`, `gate.checked`, `answer.submitted`, `run.finished/failed`). The CLI printer, the eval runner and the JSONL recorder all subscribe to events.

### 3.2 Actions (JSON schema for every model call)
```ts
type Action =
  | { action: 'inspect_schema'; tables?: string[] }         // returns DDL / columns / sample values for named tables, or the table list
  | { action: 'run_sql'; sql: string; purpose: string }      // exploratory query, max 20 rows returned
  | { action: 'final_answer'; sql: string; notes?: string }  // the answer query
```
Max steps per question: 8 (config). Exploratory `run_sql` results are truncated (20 rows, 2 KB).

### 3.3 SQL execution sandbox
- SQLite via `better-sqlite3`, databases opened **read-only**.
- Only single `SELECT` / `WITH … SELECT` statements are allowed; reject everything else before execution.
- Per-query timeout (default 10 s, via progress handler or worker thread) and a row cap.

## 4. The playbook (the specialist's knowledge)

Built from `docs/codebase-answers.md` plus a BIRD error analysis from the pilot. Everything is rewritten against a generic schema, with no names, terms or data from the source codebase.

```
playbook/
  rules.yaml          # checkable rules
  patterns/*.md       # one pattern per file
  SOURCES.md          # where each rule/pattern came from (category only: "real-codebase bug fix", "BIRD pilot failure", "SQLite docs")
```

**`rules.yaml`** entries: `id`, `description`, `check: deterministic | gate`, `severity: error | warn`, `dialect: any | sqlite | postgres`. Deterministic rules to implement at minimum:
- `schema.exists`: every table and column referenced exists (from `PRAGMA table_info`). **Most important; counts invented identifiers.**
- `join.qualified-columns`: in multi-table queries, columns are qualified.
- `null.not-in-nullable`: no `NOT IN (subquery)` where the subquery column is nullable.
- `math.integer-division`: flag `/` between two integer-typed expressions without `CAST(... AS REAL)` or `* 1.0` (SQLite truncates).
- `exec.explain`: `EXPLAIN` succeeds.
- `exec.read-only`: single SELECT/WITH statement.
- Plus any rules the answers file supports.

Use a real SQL parser for identifier extraction (e.g. `node-sql-parser` with the sqlite dialect; verify it handles CTEs, window functions and aliases, and fall back to `EXPLAIN`-based or regex checks where it fails, with tests).

**`patterns/<id>.md`** format:
```md
---
id: ratio-integer-division
dialect: sqlite            # any | sqlite | postgres
when: "Does answering this question require computing a ratio, percentage or average from integer columns?"
---
## Problem
## Wrong
```sql
...
```
## Right
```sql
...
```
## Why
```
The `when` field is a plain-English yes/no question that the **decision model** scores per user question. Target 15–25 patterns. Expected starters (keep only those the answers file or pilot supports; add more from the answers): integer division/ratios, top-N per group (`ROW_NUMBER`), anti-join (`NOT EXISTS` / `LEFT JOIN … IS NULL`), conditional aggregation (`SUM(CASE …)`), join fan-out → wrong counts (`COUNT(DISTINCT)` or pre-aggregate in a CTE), dates with `strftime`, NULL-safe comparisons, ties in "the highest/lowest", "latest record per entity", filtering on a value from evidence/hints, string matching and case.

For Postgres-only patterns from the answers file, keep them marked `dialect: postgres`. They are excluded from SQLite runs but stay in the repo for readers.

## 5. Setup D in detail

1. **Scout** (LLM call, fresh context): sees the table list + column names only, returns the tables/columns it needs. Harness builds a schema slice (DDL + 3 sample values per column + foreign keys) for those tables.
2. **Pattern picker** (decision model): scores every pattern's `when` question against the user question + schema slice in one batched call. Select patterns above `pick_at` (default 0.5), max 3.
3. **Writer** (LLM, fresh context): system prompt = rules + selected patterns; user prompt = question + evidence + schema slice. Runs the normal action loop (it may still `inspect_schema` / `run_sql`).
4. **Checks**: deterministic rules on the proposed final SQL. On `error` violations, send the violations back to the writer as a tool error (max 2 repairs).
5. **Execute**, then **gate** (decision model): "Given the question and this result preview (columns + first 10 rows + row count), does the result plausibly answer the question?" Above `accept_at` → accept. Below `reject_at` → one repair round with the gate's reason. Between them → **reviewer** (LLM, fresh context, sees question, schema slice, SQL, preview, rules) decides accept or rewrite.
6. Record which stages ran, and cost/latency per stage.

**Decision-model providers:** reuse the provider adapters and fake provider from my shadowmod project (workspace dependency or copied module with attribution). Re-check those APIs against current docs on build day. **Fallback if no decision-model access:** a `CliGateProvider` that asks a small Claude model through the CLI for a probability via JSON schema. Report which provider was used. Cache every decision call by request hash so reruns cost nothing.

## 6. Data

1. **BIRD dev (SQLite).** Prefer the **corrected BIRD Dev subset** from Jin et al., "Pervasive Annotation Errors Break Text-to-SQL Benchmarks and Leaderboards" (arXiv 2601.08778), which found high annotation error rates in BIRD Mini-Dev. Find their released corrections on build day. If unavailable, use BIRD Mini-Dev (SQLite) and say so in the README. Download scripts only; never commit the data. Respect each dataset's licence.
2. **Custom held-out set (~40 questions)**, written by me from the "custom subset" section of the answers file, *translated onto a public SQLite database* (default: one of the BIRD dev databases or Chinook; no private schema). Each item: question, optional evidence, gold SQL, gold result hash. A script verifies that every gold SQL executes and matches its hash. This is the contamination check: if accuracy on BIRD is much higher than on the custom set, report it.

**Sampling:** pilot = 50 questions. Full run = 300 BIRD + 40 custom, stratified by BIRD difficulty and database.

**Setup A ordering:** questions in a session come from **one database** (realistic: one analyst, one schema). Run ≥5 sessions × 40 questions with **different seeded shuffles**, so position effects aren't confused with question difficulty. If a session's prompt nears the model's context limit, stop that session and record the position.

## 7. Evaluation

**Correctness:** execution accuracy, comparing result sets (multiset; order-sensitive only when gold has `ORDER BY` and the question implies order; numeric tolerance 1e-6; NULL equals NULL). Document the comparator and unit-test it.

**Metrics per question:** correct, invented identifiers (count), rule violations by id, steps, repairs, stages run (D), tokens in/out, est. $, latency, format failures.

**Reports** (`pnpm report` → `results/summary.md` + `results/*.json`):
1. **Headline chart data:** accuracy by question position (buckets 1–5, 6–10, …, 36–40) for A, with B/C/D as flat references (they have no position effect by design; show their means). Also invented identifiers by position.
2. Summary table: setups × {accuracy BIRD, accuracy custom, invented identifiers/100 queries, est. $/100, p50/p95 latency}.
3. **Gate promise (D):** of the answers the gate accepted without escalation, what % were correct? Escalation rate. Plot accuracy against gate probability (calibration). This links to my TwoPass series: a gate is a promise you can audit.
4. **Ablations (D):** D without pattern picker (all patterns), D without gate, D without deterministic checks.
5. `results/failures.md`: 15 representative failures per setup with question, SQL, error category. These are the article's examples.
6. Pattern usage: how often each pattern was picked, and accuracy when picked vs not.

## 8. Pilot first, then stop

`pnpm pilot` runs 50 questions × all 4 setups (A as 1 session of 40 + 10 extra B/C/D-only). It prints: accuracy per setup, est. $ at list price, total wall time, the number of CLI calls, and a **projection for the full run** (calls, est. $, hours of wall time). Then it **stops**. I approve the full run.

Also produce a short **BIRD error analysis** from the pilot's A/B failures: categories and counts. Use it to add or adjust playbook patterns *before* the full run, and freeze the playbook (git tag `playbook-v1`) before the full run starts. Don't change the playbook after seeing full-run results.

## 9. Constraints

- pnpm workspace, TypeScript strict, Node 22+, ESM.
- Allowed deps: `zod`, `better-sqlite3`, a SQL parser, a YAML parser, a CSV/JSON util if needed. Dev: `vitest`, `tsx`. **No** agent frameworks (LangChain, Mastra, AI SDK) and no `@anthropic-ai/sdk`.
- All prompts live in `prompts/` as files, versioned. Record a prompt hash in every result row.
- Model ID, thresholds (`pick_at`, `accept_at`, `reject_at`), step limits, timeouts and price table live in `config.ts`.
- Tests run with the fake provider and a tiny fixture SQLite DB: zero network. Test the comparator, rule checkers, identifier extraction, read-only enforcement, resume logic and event sequences.
- No private code, schema names, business terms or data in the repo. `docs/codebase-answers.md` is gitignored. Add a check (test or pre-commit script) that fails if any term from a gitignored `docs/denylist.txt` appears in tracked files.

## 10. Suggested structure
```
packages/core/src/
  llm/          provider.ts, claude-cli.ts, anthropic-api.ts, fake.ts
  agent/        events.ts, gates.ts, loop.ts, actions.ts
  sql/          sandbox.ts, schema.ts, identifiers.ts, rules/*.ts, compare.ts
  decision/     provider.ts, shadowmod-adapter.ts, cli-gate.ts, cache.ts
  setups/       a-long-session.ts, b-fresh.ts, c-playbook.ts, d-specialist.ts
  eval/         sample.ts, run.ts, resume.ts, metrics.ts, report.ts
playbook/       rules.yaml, patterns/*.md, SOURCES.md
prompts/        generalist.md, scout.md, writer.md, reviewer.md, gate.md
data/           (gitignored) bird/, custom/
custom-set/     questions.jsonl (questions + gold SQL; public DB only), verify.ts
scripts/        download-bird.ts, verify-custom.ts
runs/           (gitignored)
results/
docs/           codebase-answers.md (gitignored), denylist.txt (gitignored), NOTES.md
config.ts
```

## 11. Done looks like
- `pnpm test` passes with zero network calls.
- `RUN_OK=1 pnpm pilot` completes (resuming across interruptions) and prints the projection, then stops.
- After my approval, `RUN_OK=1 pnpm run:full` completes, and `pnpm report` writes the summary table, position-decay data, gate-promise numbers, ablations and `failures.md`.
- `playbook/` has 15–25 patterns and the rules, all generic, with `SOURCES.md`.
- README: the question, the four setups (one diagram), how to run on a Claude subscription via the CLI or with an API key, data download, licences, results table, limits (dataset errors, contamination, single model, CLI cost figures are estimates).
- `docs/NOTES.md`: at least 5 honest entries on what surprised you.

## 12. Bring back to the chat
`results/summary.md`, the position-decay data, gate-promise numbers, the ablation table, `failures.md`, the pilot's BIRD error analysis, and the final playbook pattern list. Those become the article: *"My agent got worse at SQL every turn. Here's what fixed it."*

## 13. Verify on build day
- Current `claude` CLI flags for disabling tools, `--system-prompt`, `--json-schema`, and the JSON output fields.
- Where the corrected BIRD subset is published, and BIRD licences.
- `node-sql-parser` SQLite support for CTEs and window functions.
- Decision-model API shapes (via shadowmod's provider docs).
