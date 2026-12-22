# Custom held-out question set

40 questions written on 2026-12-15 on two public BIRD SQLite databases (`codebase_community`: 28, `financial`: 12). BIRD data is licensed CC BY-SA 4.0; nothing here copies it, only questions and gold SQL are stored.

Purpose: a contamination check. These questions are not in BIRD, so if accuracy on BIRD is much higher than on this set, part of the BIRD score is memorisation or benchmark-specific tuning rather than general SQL skill. Each item targets a classic query trap (NULLs in `NOT IN`, ties, integer division, text dates, `LIKE` wildcards, join fan-out, ...) and was checked against the data so the trap is real: the plausible naive query returns a different result than the gold query.

## Files

- `questions.jsonl`: one JSON object per line: `id` (`custom:01`..`custom:40`), `dbId`, `question`, `evidence` (BIRD-style hint that removes ambiguity: formulas, tie rules, status meanings), `goldSql`, `goldHash`. Read by `packages/core/src/data/custom.ts`.
- `traps.json`: id -> `{ trap, wrongSqlExample }`. `wrongSqlExample` is the naive query; verification fails if it returns the same result as the gold query.

Result semantics: gold results are compared as multisets (order is irrelevant; no gold uses a top-level `ORDER BY`). `goldHash` is `resultHash` from `packages/core/src/sql/compare.ts`.

## Verify

```
pnpm custom:verify               # check all 40 (read-only)
pnpm custom:verify --write-hashes  # recompute goldHash after editing a gold query
```

The script runs every gold query through the read-only Sandbox and fails (exit 1) if: the query errors, the result is empty (unless the item has `"allowEmpty": true`; none does), the hash differs from `goldHash`, a gold query takes more than 2 s, or the `wrongSqlExample` gives the same result as gold. It needs the BIRD databases from `pnpm data:download` (the `codebase_community` file is 481 MB and has no indexes beyond primary keys, so gold queries avoid correlated subqueries on unindexed columns).

## Items

| id | trap tested | db |
|---|---|---|
| custom:01 | anti-join: NOT IN with NULLs in the inner column | codebase_community |
| custom:02 | anti-join: NOT IN with NULLs in the inner column (self-reference) | codebase_community |
| custom:03 | anti-join: NOT IN with NULLs in the inner column (anonymous votes) | codebase_community |
| custom:04 | latest-per-entity with timestamp ties (badges) | codebase_community |
| custom:05 | latest-per-entity with timestamp ties (post revisions) | codebase_community |
| custom:06 | latest-per-entity with timestamp ties (day-granular votes) | codebase_community |
| custom:07 | top-N per group with ties at the cutoff (RANK, per year) | codebase_community |
| custom:08 | top-N with ties at the cutoff (global, by vote count) | codebase_community |
| custom:09 | ratio: integer division in a percentage | codebase_community |
| custom:10 | ratio: integer division and divide-by-zero | codebase_community |
| custom:11 | average including zero-activity entities (badges per user) | codebase_community |
| custom:12 | average including zero-activity entities (comments per question) | codebase_community |
| custom:13 | date window: month end with text timestamps | codebase_community |
| custom:14 | date window: inclusive last day with text timestamps | codebase_community |
| custom:15 | date window: elapsed time vs same calendar day | codebase_community |
| custom:16 | LIKE: tag inside a delimited list (substring over-match) | codebase_community |
| custom:17 | LIKE: underscore is a wildcard | codebase_community |
| custom:18 | string match: case and surrounding spaces | codebase_community |
| custom:19 | conditional aggregation (COUNT counts the ELSE 0) | codebase_community |
| custom:20 | join fan-out: two child tables joined at once | codebase_community |
| custom:21 | join fan-out: two child tables joined at once (users) | codebase_community |
| custom:22 | NULL-safe comparison (<> drops NULL rows) | codebase_community |
| custom:23 | NULL-safe comparison (<> across a join) | codebase_community |
| custom:24 | NULL-safe negation (NOT BETWEEN drops NULL ages) | codebase_community |
| custom:25 | share of total with integer division | codebase_community |
| custom:26 | share of total: denominator restricted to the relevant subset | codebase_community |
| custom:27 | overlap between two entities (set intersection, distinct) | codebase_community |
| custom:28 | overlap between two entities (both conditions on different rows) | codebase_community |
| custom:29 | anti-join: NOT IN with NULLs in the inner column | financial |
| custom:30 | latest-per-entity with timestamp ties (date-only column) | financial |
| custom:31 | top-N with ties at the cutoff (districts by account count) | financial |
| custom:32 | ratio: integer division and divide-by-zero | financial |
| custom:33 | ratio: integer division | financial |
| custom:34 | average including zero-activity entities (loans per account) | financial |
| custom:35 | date window: inclusive day-count boundary on text dates | financial |
| custom:36 | conditional aggregation (COUNT counts the ELSE 0) | financial |
| custom:37 | conditional aggregation (AVG over ELSE 0 dilutes) | financial |
| custom:38 | share of total with integer division | financial |
| custom:39 | join fan-out: one-to-many dispositions inflate a SUM | financial |
| custom:40 | overlap between two entities (set intersection across tables) | financial |
