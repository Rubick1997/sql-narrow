---
id: top-n-per-group
dialect: any
when: "Does the question ask for the top or bottom N items inside each group or category, rather than N items overall?"
---
## Problem
`ORDER BY ... LIMIT N` applies to the whole result, not to each group, and ties at the cutoff can include or drop rows arbitrarily.

## Wrong
```sql
SELECT p.category_id, p.id, p.price
FROM products AS p
ORDER BY p.price DESC
LIMIT 3;
```

## Right
```sql
SELECT category_id, id, price FROM (
  SELECT p.category_id, p.id, p.price,
         ROW_NUMBER() OVER (PARTITION BY p.category_id
                            ORDER BY p.price DESC, p.id) AS place
  FROM products AS p
) AS ranked
WHERE place <= 3
ORDER BY category_id, place;
```

## Why
A window function numbers rows within each group. End the window ORDER BY with a unique key so the cutoff is stable. If the question says tied rows should all be kept, use `RANK()` or `DENSE_RANK()`.
