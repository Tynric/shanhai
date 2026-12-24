#!/usr/bin/env node
/**
 * 补充新兑换码：明文写入 private_codes/（已 gitignore），哈希写入数据库。
 *
 *   node tools/add_codes.mjs --count 100 --prefix SH26
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { openLocalDb, ROOT } from './db_local.mjs';

const SALT = 'shanhai-atlas-v2-2026';
const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const PRIVATE_DIR = path.join(ROOT, 'private_codes');

function normalizeCode(raw) {
  return String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}
function hashCode(raw) {
  return crypto.createHash('sha256').update(`${SALT}:${normalizeCode(raw)}`).digest('hex').slice(0, 16);
}
function randomChunk(len) {
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) out += ALPHABET[bytes[i] % ALPHABET.length];
  return out;
}

let count = 100;
let prefix = 'SH26';
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--count' && argv[i + 1]) count = Math.max(1, parseInt(argv[++i], 10) || 100);
  if (argv[i] === '--prefix' && argv[i + 1]) prefix = argv[++i].toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) || 'SH26';
}

const db = openLocalDb();
const existing = new Set(db.prepare('SELECT code_hash FROM codes').all().map(r => r.code_hash));
const insert = db.prepare('INSERT OR IGNORE INTO codes (code_hash) VALUES (?)');
const codes = [];
while (codes.length < count) {
  const code = `${prefix}-${randomChunk(4)}-${randomChunk(4)}`;
  const hash = hashCode(code);
  if (existing.has(hash)) continue;
  existing.add(hash);
  insert.run(hash);
  codes.push(code);
}

fs.mkdirSync(PRIVATE_DIR, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const txtPath = path.join(PRIVATE_DIR, `codes_added_${stamp}.txt`);
fs.writeFileSync(txtPath, codes.join('\n') + '\n', 'utf8');
console.log(`Added ${codes.length} codes.`);
console.log(`Plaintext (gitignored): ${path.relative(ROOT, txtPath)}`);
