import Database from 'better-sqlite3';
import { Worker } from 'node:worker_threads';
import { config } from '../../../../config.js';
import { assertReadOnly, ReadOnlyError } from './readonly.js';

export { assertReadOnly, checkReadOnly, ReadOnlyError } from './readonly.js';

export interface QueryResult {
  columns: string[];
  rows: unknown[][];
  /** Rows returned (after the cap). */
  rowCount: number;
  /** True when more rows existed than the cap. */
  truncated: boolean;
  ms: number;
}

export class SqlTimeoutError extends Error {
  override name = 'SqlTimeoutError';
}
export class SqlExecError extends Error {
  override name = 'SqlExecError';
}

export function openReadOnly(dbPath: string): Database.Database {
  return new Database(dbPath, { readonly: true, fileMustExist: true });
}

interface Pending {
  resolve: (r: QueryResult) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

/**
 * Read-only SQLite sandbox. Queries run in a worker thread that is terminated on timeout
 * (better-sqlite3 has no progress handler), then lazily respawned. `db` is a second read-only
 * handle on the main thread for schema introspection and EXPLAIN.
 */
export class Sandbox {
  readonly db: Database.Database;
  private worker: Worker | null = null;
  private seq = 0;
  private readonly pending = new Map<number, Pending>();

  constructor(
    readonly dbPath: string,
    private readonly defaults: { timeoutMs: number; maxRows: number } = {
      timeoutMs: config.sql.queryTimeoutMs,
      maxRows: config.sql.finalMaxRows,
    },
  ) {
    this.db = openReadOnly(dbPath);
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const w = new Worker(new URL('./sandbox-worker.mjs', import.meta.url), { workerData: { dbPath: this.dbPath } });
    w.on('message', (m: { id: number; ok: boolean; error?: string } & Partial<QueryResult>) => {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      clearTimeout(p.timer);
      if (m.ok) p.resolve({ columns: m.columns!, rows: m.rows!, rowCount: m.rowCount!, truncated: m.truncated!, ms: m.ms! });
      else p.reject(new SqlExecError(m.error ?? 'unknown error'));
    });
    w.on('error', (e) => this.failAll(e instanceof Error ? e : new Error(String(e))));
    w.on('exit', () => {
      if (this.worker === w) this.worker = null;
    });
    this.worker = w;
    return w;
  }

  private failAll(e: Error): void {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(e);
      this.pending.delete(id);
    }
    this.worker = null;
  }

  /** Validate, then run. Throws ReadOnlyError, SqlTimeoutError or SqlExecError. */
  async query(sql: string, opts: { timeoutMs?: number; maxRows?: number } = {}): Promise<QueryResult> {
    const clean = assertReadOnly(sql);
    const timeoutMs = opts.timeoutMs ?? this.defaults.timeoutMs;
    const maxRows = opts.maxRows ?? this.defaults.maxRows;
    const worker = this.ensureWorker();
    const id = ++this.seq;
    return new Promise<QueryResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.worker = null;
        void worker.terminate();
        reject(new SqlTimeoutError(`query exceeded ${timeoutMs} ms and was cancelled`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      worker.postMessage({ id, sql: clean, maxRows });
    });
  }

  /** Never throws: error text instead, in the shape the agent loop expects. */
  async tryQuery(sql: string, opts: { timeoutMs?: number; maxRows?: number } = {}): Promise<({ ok: true } & QueryResult) | { ok: false; error: string }> {
    try {
      return { ok: true, ...(await this.query(sql, opts)) };
    } catch (e) {
      if (e instanceof ReadOnlyError) return { ok: false, error: `rejected: ${e.message}` };
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  async close(): Promise<void> {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error('sandbox closed'));
      this.pending.delete(id);
    }
    const w = this.worker;
    this.worker = null;
    if (w) await w.terminate();
    this.db.close();
  }
}
