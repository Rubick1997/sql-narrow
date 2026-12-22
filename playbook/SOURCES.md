# Playbook sources

Each entry lists only the *category* of its source. Examples are rewritten against a generic schema (users, orders, order_items, products, events, accounts, subscriptions, categories).

| Id | Kind | Source category |
|---|---|---|
| schema.exists | rule | text-to-SQL literature / BIRD guidelines |
| join.qualified-columns | rule | real-codebase convention |
| null.not-in-nullable | rule | real-codebase bug fix |
| math.integer-division | rule | SQLite docs |
| exec.explain | rule | SQLite docs |
| exec.read-only | rule | real-codebase convention |
| order.limit-without-order-by | rule | real-codebase bug fix |
| order.no-tiebreaker | rule | real-codebase bug fix |
| select.star | rule | real-codebase convention |
| filter.before-limit | rule | real-codebase bug fix |
| null.empty-string-missing | rule | real-codebase bug fix |
| enum.resolve-codes | rule | real-codebase bug fix |
| source.authoritative-table | rule | real-codebase bug fix |
| join.correct-key | rule | real-codebase bug fix |
| answer.granularity | rule | text-to-SQL literature / BIRD guidelines |
| answer.columns-match | rule | text-to-SQL literature / BIRD guidelines |
| answer.non-empty | rule | text-to-SQL literature / BIRD guidelines |
| answer.evidence-literal | rule | text-to-SQL literature / BIRD guidelines |
| answer.ties | rule | text-to-SQL literature / BIRD guidelines |
| answer.plausible-magnitude | rule | text-to-SQL literature / BIRD guidelines |
| anti-join-not-exists | pattern | real-codebase convention |
| empty-string-vs-null | pattern | real-codebase bug fix |
| null-safe-compare | pattern | real-codebase bug fix; SQLite docs |
| latest-per-entity | pattern | real-codebase convention |
| top-n-per-group | pattern | real-codebase convention; real-codebase bug fix |
| ties-extreme-value | pattern | text-to-SQL literature / BIRD guidelines |
| join-fanout | pattern | real-codebase bug fix |
| conditional-aggregation | pattern | real-codebase convention |
| ratio-integer-division | pattern | SQLite docs; text-to-SQL literature / BIRD guidelines |
| average-with-zero-activity | pattern | text-to-SQL literature / BIRD guidelines |
| dates-strftime | pattern | SQLite docs |
| filter-before-limit | pattern | real-codebase bug fix |
| inner-join-partial-table | pattern | real-codebase bug fix |
| wrong-join-key | pattern | real-codebase bug fix |
| string-match-case-wildcards | pattern | real-codebase bug fix; SQLite docs |
| enum-lookup-codes | pattern | real-codebase bug fix |
| order-deterministic-tiebreaker | pattern | real-codebase bug fix |
| distinct-vs-group-by | pattern | text-to-SQL literature / BIRD guidelines |
| use-evidence-literally | pattern | text-to-SQL literature / BIRD guidelines |
| select-requested-columns | pattern | text-to-SQL literature / BIRD guidelines |
| pg-latest-row-lateral | pattern (postgres) | real-codebase convention |
| pg-null-safe-and-filter-aggregates | pattern (postgres) | real-codebase convention; real-codebase bug fix |

No entry is yet sourced from a **BIRD pilot failure**: the pilot has not run.

## Rewriting policy

The playbook's knowledge about SQL mistakes came from a review of a real production codebase. That material is private and was never copied. Every rule and pattern here was re-expressed from scratch against an invented, generic schema, with generic table and column names, invented values, and no names, helpers, views, identifiers or business terms from the source. Only the *category* of a lesson is retained (for example "inner join to a partial table drops rows"). Patterns marked "text-to-SQL literature / BIRD guidelines" come from general knowledge of the benchmark and common error classes, not from the codebase. A leak check against a private denylist runs over all tracked files.

## Lifecycle

The playbook will be adjusted once, after the pilot's error analysis (adding or sharpening patterns for failure categories actually observed, and marking them "BIRD pilot failure"), and then frozen as `playbook-v1` before the full run. It is not changed after full-run results are seen.
