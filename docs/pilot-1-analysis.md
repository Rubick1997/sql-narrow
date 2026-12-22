# Pilot 1: results and BIRD error analysis (2026-12-15)

Run `runs/pilot-1`. Writer `claude-sonnet-5-5` via the CLI, decisions from `gemini-decision-1`, data Arcwise-Plat.
- Setup A: one session of 40 questions on `formula_1`.
- Setups B, C and D: 50 questions each (the same 40 plus 10 more).

## Headline numbers

| setup | n | accuracy | invented identifiers | est. $ (list price) | median s/q |
|---|---|---|---|---|---|
| A | 40 | 82.5% | 0 | 3.65 | ~5.6 |
| B | 50 | 88.0% | 0 | 1.25 | ~7 |
| C | 50 | 90.0% | 0 | 1.34 | ~7 |
| D | 50 | 84.0% | 0 | 1.74 | 7.9 |

D's reported mean of 31 s per question comes from a single hung CLI call that took 1,117 s. Without it the mean is 8.8 s. That hang crashed the first attempt, and the fix is now in place: a call killed by a signal or the call timeout is retried with backoff.

**A by position** (correct out of 5): 4, 4, 5, 4, 4, 3, 4, 5. There is no visible decay over 40 questions. At position 40 the prompt was still only about 69k tokens.

**Gate (D):**
- Of 40 answers with a gate score of at least 0.8, 34 were correct (85%).
- Of 10 below 0.8, 8 were correct.
- On this pilot the gate barely separates right from wrong answers.

**Failures shared across setups:** most of D's 8 failures are also failures in B and/or C. D-only failures are `bird:604`, `bird:930` and `bird:948`.

## Error categories (A and B failures plus D-only failures, 12 distinct questions)

| category | count | questions | notes |
|---|---|---|---|
| Output shape: extra columns or an extra filter | 3 | 868, 964, 930 (D) | Extra `location`, `country` and `year` columns; an `IS NOT NULL` filter that wasn't asked for |
| Missing ORDER BY the gold has | 1 | 846 | Correct rows in the wrong order; the gold's ORDER BY makes the comparison order-sensitive |
| Table choice among near-duplicates | 1 | 948 (A, D) | `constructorResults` vs `constructorStandings` |
| "First" read as MIN() rather than `= 1` | 1 | 930 | Also added a column |
| Aggregate over NULLs | 1 | 604 (D) | `SUM(x) / COUNT(id)` counts rows with NULL `x`; `AVG(x)` skips them. The ratio pattern pushed toward SUM/COUNT |
| DISTINCT expected | 1 | 1141 | The gold dedupes and the prediction lists every row |
| Questionable gold or ambiguous question | 4 | 896, 931, 988, (948) | 896: the gold ignores "1st track". 931: the gold sorts a text speed column. 988: the gold averages a text duration |

**Not seen in this pilot:**
- invented tables or columns (0 across all 190 answers)
- format failures
- NOT IN with NULLs
- integer division

## Candidate playbook changes before the freeze

1. `select-requested-columns`: also "don't add filters the question doesn't ask for (e.g. `IS NOT NULL`)", and "return only the columns asked for, even when more context seems helpful".
2. `ratio-integer-division`: add "an average of a nullable column is `AVG(col)`. `SUM(col) / COUNT(*)` counts NULL rows in the denominator."
3. New pattern `order-when-asked`: if the question says sorted, ordered, ascending, descending, first to last, or ranked, include ORDER BY on that key.
4. Possibly a `similar-tables` note: when two tables have near-identical names (results vs standings), inspect both and pick the one whose grain matches the question.

## What this means for the study design

- With this model, a 40-question session on one database shows **no decay and no invented identifiers**. Either the effect needs much longer sessions or noisier history (long error outputs, big result dumps), or it doesn't appear for this model. Both are publishable, but the full run as specified (5 × 40) may simply confirm "no decay at 40".
- Quota: the pilot plus build work moved the Claude weekly window from 8% to 10% and the 5-hour window to 37%.
