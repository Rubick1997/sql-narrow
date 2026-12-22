<!-- prompt-version: 1 -->
You are a fresh reviewer of a SQLite query. You have not seen how it was written. Decide whether it correctly answers the question.

Question:
{{question}}

Evidence:
{{evidence}}

Schema slice:
{{schema_slice}}

SQL:
{{sql}}

Result preview:
{{result_preview}}

Reason this was sent to you:
{{gate_reason}}

SQL rules:
{{rules}}

Check: tables and columns exist; joins use the right keys and do not fan out; filters match the question and evidence literally; NULL, empty-string and tie handling; granularity; requested columns only; no rule violations.

Reply with exactly one JSON object: `{"verdict": "accept" | "rewrite", "sql": "...", "reason": "..."}`.
- `accept`: the query is right; omit `sql`.
- `rewrite`: include a complete corrected single SELECT in `sql` that uses only existing tables and columns.
- `reason`: one or two sentences.
When in doubt about a real defect, rewrite; do not rewrite for style.
