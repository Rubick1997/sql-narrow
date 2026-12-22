/**
 * Downloads the BIRD data (never committed; data/ is gitignored).
 *   - Arcwise-Plat questions (Jin et al., CC BY-SA 4.0), pinned to a commit SHA
 *   - BIRD Mini-Dev 2025-07-04 archive json (HF, pinned) -> difficulty labels, joined by question_id
 *   - corrected column descriptions (csv)
 *   - BIRD Mini-Dev SQLite databases (official bird-bench zip; resumable, skipped if present)
 * Usage: pnpm data:download [--force]
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { birdPaths, QUESTION_FILES } from '../packages/core/src/data/bird.js';
import { openReadOnly } from '../packages/core/src/sql/sandbox.js';

const FORCE = process.argv.includes('--force');
const KANG_REPO = 'uiuc-kang-lab/text_to_sql_benchmarks';
const KANG_SHA = 'fe766045c55b6875a43b30e9ac7683df5582f8cf';
const HF_SHA = '5b256b5a9c17478f06ed6912612e9a14d17065c8';
const HF_DIFFICULTY_URL = `https://huggingface.co/datasets/birdsql/bird_mini_dev/resolve/${HF_SHA}/archive/bird_mini_dev_2025-07-04/data/mini_dev_sqlite-00000-of-00001.json`;
const DB_ZIPS = ['https://bird-bench.oss-cn-beijing.aliyuncs.com/minidev.zip', 'https://bird-bench.oss-cn-beijing.aliyuncs.com/dev.zip'];

const P = birdPaths();
const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const log = (s: string) => console.log(s);

async function getText(url: string): Promise<string> {
  const r = await fetch(url, { redirect: 'follow' });
  if (!r.ok) throw new Error(`GET ${url} -> ${r.status}`);
  return r.text();
}

async function downloadResumable(url: string, dest: string): Promise<void> {
  const head = await fetch(url, { method: 'HEAD', redirect: 'follow' });
  if (!head.ok) throw new Error(`HEAD ${url} -> ${head.status}`);
  const total = Number(head.headers.get('content-length') ?? 0);
  for (let attempt = 1; attempt <= 5; attempt++) {
    const have = existsSync(dest) ? statSync(dest).size : 0;
    if (total && have === total) return;
    if (total && have > total) rmSync(dest);
    const start = existsSync(dest) ? statSync(dest).size : 0;
    log(`  ${path.basename(dest)}: ${start}/${total} bytes (attempt ${attempt})`);
    try {
      const r = await fetch(url, { redirect: 'follow', headers: start ? { Range: `bytes=${start}-` } : {} });
      if (r.status === 416) return;
      if (!r.ok || !r.body) throw new Error(`GET ${url} -> ${r.status}`);
      const append = r.status === 206;
      await pipeline(Readable.fromWeb(r.body as never), createWriteStream(dest, { flags: append ? 'a' : 'w' }));
    } catch (e) {
      log(`  interrupted: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (!total || statSync(dest).size !== total) throw new Error(`incomplete download of ${url}`);
}

function unzipAll(zip: string, outDir: string): void {
  mkdirSync(outDir, { recursive: true });
  execFileSync('unzip', ['-q', '-o', zip, '-d', outDir], { stdio: 'inherit' });
  for (const z of walk(outDir).filter((f) => f.endsWith('.zip'))) {
    const sub = z.slice(0, -4) + '__unz';
    log(`  nested zip: ${path.relative(outDir, z)}`);
    unzipAll(z, sub);
  }
}

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

async function main() {
  mkdirSync(path.join(P.dir, 'questions'), { recursive: true });
  const raw = `https://raw.githubusercontent.com/${KANG_REPO}/${KANG_SHA}`;

  // 1. questions
  log('Questions (Arcwise-Plat)');
  const fullText = await getText(`${raw}/data/${QUESTION_FILES.full}`);
  const sqlOnlyText = await getText(`${raw}/data/${QUESTION_FILES['sql-only']}`);
  writeFileSync(P.questions('full'), fullText);
  writeFileSync(P.questions('sql-only'), sqlOnlyText);
  const questions = JSON.parse(fullText) as { question_id: string | number; db_id: string }[];
  const dbIds = [...new Set(questions.map((q) => q.db_id))].sort();
  log(`  ${questions.length} items, ${dbIds.length} databases`);

  // 2. difficulty join
  log('Difficulty (BIRD Mini-Dev 2025-07-04 archive, HF)');
  const hfText = await getText(HF_DIFFICULTY_URL);
  const hf = JSON.parse(hfText) as { question_id: number | string; db_id: string; difficulty?: string }[];
  const hfMap = new Map(hf.map((h) => [String(h.question_id), h]));
  const difficulty: Record<string, string> = {};
  let mismatch = 0;
  for (const q of questions) {
    const h = hfMap.get(String(q.question_id));
    if (h?.difficulty) {
      difficulty[String(q.question_id)] = h.difficulty;
      if (h.db_id !== q.db_id) mismatch++;
    }
  }
  writeFileSync(P.difficulty, JSON.stringify(difficulty, null, 1));
  const joined = Object.keys(difficulty).length;
  log(`  join coverage: ${joined}/${questions.length} (db_id mismatches: ${mismatch})`);

  // 3. descriptions
  log('Column descriptions');
  const tree = JSON.parse(await getText(`https://api.github.com/repos/${KANG_REPO}/git/trees/${KANG_SHA}?recursive=1`)) as { tree: { path: string }[] };
  const csvs = tree.tree.map((t) => t.path).filter((p) => /^data\/schemas\/[^/]+\/database_description\/[^/]+\.csv$/.test(p));
  let nCsv = 0;
  for (const p of csvs) {
    const [, , db, , file] = p.split('/') as [string, string, string, string, string];
    if (!dbIds.includes(db)) continue;
    const dest = path.join(P.descriptions, db, file);
    mkdirSync(path.dirname(dest), { recursive: true });
    writeFileSync(dest, await getText(`${raw}/${p.split('/').map(encodeURIComponent).join('/')}`));
    nCsv++;
  }
  log(`  ${nCsv} csv files`);

  // 4. databases
  log('Databases');
  const dbPathOf = (db: string) => path.join(P.databases, db, `${db}.sqlite`);
  let usedUrl = '';
  if (!FORCE && dbIds.every((d) => existsSync(dbPathOf(d)))) {
    log('  all present, skipping download');
    usedUrl = existingManifestUrl();
  } else {
    const dl = path.join(P.dir, '_dl');
    mkdirSync(dl, { recursive: true });
    let found = false;
    for (const url of DB_ZIPS) {
      const zip = path.join(dl, path.basename(url));
      try {
        await downloadResumable(url, zip);
        const ex = path.join(dl, `${path.basename(url, '.zip')}_extracted`);
        rmSync(ex, { recursive: true, force: true });
        unzipAll(zip, ex);
        const files = walk(ex).filter((f) => f.endsWith('.sqlite'));
        const missing: string[] = [];
        for (const db of dbIds) {
          const cands = files.filter((f) => path.basename(f) === `${db}.sqlite`);
          const pick = cands.sort((a, b) => statSync(b).size - statSync(a).size)[0];
          if (!pick) {
            missing.push(db);
            continue;
          }
          mkdirSync(path.dirname(dbPathOf(db)), { recursive: true });
          renameSync(pick, dbPathOf(db));
        }
        if (missing.length) {
          log(`  ${url}: missing ${missing.join(', ')}; trying next source`);
          continue;
        }
        usedUrl = url;
        found = true;
        break;
      } catch (e) {
        log(`  ${url} failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (!found) throw new Error('no usable database source; see messages above');
    rmSync(dl, { recursive: true, force: true });
  }

  // 5. verify
  log('Verifying databases (read-only, integrity_check)');
  const dbs: Record<string, { bytes: number; integrity: string; tables: number }> = {};
  for (const db of dbIds) {
    const h = openReadOnly(dbPathOf(db));
    try {
      const integrity = String(h.pragma('integrity_check', { simple: true }));
      const tables = (h.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table'").get() as { n: number }).n;
      dbs[db] = { bytes: statSync(dbPathOf(db)).size, integrity, tables };
    } finally {
      h.close();
    }
    log(`  ${db}: ${(dbs[db]!.bytes / 1e6).toFixed(1)} MB, ${dbs[db]!.tables} tables, integrity=${dbs[db]!.integrity}`);
  }
  const bad = Object.entries(dbs).filter(([, v]) => v.integrity !== 'ok');
  if (bad.length) throw new Error(`integrity_check failed: ${bad.map(([k]) => k).join(', ')}`);

  const manifest = {
    dataset: 'Arcwise-Plat (corrected BIRD Mini-Dev)',
    license: 'CC BY-SA 4.0',
    downloadedAt: new Date().toISOString(),
    commit: KANG_SHA,
    questionsUrl: `https://github.com/${KANG_REPO}/blob/${KANG_SHA}/data/${QUESTION_FILES.full}`,
    questions: {
      full: { file: QUESTION_FILES.full, sha256: sha256(fullText), count: questions.length },
      'sql-only': { file: QUESTION_FILES['sql-only'], sha256: sha256(sqlOnlyText) },
    },
    difficulty: {
      source: HF_DIFFICULTY_URL,
      huggingFaceCommit: HF_SHA,
      sha256: sha256(hfText),
      joined,
      total: questions.length,
    },
    descriptions: { source: `https://github.com/${KANG_REPO}/tree/${KANG_SHA}/data/schemas`, files: nCsv },
    databases: { source: usedUrl, files: dbs },
    citations: [
      'Li, J. et al. Can LLM Already Serve as A Database Interface? A BIg Bench for Large-Scale Database Grounded Text-to-SQLs (BIRD). NeurIPS 2023 Datasets and Benchmarks. arXiv:2305.03111',
      'Jin et al. Pervasive Annotation Errors Break Text-to-SQL Benchmarks and Leaderboards. arXiv:2601.08778',
    ],
  };
  writeFileSync(P.manifest, JSON.stringify(manifest, null, 2));
  log(`Wrote ${path.relative(process.cwd(), P.manifest)}`);
}

function existingManifestUrl(): string {
  try {
    return (JSON.parse(readFileSync(P.manifest, 'utf8')) as { databases: { source: string } }).databases.source;
  } catch {
    return 'unknown (databases already present)';
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
