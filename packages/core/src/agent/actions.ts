import { z } from 'zod';

export const InspectSchemaAction = z.object({
  action: z.literal('inspect_schema'),
  tables: z.array(z.string()).optional(),
});
export const RunSqlAction = z.object({
  action: z.literal('run_sql'),
  sql: z.string().min(1),
  purpose: z.string().min(1),
});
export const FinalAnswerAction = z.object({
  action: z.literal('final_answer'),
  sql: z.string().min(1),
  notes: z.string().optional(),
});

export const ActionSchema = z.discriminatedUnion('action', [InspectSchemaAction, RunSqlAction, FinalAnswerAction]);
export type Action = z.infer<typeof ActionSchema>;

/**
 * JSON Schema handed to the CLI. The top level must be a plain object (no oneOf), so the
 * per-action required fields are enforced afterwards by `parseAction` (zod).
 */
export const actionJsonSchema = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['inspect_schema', 'run_sql', 'final_answer'] },
    tables: { type: 'array', items: { type: 'string' }, description: 'inspect_schema: tables to describe; omit for the table list.' },
    sql: { type: 'string', description: 'run_sql / final_answer: one SELECT or WITH statement.' },
    purpose: { type: 'string', description: 'run_sql: why you are running this exploratory query.' },
    notes: { type: 'string', description: 'final_answer: optional short notes.' },
  },
  required: ['action'],
  additionalProperties: false,
} as const;

export type ParsedAction = { ok: true; action: Action } | { ok: false; error: string };

export function parseAction(raw: unknown): ParsedAction {
  const r = ActionSchema.safeParse(raw);
  if (r.success) return { ok: true, action: r.data };
  const msg = r.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ');
  return { ok: false, error: msg };
}
