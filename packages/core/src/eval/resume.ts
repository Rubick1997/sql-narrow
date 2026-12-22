import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TranscriptEntry } from '../agent/loop.js';
import { RateLimitError, UsageLimitError } from '../llm/provider.js';
import type { ResultRow } from './record.js';
import type { Session } from './sample.js';

/** Exit code used when a run stops cleanly because the usage window is exhausted. */
export const EXIT_STOPPED = 3;

export const rowKey = (r: Pick<ResultRow, 'questionId' | 'sessionId'>): string => (r.sessionId ? `${r.sessionId}|${r.questionId}` : r.questionId);

/** Keys of completed questions: questionId, or sessionId|questionId for setup A. */
export function completedKeys(rows: readonly ResultRow[]): Set<string> {
  return new Set(rows.map(rowKey));
}

export interface SessionProgress {
  /** Rows already done for this session, in position order. */
  done: ResultRow[];
  /** History rebuilt by replaying the stored transcripts, in order. */
  history: TranscriptEntry[];
  /** Index into session.questions of the next question to run. */
  nextIndex: number;
}

/** Rebuild a session's history from its stored rows. Throws if the stored rows do not match the planned session. */
export function sessionProgress(rows: readonly ResultRow[], session: Session): SessionProgress {
  const done = rows.filter((r) => r.sessionId === session.sessionId).sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  done.forEach((r, i) => {
    const planned = session.questions[i];
    if (!planned || planned.id !== r.questionId || r.position !== i + 1) {
      throw new Error(
        `session ${session.sessionId}: stored row ${i + 1} (${r.questionId}, position ${r.position}) does not match the planned question ${planned?.id ?? '(none)'}. ` +
          'Was the run started with a different seed, db filter or question set? Use a new --run-id.',
      );
    }
  });
  return { done, history: done.flatMap((r) => r.transcript ?? []), nextIndex: done.length };
}

export interface SessionStop {
  sessionId: string;
  /** Position that could not be run. */
  position: number;
  reason: 'context_budget';
  historyChars: number;
}

export const sessionStopsFile = (runDir: string): string => join(runDir, 'A.session-stops.jsonl');

export function recordSessionStop(runDir: string, s: SessionStop): void {
  mkdirSync(runDir, { recursive: true });
  appendFileSync(sessionStopsFile(runDir), `${JSON.stringify(s)}\n`);
}

export function readSessionStops(runDir: string): SessionStop[] {
  const f = sessionStopsFile(runDir);
  if (!existsSync(f)) return [];
  return readFileSync(f, 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .flatMap((l) => {
      try {
        return [JSON.parse(l) as SessionStop];
      } catch {
        return [];
      }
    });
}

export interface StoppedInfo {
  runId: string;
  stoppedAt: string;
  /** ISO time when the usage window should reset, if the provider said so. */
  resetAt: string | null;
  kind: 'usage_limit' | 'rate_limit';
  message: string;
  setup: string | null;
  questionId: string | null;
  hint: string;
}

export const stoppedFile = (runDir: string): string => join(runDir, 'STOPPED.json');

export function isStopError(e: unknown): e is UsageLimitError | RateLimitError {
  return e instanceof UsageLimitError || e instanceof RateLimitError;
}

export function stopMessage(info: Pick<StoppedInfo, 'resetAt'>): string {
  const when = info.resetAt ? new Date(info.resetAt).toLocaleString() : 'the usage window resets (reset time unknown)';
  return `resume after ${when} by re-running the same command`;
}

export function writeStopped(runDir: string, runId: string, e: UsageLimitError | RateLimitError, where: { setup?: string; questionId?: string } = {}): StoppedInfo {
  const resetAt = e instanceof UsageLimitError && e.resetAt ? e.resetAt.toISOString() : null;
  const info: StoppedInfo = {
    runId,
    stoppedAt: new Date().toISOString(),
    resetAt,
    kind: e instanceof UsageLimitError ? 'usage_limit' : 'rate_limit',
    message: e.message,
    setup: where.setup ?? null,
    questionId: where.questionId ?? null,
    hint: '',
  };
  info.hint = stopMessage(info);
  mkdirSync(runDir, { recursive: true });
  writeFileSync(stoppedFile(runDir), `${JSON.stringify(info, null, 2)}\n`);
  return info;
}

export function clearStopped(runDir: string): void {
  rmSync(stoppedFile(runDir), { force: true });
}

export function readStopped(runDir: string): StoppedInfo | null {
  const f = stoppedFile(runDir);
  return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as StoppedInfo) : null;
}

