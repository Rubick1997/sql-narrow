---
id: pg-latest-row-lateral
dialect: postgres
when: "Does the question ask for the latest record per entity or the first row of each group, in a PostgreSQL database?"
---
## Problem
PostgreSQL offers shorter forms than window functions for "one latest row per entity", but they need a deterministic ORDER BY too.

## Wrong
```sql
SELECT DISTINCT ON (o.user_id) o.user_id, o.id
FROM orders AS o
ORDER BY o.user_id, o.created_at DESC;
```

## Right
```sql
SELECT DISTINCT ON (o.user_id) o.user_id, o.id, o.created_at
FROM orders AS o
ORDER BY o.user_id, o.created_at DESC, o.id DESC;

SELECT u.id, last_o.id AS last_order_id
FROM users AS u
CROSS JOIN LATERAL (
  SELECT o.id FROM orders AS o
  WHERE o.user_id = u.id
  ORDER BY o.created_at DESC, o.id DESC
  LIMIT 1
) AS last_o;
```

## Why
`DISTINCT ON (key)` keeps the first row per key under the ORDER BY; `LATERAL` runs a limited subquery per outer row and is efficient when the outer set is small. Both need a unique tiebreaker. Not available in SQLite.
