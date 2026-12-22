---
id: distinct-vs-group-by
dialect: any
when: "Does the question ask for a list of unique values, or a count of distinct items, where joins could produce repeated rows?"
---
## Problem
Repeated rows from joins inflate counts and lists; `DISTINCT` applied to the wrong column set, or sprinkled on a query to hide a fan-out, changes the meaning.

## Wrong
```sql
SELECT COUNT(u.id)
FROM users AS u JOIN orders AS o ON o.user_id = u.id;
SELECT DISTINCT u.id, o.id FROM users AS u JOIN orders AS o ON o.user_id = u.id;
```

## Right
```sql
SELECT COUNT(DISTINCT o.user_id) AS buyers FROM orders AS o;

SELECT DISTINCT o.user_id FROM orders AS o;
-- when an aggregate per key is also needed, GROUP BY instead:
SELECT o.user_id, COUNT(*) AS n FROM orders AS o GROUP BY o.user_id;
```

## Why
`COUNT(DISTINCT x)` counts unique non-NULL values of `x`; `SELECT DISTINCT` deduplicates whole rows over exactly the selected columns. Prefer `GROUP BY` when computing per-key aggregates, and `EXISTS` when only checking presence. Do not add `DISTINCT` unless duplicates are actually possible and unwanted.
