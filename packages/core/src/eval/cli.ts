import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from '../playbook/index.js';
import { EXIT_STOPPED, stopMessage } from './resume.js';
import type { RunOutcome } from './run.js';

export type Args = Record<string, string | true>;

export function parseArgs(argv: string[]): Args {
  const out: Args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith('--')) continue;
    const eq = a.indexOf('=');
    if (eq > 0) out[a.slice(2, eq)] = a.slice(eq + 1);
    else if (argv[i + 1] !== undefined && !argv[i + 1]!.startsWith('--')) out[a.slice(2)] = argv[++i]!;
    else out[a.slice(2)] = true;
  }
  return out;
}

export const argStr = (a: Args, k: string): string | undefined => (typeof a[k] === 'string' ? (a[k] as string) : undefined);
export const argNum = (a: Args, k: string): number | undefined => {
  const v = argStr(a, k);
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`--${k} must be a number`);
  return n;
};

/** Load .env into process.env (does not override variables already set). */
export function loadDotEnv(): void {
  const f = join(REPO_ROOT, '.env');
  if (existsSync(f)) process.loadEnvFile(f);
}

/** Print the resume hint and return the process exit code (3 when stopped on a usage limit). */
export function exitCodeFor(outcome: RunOutcome, log: (s: string) => void = console.log): number {
  if (!outcome.stopped) return 0;
  log(`\nStopped: ${outcome.stopped.message}`);
  log(`${stopMessage(outcome.stopped)}  (details: ${outcome.runDir}/STOPPED.json)`);
  return EXIT_STOPPED;
}
