---
id: string-match-case-wildcards
dialect: sqlite
when: "Does the question match text by name, keyword, email or partial value (equals, starts with, contains) rather than by a numeric or id value?"
---
## Problem
Exact matches break on case or stray spaces, and `_` and `%` inside the searched text act as LIKE wildcards.

## Wrong
```sql
SELECT u.id FROM users AS u WHERE u.email LIKE '%john_doe%';
SELECT u.id FROM users AS u WHERE u.name = 'alice';
```

## Right
```sql
SELECT u.id FROM users AS u
WHERE u.email LIKE '%john\_doe%' ESCAPE '\';

SELECT u.id FROM users AS u
WHERE LOWER(TRIM(u.name)) = LOWER('alice');
```

## Why
SQLite `LIKE` is case-insensitive for ASCII only and has no `ILIKE`; `=` is case-sensitive. Escape `_`, `%` with `ESCAPE`. Before filtering on a value, check its exact stored spelling with `SELECT DISTINCT`, and copy values from the evidence text exactly.
