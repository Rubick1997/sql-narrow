import type Database from 'better-sqlite3';

export interface ColumnInfo {
  name: string;
  /** Declared type exactly as written (may be empty). */
  type: string;
  notnull: boolean;
  pk: boolean;
  /** Single-column PRIMARY KEY or single-column UNIQUE index. */
  unique: boolean;
  samples: string[];
}

export interface ForeignKey {
  from: string;
  table: string;
  to: string | null;
}

export interface TableInfo {
  name: string;
  kind: 'table' | 'view';
  columns: ColumnInfo[];
  foreignKeys: ForeignKey[];
  ddl: string;
}

export interface SchemaInfo {
  tables: TableInfo[];
}

const q = (id: string) => `"${id.replace(/"/g, '""')}"`;

export function loadSchema(db: Database.Database, opts: { samples?: boolean; sampleCount?: number } = {}): SchemaInfo {
  const withSamples = opts.samples ?? true;
  const n = opts.sampleCount ?? 3;
  const rows = db
    .prepare(`SELECT name, type, sql FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name`)
    .all() as Array<{ name: string; type: 'table' | 'view'; sql: string | null }>;
  const tables: TableInfo[] = rows.map((r) => {
    const cols = db.prepare(`PRAGMA table_info(${q(r.name)})`).all() as Array<{ name: string; type: string; notnull: number; pk: number }>;
    const fks = db.prepare(`PRAGMA foreign_key_list(${q(r.name)})`).all() as Array<{ from: string; table: string; to: string | null }>;
    const uniqueCols = new Set<string>();
    if (r.type === 'table') {
      const idx = db.prepare(`PRAGMA index_list(${q(r.name)})`).all() as Array<{ name: string; unique: number }>;
      for (const i of idx) {
        if (!i.unique) continue;
        const info = db.prepare(`PRAGMA index_info(${q(i.name)})`).all() as Array<{ name: string }>;
        if (info.length === 1) uniqueCols.add(info[0]!.name.toLowerCase());
      }
    }
    const pkCount = cols.filter((c) => c.pk > 0).length;
    const columns: ColumnInfo[] = cols.map((c) => {
      let samples: string[] = [];
      if (withSamples) {
        try {
          const vals = db
            .prepare(`SELECT DISTINCT ${q(c.name)} AS v FROM ${q(r.name)} WHERE ${q(c.name)} IS NOT NULL LIMIT ${n}`)
            .raw(true)
            .all() as unknown[][];
          samples = vals.map((v) => renderSample(v[0]));
        } catch {
          samples = [];
        }
      }
      return { name: c.name, type: c.type, notnull: c.notnull === 1, pk: c.pk > 0, unique: uniqueCols.has(c.name.toLowerCase()) || (c.pk > 0 && pkCount === 1), samples };
    });
    return {
      name: r.name,
      kind: r.type,
      columns,
      foreignKeys: fks.map((f) => ({ from: f.from, table: f.table, to: f.to })),
      ddl: r.sql ?? '',
    };
  });
  return { tables };
}

function renderSample(v: unknown): string {
  if (v instanceof Uint8Array) return `<blob ${v.length}B>`;
  const s = String(v);
  return s.length > 60 ? s.slice(0, 57) + '...' : s;
}

export function findTable(schema: SchemaInfo, name: string): TableInfo | undefined {
  const l = name.toLowerCase();
  return schema.tables.find((t) => t.name.toLowerCase() === l);
}

export function findColumn(t: TableInfo, name: string): ColumnInfo | undefined {
  const l = name.toLowerCase();
  return t.columns.find((c) => c.name.toLowerCase() === l);
}

/** Table list for the scout: names and column names only. */
export function tableList(schema: SchemaInfo): string {
  return schema.tables.map((t) => `${t.name}(${t.columns.map((c) => c.name).join(', ')})`).join('\n');
}

/** DDL + sample values + foreign keys for the named tables (unknown names are reported). */
export function schemaSlice(schema: SchemaInfo, names: string[]): string {
  const out: string[] = [];
  const missing: string[] = [];
  for (const nm of names) {
    const t = findTable(schema, nm);
    if (!t) {
      missing.push(nm);
      continue;
    }
    out.push(`-- ${t.kind} ${t.name}`);
    out.push(t.ddl.trim() ? `${t.ddl.trim()};` : `CREATE TABLE ${q(t.name)} (${t.columns.map((c) => `${q(c.name)} ${c.type}`.trim()).join(', ')});`);
    const samples = t.columns.filter((c) => c.samples.length > 0).map((c) => `--   ${c.name}: ${c.samples.join(' | ')}`);
    if (samples.length) out.push('-- sample values', ...samples);
    if (t.foreignKeys.length) {
      out.push('-- foreign keys', ...t.foreignKeys.map((f) => `--   ${t.name}.${f.from} -> ${f.table}${f.to ? `.${f.to}` : ''}`));
    }
    out.push('');
  }
  if (missing.length) out.push(`-- no such table: ${missing.join(', ')}`);
  return out.join('\n').trimEnd();
}
