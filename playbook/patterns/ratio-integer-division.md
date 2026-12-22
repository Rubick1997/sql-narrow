---
id: ratio-integer-division
dialect: sqlite
when: "Does the question require a ratio, percentage, proportion, rate or average computed from integer columns or counts?"
---
## Problem
SQLite divides integers as integers, so `3 / 4` is `0`, and a zero denominator yields NULL or an error depending on context.

## Wrong
```sql
SELECT SUM(CASE WHEN o.status = 'refunded' THEN 1 ELSE 0 END) * 100 / COUNT(*) AS pct
FROM orders AS o;
```

## Right
```sql
SELECT 100.0 * SUM(CASE WHEN o.status = 'refunded' THEN 1 ELSE 0 END)
       / NULLIF(COUNT(*), 0) AS pct
FROM orders AS o;
```

## Why
Multiplying by `100.0` (or `CAST(x AS REAL)`) forces floating-point division. `NULLIF(denominator, 0)` returns NULL instead of failing when the group is empty. Use the percentage scale the question or evidence states (0-100 vs 0-1) and round only if asked.
