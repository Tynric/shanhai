import {
  hashPassword,
  verifyPassword,
  randomHex,
  newPayCode,
  signAfdian,
  hashCode,
  normalizeCode
} from './crypto.mjs';
import {
  normalizeUsername,
  validateCredentials,
  parseCookies,
  sessionCookie,
  clearSessionCookie,
  SESSION_TTL_MS
} from './auth.mjs';

const PRODUCT_AMOUNT_FEN = 100;
const QUERY_MIN_INTERVAL_MS = 5000;
const RECENT_ORDER_PAGES = 3;
const DEFAULT_AFDIAN_PLAN_ID = '06dc97f8000211f28653525400c8052f';
const DEFAULT_AFDIAN_ITEM_URL = 'https://afdian.com/item/06dc97f8000211f28653525400c8052f';

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers }
  });
}

function afdianAck(em = '') {
  return json({ ec: 200, em });
}

function corsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '';
  const allowed = (env.SITE_ORIGIN || '').split(',').map(s => s.trim()).filter(Boolean);
  const allowOrigin = allowed.includes(origin) ? origin : (allowed[0] || '');
  const headers = {
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS'
  };
  if (allowOrigin) headers['Access-Control-Allow-Origin'] = allowOrigin;
  return headers;
}

function withCors(request, env, response) {
  const headers = new Headers(response.headers);
  Object.entries(corsHeaders(request, env)).forEach(([k, v]) => headers.set(k, v));
  return new Response(response.body, { status: response.status, headers });
}

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

function planId(env) {
  return String(env.AFDIAN_PLAN_ID || DEFAULT_AFDIAN_PLAN_ID).trim();
}

function itemUrl(env) {
  return String(env.AFDIAN_ITEM_URL || env.AFDIAN_CHECKOUT_URL || DEFAULT_AFDIAN_ITEM_URL).trim();
}

function afdianConfigured(env) {
  return Boolean(env.AFDIAN_USER_ID && env.AFDIAN_TOKEN);
}

function expectedAmount(env) {
  const n = Number(env.PRODUCT_AMOUNT_FEN || PRODUCT_AMOUNT_FEN);
  return Number.isFinite(n) ? n : PRODUCT_AMOUNT_FEN;
}

function amountToFen(totalAmount) {
  const n = Number(totalAmount);
  if (!Number.isFinite(n)) return NaN;
  return Math.round(n * 100);
}

function safeEqual(a, b) {
  const left = String(a || '');
  const right = String(b || '');
  if (!left || left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return diff === 0;
}

function firstIp(value) {
  const ip = String(value || '').split(',')[0].trim();
  return ip || '';
}

function clientIp(request, env) {
  if (env.TRUST_LOCAL_REMOTE_IP === '1') {
    const localIp = firstIp(request.headers.get('x-local-remote-ip'));
    if (localIp) return localIp;
  }
  const secret = env.ORIGIN_SECRET || '';
  if (secret && safeEqual(request.headers.get('x-origin-secret'), secret)) {
    // Vercel docs for external rewrites: x-real-ip and x-forwarded-for are the visitor IP,
    // and Vercel overwrites client-supplied forwarding headers. Trust them only with the
    // origin secret that Vercel itself sets and that replaces any client value.
    return firstIp(request.headers.get('x-real-ip'))
      || firstIp(request.headers.get('x-vercel-forwarded-for'))
      || firstIp(request.headers.get('x-forwarded-for'))
      || '';
  }
  return '';
}

function limitValue(env, name, fallback) {
  const n = Number(env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

async function readRateCount(env, key, windowMs) {
  const now = Date.now();
  const row = await env.DB.prepare('SELECT window_start, count FROM rate_limits WHERE key = ?').bind(key).first();
  if (!row || now - Number(row.window_start) >= windowMs) return 0;
  return Number(row.count) || 0;
}

async function hitRateLimit(env, key, max, windowMs) {
  const now = Date.now();
  const row = await env.DB.prepare('SELECT window_start, count FROM rate_limits WHERE key = ?').bind(key).first();
  if (!row || now - Number(row.window_start) >= windowMs) {
    await env.DB.prepare(
      'INSERT OR REPLACE INTO rate_limits (key, window_start, count) VALUES (?, ?, 1)'
    ).bind(key, now).run();
    return false;
  }
  if (Number(row.count) >= max) return true;
  await env.DB.prepare('UPDATE rate_limits SET count = count + 1 WHERE key = ?').bind(key).run();
  return false;
}

function limitConfig(request, env, action, accountKey) {
  const ip = clientIp(request, env);
  return {
    ipKey: ip ? `${action}:ip:${ip}` : '',
    acctKey: accountKey ? `${action}:acct:${accountKey}` : '',
    windowMs: 15 * 60 * 1000,
    ipMax: limitValue(env, `RATE_LIMIT_${action}_IP`, action === 'REGISTER' ? 30 : 40),
    acctMax: limitValue(env, `RATE_LIMIT_${action}_ACCOUNT`, 10)
  };
}

async function enforceLimits(request, env, action, accountKey) {
  const cfg = limitConfig(request, env, action, accountKey);
  if (cfg.ipKey && await hitRateLimit(env, cfg.ipKey, cfg.ipMax, cfg.windowMs)) return true;
  if (cfg.acctKey && await hitRateLimit(env, cfg.acctKey, cfg.acctMax, cfg.windowMs)) return true;
  return false;
}

async function loginLimited(request, env, username) {
  const cfg = limitConfig(request, env, 'LOGIN', username);
  if (cfg.ipKey && await readRateCount(env, cfg.ipKey, cfg.windowMs) >= cfg.ipMax) return true;
  if (cfg.acctKey && await readRateCount(env, cfg.acctKey, cfg.windowMs) >= cfg.acctMax) return true;
  return false;
}

async function recordLoginFailure(request, env, username) {
  const cfg = limitConfig(request, env, 'LOGIN', username);
  if (cfg.ipKey) await hitRateLimit(env, cfg.ipKey, cfg.ipMax + 1, cfg.windowMs);
  if (cfg.acctKey) await hitRateLimit(env, cfg.acctKey, cfg.acctMax + 1, cfg.windowMs);
}

async function currentUser(request, env) {
  const sid = parseCookies(request.headers.get('Cookie')).shanhai_sid;
  if (!sid) return null;
  return env.DB.prepare(
    `SELECT users.id, users.username, users.unlocked, users.pay_code, users.last_pay_query_at
     FROM sessions JOIN users ON users.id = sessions.user_id
     WHERE sessions.id = ? AND sessions.expires_at > ?`
  ).bind(sid, Date.now()).first();
}

async function createSession(env, userId) {
  const id = `s${randomHex(16)}`;
  const now = Date.now();
  await env.DB.prepare(
    'INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)'
  ).bind(id, userId, now + SESSION_TTL_MS, now).run();
  return id;
}

async function findUserByUsername(env, username) {
  return env.DB.prepare('SELECT * FROM users WHERE lower(username) = ?').bind(username).first();
}

const schemaReady = new WeakSet();

async function ensureSchema(env) {
  if (!env.DB || schemaReady.has(env.DB)) return;
  for (const sql of [
    'ALTER TABLE orders ADD COLUMN afdian_out_trade_no TEXT',
    'ALTER TABLE users ADD COLUMN pay_code TEXT',
    'ALTER TABLE users ADD COLUMN last_pay_query_at INTEGER'
  ]) {
    try {
      await env.DB.prepare(sql).run();
    } catch {
      // Column already exists on upgraded databases.
    }
  }
  try {
    await env.DB.prepare(
      'CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_afdian_trade ON orders(afdian_out_trade_no)'
    ).run();
  } catch {
    // Index may already exist.
  }
  try {
    await env.DB.prepare(
      'CREATE UNIQUE INDEX IF NOT EXISTS idx_users_pay_code ON users(pay_code)'
    ).run();
  } catch {
    // Index may already exist.
  }
  schemaReady.add(env.DB);
}

async function ensurePayCode(env, userId) {
  const row = await env.DB.prepare('SELECT pay_code FROM users WHERE id = ?').bind(userId).first();
  if (row && row.pay_code) return String(row.pay_code);
  for (let i = 0; i < 8; i++) {
    const code = newPayCode();
    try {
      const updated = await env.DB.prepare(
        'UPDATE users SET pay_code = ? WHERE id = ? AND (pay_code IS NULL OR pay_code = \'\')'
      ).bind(code, userId).run();
      if (updated.meta && updated.meta.changes > 0) return code;
      const latest = await env.DB.prepare('SELECT pay_code FROM users WHERE id = ?').bind(userId).first();
      if (latest && latest.pay_code) return String(latest.pay_code);
    } catch {
      // Unique collision; try another code.
    }
  }
  throw new Error('pay_code_unavailable');
}

async function afdianQuery(env, paramsObj) {
  const params = JSON.stringify(paramsObj);
  const ts = Math.floor(Date.now() / 1000);
  const userId = env.AFDIAN_USER_ID;
  const sign = signAfdian(env.AFDIAN_TOKEN, userId, params, ts);
  const base = (env.AFDIAN_API_BASE || 'https://afdian.com').replace(/\/$/, '');
  const res = await fetch(`${base}/api/open/query-order`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ user_id: userId, params, ts, sign })
  });
  if (!res.ok) {
    const err = new Error('search_unreachable');
    err.temporary = true;
    throw err;
  }
  try {
    return await res.json();
  } catch {
    const err = new Error('search_unreachable');
    err.temporary = true;
    throw err;
  }
}

function remarkText(order) {
  return String(order && order.remark != null ? order.remark : '').trim();
}

function remarkHasPayCode(remark, payCode) {
  const haystack = String(remark || '').toUpperCase();
  const needle = String(payCode || '').toUpperCase();
  return Boolean(needle && haystack && haystack.includes(needle));
}

async function findUserByRemark(env, remark) {
  const text = String(remark || '').trim();
  if (!text) return null;
  const rows = await env.DB.prepare(
    'SELECT id, username, unlocked, pay_code FROM users WHERE pay_code IS NOT NULL AND pay_code != \'\''
  ).all();
  const matches = (rows.results || []).filter(row => remarkHasPayCode(text, row.pay_code));
  if (matches.length !== 1) return null;
  return matches[0];
}

function verifyQueriedOrder(env, queried) {
  if (!queried) return { ok: false, temporary: false, reason: '找不到该订单' };
  if (Number(queried.status) !== 2) {
    return { ok: false, temporary: false, reason: '订单尚未支付', queried };
  }
  if (amountToFen(queried.total_amount) !== expectedAmount(env)) {
    return { ok: false, temporary: false, reason: '订单金额不符', queried };
  }
  if (String(queried.plan_id || '') !== planId(env)) {
    return { ok: false, temporary: false, reason: '订单方案不符', queried };
  }
  if (!remarkText(queried)) {
    return { ok: false, temporary: false, reason: '留言为空', queried };
  }
  return { ok: true, queried };
}

async function queryAfdianByTradeNo(env, afdianTradeNo) {
  let result;
  try {
    result = await afdianQuery(env, { out_trade_no: afdianTradeNo });
  } catch {
    return { ok: false, temporary: true, reason: '订单查询暂时不可用' };
  }
  if (!result || Number(result.ec) !== 200) {
    return { ok: false, temporary: true, reason: '订单查询暂时不可用' };
  }
  const list = result.data && Array.isArray(result.data.list) ? result.data.list : [];
  const queried = list.find(item => String(item.out_trade_no) === String(afdianTradeNo)) || null;
  if (!queried) return { ok: false, temporary: false, reason: '找不到该订单' };
  return verifyQueriedOrder(env, queried);
}

async function unlockVerifiedOrder(env, verified) {
  if (!verified.ok) return verified;
  const queried = verified.queried;
  const afdianTradeNo = String(queried.out_trade_no || '');
  if (!afdianTradeNo) return { ok: false, temporary: false, reason: '找不到该订单' };

  const existingEvent = await env.DB.prepare(
    'SELECT result FROM webhook_events WHERE out_trade_no = ?'
  ).bind(afdianTradeNo).first();
  if (existingEvent && existingEvent.result === 'unlocked') {
    return { ok: true, duplicate: true };
  }

  const existingOrder = await env.DB.prepare(
    'SELECT * FROM orders WHERE afdian_out_trade_no = ? OR out_trade_no = ?'
  ).bind(afdianTradeNo, afdianTradeNo).first();
  if (existingOrder && existingOrder.status === 'paid') {
    return { ok: true, duplicate: true, userId: existingOrder.user_id };
  }

  const user = await findUserByRemark(env, remarkText(queried));
  if (!user) return { ok: false, temporary: false, reason: '识别码对不上', queried };

  const now = Date.now();
  try {
    await env.DB.prepare(
      `INSERT INTO orders (out_trade_no, user_id, amount, payway, status, created_at, paid_at, afdian_out_trade_no)
       VALUES (?, ?, ?, 'afdian', 'paid', ?, ?, ?)`
    ).bind(afdianTradeNo, user.id, expectedAmount(env), now, now, afdianTradeNo).run();
  } catch {
    const raced = await env.DB.prepare(
      'SELECT * FROM orders WHERE afdian_out_trade_no = ? OR out_trade_no = ?'
    ).bind(afdianTradeNo, afdianTradeNo).first();
    if (raced && raced.status === 'paid') {
      return { ok: true, duplicate: true, userId: raced.user_id };
    }
    return { ok: false, temporary: true, reason: '订单写入失败' };
  }

  await env.DB.prepare('UPDATE users SET unlocked = 1 WHERE id = ?').bind(user.id).run();
  await env.DB.prepare(
    'INSERT OR REPLACE INTO webhook_events (out_trade_no, processed_at, result) VALUES (?, ?, ?)'
  ).bind(afdianTradeNo, now, 'unlocked').run();
  return { ok: true, duplicate: false, userId: user.id };
}

async function unlockFromAfdianTradeNo(env, afdianTradeNo) {
  const existingEvent = await env.DB.prepare(
    'SELECT result FROM webhook_events WHERE out_trade_no = ?'
  ).bind(afdianTradeNo).first();
  if (existingEvent && existingEvent.result === 'unlocked') {
    return { ok: true, duplicate: true };
  }
  const verified = await queryAfdianByTradeNo(env, afdianTradeNo);
  return unlockVerifiedOrder(env, verified);
}

async function reconcileUserPayCode(env, user) {
  const payCode = await ensurePayCode(env, user.id);
  for (let page = 1; page <= RECENT_ORDER_PAGES; page++) {
    let result;
    try {
      result = await afdianQuery(env, { page, per_page: 50 });
    } catch {
      return { ok: false, temporary: true, reason: '订单查询暂时不可用' };
    }
    if (!result || Number(result.ec) !== 200) {
      return { ok: false, temporary: true, reason: '订单查询暂时不可用' };
    }
    const list = result.data && Array.isArray(result.data.list) ? result.data.list : [];
    for (const item of list) {
      if (!remarkHasPayCode(remarkText(item), payCode)) continue;
      const verified = verifyQueriedOrder(env, item);
      if (!verified.ok) continue;
      const unlocked = await unlockVerifiedOrder(env, verified);
      if (unlocked.ok) return unlocked;
    }
    const totalPage = Number(result.data && result.data.total_page) || 1;
    if (page >= totalPage || list.length === 0) break;
  }
  return { ok: false, temporary: false, reason: '找不到该订单' };
}

async function handleRegister(request, env) {
  const body = await readJson(request);
  const username = normalizeUsername(body && body.username);
  const password = body && body.password;
  if (await enforceLimits(request, env, 'REGISTER', username)) {
    return json({ ok: false, message: '尝试次数过多，请稍后再试' }, 429);
  }
  const invalid = validateCredentials(username, password);
  if (invalid) return json({ ok: false, message: invalid }, 400);
  const exists = await findUserByUsername(env, username);
  if (exists) return json({ ok: false, message: '用户名已存在' }, 409);
  const id = `u${randomHex(16)}`;
  try {
    await env.DB.prepare(
      'INSERT INTO users (id, username, password_hash, unlocked, created_at, pay_code) VALUES (?, ?, ?, 0, ?, ?)'
    ).bind(id, username, await hashPassword(password), Date.now(), newPayCode()).run();
  } catch {
    return json({ ok: false, message: '用户名已存在' }, 409);
  }
  const sid = await createSession(env, id);
  return json(
    { ok: true, username, unlocked: false },
    200,
    { 'Set-Cookie': sessionCookie(sid, env) }
  );
}

async function handleLogin(request, env) {
  const body = await readJson(request);
  const username = normalizeUsername(body && body.username);
  const password = body && body.password;
  if (await loginLimited(request, env, username)) {
    return json({ ok: false, message: '尝试次数过多，请稍后再试' }, 429);
  }
  const user = await findUserByUsername(env, username);
  if (!user || !(await verifyPassword(String(password || ''), user.password_hash))) {
    await recordLoginFailure(request, env, username);
    return json({ ok: false, message: '用户名或密码不正确' }, 401);
  }
  if (user.username !== username) {
    await env.DB.prepare('UPDATE users SET username = ? WHERE id = ?').bind(username, user.id).run();
  }
  await ensurePayCode(env, user.id);
  const sid = await createSession(env, user.id);
  return json(
    { ok: true, username, unlocked: !!user.unlocked },
    200,
    { 'Set-Cookie': sessionCookie(sid, env) }
  );
}

async function handleLogout(request, env) {
  const sid = parseCookies(request.headers.get('Cookie')).shanhai_sid;
  if (sid) await env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(sid).run();
  return json({ ok: true }, 200, { 'Set-Cookie': clearSessionCookie(env) });
}

async function handleMe(request, env) {
  const user = await currentUser(request, env);
  if (!user) {
    return json({
      ok: true,
      loggedIn: false,
      unlocked: false,
      payConfigured: afdianConfigured(env),
      itemUrl: itemUrl(env)
    });
  }
  const payCode = await ensurePayCode(env, user.id);
  return json({
    ok: true,
    loggedIn: true,
    username: user.username,
    unlocked: !!user.unlocked,
    payConfigured: afdianConfigured(env),
    payCode,
    itemUrl: itemUrl(env)
  });
}

async function handleChangePassword(request, env) {
  const user = await currentUser(request, env);
  if (!user) return json({ ok: false, message: '请先登录或注册' }, 401);
  if (await enforceLimits(request, env, 'PASSWORD', user.id)) {
    return json({ ok: false, message: '尝试次数过多，请稍后再试' }, 429);
  }
  const body = await readJson(request) || {};
  const currentPassword = String(body.currentPassword || '');
  const newPassword = String(body.newPassword || '');
  const invalid = validateCredentials(user.username, newPassword);
  if (invalid) return json({ ok: false, message: invalid }, 400);
  if (newPassword === currentPassword) return json({ ok: false, message: '新旧密码相同' }, 400);
  const row = await env.DB.prepare('SELECT password_hash FROM users WHERE id = ?').bind(user.id).first();
  if (!row || !(await verifyPassword(currentPassword, row.password_hash))) {
    return json({ ok: false, message: '当前密码不正确' }, 401);
  }
  await env.DB.prepare('UPDATE users SET password_hash = ? WHERE id = ?')
    .bind(await hashPassword(newPassword), user.id).run();
  const sid = parseCookies(request.headers.get('Cookie')).shanhai_sid;
  await env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').bind(user.id, sid || '').run();
  return json({ ok: true });
}

async function handleCreateOrder(request, env) {
  const user = await currentUser(request, env);
  if (!user) return json({ ok: false, message: '请先登录或注册' }, 401);
  if (user.unlocked) return json({ ok: true, alreadyUnlocked: true, message: '已解锁' });
  if (!afdianConfigured(env)) {
    return json({
      ok: false,
      code: 'pay_not_configured',
      message: '支付暂未开放'
    }, 503);
  }

  const payCode = await ensurePayCode(env, user.id);
  return json({
    ok: true,
    payCode,
    mode: 'redirect',
    url: itemUrl(env)
  });
}

async function handlePayStatus(request, env) {
  const user = await currentUser(request, env);
  if (!user) return json({ ok: false, message: '请先登录或注册' }, 401);
  if (!user.unlocked && afdianConfigured(env)) {
    const now = Date.now();
    const last = Number(user.last_pay_query_at || 0);
    if (!last || now - last >= QUERY_MIN_INTERVAL_MS) {
      await env.DB.prepare('UPDATE users SET last_pay_query_at = ? WHERE id = ?').bind(now, user.id).run();
      await reconcileUserPayCode(env, user);
    }
  }
  const freshUser = await env.DB.prepare('SELECT unlocked FROM users WHERE id = ?').bind(user.id).first();
  return json({
    ok: true,
    unlocked: !!(freshUser && freshUser.unlocked)
  });
}

async function handleRedeem(request, env) {
  const user = await currentUser(request, env);
  if (!user) return json({ ok: false, message: '请先登录或注册' }, 401);
  if (await enforceLimits(request, env, 'REDEEM', user.id)) {
    return json({ ok: false, message: '尝试次数过多，请稍后再试' }, 429);
  }

  const body = await readJson(request) || {};
  const raw = String(body.code || '').trim();
  if (!raw) return json({ ok: false, message: '请输入兑换码' }, 400);
  const norm = normalizeCode(raw);
  if (norm.length < 8) return json({ ok: false, message: '兑换码不完整' }, 400);

  const codeHash = await hashCode(norm);
  const row = await env.DB.prepare('SELECT * FROM codes WHERE code_hash = ?').bind(codeHash).first();
  if (!row) return json({ ok: false, message: '兑换码无效' }, 400);

  if (row.bound_user_id && row.bound_user_id !== user.id) {
    return json({ ok: false, message: '兑换码已被使用' }, 409);
  }

  if (!row.bound_user_id) {
    const now = Date.now();
    const updated = await env.DB.prepare(
      'UPDATE codes SET bound_user_id = ?, bound_at = ? WHERE code_hash = ? AND bound_user_id IS NULL'
    ).bind(user.id, now, codeHash).run();
    if (!updated.meta || updated.meta.changes === 0) {
      const latest = await env.DB.prepare('SELECT bound_user_id FROM codes WHERE code_hash = ?').bind(codeHash).first();
      if (!latest || latest.bound_user_id !== user.id) {
        return json({ ok: false, message: '兑换码已被使用' }, 409);
      }
    }
  }

  await env.DB.prepare('UPDATE users SET unlocked = 1 WHERE id = ?').bind(user.id).run();
  return json({ ok: true, unlocked: true, username: user.username });
}

async function handleAfdianWebhook(request, env) {
  const body = await readJson(request);
  const order = body && body.data && body.data.order ? body.data.order : null;
  const afdianTradeNo = order && order.out_trade_no ? String(order.out_trade_no) : '';
  if (!afdianTradeNo) return afdianAck();
  if (!afdianConfigured(env)) return json({ ec: 503, em: 'pay not configured' }, 503);
  try {
    const result = await unlockFromAfdianTradeNo(env, afdianTradeNo);
    if (result.temporary) return json({ ec: 503, em: 'query unavailable' }, 503);
    return afdianAck();
  } catch {
    return json({ ec: 503, em: 'query unavailable' }, 503);
  }
}

export async function handleRequest(request, env) {
  if (request.method === 'OPTIONS') {
    return withCors(request, env, new Response(null, { status: 204 }));
  }

  const url = new URL(request.url);
  const path = url.pathname.replace(/\/$/, '') || '/';
  let response;

  try {
    await ensureSchema(env);
    if (path === '/api/health' && request.method === 'GET') {
      response = json({ ok: true, payConfigured: afdianConfigured(env) });
    } else if (path === '/api/register' && request.method === 'POST') {
      response = await handleRegister(request, env);
    } else if (path === '/api/login' && request.method === 'POST') {
      response = await handleLogin(request, env);
    } else if (path === '/api/logout' && request.method === 'POST') {
      response = await handleLogout(request, env);
    } else if (path === '/api/me' && request.method === 'GET') {
      response = await handleMe(request, env);
    } else if (path === '/api/password' && request.method === 'POST') {
      response = await handleChangePassword(request, env);
    } else if (path === '/api/orders' && request.method === 'POST') {
      response = await handleCreateOrder(request, env);
    } else if (path === '/api/pay/status' && request.method === 'GET') {
      response = await handlePayStatus(request, env);
    } else if (path === '/api/orders/status' && request.method === 'GET') {
      response = await handlePayStatus(request, env);
    } else if (path === '/api/redeem' && request.method === 'POST') {
      response = await handleRedeem(request, env);
    } else if (path === '/api/afdian/webhook' && request.method === 'POST') {
      response = await handleAfdianWebhook(request, env);
    } else {
      response = json({ ok: false, message: 'Not found' }, 404);
    }
  } catch {
    response = json({ ok: false, message: '暂时无法连接，请稍后再试' }, 500);
  }

  return withCors(request, env, response);
}
