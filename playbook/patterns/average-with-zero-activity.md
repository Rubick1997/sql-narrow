---
id: average-with-zero-activity
dialect: any
when: "Does the question ask for an average, rate or count per entity that should include entities with no activity (for example, orders per user)?"
---
## Problem
An inner join drops entities with zero related rows, so averages computed afterwards are too high and counts miss those entities.

## Wrong
```sql
SELECT AVG(n) FROM (
  SELECT COUNT(*) AS n FROM orders AS o GROUP BY o.user_id
);
```

## Right
```sql
SELECT AVG(COALESCE(c.n, 0)) AS avg_orders
FROM users AS u
LEFT JOIN (SELECT user_id, COUNT(*) AS n FROM orders GROUP BY user_id) AS c
  ON c.user_id = u.id;
```

## Why
Start from the entity table and `LEFT JOIN` the activity so zero-activity rows exist; `COALESCE(..., 0)` turns their NULL into 0. Equivalent shortcut: `COUNT(o.id) * 1.0 / COUNT(DISTINCT u.id)`. Only use the inner-join form when the question says "among users who ordered".
