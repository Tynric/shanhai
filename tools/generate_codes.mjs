#!/usr/bin/env node
/**
 * 观己图鉴 · 批量解锁码生成与 SHA-256 哈希库构建工具
 *
 * 用法：
 *   node tools/generate_codes.mjs --count 1000 --prefix SH26
 *   node tools/generate_codes.mjs --append --count 500
 *   node tools/generate_codes.mjs --check SH26-XXXX-XXXX
 *
 * 输出：
 *   1. private_codes/codes_<timestamp>.txt  -> 明文卡密（已加入 .gitignore，直接导入爱发电/面包多/发卡平台自动发货）
 *   2. private_codes/codes_<timestamp>.csv  -> 带一键解锁链接的 CSV（可直接发给买家点击秒解锁）
 *   3. site/data/code_hashes.json           -> 仅存不可逆 SHA-256 摘要（安全提交到公开 GitHub 仓库）
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const HASH_FILE = path.join(ROOT, 'site/data/code_hashes.json');
const PRIVATE_DIR = path.join(ROOT, 'private_codes');
const SALT = 'shanhai-atlas-v2-2026';
const SITE_URL = 'https://test.tynriclab.cv/';
// 去除易混淆字符 0/O/1/I/L
const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

function normalizeCode(raw) {
  return String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function hashCode(raw) {
  const norm = normalizeCode(raw);
  return crypto.createHash('sha256').update(`${SALT}:${norm}`).digest('hex').slice(0, 16);
}

function randomChunk(len) {
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) {
    out += ALPHABET[bytes[i] % ALPHABET.length];
  }
  return out;
}

function parseArgs(argv) {
  const opts = { count: 1000, prefix: 'SH26', append: false, check: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--count' && argv[i + 1]) opts.count = Math.max(1, parseInt(argv[++i], 10) || 1000);
    else if (a === '--prefix' && argv[i + 1]) opts.prefix = argv[++i].toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) || 'SH26';
    else if (a === '--append') opts.append = true;
    else if (a === '--check' && argv[i + 1]) opts.check = argv[++i];
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));

if (opts.check) {
  const db = JSON.parse(fs.readFileSync(HASH_FILE, 'utf8'));
  const h = hashCode(opts.check);
  const ok = db.hashes.includes(h);
  console.log(`Code: ${opts.check} | Normalized: ${normalizeCode(opts.check)} | Hash: ${h} | Valid: ${ok}`);
  process.exit(ok ? 0 : 1);
}

let existingHashes = new Set();
if (opts.append && fs.existsSync(HASH_FILE)) {
  try {
    const prev = JSON.parse(fs.readFileSync(HASH_FILE, 'utf8'));
    (prev.hashes || []).forEach(h => existingHashes.add(h));
  } catch {}
}

const codes = [];
const newHashes = new Set(existingHashes);
while (codes.length < opts.count) {
  const code = `${opts.prefix}-${randomChunk(4)}-${randomChunk(4)}`;
  const h = hashCode(code);
  if (!newHashes.has(h)) {
    newHashes.add(h);
    codes.push(code);
  }
}

fs.mkdirSync(path.dirname(HASH_FILE), { recursive: true });
fs.mkdirSync(PRIVATE_DIR, { recursive: true });

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const txtPath = path.join(PRIVATE_DIR, `codes_${stamp}.txt`);
const csvPath = path.join(PRIVATE_DIR, `codes_${stamp}.csv`);

fs.writeFileSync(txtPath, codes.join('\n') + '\n', 'utf8');
const csvLines = ['code,quick_unlock_url', ...codes.map(c => `${c},${SITE_URL}?code=${c}`)];
fs.writeFileSync(csvPath, csvLines.join('\n') + '\n', 'utf8');

const hashDb = {
  version: 2,
  salt: SALT,
  updatedAt: new Date().toISOString(),
  count: newHashes.size,
  hashes: Array.from(newHashes).sort()
};
fs.writeFileSync(HASH_FILE, JSON.stringify(hashDb), 'utf8');

console.log(`Generated ${codes.length} unique unlock codes.`);
console.log(`  Plaintext list (for shop stock, gitignored): ${path.relative(ROOT, txtPath)}`);
console.log(`  CSV with 1-click links (gitignored):         ${path.relative(ROOT, csvPath)}`);
console.log(`  Public SHA-256 hash whitelist updated:       ${path.relative(ROOT, HASH_FILE)} (${hashDb.count} total hashes)`);
console.log(`  Sample codes: ${codes.slice(0, 3).join(', ')}`);
