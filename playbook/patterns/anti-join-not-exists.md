---
id: anti-join-not-exists
dialect: any
when: "Does the question ask for rows of one table that have no matching row in another table (for example, never ordered, without any activity)?"
---
## Problem
"Rows with no related rows" is easy to write with `NOT IN`, but a single NULL in the subquery makes the whole condition unknown and the result silently empty.

## Wrong
```sql
SELECT u.id
FROM users AS u
WHERE u.id NOT IN (SELECT o.user_id FROM orders AS o);
```

## Right
```sql
SELECT u.id
FROM users AS u
WHERE NOT EXISTS (SELECT 1 FROM orders AS o WHERE o.user_id = u.id);
```

## Why
`x NOT IN (1, NULL)` is never true. `NOT EXISTS` ignores NULLs and is safe whatever the data. `LEFT JOIN ... WHERE o.id IS NULL` is an equivalent alternative.
