import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT } from '../src/data/bird.js';
import { loadCustom } from '../src/data/custom.js';

const dir = path.join(REPO_ROOT, 'custom-set');

describe.skipIf(!existsSync(path.join(dir, 'questions.jsonl')))('custom held-out set (structure)', () => {
  const lines = readFileSync(path.join(dir, 'questions.jsonl'), 'utf8').split('\n').filter((l) => l.trim());
  const items = lines.map((l) => JSON.parse(l) as Record<string, string>);
  const traps = JSON.parse(readFileSync(path.join(dir, 'traps.json'), 'utf8')) as Record<string, { trap: string; wrongSqlExample: string }>;

  it('has 40 items with ids custom:01..custom:40', () => {
    expect(items.map((i) => i.id)).toEqual(Array.from({ length: 40 }, (_, i) => `custom:${String(i + 1).padStart(2, '0')}`));
  });
  it('every item has the loader fields, a 64-char goldHash and a trap entry', () => {
    for (const i of items) {
      expect(i.dbId && i.question && i.evidence && i.goldSql, i.id).toBeTruthy();
      expect(i.goldHash, i.id).toMatch(/^[0-9a-f]{64}$/);
      expect(traps[i.id!]?.trap && traps[i.id!]?.wrongSqlExample, i.id).toBeTruthy();
      expect(traps[i.id!]!.wrongSqlExample).not.toBe(i.goldSql);
    }
  });
  it('loads through loadCustom without warnings', () => {
    const r = loadCustom();
    expect(r.warning).toBeUndefined();
    expect(r.questions).toHaveLength(40);
  });
});
