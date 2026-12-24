#!/usr/bin/env node
/**
 * 从明文码文件导入数据库。明文文件只留在本地，不要提交。
 *
 *   node tools/import_codes.mjs private_codes/codes_xxx.txt
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { openLocalDb } from './db_local.mjs';

const SALT = 'shanhai-atlas-v2-2026';
const file = process.argv[2];
if (!file) {
  console.error('Usage: node tools/import_codes.mjs <plaintext-codes-file>');
  process.exit(1);
}

function normalizeCode(raw) {
  return String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}
function hashCode(raw) {
  return crypto.createHash('sha256').update(`${SALT}:${normalizeCode(raw)}`).digest('hex').slice(0, 16);
}

const text = fs.readFileSync(path.resolve(file), 'utf8');
const codes = text.split(/\r?\n/).map(line => line.split(',')[0].trim()).filter(Boolean);
const db = openLocalDb();
const insert = db.prepare('INSERT OR IGNORE INTO codes (code_hash) VALUES (?)');
let added = 0;
for (const code of codes) {
  if (normalizeCode(code).length < 8) continue;
  added += insert.run(hashCode(code)).changes;
}
console.log(`Read ${codes.length} plaintext codes from ${file}; newly inserted hashes: ${added}`);
