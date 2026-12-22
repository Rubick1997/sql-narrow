---
id: pg-null-safe-and-filter-aggregates
dialect: postgres
when: "In a PostgreSQL database, does the question compare values that may be NULL for change detection, or build several conditional aggregates or arrays?"
---
## Problem
`<>` ignores NULLs, and aggregate arrays over zero rows come back NULL instead of empty.

## Wrong
```sql
SELECT s.id FROM subscriptions AS s WHERE s.plan <> s.previous_plan;
SELECT array_agg(o.id) FROM orders AS o WHERE o.user_id = 0;
```

## Right
```sql
SELECT s.id FROM subscriptions AS s
WHERE s.plan IS DISTINCT FROM s.previous_plan;

SELECT COALESCE(SUM(o.total) FILTER (WHERE o.status = 'paid'), 0) AS paid,
       COALESCE(array_agg(o.id) FILTER (WHERE o.status = 'paid'), '{}') AS paid_ids
FROM orders AS o;
```

## Why
`IS DISTINCT FROM` treats NULL as a comparable value (including row-wise `(a, b) IS DISTINCT FROM (c, d)`). `FILTER (WHERE ...)` limits one aggregate without a CASE; wrap in `COALESCE` so empty input yields 0 or an empty array. In SQLite use `IS NOT` and `SUM(CASE ...)`.
