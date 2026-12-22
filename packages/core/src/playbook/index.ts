import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { loadRuleEntries, type RuleEntry } from '../sql/rules/index.js';

const here = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(here, '../../../..');
export const DEFAULT_PLAYBOOK_DIR = join(REPO_ROOT, 'playbook');

export type Dialect = 'any' | 'sqlite' | 'postgres';

export interface PatternEntry {
  id: string;
  dialect: Dialect;
  /** Plain-English yes/no question scored by the decision model. */
  when: string;
  /** Markdown after the front matter. */
  body: string;
  /** Raw file text (hashed). */
  source: string;
}

export interface Playbook {
  dialect: 'sqlite' | 'postgres';
  rules: RuleEntry[];
  patterns: PatternEntry[];
  /** sha256 over rules.yaml and the pattern files kept for this dialect. */
  hash: string;
}

const FRONT = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

export function parsePattern(source: string, file = '(pattern)'): PatternEntry {
  const m = FRONT.exec(source);
  if (!m) throw new Error(`${file}: missing front matter`);
  const fm = parseYaml(m[1]!) as Record<string, unknown>;
  const id = fm['id'];
  const when = fm['when'];
  if (typeof id !== 'string' || typeof when !== 'string') throw new Error(`${file}: front matter needs string id and when`);
  const d = fm['dialect'];
  const dialect: Dialect = d === 'sqlite' || d === 'postgres' ? d : 'any';
  return { id, dialect, when, body: m[2]!.trim(), source };
}

const keep = (d: Dialect, run: 'sqlite' | 'postgres') => d === 'any' || d === run;

/** Load rules and patterns, keeping only entries usable on `dialect` (sqlite run => any + sqlite). */
export function loadPlaybook(opts: { dir?: string; dialect?: 'sqlite' | 'postgres' } = {}): Playbook {
  const dir = opts.dir ?? DEFAULT_PLAYBOOK_DIR;
  const dialect = opts.dialect ?? 'sqlite';
  const rulesPath = join(dir, 'rules.yaml');
  const rules = loadRuleEntries(rulesPath).filter((r) => keep(r.dialect, dialect));
  const patDir = join(dir, 'patterns');
  const patterns = readdirSync(patDir)
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map((f) => parsePattern(readFileSync(join(patDir, f), 'utf8'), f))
    .filter((p) => keep(p.dialect, dialect))
    .sort((a, b) => a.id.localeCompare(b.id));
  const h = createHash('sha256');
  h.update(`dialect:${dialect}\n`);
  h.update(readFileSync(rulesPath, 'utf8'));
  for (const p of patterns) h.update(`\n--${p.id}--\n${p.source}`);
  return { dialect, rules, patterns, hash: h.digest('hex') };
}

export function renderRules(rules: RuleEntry[]): string {
  return rules.map((r) => `- [${r.severity}] ${r.id}${r.check === 'deterministic' ? ' (checked by script)' : ''}: ${r.description ?? ''}`.trimEnd()).join('\n');
}

export function renderPatterns(patterns: PatternEntry[]): string {
  if (patterns.length === 0) return '(no patterns selected)';
  return patterns.map((p) => `### Pattern: ${p.id}\nApplies when: ${p.when}\n\n${p.body}`).join('\n\n');
}
