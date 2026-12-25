import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../worker/src/handler.mjs';
import { createD1 } from './d1-sqlite.mjs';
import { createMockAfdian } from './mock-afdian.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE = path.join(ROOT, 'site');

function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq < 1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] == null || process.env[key] === '') process.env[key] = value;
  }
}

loadEnvFile(path.join(ROOT, '.dev.vars'));
loadEnvFile(path.join(ROOT, '.env'));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml'
};

export function startLocalServer(options = {}) {
  const port = Number(options.port || process.env.PORT || 4173);
  const sqlitePath = options.sqlitePath || process.env.SQLITE_PATH || path.join(ROOT, '.data', 'shanhai.sqlite');
  fs.mkdirSync(path.dirname(sqlitePath), { recursive: true });
  const sqlite = new DatabaseSync(sqlitePath);
  sqlite.exec(fs.readFileSync(path.join(ROOT, 'worker/schema.sql'), 'utf8'));
  for (const sql of [
    'ALTER TABLE orders ADD COLUMN afdian_out_trade_no TEXT',
    'ALTER TABLE users ADD COLUMN pay_code TEXT',
    'ALTER TABLE users ADD COLUMN last_pay_query_at INTEGER'
  ]) {
    try {
      sqlite.exec(sql);
    } catch {
      // Existing local databases already have the column.
    }
  }

  const mockEnabled = options.mock ?? process.env.AFDIAN_MOCK === '1';
  const userId = options.userId ?? process.env.AFDIAN_USER_ID ?? (mockEnabled ? 'mock-user' : '');
  const token = options.token ?? process.env.AFDIAN_TOKEN ?? (mockEnabled ? 'mock-token' : '');
  const planId = options.planId ?? process.env.AFDIAN_PLAN_ID ?? '06dc97f8000211f28653525400c8052f';
  const itemUrl = options.itemUrl ?? options.checkoutUrl ?? process.env.AFDIAN_ITEM_URL ?? process.env.AFDIAN_CHECKOUT_URL
    ?? 'https://afdian.com/item/06dc97f8000211f28653525400c8052f';
  const mock = mockEnabled ? createMockAfdian(userId || 'mock-user', token || 'mock-token', planId) : null;

  const env = {
    DB: createD1(sqlite),
    AFDIAN_USER_ID: userId,
    AFDIAN_TOKEN: token,
    AFDIAN_PLAN_ID: planId,
    AFDIAN_ITEM_URL: itemUrl,
    AFDIAN_CHECKOUT_URL: itemUrl,
    AFDIAN_API_BASE: options.apiBase || process.env.AFDIAN_API_BASE || (mockEnabled ? `http://127.0.0.1:${port}/mock-afdian` : ''),
    AFDIAN_MOCK: mockEnabled ? '1' : '',
    SITE_ORIGIN: options.siteOrigin || process.env.SITE_ORIGIN || `http://127.0.0.1:${port}`,
    PUBLIC_BASE_URL: options.publicBase || process.env.PUBLIC_BASE_URL || `http://127.0.0.1:${port}`,
    PRODUCT_AMOUNT_FEN: String(options.amountFen || process.env.PRODUCT_AMOUNT_FEN || 100),
    COOKIE_SECURE: '',
    COOKIE_CROSS_SITE: '',
    TRUST_LOCAL_REMOTE_IP: options.trustLocalIp === false ? '' : '1',
    ORIGIN_SECRET: options.originSecret || '',
    ...(options.rateLimits || {})
  };

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://127.0.0.1:${port}`);
      if (mock && url.pathname.startsWith('/mock-afdian')) {
        const request = await toFetchRequest(req, url);
        const response = await mock.handle(request);
        await writeFetchResponse(res, response);
        return;
      }
      if (url.pathname.startsWith('/api/') || url.pathname === '/pay/go') {
        const request = await toFetchRequest(req, url, env.TRUST_LOCAL_REMOTE_IP === '1');
        const response = await handleRequest(request, env);
        await writeFetchResponse(res, response);
        return;
      }
      serveStatic(url.pathname, res);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(String(err && err.message ? err.message : err));
    }
  });

  return new Promise((resolve, reject) => {
    server.listen(port, '127.0.0.1', () => {
      resolve({ server, port, env, sqlite, mock, close: () => new Promise(r => server.close(r)) });
    });
    server.on('error', reject);
  });
}

async function toFetchRequest(req, url, trustLocalIp = false) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = chunks.length ? Buffer.concat(chunks) : undefined;
  const headers = new Headers(req.headers);
  headers.delete('x-local-remote-ip');
  if (trustLocalIp) {
    const remote = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
    if (remote) headers.set('x-local-remote-ip', remote);
  }
  return new Request(url, {
    method: req.method,
    headers,
    body: req.method === 'GET' || req.method === 'HEAD' ? undefined : body
  });
}

async function writeFetchResponse(res, response) {
  const headers = {};
  response.headers.forEach((value, key) => {
    if (key.toLowerCase() === 'set-cookie') {
      const prev = headers['Set-Cookie'];
      headers['Set-Cookie'] = prev ? [].concat(prev, value) : value;
    } else {
      headers[key] = value;
    }
  });
  res.writeHead(response.status, headers);
  res.end(Buffer.from(await response.arrayBuffer()));
}

function serveStatic(urlPath, res) {
  let rel = decodeURIComponent(urlPath);
  if (rel === '/') rel = '/index.html';
  const file = path.normalize(path.join(SITE, rel));
  if (!file.startsWith(SITE)) {
    res.writeHead(403);
    res.end('forbidden');
    return;
  }
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404);
    res.end('not found');
    return;
  }
  const ext = path.extname(file);
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirect) {
  const started = await startLocalServer();
  console.log(`local server http://127.0.0.1:${started.port}`);
}
