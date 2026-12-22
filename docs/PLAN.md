# narrow-sql: build plan

The source brief is `docs/handoff.md`; its section numbers are cited below as §N. This file records the decisions taken on build day (2026-12-14) and splits the work into milestones.

## Facts checked on build day

- `claude` CLI 2.1.339. Verified working call (from an empty temp dir):
  `claude -p --model <id> --tools "" --strict-mcp-config --setting-sources "" --no-session-persistence --system-prompt "<text>" --output-format json --json-schema '<json>'`, with the prompt on stdin.
  - `--tools ""` turns off all built-in tools. `--setting-sources ""` stops user/project settings and hooks from loading. `--strict-mcp-config` with no `--mcp-config` means no MCP servers. Don't use `--bare`.
  - There is **no** `--system-prompt-file` flag, so the system prompt goes in argv. The macOS ARG_MAX is about 1 MB, which is fine for the playbook. Fail loudly if the prompt is over 200 KB.
  - Output is one JSON object. Fields used: `is_error`, `subtype` ("success"), `api_error_status`, `structured_output`, `result`, `total_cost_usd`, `usage` {input_tokens, output_tokens, cache_creation_input_tokens, cache_read_input_tokens}, `modelUsage` {<model>: {costUSD, inputTokens, outputTokens, ...}}, `duration_ms`, `num_turns`, `stop_reason`.
- The model IDs in `modelUsage` look like `claude-haiku-5-5`. Defaults are writer model `claude-sonnet-5-5` and decision/gate model `claude-haiku-5-5`, both set in `config.ts`.
- Decision model: the **Gemini Decisions API** (`gemini-decision-1`, `noul` questions), using the shadowmod adapter ported to `decision/gemini.ts` with attribution and checked with a live call on 2026-12-14. The key is in `.env` (gitignored).
  - `decisionFromEnv()` picks gemini when `GEMINI_API_KEY` is set, else `CliGateProvider` (Haiku via the CLI), and the fake without RUN_OK.
  - Every real provider is wrapped in the hash cache. 429/503 responses become RateLimitError, so the caller backs off.
  - Every result row records the decision provider and model.
  - Smoke test, refund-rate-per-category question: it ranked top-n-per-group 0.98, dates 0.96, ratio 0.95. About 1.4k input tokens for 20 patterns, roughly $0.00014 at the assumed $0.10/MTok.
  - Several patterns sit at exactly 0.50, so watch `pick_at` in the pilot.
- The handbuilt agent loop has no event system yet, so we write a minimal event-driven loop here (§3.1).
- No Anthropic API credits, so `AnthropicApiProvider` is implemented and unit-tested with a mocked `fetch`, never called for real.
- Node 26, pnpm 10.2.1. Use TypeScript and vitest versions matching `../handbuilt/package.json`.

## Data source (checked 2026-12-14)

- The Jin et al. repo `github.com/uiuc-kang-lab/text_to_sql_benchmarks` (CC BY-SA 4.0) released **Arcwise-Plat** on 2026-02-21: 498 corrected BIRD **Mini-Dev** items (`data/arcwise_plat_full_with_diff.json`). It fixes both wrong gold SQL and question/evidence ambiguities, and comes with corrected schema descriptions in `data/schemas/<db>/database_description/*.csv`.
  - Fields: `question_id, question, evidence, SQL, db_id` and a diff.
- There is also **Arcwise-Plat-SQL** (`arcwise_plat_sql_only_with_diff.json`), which corrects only the SQL and keeps the ambiguities.
- The paper's "100 corrected BIRD Dev" subset is only on Google Drive, and 100 items is too few for a 300-question run.
- **Decision:** use Arcwise-Plat (full) as the primary BIRD set. Databases are the BIRD dev SQLite databases from bird-bench (also CC BY-SA 4.0). Record the dataset name and commit SHA in every run. The README must cite both BIRD and Jin et al. and state the licence.
- Download scripts only. Data goes in `data/` (gitignored).

## Milestones

**M1: core (this round)**
- Workspace scaffold (pnpm, strict TS, ESM, vitest, tsx). Package `@narrow-sql/core` in `packages/core`. `config.ts` at the repo root.
- `llm/`: provider interface, ClaudeCliProvider, FakeProvider, AnthropicApiProvider.
- `agent/`: typed events, action schema (zod plus a JSON schema for the CLI), loop with a step limit and gate hooks.
- `sql/`: read-only sandbox, schema introspection and slices, identifier extraction, deterministic rules, result comparator.
- `decision/`: interface (shadowmod-shaped), fake, cli-gate, hash cache.
- Leak check: a test that fails if any term from `docs/denylist.txt` appears in tracked files (skipped when the file is absent).
- Tests on a tiny fixture DB, with zero network.

**M1b: content (in parallel)**
- `playbook/rules.yaml`, `playbook/patterns/*.md` (15–25 patterns), `playbook/SOURCES.md`.
- `prompts/*.md`.

**M2: setups and eval**
- `setups/` A–D, the eval runner with JSONL resume, sampling, metrics, and a pilot command with a projection.

**M3: data**
- `scripts/download-bird.ts` (corrected Jin et al. subset if published, else Mini-Dev), the custom set and its verifier, Chinook as a fallback DB.

**M4: report**
- `pnpm report`, README, NOTES.

The pilot needs explicit user approval (RUN_OK=1). Nothing in M1–M3 makes real model calls apart from a single opt-in smoke test.

## Status (2026-12-14)
- M1, M1b, M2 and M3a (BIRD download and loader) are done. 178 tests pass, with no network.
- Real micro run `runs/micro-real` (debit_card_specializing; A 2 questions, B/C/D 3 each): every setup ran and resume was verified. Cost $0.27 est. list price.
  - That run's naive projection for the full run was $56 / 4.7 h. Not reliable: it used 3 easy questions, and A's cost grows with position.
- Open: the custom set (~40 questions on a BIRD database, gold verified), the real 50-question pilot (needs approval), the BIRD error analysis, the `playbook-v1` freeze, `pnpm report`, and the README.
