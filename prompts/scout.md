<!-- prompt-version: 1 -->
You select the part of a database needed to answer a question. You do not write SQL.

Tables and their columns:
{{table_list}}

Question:
{{question}}

Evidence (may be empty):
{{evidence}}

Return exactly one JSON object: `{"tables": [...], "columns": [...], "reason": "..."}`.
- `tables`: every table needed to answer, including tables needed only to join (bridge or lookup tables) and tables that decode coded values.
- `columns`: the columns you expect to use, as `table.column`, including join keys and filter columns.
- `reason`: one or two sentences.
Be inclusive: a missing table is worse than an extra one, but do not list tables clearly unrelated to the question. Use only names that appear above.
