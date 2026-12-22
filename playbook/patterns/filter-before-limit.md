---
id: filter-before-limit
dialect: any
when: "Does the question ask for the first N, latest N or top N rows while also excluding some rows (deleted, cancelled, inactive, test or private ones)?"
---
## Problem
If the exclusion is applied after `LIMIT`, or forgotten in a rewrite, the result has fewer rows than requested or includes rows that should never appear.

## Wrong
```sql
SELECT * FROM (
  SELECT o.id, o.status, o.created_at FROM orders AS o
  ORDER BY o.created_at DESC LIMIT 50
) WHERE status <> 'cancelled';
```

## Right
```sql
SELECT o.id, o.status, o.created_at
FROM orders AS o
JOIN users AS u ON u.id = o.user_id
WHERE o.status <> 'cancelled'
  AND NOT EXISTS (SELECT 1 FROM events AS e WHERE e.user_id = u.id AND e.kind = 'banned')
ORDER BY o.created_at DESC, o.id DESC
LIMIT 50;
```

## Why
`WHERE` runs before `ORDER BY ... LIMIT`, so every exclusion belongs in the same query level as the limit. Re-read the question and evidence for words like "active", "valid", "excluding" and apply each one.
