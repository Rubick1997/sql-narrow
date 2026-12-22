---
id: use-evidence-literally
dialect: any
when: "Does the question come with evidence, a hint or a definition that gives an exact value, column or formula to use?"
---
## Problem
Paraphrasing evidence (different value spelling, a re-derived formula, a different column) changes the result even when the SQL looks reasonable.

## Wrong
```sql
-- evidence: "high value order" refers to total > 500; status 'Completed'
SELECT COUNT(*) FROM orders AS o
WHERE o.total >= 500 AND LOWER(o.status) = 'complete';
```

## Right
```sql
SELECT COUNT(*) FROM orders AS o
WHERE o.total > 500 AND o.status = 'Completed';
```

## Why
Copy operators, thresholds, value strings (with their case and spaces) and formulas exactly as given. When evidence names a column or an expression ("revenue = quantity * unit_price"), use that rather than a similar column you prefer. Confirm string values exist with a quick `SELECT DISTINCT` if a filter returns nothing.
