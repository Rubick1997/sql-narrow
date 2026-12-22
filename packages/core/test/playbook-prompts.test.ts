import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_PLAYBOOK_DIR, loadPlaybook, parsePattern, renderPatterns, renderRules } from '../src/playbook/index.js';
import { fillTemplate, loadPrompt, playbookHeader, promptHash, PROMPTS_DIR } from '../src/prompts.js';
import { setupByName } from '../src/setups/index.js';

describe('playbook loader', () => {
  it('parses front matter and body', () => {
    const p = parsePattern('---\nid: x\ndialect: sqlite\nwhen: "Is it x?"\n---\n## Problem\nbody\n');
    expect(p).toMatchObject({ id: 'x', dialect: 'sqlite', when: 'Is it x?' });
    expect(p.body.startsWith('## Problem')).toBe(true);
    expect(() => parsePattern('no front matter')).toThrow();
  });
  it('keeps any + sqlite patterns for a sqlite run and drops postgres ones', () => {
    const all = readdirSync(join(DEFAULT_PLAYBOOK_DIR, 'patterns')).map((f) => parsePattern(readFileSync(join(DEFAULT_PLAYBOOK_DIR, 'patterns', f), 'utf8')));
    const pg = all.filter((p) => p.dialect === 'postgres');
    expect(pg.length).toBeGreaterThan(0);
    const sqlite = loadPlaybook({ dialect: 'sqlite' });
    expect(sqlite.patterns.some((p) => p.dialect === 'postgres')).toBe(false);
    expect(sqlite.patterns).toHaveLength(all.length - pg.length);
    expect(sqlite.rules.every((r) => r.dialect !== 'postgres')).toBe(true);
    expect(loadPlaybook({ dialect: 'postgres' }).patterns.some((p) => p.dialect === 'sqlite')).toBe(false);
  });
  it('renders rules and patterns into the playbook header', () => {
    const pb = loadPlaybook();
    const header = playbookHeader(pb.rules, pb.patterns.slice(0, 2));
    expect(header).toContain('schema.exists');
    expect(header).toContain(`### Pattern: ${pb.patterns[0]!.id}`);
    expect(header).not.toMatch(/\{\{/);
    expect(renderRules(pb.rules)).toContain('[error]');
    expect(renderPatterns([])).toContain('no patterns');
  });
});

describe('prompts', () => {
  it('fills placeholders and rejects unknown ones', () => {
    expect(fillTemplate('a {{x}} b {{ y }}', { x: '1', y: '2' })).toBe('a 1 b 2');
    expect(() => fillTemplate('{{missing}}', {})).toThrow(/missing/);
    expect(loadPrompt('scout', { table_list: 'T', question: 'Q', evidence: 'E' })).toContain('Q');
  });
  it('prompt hash is stable and sensitive to template and playbook content', () => {
    const h1 = promptHash(['generalist'], {});
    expect(promptHash(['generalist'], {})).toBe(h1);
    expect(promptHash(['generalist', 'generalist'], {})).toBe(h1);
    expect(promptHash(['generalist'], { playbookHash: 'abc' })).not.toBe(h1);
    expect(setupByName('B').promptHash).toBe(setupByName('B').promptHash);
    expect(setupByName('A').promptHash).toBe(setupByName('B').promptHash); // same generalist prompt
    const hashes = new Set(['B', 'C', 'D', 'D-nogate'].map((n) => setupByName(n).promptHash));
    expect(hashes.size).toBe(4);
    expect(setupByName('B').playbookHash).toBeNull();
    expect(setupByName('C').playbookHash).toBe(loadPlaybook().hash);

    const dir = mkdtempSync(join(tmpdir(), 'prompts-'));
    try {
      cpSync(PROMPTS_DIR, dir, { recursive: true });
      expect(promptHash(['generalist'], { dir })).toBe(h1);
      writeFileSync(join(dir, 'generalist.md'), readFileSync(join(dir, 'generalist.md'), 'utf8') + '\nextra');
      expect(promptHash(['generalist'], { dir })).not.toBe(h1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('playbook hash changes when a pattern file changes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'playbook-'));
    try {
      cpSync(DEFAULT_PLAYBOOK_DIR, dir, { recursive: true });
      const h = loadPlaybook({ dir }).hash;
      expect(h).toBe(loadPlaybook().hash);
      const f = join(dir, 'patterns', readdirSync(join(dir, 'patterns')).find((n) => !n.startsWith('pg-'))!);
      writeFileSync(f, readFileSync(f, 'utf8') + '\nedit');
      expect(loadPlaybook({ dir }).hash).not.toBe(h);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
