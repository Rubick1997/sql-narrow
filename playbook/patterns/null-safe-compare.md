---
id: null-safe-compare
dialect: sqlite
when: "Does the question compare two columns or values that may be NULL, or ask which rows changed, differ or stayed the same?"
---
## Problem
`<>` and `=` return NULL when either side is NULL, so rows with missing values are dropped from both "equal" and "different" results.

## Wrong
```sql
SELECT s.id FROM subscriptions AS s WHERE s.plan <> s.previous_plan;
```

## Right
```sql
SELECT s.id FROM subscriptions AS s WHERE s.plan IS NOT s.previous_plan;
-- rows that did not change:
SELECT s.id FROM subscriptions AS s WHERE s.plan IS s.previous_plan;
```

## Why
In SQLite `IS` and `IS NOT` are NULL-safe comparison operators that work on any two expressions, not only on NULL literals. Decide first whether a NULL-to-value change counts as "changed".
