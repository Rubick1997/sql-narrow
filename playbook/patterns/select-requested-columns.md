---
id: select-requested-columns
dialect: any
when: "Does the question name specific fields to return (such as 'list the name and price') or ask for a single value or count?"
---
## Problem
Extra columns, helper counts or `SELECT *` make the result differ from what was asked, and a result that is compared column-for-column counts as wrong.

## Wrong
```sql
SELECT p.*, COUNT(*) AS n
FROM products AS p
JOIN order_items AS oi ON oi.product_id = p.id
GROUP BY p.id
ORDER BY n DESC LIMIT 1;
```

## Right
```sql
SELECT p.name
FROM products AS p
JOIN order_items AS oi ON oi.product_id = p.id
GROUP BY p.id
ORDER BY COUNT(*) DESC, p.id
LIMIT 1;
```

## Why
Return exactly the columns the question names, in that order. Sort or filter by an expression directly (`ORDER BY COUNT(*)`) instead of exposing it. Do not add id or rank columns unless requested. A "how many" question returns one column, a "list" question only the listed fields.
