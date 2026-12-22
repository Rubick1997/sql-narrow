import type Database from 'better-sqlite3';
import type { Extraction } from '../identifiers.js';
import type { SchemaInfo } from '../schema.js';

export type Severity = 'error' | 'warn';

export interface Violation {
  ruleId: string;
  severity: Severity;
  message: string;
  /** The offending identifier, when the rule is about one. */
  identifier?: string;
  kind?: 'table' | 'column';
}

export interface RuleContext {
  sql: string;
  schema: SchemaInfo;
  db?: Database.Database | undefined;
  extraction: Extraction;
}

export interface Rule {
  id: string;
  /** Default severity; playbook/rules.yaml may override. */
  severity: Severity;
  check(ctx: RuleContext): Violation[];
}
