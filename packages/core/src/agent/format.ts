export interface TabularResult {
  columns: string[];
  rows: unknown[][];
  rowCount: number;
  truncated: boolean;
}

/** Render a result for the model, capped at maxRows rows and maxBytes bytes. */
export function formatResult(r: TabularResult, maxRows: number, maxBytes: number): string {
  const lines: string[] = [r.columns.join(' | ')];
  let shown = 0;
  let bytes = lines[0]!.length;
  let cut = r.truncated;
  for (const row of r.rows.slice(0, maxRows)) {
    const line = row.map((v) => (v === null ? 'NULL' : typeof v === 'bigint' ? v.toString() : String(v))).join(' | ');
    if (bytes + line.length + 1 > maxBytes) {
      cut = true;
      break;
    }
    lines.push(line);
    bytes += line.length + 1;
    shown++;
  }
  if (shown < r.rows.length) cut = true;
  lines.push(cut ? `(${shown} of ${r.rowCount}${r.truncated ? '+' : ''} rows shown, truncated)` : `(${r.rowCount} rows)`);
  return lines.join('\n');
}
