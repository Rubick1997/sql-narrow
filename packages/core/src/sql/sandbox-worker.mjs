// Runs inside a worker thread so a runaway query can be killed with worker.terminate().
import { parentPort, workerData } from 'node:worker_threads';
import Database from 'better-sqlite3';

const db = new Database(workerData.dbPath, { readonly: true, fileMustExist: true });

function norm(v) {
  if (v instanceof Uint8Array) return `<blob ${v.length} bytes>`;
  if (typeof v === 'bigint') return Number(v);
  return v;
}

parentPort.on('message', (msg) => {
  const t0 = performance.now();
  try {
    const stmt = db.prepare(msg.sql);
    if (!stmt.reader) throw new Error('statement does not return rows');
    const columns = stmt.columns().map((c) => c.name);
    const rows = [];
    let truncated = false;
    for (const row of stmt.raw(true).iterate()) {
      if (rows.length >= msg.maxRows) {
        truncated = true;
        break;
      }
      rows.push(row.map(norm));
    }
    parentPort.postMessage({ id: msg.id, ok: true, columns, rows, rowCount: rows.length, truncated, ms: Math.round(performance.now() - t0) });
  } catch (e) {
    parentPort.postMessage({ id: msg.id, ok: false, error: e instanceof Error ? e.message : String(e) });
  }
});
