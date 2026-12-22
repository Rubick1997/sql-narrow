---
id: dates-strftime
dialect: sqlite
when: "Does the question filter or group by a date, month, year, day, week or time window, or compare dates?"
---
## Problem
SQLite stores dates as text, so month/year grouping, ranges and arithmetic need explicit date functions, and inclusive end dates drop the last day.

## Wrong
```sql
SELECT SUBSTR(o.created_at, 1, 7) AS month, SUM(o.total)
FROM orders AS o
WHERE o.created_at BETWEEN '2024-01-01' AND '2024-01-31'
GROUP BY month;
```

## Right
```sql
SELECT strftime('%Y-%m', o.created_at) AS month, SUM(o.total) AS revenue
FROM orders AS o
WHERE o.created_at >= '2024-01-01' AND o.created_at < '2024-02-01'
GROUP BY month
ORDER BY month;
```

## Why
Look at a sample value first: `strftime` only parses ISO `YYYY-MM-DD[ HH:MM:SS]`; for other text formats use `SUBSTR` on the real layout. A half-open range (`>= start AND < next_start`) is correct for timestamps with a time part, where `BETWEEN '...-31'` misses most of the last day. Years as text: `strftime('%Y', d) = '2024'`.
