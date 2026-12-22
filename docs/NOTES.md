# Notes: what surprised us

These are build-day facts (2026-12-14). Numbers come from real runs or tool output, not estimates, unless marked.

1. **The CLI reports almost all input as cache tokens.** A Haiku agent call reported `input_tokens: 10`, with about 8k tokens in cache read and cache write. Any per-question token metric must add all four counts (`tokensTotal`), or the cost per question looks near zero.
2. **node-sql-parser's SQLite mode has gaps.** It can't parse:
   - `OVER (ORDER BY …)` without `PARTITION BY`
   - window frames and named `WINDOW`
   - `FILTER (WHERE …)`
   - `EXCEPT` and `INTERSECT`
   - `NATURAL JOIN`
   - `[bracket]` identifiers

   We retry on a normalised copy of the query, then fall back to `EXPLAIN` error parsing. That fallback only sees the first invented identifier.
3. **The corrected BIRD release is larger than the paper suggests.** The paper corrects 100 Dev items. The same authors' later Arcwise-Plat release corrects 498 Mini-Dev items, which is what we use.
   - Its json has no "diff" field. It has `original_SQL` (134 items), `original_evidence` (98) and `original_question` (88) on the corrected items.
4. **The Hugging Face `birdsql/bird_mini_dev` main branch is now a different 2026 set.** Its ids and difficulty labels differ, and only 147 ids overlap with Arcwise-Plat. Difficulty labels come from the `archive/bird_mini_dev_2025-07-04` file, and the join covers 498/498.
5. **Two corrected gold queries don't finish in 30 s** (`bird:518`, `bird:701`). They are excluded from sampling via `config.eval.excludeQuestionIds`. The other 496 run in under 2 s per database.
6. **Gemini Decisions API question IDs must match `[A-Za-z0-9_-]{1,64}`.** The key `gate.plausible` failed the first real micro run with HTTP 400. The provider now sends `q0..qN` and maps the answers back.
7. **Gemini scores several playbook patterns at exactly 0.50.** With `pick_at = 0.5` these sit on the boundary. Watch this in the pilot.
