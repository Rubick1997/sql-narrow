---
id: inner-join-partial-table
dialect: any
when: "Does the question count or list all entities of one kind while the schema also has a separate summary, detail or derived table for them that might not cover every entity?"
---
## Problem
An inner join to a table that only covers some entities, or a `WHERE col IS NOT NULL` on its columns, silently removes the rest, and counts come out too low.

## Wrong
```sql
SELECT COUNT(*)
FROM products AS p
JOIN product_stats AS s ON s.product_id = p.id
WHERE s.avg_rating IS NOT NULL;
```

## Right
```sql
SELECT COUNT(*)
FROM products AS p
LEFT JOIN product_stats AS s ON s.product_id = p.id;
-- or, when the full list is all that is needed, skip the summary table:
SELECT COUNT(*) FROM products AS p;
```

## Why
Compare row counts (`SELECT COUNT(*)` on each table) before choosing the source. Use the table that holds every entity as the driver, `LEFT JOIN` the partial one, and fall back with `COALESCE(s.col, p.col)` when both hold the value.
