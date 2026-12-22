---
id: enum-lookup-codes
dialect: any
when: "Does the question mention a status, type, level or category that the schema stores as a code or small integer (or as a foreign key to a small lookup table)?"
---
## Problem
Code values are rarely intuitive or contiguous, and guessing that `2` means "cancelled" produces plausible but wrong results.

## Wrong
```sql
SELECT COUNT(*) FROM orders AS o WHERE o.status_id = 2;
```

## Right
```sql
SELECT COUNT(*)
FROM orders AS o
JOIN order_status AS s ON s.id = o.status_id
WHERE s.name = 'cancelled';
```

## Why
Look up the meaning in the lookup table (`SELECT * FROM order_status`), in the column description, or in the evidence text; compare by the descriptive value, not the raw number. If the evidence defines the mapping ("status 2 = cancelled"), follow it literally. Include every code that fits the wording (all "approved" variants), not only the first.
