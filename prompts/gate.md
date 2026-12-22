<!-- prompt-version: 1 -->
Given the question and this result preview, does the result plausibly answer the question?

Question:
{{question}}

Evidence:
{{evidence}}

SQL:
{{sql}}

Result preview (columns, first rows, total row count):
{{result_preview}}

Count the result as a plausible answer only if all of these hold:
- Granularity: one row per the thing asked about (one row for a single value, one per entity for a list), with no duplicated entities.
- Columns: the columns asked for, and no unrelated extra ones.
- Not empty: it has rows or a value, unless the question implies there may be none.
- Magnitude: counts, sums and percentages are plausible for the question (percentages in the right scale, no huge or negative surprises, no all-NULL columns).
- Faithfulness: the SQL applies the filters, values and formulas stated in the question and evidence.
Give a probability from 0 (clearly wrong) to 1 (clearly right).
