---
id: wrong-join-key
dialect: any
when: "Does the question need rows from two tables where either table has more than one id-like column (for example id, account_id, user_id, external_id)?"
---
## Problem
Two tables can share plausible-looking id columns that refer to different things, and joining the wrong pair returns another entity's data or nothing.

## Wrong
```sql
SELECT a.id, s.plan
FROM accounts AS a
JOIN subscriptions AS s ON s.id = a.id;
```

## Right
```sql
SELECT a.id, s.plan
FROM accounts AS a
JOIN subscriptions AS s ON s.account_id = a.id;
```

## Why
Read the foreign-key list and column names: a child's `account_id` points to the parent's primary key `id`. Never join `id` to `id` across unrelated tables. If foreign keys are not declared, spot-check by selecting a few joined rows and confirming they make sense.
