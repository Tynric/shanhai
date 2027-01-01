import {
  hashPassword,
  verifyPassword,
  randomHex,
  newOrderId,
  signMbd,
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

const PRODUCT_AMOUNT_FEN = 99;
const QUERY_MIN_INTERVAL_MS = 5000;

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers }
  });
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

function mbdConfigured(env) {
  return Boolean(env.MBD_APP_ID && env.MBD_APP_KEY);
}

function expectedAmount(env) {
  const n = Number(env.PRODUCT_AMOUNT_FEN || PRODUCT_AMOUNT_FEN);
  return Number.isFinite(n) ? n : PRODUCT_AMOUNT_FEN;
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
    `SELECT users.id, users.username, users.unlocked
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

async function mbdPost(env, path, params) {
  const payload = { ...params, app_id: env.MBD_APP_ID };
  payload.sign = signMbd(payload, env.MBD_APP_KEY);
  const base = (env.MBD_API_BASE || 'https://newapi.mbd.pub').replace(/\/$/, '');
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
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

function paidState(state) {
  const n = Number(state);
  return n === 1 || n === 2;
}

async function verifyPaidOrder(env, outTradeNo) {
  let queried;
  try {
    queried = await mbdPost(env, '/release/main/search_order', { out_trade_no: outTradeNo });
  } catch (err) {
    return { ok: false, temporary: true, reason: '订单查询暂时不可用' };
  }
  if (!queried || queried.error) {
    return { ok: false, temporary: false, reason: queried && queried.error ? String(queried.error) : '找不到该订单' };
  }
  const amount = Number(queried.amount);
  if (!paidState(queried.state)) return { ok: false, temporary: false, reason: '订单尚未支付', queried };
  if (amount !== expectedAmount(env)) return { ok: false, temporary: false, reason: '订单金额不符', queried };
  if (queried.refund_state != null && Number(queried.refund_state) !== 0) {
    return { ok: false, temporary: false, reason: '订单已退款', queried };
  }
  return { ok: true, queried };
}

async function unlockPaidOrder(env, outTradeNo) {
  const order = await env.DB.prepare('SELECT * FROM orders WHERE out_trade_no = ?').bind(outTradeNo).first();
  if (!order) return { ok: false, temporary: false, reason: '本站没有这笔订单' };
  if (order.status === 'paid') {
    return { ok: true, duplicate: true, userId: order.user_id };
  }
  const verified = await verifyPaidOrder(env, outTradeNo);
  if (!verified.ok) return verified;

  const now = Date.now();
  const updated = await env.DB.prepare(
    `UPDATE orders SET status = 'paid', paid_at = ? WHERE out_trade_no = ? AND status != 'paid'`
  ).bind(now, outTradeNo).run();
  if (!updated.meta || updated.meta.changes === 0) {
    return { ok: true, duplicate: true, userId: order.user_id };
  }
  await env.DB.prepare('UPDATE users SET unlocked = 1 WHERE id = ?').bind(order.user_id).run();
  await env.DB.prepare(
    'INSERT OR REPLACE INTO webhook_events (out_trade_no, processed_at, result) VALUES (?, ?, ?)'
  ).bind(outTradeNo, now, 'unlocked').run();
  return { ok: true, duplicate: false, userId: order.user_id };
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
      'INSERT INTO users (id, username, password_hash, unlocked, created_at) VALUES (?, ?, ?, 0, ?)'
    ).bind(id, username, await hashPassword(password), Date.now()).run();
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
  if (!user) return json({ ok: true, loggedIn: false, unlocked: false, payConfigured: mbdConfigured(env) });
  return json({
    ok: true,
    loggedIn: true,
    username: user.username,
    unlocked: !!user.unlocked,
    payConfigured: mbdConfigured(env)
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

function requestOrigin(request, env) {
  const url = new URL(request.url);
  return (env.SITE_ORIGIN || url.origin || '').replace(/\/$/, '');
}

async function handleCreateOrder(request, env) {
  const user = await currentUser(request, env);
  if (!user) return json({ ok: false, message: '请先登录或注册' }, 401);
  if (user.unlocked) return json({ ok: true, alreadyUnlocked: true, message: '已解锁' });
  if (!mbdConfigured(env)) {
    return json({
      ok: false,
      code: 'pay_not_configured',
      message: '支付暂未开放'
    }, 503);
  }

  const body = await readJson(request) || {};
  const payway = body.payway === 'wechat' ? 'wechat' : 'alipay';
  const outTradeNo = newOrderId();
  const amount = expectedAmount(env);
  const origin = requestOrigin(request, env);
  const returnUrl = `${origin}/?paid=1`;

  await env.DB.prepare(
    `INSERT INTO orders (out_trade_no, user_id, amount, payway, status, created_at)
     VALUES (?, ?, ?, ?, 'pending', ?)`
  ).bind(outTradeNo, user.id, amount, payway, Date.now()).run();

  try {
    if (payway === 'wechat') {
      const result = await mbdPost(env, '/release/wx/prepay', {
        channel: 'h5',
        description: '观己图鉴全站解锁',
        amount_total: amount,
        out_trade_no: outTradeNo
      });
      if (!result || result.error || !result.h5_url) {
        return json({ ok: false, message: '暂时无法付款' }, 502);
      }
      await env.DB.prepare('UPDATE orders SET pay_payload = ? WHERE out_trade_no = ?')
        .bind(JSON.stringify({ h5_url: result.h5_url }), outTradeNo).run();
      return json({ ok: true, out_trade_no: outTradeNo, mode: 'redirect', url: result.h5_url });
    }

    const result = await mbdPost(env, '/release/alipay/pay', {
      url: returnUrl,
      callback_url: returnUrl,
      description: '观己图鉴全站解锁',
      amount_total: amount,
      out_trade_no: outTradeNo
    });
    if (!result || result.error || !result.body) {
      return json({ ok: false, message: '暂时无法付款' }, 502);
    }
    await env.DB.prepare('UPDATE orders SET pay_payload = ? WHERE out_trade_no = ?')
      .bind(result.body, outTradeNo).run();
    return json({
      ok: true,
      out_trade_no: outTradeNo,
      mode: 'redirect',
      url: `/pay/go?out_trade_no=${encodeURIComponent(outTradeNo)}`
    });
  } catch {
    return json({ ok: false, message: '暂时无法付款' }, 502);
  }
}

async function handlePayGo(request, env) {
  const user = await currentUser(request, env);
  if (!user) return new Response('请先登录或注册', { status: 401 });
  const outTradeNo = new URL(request.url).searchParams.get('out_trade_no') || '';
  const order = await env.DB.prepare('SELECT * FROM orders WHERE out_trade_no = ?').bind(outTradeNo).first();
  if (!order || order.user_id !== user.id || !order.pay_payload) {
    return new Response('找不到待支付订单', { status: 404 });
  }
  if (order.payway === 'wechat') {
    const payload = JSON.parse(order.pay_payload);
    return Response.redirect(payload.h5_url, 302);
  }
  return new Response(order.pay_payload, {
    status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8' }
  });
}

async function handleOrderStatus(request, env) {
  const user = await currentUser(request, env);
  if (!user) return json({ ok: false, message: '请先登录或注册' }, 401);
  const outTradeNo = new URL(request.url).searchParams.get('out_trade_no') || '';
  const order = await env.DB.prepare('SELECT * FROM orders WHERE out_trade_no = ?').bind(outTradeNo).first();
  if (!order || order.user_id !== user.id) return json({ ok: false, message: '找不到订单' }, 404);

  if (order.status !== 'paid' && mbdConfigured(env)) {
    const now = Date.now();
    const last = Number(order.last_query_at || 0);
    if (!last || now - last >= QUERY_MIN_INTERVAL_MS) {
      await env.DB.prepare('UPDATE orders SET last_query_at = ? WHERE out_trade_no = ?').bind(now, outTradeNo).run();
      const verified = await verifyPaidOrder(env, outTradeNo);
      if (verified.ok) await unlockPaidOrder(env, outTradeNo);
    }
  }

  const fresh = await env.DB.prepare('SELECT status FROM orders WHERE out_trade_no = ?').bind(outTradeNo).first();
  const freshUser = await env.DB.prepare('SELECT unlocked FROM users WHERE id = ?').bind(user.id).first();
  return json({
    ok: true,
    out_trade_no: outTradeNo,
    status: fresh ? fresh.status : order.status,
    unlocked: !!(freshUser && freshUser.unlocked) || (fresh && fresh.status === 'paid')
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

async function handleWebhook(request, env) {
  const body = await readJson(request);
  if (!body || body.type !== 'charge_succeeded' || !body.data || !body.data.out_trade_no) {
    return json({ ok: true, ignored: true });
  }
  if (!mbdConfigured(env)) {
    return json({ ok: false, message: '支付暂未开放' }, 503);
  }
  const outTradeNo = String(body.data.out_trade_no);
  try {
    const result = await unlockPaidOrder(env, outTradeNo);
    if (result.temporary) return json({ ok: false, message: '暂时无法核实订单' }, 503);
    if (!result.ok) return json({ ok: true, unlocked: false });
    return json({ ok: true, unlocked: true, duplicate: !!result.duplicate });
  } catch {
    return json({ ok: false, message: '暂时无法核实订单' }, 503);
  }
}


const AFDIAN_PLAN_ID = '06dc97f8000211f28653525400c8052f';
const AFDIAN_PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAwwdaCg1Bt+UKZKs0R54y
lYnuANma49IpgoOwNmk3a0rhg/PQuhUJ0EOZSowIC44l0K3+fqGns3Ygi4AfmEfS
4EKbdk1ahSxu7Zkp2rHMt+R9GarQFQkwSS/5x1dYiHNVMiR8oIXDgjmvxuNes2Cr
8fw9dEF0xNBKdkKgG2qAawcN1nZrdyaKWtPVT9m2Hl0ddOO9thZmVLFOb9NVzgYf
jEgI+KWX6aY19Ka/ghv/L4t1IXmz9pctablN5S0CRWpJW3Cn0k6zSXgjVdKm4uN7
jRlgSRaf/Ind46vMCm3N2sgwxu/g3bnooW+db0iLo13zzuvyn727Q3UDQ0MmZcEW
MQIDAQAB
-----END PUBLIC KEY-----`;

function pemToArrayBuffer(pem) {
  const b64 = pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const bin = atob(b64);
  const buf = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
  return buf.buffer;
}

async function verifyAfdianSign(order, sign) {
  if (!sign) return false;
  try {
    const key = await crypto.subtle.importKey(
      'spki', pemToArrayBuffer(AFDIAN_PUBLIC_KEY_PEM),
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']
    );
    const signStr = `${order.out_trade_no}${order.user_id}${order.plan_id}${order.total_amount}`;
    const sigBin = atob(sign);
    const sig = new Uint8Array(sigBin.length);
    for (let i = 0; i < sigBin.length; i++) sig[i] = sigBin.charCodeAt(i);
    return await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5', key, sig.buffer, new TextEncoder().encode(signStr)
    );
  } catch {
    return false;
  }
}

async function handleAfdianWebhook(request, env) {
  const body = await readJson(request);
  const data = body && body.data;
  const order = data && data.order;
  if (!order || data.type !== 'order') return json({ ec: 200, em: '' });
  if (Number(order.status) !== 2) return json({ ec: 200, em: '' });
  if (order.plan_id !== AFDIAN_PLAN_ID) return json({ ec: 200, em: '' });
  if (!(Number(order.total_amount) >= 1)) return json({ ec: 200, em: '' });
  if (!(await verifyAfdianSign(order, data.sign))) {
    return json({ ec: 400, em: 'sign invalid' }, 400);
  }
  const eventId = `afdian:${order.out_trade_no}`;
  const seen = await env.DB.prepare('SELECT out_trade_no FROM webhook_events WHERE out_trade_no = ?')
    .bind(eventId).first();
  if (seen) return json({ ec: 200, em: '' });

  const candidates = [order.custom_order_id, order.remark, order.address_person]
    .flatMap(v => String(v || '').split(/[^a-zA-Z0-9_\u4e00-\u9fff]+/))
    .map(v => normalizeUsername(v))
    .filter(v => v.length >= 3 && v.length <= 24);
  let user = null;
  for (const name of [...new Set(candidates)]) {
    user = await findUserByUsername(env, name);
    if (user) break;
  }
  const now = Date.now();
  if (!user) {
    await env.DB.prepare(
      'INSERT OR REPLACE INTO webhook_events (out_trade_no, processed_at, result) VALUES (?, ?, ?)'
    ).bind(eventId, now, 'afdian_no_user').run();
    return json({ ec: 200, em: '' });
  }
  await env.DB.prepare('UPDATE users SET unlocked = 1 WHERE id = ?').bind(user.id).run();
  await env.DB.prepare(
    'INSERT OR REPLACE INTO webhook_events (out_trade_no, processed_at, result) VALUES (?, ?, ?)'
  ).bind(eventId, now, 'afdian_unlocked').run();
  return json({ ec: 200, em: '' });
}

export async function handleRequest(request, env) {
  if (request.method === 'OPTIONS') {
    return withCors(request, env, new Response(null, { status: 204 }));
  }

  const url = new URL(request.url);
  const path = url.pathname.replace(/\/$/, '') || '/';
  let response;

  try {
    if (path === '/api/health' && request.method === 'GET') {
      response = json({ ok: true, payConfigured: mbdConfigured(env) });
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
    } else if (path === '/api/orders/status' && request.method === 'GET') {
      response = await handleOrderStatus(request, env);
    } else if (path === '/api/redeem' && request.method === 'POST') {
      response = await handleRedeem(request, env);
    } else if (path === '/api/afdian/webhook' && request.method === 'POST') {
      response = await handleAfdianWebhook(request, env);
    } else if (path === '/api/mbd/webhook' && request.method === 'POST') {
      response = await handleWebhook(request, env);
    } else if (path === '/pay/go' && request.method === 'GET') {
      response = await handlePayGo(request, env);
    } else {
      response = json({ ok: false, message: 'Not found' }, 404);
    }
  } catch {
    response = json({ ok: false, message: '暂时无法连接，请稍后再试' }, 500);
  }

  return withCors(request, env, response);
}
