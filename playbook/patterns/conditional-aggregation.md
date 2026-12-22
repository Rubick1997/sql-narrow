---
id: conditional-aggregation
dialect: any
when: "Does the question ask for several counts or sums split by a status, type or condition in the same result, or the share of rows meeting a condition?"
---
## Problem
Running one query per condition or joining the table to itself is slow and error-prone; a plain `COUNT(*)` with `WHERE` loses the other groups.

## Wrong
```sql
SELECT COUNT(*) FROM orders AS o WHERE o.status = 'paid';
SELECT COUNT(*) FROM orders AS o WHERE o.status = 'refunded';
```

## Right
```sql
SELECT o.user_id,
       SUM(CASE WHEN o.status = 'paid' THEN 1 ELSE 0 END)     AS paid_orders,
       SUM(CASE WHEN o.status = 'refunded' THEN o.total ELSE 0 END) AS refunded_total
FROM orders AS o
GROUP BY o.user_id;
```

## Why
`SUM(CASE WHEN ... THEN x ELSE 0 END)` computes every split in one pass and returns 0, not NULL, for empty groups. `COUNT(CASE WHEN ... THEN 1 END)` is equivalent.
