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

async function mbdPost(env, path, params) {
  const payload = { ...params, app_id: env.MBD_APP_ID };
  payload.sign = signMbd(payload, env.MBD_APP_KEY);
  const base = (env.MBD_API_BASE || 'https://newapi.mbd.pub').replace(/\/$/, '');
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  return res.json();
}

function paidState(state) {
  const n = Number(state);
  return n === 1 || n === 2;
}

async function verifyPaidOrder(env, outTradeNo) {
  const queried = await mbdPost(env, '/release/main/search_order', { out_trade_no: outTradeNo });
  if (!queried || queried.error) {
    return { ok: false, reason: queried && queried.error ? String(queried.error) : '订单查询失败' };
  }
  const amount = Number(queried.amount);
  if (!paidState(queried.state)) return { ok: false, reason: '订单尚未支付', queried };
  if (amount !== expectedAmount(env)) return { ok: false, reason: '订单金额不符', queried };
  if (queried.refund_state != null && Number(queried.refund_state) !== 0) {
    return { ok: false, reason: '订单已退款', queried };
  }
  return { ok: true, queried };
}

async function unlockPaidOrder(env, outTradeNo) {
  const order = await env.DB.prepare('SELECT * FROM orders WHERE out_trade_no = ?').bind(outTradeNo).first();
  if (!order) return { ok: false, reason: '本站没有这笔订单' };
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
  const invalid = validateCredentials(username, password);
  if (invalid) return json({ ok: false, message: invalid }, 400);
  const exists = await env.DB.prepare('SELECT id FROM users WHERE username = ?').bind(username).first();
  if (exists) return json({ ok: false, message: '这个用户名已被注册。' }, 409);
  const id = `u${randomHex(16)}`;
  await env.DB.prepare(
    'INSERT INTO users (id, username, password_hash, unlocked, created_at) VALUES (?, ?, ?, 0, ?)'
  ).bind(id, username, await hashPassword(password), Date.now()).run();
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
  const user = await env.DB.prepare('SELECT * FROM users WHERE username = ?').bind(username).first();
  if (!user || !(await verifyPassword(String(password || ''), user.password_hash))) {
    return json({ ok: false, message: '用户名或密码不正确。' }, 401);
  }
  const sid = await createSession(env, user.id);
  return json(
    { ok: true, username: user.username, unlocked: !!user.unlocked },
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

async function handleCreateOrder(request, env) {
  const user = await currentUser(request, env);
  if (!user) return json({ ok: false, message: '请先登录' }, 401);
  if (user.unlocked) return json({ ok: true, alreadyUnlocked: true, message: '已解锁' });
  if (!mbdConfigured(env)) {
    return json({
      ok: false,
      code: 'pay_not_configured',
      message: '收款未配置'
    }, 503);
  }

  const body = await readJson(request) || {};
  const payway = body.payway === 'wechat' ? 'wechat' : 'alipay';
  const outTradeNo = newOrderId();
  const amount = expectedAmount(env);
  const publicBase = (env.PUBLIC_BASE_URL || '').replace(/\/$/, '');
  const returnUrl = `${env.SITE_ORIGIN || publicBase || ''}/?paid=1`;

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
        return json({ ok: false, message: (result && result.error) || '微信支付下单失败。' }, 502);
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
      return json({ ok: false, message: (result && result.error) || '支付宝下单失败。' }, 502);
    }
    await env.DB.prepare('UPDATE orders SET pay_payload = ? WHERE out_trade_no = ?')
      .bind(result.body, outTradeNo).run();
    const payUrl = `${publicBase}/pay/go?out_trade_no=${encodeURIComponent(outTradeNo)}`;
    return json({ ok: true, out_trade_no: outTradeNo, mode: 'redirect', url: payUrl });
  } catch (err) {
    return json({ ok: false, message: `付款通道暂时不可用：${err.message}` }, 502);
  }
}

async function handlePayGo(request, env) {
  const user = await currentUser(request, env);
  if (!user) return new Response('请先登录后再付款。', { status: 401 });
  const outTradeNo = new URL(request.url).searchParams.get('out_trade_no') || '';
  const order = await env.DB.prepare('SELECT * FROM orders WHERE out_trade_no = ?').bind(outTradeNo).first();
  if (!order || order.user_id !== user.id || !order.pay_payload) {
    return new Response('找不到待支付订单。', { status: 404 });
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
  if (!user) return json({ ok: false, message: '请先登录。' }, 401);
  const outTradeNo = new URL(request.url).searchParams.get('out_trade_no') || '';
  const order = await env.DB.prepare('SELECT * FROM orders WHERE out_trade_no = ?').bind(outTradeNo).first();
  if (!order || order.user_id !== user.id) return json({ ok: false, message: '找不到订单。' }, 404);
  return json({
    ok: true,
    out_trade_no: order.out_trade_no,
    status: order.status,
    unlocked: !!user.unlocked || order.status === 'paid'
  });
}

async function handleRedeem(request, env) {
  const user = await currentUser(request, env);
  if (!user) return json({ ok: false, message: '请先登录' }, 401);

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
    return json({ ok: false, message: '面包多尚未配置，无法核实订单。' }, 503);
  }
  const outTradeNo = String(body.data.out_trade_no);
  try {
    const result = await unlockPaidOrder(env, outTradeNo);
    if (!result.ok) return json({ ok: true, unlocked: false, reason: result.reason });
    return json({ ok: true, unlocked: true, duplicate: !!result.duplicate });
  } catch (err) {
    return json({ ok: false, message: err.message }, 500);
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
    } else if (path === '/api/orders' && request.method === 'POST') {
      response = await handleCreateOrder(request, env);
    } else if (path === '/api/orders/status' && request.method === 'GET') {
      response = await handleOrderStatus(request, env);
    } else if (path === '/api/redeem' && request.method === 'POST') {
      response = await handleRedeem(request, env);
    } else if (path === '/api/mbd/webhook' && request.method === 'POST') {
      response = await handleWebhook(request, env);
    } else if (path === '/pay/go' && request.method === 'GET') {
      response = await handlePayGo(request, env);
    } else {
      response = json({ ok: false, message: 'Not found' }, 404);
    }
  } catch (err) {
    response = json({ ok: false, message: err.message || 'server error' }, 500);
  }

  return withCors(request, env, response);
}
