import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const listFile = join(root, 'docs/denylist.txt');

describe.skipIf(!existsSync(listFile))('denylist leak check', () => {
  it('no term from docs/denylist.txt appears in tracked or untracked-not-ignored files', () => {
    const terms = readFileSync(listFile, 'utf8')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l !== '' && !l.startsWith('#'))
      .map((t) => t.toLowerCase());
    const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { cwd: root, encoding: 'utf8' })
      .split('\0')
      .filter(Boolean);
    const hits: string[] = [];
    for (const f of files) {
      const p = join(root, f);
      if (!existsSync(p) || !statSync(p).isFile() || statSync(p).size > 5_000_000) continue;
      const buf = readFileSync(p);
      if (buf.includes(0)) continue; // binary
      const text = buf.toString('utf8').toLowerCase();
      for (const t of terms) if (text.includes(t)) hits.push(`${f}: ${t}`);
    }
    expect(hits, `denylisted terms found:\n${hits.join('\n')}`).toEqual([]);
  });
});
