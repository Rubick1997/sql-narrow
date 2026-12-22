---
id: latest-per-entity
dialect: sqlite
when: "Does the question ask for the most recent, latest, first or earliest record for each entity (per user, per account, per product)?"
---
## Problem
Joining to `MAX(created_at)` returns several rows when two records share the timestamp, and selecting bare columns next to `MAX` is fragile.

## Wrong
```sql
SELECT o.user_id, o.id, o.total
FROM orders AS o
JOIN (SELECT user_id, MAX(created_at) AS m FROM orders GROUP BY user_id) AS x
  ON x.user_id = o.user_id AND x.m = o.created_at;
```

## Right
```sql
WITH ranked AS (
  SELECT o.user_id, o.id, o.total,
         ROW_NUMBER() OVER (PARTITION BY o.user_id
                            ORDER BY o.created_at DESC, o.id DESC) AS rn
  FROM orders AS o
)
SELECT user_id, id, total FROM ranked WHERE rn = 1;
```

## Why
`ROW_NUMBER` yields exactly one row per entity, and the unique `id` as last sort key makes the choice deterministic. Use `ASC` for "first/earliest". If every tied row is wanted, use `RANK` instead.
