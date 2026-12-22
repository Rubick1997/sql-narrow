---
id: order-deterministic-tiebreaker
dialect: any
when: "Does the question ask for sorted results that will be limited, paged or ranked (top, first, next page, ordered list)?"
---
## Problem
Sorting by a non-unique column leaves ties in arbitrary order, so `LIMIT`/`OFFSET` can repeat or skip rows, and results differ between runs.

## Wrong
```sql
SELECT p.id, p.name, p.price
FROM products AS p
ORDER BY p.price DESC
LIMIT 10 OFFSET 10;
```

## Right
```sql
SELECT p.id, p.name, p.price
FROM products AS p
ORDER BY p.price DESC, p.id
LIMIT 10 OFFSET 10;
```

## Why
End every ORDER BY that precedes a LIMIT with a unique key (usually the primary key). Never use `LIMIT` without `ORDER BY`. With NULLs in the sort column, SQLite puts them first in ascending order, so add `NULLS LAST` (SQLite 3.30+) or a `col IS NULL` key if they should not lead.
