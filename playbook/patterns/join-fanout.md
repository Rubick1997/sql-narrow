---
id: join-fanout
dialect: any
when: "Does the question count or sum values while joining a table to one or more tables that have many rows per entity?"
---
## Problem
Joining a one-to-many table repeats each parent row, so counts and sums over the parent (or over a second child table) are inflated.

## Wrong
```sql
SELECT u.id, COUNT(*) AS orders, SUM(o.total) AS spent
FROM users AS u
JOIN orders AS o ON o.user_id = u.id
JOIN events AS e ON e.user_id = u.id
GROUP BY u.id;
```

## Right
```sql
WITH o AS (SELECT user_id, COUNT(*) AS n, SUM(total) AS spent FROM orders GROUP BY user_id),
     e AS (SELECT user_id, COUNT(*) AS n FROM events GROUP BY user_id)
SELECT u.id, COALESCE(o.n, 0) AS orders, COALESCE(o.spent, 0) AS spent, COALESCE(e.n, 0) AS events
FROM users AS u
LEFT JOIN o ON o.user_id = u.id
LEFT JOIN e ON e.user_id = u.id;
```

## Why
Aggregate each child table to one row per key before joining. To only filter ("users with at least one order") use `EXISTS` instead of a join. `COUNT(DISTINCT x.id)` is a quick fix for a single count but does not repair sums.
