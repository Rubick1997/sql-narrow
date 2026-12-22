---
id: empty-string-vs-null
dialect: any
when: "Does the question count, filter or list rows based on a text value being missing, blank, unknown or not provided?"
---
## Problem
"Missing" text is often stored as an empty string rather than NULL, so `IS NULL` finds nothing, or a count of non-null values includes blanks.

## Wrong
```sql
SELECT COUNT(*) FROM users AS u WHERE u.email IS NULL;
SELECT COUNT(u.email) FROM users AS u;
```

## Right
```sql
SELECT COUNT(*) FROM users AS u
WHERE u.email IS NULL OR TRIM(u.email) = '';

SELECT COUNT(NULLIF(TRIM(u.email), '')) FROM users AS u;
```

## Why
Check a few rows (`SELECT DISTINCT email = '' ...`) to see which convention the data uses. `NULLIF(x, '')` turns blanks into NULL so aggregates skip them; use both tests when unsure.
