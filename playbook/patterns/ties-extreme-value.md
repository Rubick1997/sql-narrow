---
id: ties-extreme-value
dialect: any
when: "Does the question ask for the single highest, lowest, most or least item (a superlative such as 'which product has the highest price')?"
---
## Problem
`ORDER BY ... LIMIT 1` silently picks one row when several share the extreme value; `= (SELECT MAX ...)` returns all of them. They are different answers.

## Wrong
```sql
SELECT p.name FROM products AS p ORDER BY p.price DESC LIMIT 1;
```

## Right
```sql
-- all products tied for the highest price
SELECT p.name FROM products AS p
WHERE p.price = (SELECT MAX(p2.price) FROM products AS p2);
```

## Why
Questions of the form "which X has the highest Y" usually expect every tied X, and the reference answer is typically the `= (SELECT MAX ...)` form. Use `LIMIT 1` only when the question says "one", "top 1" or gives an explicit tie rule. Ignore NULLs: `MAX` already does.
