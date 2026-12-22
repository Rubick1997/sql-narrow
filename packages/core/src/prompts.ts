import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT, renderPatterns, renderRules, type PatternEntry, type Playbook } from './playbook/index.js';

export const PROMPTS_DIR = join(REPO_ROOT, 'prompts');

export type PromptName = 'generalist' | 'playbook-header' | 'scout' | 'picker' | 'writer' | 'gate' | 'reviewer';

/** Raw template text, with `{{placeholders}}` untouched. */
export function loadPromptSource(name: PromptName, dir: string = PROMPTS_DIR): string {
  return readFileSync(join(dir, `${name}.md`), 'utf8');
}

/** Replace `{{name}}` placeholders. Unknown placeholders are an error (catches typos in templates). */
export function fillTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_m, k: string) => {
    const v = vars[k];
    if (v === undefined) throw new Error(`prompt placeholder {{${k}}} has no value`);
    return v;
  });
}

export function loadPrompt(name: PromptName, vars: Record<string, string> = {}, dir?: string): string {
  return fillTemplate(loadPromptSource(name, dir), vars);
}

/** Strip the leading HTML version comment. */
export const stripVersion = (s: string): string => s.replace(/^<!--[\s\S]*?-->\s*/, '');

export function playbookHeader(rules: Playbook['rules'], patterns: PatternEntry[]): string {
  return stripVersion(loadPrompt('playbook-header', { rules: renderRules(rules), patterns: renderPatterns(patterns) })).trim();
}

/**
 * sha256 over the raw template sources a setup uses (plus any literal prompt strings the code adds)
 * and the playbook hash when the setup uses the playbook. Stable: depends only on file contents.
 */
export function promptHash(names: PromptName[], opts: { playbookHash?: string; extra?: string[]; dir?: string } = {}): string {
  const h = createHash('sha256');
  for (const n of [...new Set(names)].sort()) h.update(`prompt:${n}\n${loadPromptSource(n, opts.dir)}\n`);
  for (const e of opts.extra ?? []) h.update(`extra:${e}\n`);
  if (opts.playbookHash) h.update(`playbook:${opts.playbookHash}\n`);
  return h.digest('hex');
}
