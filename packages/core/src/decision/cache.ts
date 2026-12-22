import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DecisionInput, DecisionOutput, DecisionProvider, Question } from './provider.js';

export function decisionCacheKey(name: string, model: string, input: DecisionInput, questions: Question[]): string {
  return createHash('sha256').update(JSON.stringify({ name, model, input, questions })).digest('hex');
}

/** Wraps any DecisionProvider; results are stored as JSON files so reruns cost nothing. */
export class CachedDecisionProvider implements DecisionProvider {
  readonly name: string;
  readonly model: string;
  hits = 0;
  misses = 0;

  constructor(private readonly inner: DecisionProvider, private readonly dir: string = '.cache/decisions') {
    this.name = inner.name;
    this.model = inner.model;
  }

  async decide(input: DecisionInput, questions: Question[], signal: AbortSignal): Promise<DecisionOutput> {
    const key = decisionCacheKey(this.inner.name, this.inner.model, input, questions);
    const file = join(this.dir, `${key}.json`);
    try {
      const cached = JSON.parse(await readFile(file, 'utf8')) as DecisionOutput;
      this.hits++;
      return { ...cached, usage: { ...cached.usage, costUsd: 0 } };
    } catch {
      // miss (or unreadable file): fall through
    }
    this.misses++;
    const out = await this.inner.decide(input, questions, signal);
    await mkdir(this.dir, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(out));
    await rename(tmp, file);
    return out;
  }
}
