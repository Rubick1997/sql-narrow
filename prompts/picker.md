<!-- prompt-version: 1 -->
You decide which SQL tips are relevant to a user question. You do not write SQL.

Question:
{{question}}

Evidence:
{{evidence}}

Schema slice:
{{schema_slice}}

Below is a list of tips, each identified by a key and a yes/no question. For each tip, give a probability from 0 to 1 that the answer to its question is yes for the user question above.
- Judge the question and schema, not whether the tip is generally useful.
- Most tips should be near 0. Give a high score only when the question clearly involves what the tip asks about.

{{pattern_questions}}

Return exactly one JSON object: `{"probabilities": {"<key>": <number>, ...}}` with every key present.
