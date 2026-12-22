// One real pattern-picker call against the decision provider. Needs RUN_OK=1 and .env.
import { readdirSync, readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { decisionFromEnv } from '../packages/core/src/decision/index.js';

process.loadEnvFile?.('.env');
const questions = readdirSync('playbook/patterns').map((f) => {
  const fm = parse(readFileSync(`playbook/patterns/${f}`, 'utf8').split('---')[1]!) as { id: string; when: string; dialect: string };
  return { key: fm.id, text: fm.when, dialect: fm.dialect };
}).filter((q) => q.dialect !== 'postgres');
const question = process.argv[2] ?? 'For each category, which product had the highest refund rate last year?';
const p = decisionFromEnv();
const out = await p.decide({ text: question }, questions, AbortSignal.timeout(30_000));
const ranked = Object.entries(out.probabilities).sort((a, b) => b[1] - a[1]);
console.log(`provider=${p.name} model=${p.model} q="${question}"`);
for (const [k, v] of ranked) console.log(v.toFixed(2), k);
console.log('refused:', out.refused, 'usage:', out.usage);
