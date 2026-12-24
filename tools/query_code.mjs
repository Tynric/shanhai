#!/usr/bin/env node
/**
 * 查询某个兑换码是否已绑定账户。
 *
 *   node tools/query_code.mjs SH26-XXXX-XXXX
 */
import crypto from 'node:crypto';
import { openLocalDb } from './db_local.mjs';

const SALT = 'shanhai-atlas-v2-2026';
const raw = process.argv[2];
if (!raw) {
  console.error('Usage: node tools/query_code.mjs <code>');
  process.exit(1);
}

function normalizeCode(value) {
  return String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}
function hashCode(value) {
  return crypto.createHash('sha256').update(`${SALT}:${normalizeCode(value)}`).digest('hex').slice(0, 16);
}

const hash = hashCode(raw);
const db = openLocalDb();
const row = db.prepare(
  `SELECT codes.code_hash, codes.bound_user_id, codes.bound_at, users.username
   FROM codes LEFT JOIN users ON users.id = codes.bound_user_id
   WHERE codes.code_hash = ?`
).get(hash);

if (!row) {
  console.log(JSON.stringify({ found: false, hash }, null, 2));
  process.exit(2);
}

console.log(JSON.stringify({
  found: true,
  hash: row.code_hash,
  bound: !!row.bound_user_id,
  boundUserId: row.bound_user_id || null,
  boundUsername: row.username || null,
  boundAt: row.bound_at || null
}, null, 2));
