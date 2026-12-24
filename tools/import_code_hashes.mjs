#!/usr/bin/env node
/**
 * 把 site/data/code_hashes.json 里已有的哈希导入本地 SQLite / 生成 D1 SQL。
 *
 *   node tools/import_code_hashes.mjs
 *   node tools/import_code_hashes.mjs --sql .data/import_hashes.sql
 */
import fs from 'node:fs';
import path from 'node:path';
import { openLocalDb, ROOT } from './db_local.mjs';

const HASH_FILE = path.join(ROOT, 'site/data/code_hashes.json');
const args = process.argv.slice(2);
const sqlIdx = args.indexOf('--sql');
const sqlOut = sqlIdx >= 0 ? args[sqlIdx + 1] : '';

const dbJson = JSON.parse(fs.readFileSync(HASH_FILE, 'utf8'));
const hashes = Array.isArray(dbJson.hashes) ? dbJson.hashes : [];

if (sqlOut) {
  const lines = hashes.map(h => `INSERT OR IGNORE INTO codes (code_hash) VALUES ('${String(h).replace(/'/g, "''")}');`);
  fs.mkdirSync(path.dirname(path.resolve(sqlOut)), { recursive: true });
  fs.writeFileSync(sqlOut, lines.join('\n') + '\n', 'utf8');
  console.log(`Wrote ${hashes.length} hash inserts to ${sqlOut}`);
  process.exit(0);
}

const db = openLocalDb();
const insert = db.prepare('INSERT OR IGNORE INTO codes (code_hash) VALUES (?)');
let added = 0;
for (const hash of hashes) {
  const info = insert.run(String(hash));
  added += info.changes;
}
const total = db.prepare('SELECT COUNT(*) AS n FROM codes').get().n;
console.log(`Imported hashes: ${hashes.length}, newly inserted: ${added}, pool size: ${total}`);
