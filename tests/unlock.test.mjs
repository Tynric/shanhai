import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startLocalServer } from '../server/local.mjs';
import { md5Hex } from '../worker/src/md5.mjs';
import { signAfdian } from '../worker/src/crypto.mjs';

const SALT = 'shanhai-atlas-v2-2026';
const TEST_CODE = 'SH26-TEST-CODE';
const MOCK_PLAN = '06dc97f8000211f28653525400c8052f';
const ITEM_URL = 'https://afdian.com/item/06dc97f8000211f28653525400c8052f';

function hashCode(raw) {
  const norm = String(raw).toUpperCase().replace(/[^A-Z0-9]/g, '');
  return crypto.createHash('sha256').update(`${SALT}:${norm}`).digest('hex').slice(0, 16);
}

function cookieJar() {
  let cookie = '';
  return {
    store(res) {
      const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
      const list = raw.length ? raw : [res.headers.get('set-cookie')].filter(Boolean);
      for (const item of list) {
        const part = String(item).split(';')[0];
        if (part.startsWith('shanhai_sid=')) cookie = part;
      }
    },
    header() { return cookie; },
    clear() { cookie = ''; }
  };
}

async function api(base, jar, pathname, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (jar && jar.header()) headers.Cookie = jar.header();
  const res = await fetch(base + pathname, { ...options, headers });
  if (jar) jar.store(res);
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { res, data };
}

async function seedAfdian(base, payload) {
  return fetch(base + '/mock-afdian/seed', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
}

function webhookBody(outTradeNo, extra = {}) {
  return {
    ec: 200,
    em: 'ok',
    data: {
      type: 'order',
      order: {
        out_trade_no: outTradeNo,
        remark: extra.remark || 'forged-remark',
        plan_id: extra.plan_id || MOCK_PLAN,
        total_amount: extra.total_amount || '1.00',
        status: extra.status != null ? extra.status : 2
      }
    }
  };
}

let server;
let base;
let tmpDir;

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shanhai-unlock-'));
  server = await startLocalServer({
    port: 4188,
    sqlitePath: path.join(tmpDir, 'test.sqlite'),
    mock: true,
    userId: 'mock-user',
    token: 'mock-token',
    planId: MOCK_PLAN
  });
  base = `http://127.0.0.1:${server.port}`;
  server.sqlite.prepare('INSERT OR IGNORE INTO codes (code_hash) VALUES (?)').run(hashCode(TEST_CODE));
});

after(async () => {
  if (server) await server.close();
});

test('md5 and afdian sign match documented example', () => {
  assert.equal(md5Hex('abc'), '900150983cd24fb0d6963f7d28e17f72');
  const sign = signAfdian('123', 'abc', '{"a":333}', 1624339905);
  assert.equal(sign, 'a4acc28b81598b7e5d84ebdc3e91710c');
});

test('register and login keep a session', async () => {
  const jar = cookieJar();
  const username = `user${Date.now()}`;
  const reg = await api(base, jar, '/api/register', {
    method: 'POST',
    body: JSON.stringify({ username, password: 'password1' })
  });
  assert.equal(reg.res.status, 200);
  assert.equal(reg.data.ok, true);
  const me = await api(base, jar, '/api/me');
  assert.equal(me.data.loggedIn, true);
  assert.equal(me.data.unlocked, false);

  await api(base, jar, '/api/logout', { method: 'POST', body: '{}' });
  const login = await api(base, jar, '/api/login', {
    method: 'POST',
    body: JSON.stringify({ username, password: 'password1' })
  });
  assert.equal(login.data.ok, true);
  const me2 = await api(base, jar, '/api/me');
  assert.equal(me2.data.loggedIn, true);
});

test('login shows a stable pay code and both pay buttons use the item page', async () => {
  const jar = cookieJar();
  const username = `url${Date.now()}`;
  await api(base, jar, '/api/register', {
    method: 'POST',
    body: JSON.stringify({ username, password: 'password1' })
  });
  const me = await api(base, jar, '/api/me');
  assert.match(me.data.payCode, /^GJ[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{12}$/);
  const meAgain = await api(base, jar, '/api/me');
  assert.equal(meAgain.data.payCode, me.data.payCode);
  await api(base, jar, '/api/logout', { method: 'POST', body: '{}' });
  await api(base, jar, '/api/login', {
    method: 'POST',
    body: JSON.stringify({ username, password: 'password1' })
  });
  const meLogin = await api(base, jar, '/api/me');
  assert.equal(meLogin.data.payCode, me.data.payCode);

  const ali = await api(base, jar, '/api/orders', {
    method: 'POST',
    body: JSON.stringify({ payway: 'alipay' })
  });
  const wx = await api(base, jar, '/api/orders', {
    method: 'POST',
    body: JSON.stringify({ payway: 'wechat' })
  });
  assert.equal(ali.data.ok, true);
  assert.equal(wx.data.ok, true);
  assert.equal(ali.data.url, ITEM_URL);
  assert.equal(wx.data.url, ITEM_URL);
  assert.equal(ali.data.payCode, me.data.payCode);
  assert.equal(wx.data.payCode, me.data.payCode);
});

test('paid webhook unlocks the bound account after order query', async () => {
  const jar = cookieJar();
  const username = `pay${Date.now()}`;
  await api(base, jar, '/api/register', {
    method: 'POST',
    body: JSON.stringify({ username, password: 'password1' })
  });
  const me0 = await api(base, jar, '/api/me');
  const afdianNo = `AFD${Date.now()}`;
  await seedAfdian(base, {
    out_trade_no: afdianNo,
    remark: me0.data.payCode,
    total_amount: '1.00',
    status: 2,
    plan_id: MOCK_PLAN
  });
  const hook = await api(base, null, '/api/afdian/webhook', {
    method: 'POST',
    body: JSON.stringify(webhookBody(afdianNo, { remark: 'webhook-should-be-ignored' }))
  });
  assert.equal(hook.data.ec, 200);
  const me = await api(base, jar, '/api/me');
  assert.equal(me.data.unlocked, true);
});

test('forged webhook cannot unlock when order query fails', async () => {
  const jar = cookieJar();
  await api(base, jar, '/api/register', {
    method: 'POST',
    body: JSON.stringify({ username: `forge${Date.now()}`, password: 'password1' })
  });
  const hook = await api(base, null, '/api/afdian/webhook', {
    method: 'POST',
    body: JSON.stringify(webhookBody('FAKEORDER999'))
  });
  assert.equal(hook.data.ec, 200);
  const me = await api(base, jar, '/api/me');
  assert.equal(me.data.unlocked, false);
});

test('unpaid queried order cannot unlock', async () => {
  const jar = cookieJar();
  await api(base, jar, '/api/register', {
    method: 'POST',
    body: JSON.stringify({ username: `unpaid${Date.now()}`, password: 'password1' })
  });
  const me0 = await api(base, jar, '/api/me');
  const afdianNo = `UNPAID${Date.now()}`;
  await seedAfdian(base, {
    out_trade_no: afdianNo,
    remark: me0.data.payCode,
    total_amount: '1.00',
    status: 1,
    plan_id: MOCK_PLAN
  });
  const hook = await api(base, null, '/api/afdian/webhook', {
    method: 'POST',
    body: JSON.stringify(webhookBody(afdianNo, { remark: me0.data.payCode }))
  });
  assert.equal(hook.data.ec, 200);
  const me = await api(base, jar, '/api/me');
  assert.equal(me.data.unlocked, false);
});

test('missing or wrong remark cannot unlock', async () => {
  const jar = cookieJar();
  await api(base, jar, '/api/register', {
    method: 'POST',
    body: JSON.stringify({ username: `noremark${Date.now()}`, password: 'password1' })
  });
  const emptyNo = `EMPTY${Date.now()}`;
  await seedAfdian(base, {
    out_trade_no: emptyNo,
    remark: '',
    total_amount: '1.00',
    status: 2,
    plan_id: MOCK_PLAN
  });
  const emptyHook = await api(base, null, '/api/afdian/webhook', {
    method: 'POST',
    body: JSON.stringify(webhookBody(emptyNo, { remark: 'GJSHOULDNOTMATCH' }))
  });
  assert.equal(emptyHook.data.ec, 200);

  const wrongNo = `WRONG${Date.now()}`;
  await seedAfdian(base, {
    out_trade_no: wrongNo,
    remark: 'GJWRONGCODE12',
    total_amount: '1.00',
    status: 2,
    plan_id: MOCK_PLAN
  });
  const wrongHook = await api(base, null, '/api/afdian/webhook', {
    method: 'POST',
    body: JSON.stringify(webhookBody(wrongNo))
  });
  assert.equal(wrongHook.data.ec, 200);
  const me = await api(base, jar, '/api/me');
  assert.equal(me.data.unlocked, false);
});

test('wrong amount cannot unlock', async () => {
  const jar = cookieJar();
  await api(base, jar, '/api/register', {
    method: 'POST',
    body: JSON.stringify({ username: `amt${Date.now()}`, password: 'password1' })
  });
  const me0 = await api(base, jar, '/api/me');
  const afdianNo = `AMT${Date.now()}`;
  await seedAfdian(base, {
    out_trade_no: afdianNo,
    remark: me0.data.payCode,
    total_amount: '0.99',
    status: 2,
    plan_id: MOCK_PLAN
  });
  const hook = await api(base, null, '/api/afdian/webhook', {
    method: 'POST',
    body: JSON.stringify(webhookBody(afdianNo, { remark: me0.data.payCode, total_amount: '1.00' }))
  });
  assert.equal(hook.data.ec, 200);
  const me = await api(base, jar, '/api/me');
  assert.equal(me.data.unlocked, false);
});

test('wrong plan cannot unlock', async () => {
  const jar = cookieJar();
  await api(base, jar, '/api/register', {
    method: 'POST',
    body: JSON.stringify({ username: `plan${Date.now()}`, password: 'password1' })
  });
  const me0 = await api(base, jar, '/api/me');
  const afdianNo = `PLAN${Date.now()}`;
  await seedAfdian(base, {
    out_trade_no: afdianNo,
    remark: me0.data.payCode,
    total_amount: '1.00',
    status: 2,
    plan_id: 'other-plan'
  });
  const hook = await api(base, null, '/api/afdian/webhook', {
    method: 'POST',
    body: JSON.stringify(webhookBody(afdianNo, { remark: me0.data.payCode, plan_id: MOCK_PLAN }))
  });
  assert.equal(hook.data.ec, 200);
  const me = await api(base, jar, '/api/me');
  assert.equal(me.data.unlocked, false);
});

test('duplicate webhook does not process twice', async () => {
  const jar = cookieJar();
  await api(base, jar, '/api/register', {
    method: 'POST',
    body: JSON.stringify({ username: `dup${Date.now()}`, password: 'password1' })
  });
  const me0 = await api(base, jar, '/api/me');
  const afdianNo = `DUP${Date.now()}`;
  await seedAfdian(base, {
    out_trade_no: afdianNo,
    remark: me0.data.payCode,
    total_amount: '1.00',
    status: 2,
    plan_id: MOCK_PLAN
  });
  const first = await api(base, null, '/api/afdian/webhook', {
    method: 'POST',
    body: JSON.stringify(webhookBody(afdianNo))
  });
  const paidAt = server.sqlite.prepare('SELECT paid_at FROM orders WHERE out_trade_no = ?').get(afdianNo).paid_at;
  const second = await api(base, null, '/api/afdian/webhook', {
    method: 'POST',
    body: JSON.stringify(webhookBody(afdianNo))
  });
  const paidAt2 = server.sqlite.prepare('SELECT paid_at FROM orders WHERE out_trade_no = ?').get(afdianNo).paid_at;
  assert.equal(first.data.ec, 200);
  assert.equal(second.data.ec, 200);
  assert.equal(paidAt, paidAt2);
  const unlocked = server.sqlite.prepare('SELECT unlocked FROM users WHERE username = ?').get(
    server.sqlite.prepare('SELECT username FROM users ORDER BY created_at DESC').get().username
  );
  assert.equal(unlocked.unlocked, 1);
});

test('unpaid account stays locked', async () => {
  const jar = cookieJar();
  await api(base, jar, '/api/register', {
    method: 'POST',
    body: JSON.stringify({ username: `nopay${Date.now()}`, password: 'password1' })
  });
  const me = await api(base, jar, '/api/me');
  assert.equal(me.data.unlocked, false);
});

test('relogin restores unlock', async () => {
  const jar = cookieJar();
  const username = `re${Date.now()}`;
  await api(base, jar, '/api/register', {
    method: 'POST',
    body: JSON.stringify({ username, password: 'password1' })
  });
  const me0 = await api(base, jar, '/api/me');
  const afdianNo = `RE${Date.now()}`;
  await seedAfdian(base, {
    out_trade_no: afdianNo,
    remark: me0.data.payCode,
    total_amount: '1.00',
    status: 2,
    plan_id: MOCK_PLAN
  });
  await api(base, null, '/api/afdian/webhook', {
    method: 'POST',
    body: JSON.stringify(webhookBody(afdianNo))
  });
  await api(base, jar, '/api/logout', { method: 'POST', body: '{}' });
  const jar2 = cookieJar();
  await api(base, jar2, '/api/login', {
    method: 'POST',
    body: JSON.stringify({ username, password: 'password1' })
  });
  const me = await api(base, jar2, '/api/me');
  assert.equal(me.data.unlocked, true);
});

test('xhs code binds to one account and survives relogin', async () => {
  const jarA = cookieJar();
  const userA = `xa${Date.now()}`;
  await api(base, jarA, '/api/register', {
    method: 'POST',
    body: JSON.stringify({ username: userA, password: 'password1' })
  });
  const redeem = await api(base, jarA, '/api/redeem', {
    method: 'POST',
    body: JSON.stringify({ code: TEST_CODE })
  });
  assert.equal(redeem.data.ok, true);
  const again = await api(base, jarA, '/api/redeem', {
    method: 'POST',
    body: JSON.stringify({ code: TEST_CODE })
  });
  assert.equal(again.data.ok, true);

  const jarB = cookieJar();
  await api(base, jarB, '/api/register', {
    method: 'POST',
    body: JSON.stringify({ username: `xb${Date.now()}`, password: 'password1' })
  });
  const stolen = await api(base, jarB, '/api/redeem', {
    method: 'POST',
    body: JSON.stringify({ code: TEST_CODE })
  });
  assert.equal(stolen.res.status, 409);
  const meB = await api(base, jarB, '/api/me');
  assert.equal(meB.data.unlocked, false);

  await api(base, jarA, '/api/logout', { method: 'POST', body: '{}' });
  const jarA2 = cookieJar();
  await api(base, jarA2, '/api/login', {
    method: 'POST',
    body: JSON.stringify({ username: userA, password: 'password1' })
  });
  const meA = await api(base, jarA2, '/api/me');
  assert.equal(meA.data.unlocked, true);
});

test('fake code is rejected', async () => {
  const jar = cookieJar();
  await api(base, jar, '/api/register', {
    method: 'POST',
    body: JSON.stringify({ username: `fk${Date.now()}`, password: 'password1' })
  });
  const bad = await api(base, jar, '/api/redeem', {
    method: 'POST',
    body: JSON.stringify({ code: 'SH26-FAKE-CODE' })
  });
  assert.equal(bad.res.status, 400);
  const short = await api(base, jar, '/api/redeem', {
    method: 'POST',
    body: JSON.stringify({ code: 'AB' })
  });
  assert.equal(short.res.status, 400);
});

test('missing afdian keys returns a clear pay error', async () => {
  const bare = await startLocalServer({
    port: 4189,
    sqlitePath: path.join(tmpDir, 'bare.sqlite'),
    mock: false,
    userId: '',
    token: '',
    planId: '',
    checkoutUrl: ''
  });
  try {
    const jar = cookieJar();
    const bareBase = `http://127.0.0.1:${bare.port}`;
    await api(bareBase, jar, '/api/register', {
      method: 'POST',
      body: JSON.stringify({ username: `bare${Date.now()}`, password: 'password1' })
    });
    const order = await api(bareBase, jar, '/api/orders', {
      method: 'POST',
      body: JSON.stringify({ payway: 'alipay' })
    });
    assert.equal(order.res.status, 503);
    assert.equal(order.data.message, '支付暂未开放');
    const me = await api(bareBase, jar, '/api/me');
    assert.equal(me.data.payConfigured, false);
  } finally {
    await bare.close();
  }
});

test('username is case-insensitive and Victim cannot be a second account', async () => {
  const jar = cookieJar();
  const suffix = Date.now();
  const reg = await api(base, jar, '/api/register', {
    method: 'POST',
    body: JSON.stringify({ username: `Victim${suffix}`, password: 'password1' })
  });
  assert.equal(reg.data.username, `victim${suffix}`);
  const again = await api(base, cookieJar(), '/api/register', {
    method: 'POST',
    body: JSON.stringify({ username: `victim${suffix}`, password: 'password1' })
  });
  assert.equal(again.res.status, 409);
  assert.equal(again.data.message, '用户名已存在');
  const login = await api(base, cookieJar(), '/api/login', {
    method: 'POST',
    body: JSON.stringify({ username: `VICTIM${suffix}`, password: 'password1' })
  });
  assert.equal(login.data.ok, true);
});

test('malformed cookie is treated as logged out', async () => {
  const res = await fetch(base + '/api/me', { headers: { Cookie: 'shanhai_sid=%E0%A4%A' } });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.loggedIn, false);
});

test('returning payment status rechecks recent orders by remark pay code', async () => {
  const jar = cookieJar();
  await api(base, jar, '/api/register', {
    method: 'POST',
    body: JSON.stringify({ username: `ret${Date.now()}`, password: 'password1' })
  });
  const me0 = await api(base, jar, '/api/me');
  const order = await api(base, jar, '/api/orders', {
    method: 'POST',
    body: JSON.stringify({ payway: 'alipay' })
  });
  assert.equal(order.data.url, ITEM_URL);
  await seedAfdian(base, {
    out_trade_no: `RET${Date.now()}`,
    remark: me0.data.payCode,
    total_amount: '1.00',
    status: 2,
    plan_id: MOCK_PLAN
  });
  const status = await api(base, jar, '/api/pay/status');
  assert.equal(status.data.unlocked, true);
  const me = await api(base, jar, '/api/me');
  assert.equal(me.data.unlocked, true);
});

test('query result that does not contain the requested out_trade_no cannot unlock', async () => {
  const jar = cookieJar();
  await api(base, jar, '/api/register', {
    method: 'POST',
    body: JSON.stringify({ username: `mismatch${Date.now()}`, password: 'password1' })
  });
  const me0 = await api(base, jar, '/api/me');
  await seedAfdian(base, {
    out_trade_no: `REAL${Date.now()}`,
    remark: me0.data.payCode,
    total_amount: '1.00',
    status: 2,
    plan_id: MOCK_PLAN
  });
  const hook = await api(base, null, '/api/afdian/webhook', {
    method: 'POST',
    body: JSON.stringify(webhookBody('NOTTHERE999'))
  });
  assert.equal(hook.data.ec, 200);
  const me = await api(base, jar, '/api/me');
  assert.equal(me.data.unlocked, false);
});

test('buyer-facing pages no longer show 0.99', async () => {
  const html = await (await fetch(base + '/')).text();
  const config = await (await fetch(base + '/js/config.js')).text();
  const app = await (await fetch(base + '/js/app.js')).text();
  assert.equal(html.includes('0.99'), false);
  assert.equal(config.includes('0.99'), false);
  assert.equal(app.includes('0.99'), false);
  assert.match(html, /¥1/);
});

test('login rate limit works', async () => {
  const limited = await startLocalServer({
    port: 4193,
    sqlitePath: path.join(tmpDir, 'limit.sqlite'),
    mock: true,
    userId: 'mock-user',
    token: 'mock-token',
    planId: MOCK_PLAN,
    rateLimits: { RATE_LIMIT_LOGIN_ACCOUNT: 2, RATE_LIMIT_LOGIN_IP: 50 }
  });
  try {
    const limitedBase = `http://127.0.0.1:${limited.port}`;
    const username = `lim${Date.now()}`;
    await api(limitedBase, cookieJar(), '/api/register', {
      method: 'POST',
      body: JSON.stringify({ username, password: 'password1' })
    });
    await api(limitedBase, cookieJar(), '/api/login', {
      method: 'POST',
      body: JSON.stringify({ username, password: 'wrong-password' })
    });
    await api(limitedBase, cookieJar(), '/api/login', {
      method: 'POST',
      body: JSON.stringify({ username, password: 'wrong-password' })
    });
    const third = await api(limitedBase, cookieJar(), '/api/login', {
      method: 'POST',
      body: JSON.stringify({ username, password: 'wrong-password' })
    });
    assert.equal(third.res.status, 429);

    const okUser = `ok${Date.now()}`;
    await api(limitedBase, cookieJar(), '/api/register', {
      method: 'POST',
      body: JSON.stringify({ username: okUser, password: 'password1' })
    });
    for (let i = 0; i < 3; i++) {
      const ok = await api(limitedBase, cookieJar(), '/api/login', {
        method: 'POST',
        body: JSON.stringify({ username: okUser, password: 'password1' })
      });
      assert.equal(ok.data.ok, true);
    }
  } finally {
    await limited.close();
  }
});

test('without a trusted IP, one account lockout does not block another user', async () => {
  const limited = await startLocalServer({
    port: 4195,
    sqlitePath: path.join(tmpDir, 'noip.sqlite'),
    mock: true,
    userId: 'mock-user',
    token: 'mock-token',
    planId: MOCK_PLAN,
    trustLocalIp: false,
    rateLimits: { RATE_LIMIT_LOGIN_IP: 3, RATE_LIMIT_LOGIN_ACCOUNT: 50 }
  });
  try {
    const limitedBase = `http://127.0.0.1:${limited.port}`;
    const alice = `alice${Date.now()}`;
    const bob = `bob${Date.now()}`;
    await api(limitedBase, cookieJar(), '/api/register', {
      method: 'POST',
      body: JSON.stringify({ username: alice, password: 'password1' })
    });
    await api(limitedBase, cookieJar(), '/api/register', {
      method: 'POST',
      body: JSON.stringify({ username: bob, password: 'password1' })
    });
    for (let i = 0; i < 3; i++) {
      await api(limitedBase, cookieJar(), '/api/login', {
        method: 'POST',
        body: JSON.stringify({ username: alice, password: 'wrong-password' })
      });
    }
    const bobLogin = await api(limitedBase, cookieJar(), '/api/login', {
      method: 'POST',
      body: JSON.stringify({ username: bob, password: 'password1' })
    });
    assert.equal(bobLogin.res.status, 200);
    assert.equal(bobLogin.data.ok, true);
  } finally {
    await limited.close();
  }
});

test('forged forwarding headers do not move the request into a different bucket', async () => {
  const limited = await startLocalServer({
    port: 4196,
    sqlitePath: path.join(tmpDir, 'forgeip.sqlite'),
    mock: true,
    userId: 'mock-user',
    token: 'mock-token',
    planId: MOCK_PLAN,
    originSecret: 'test-origin-secret',
    rateLimits: { RATE_LIMIT_LOGIN_IP: 2, RATE_LIMIT_LOGIN_ACCOUNT: 50 }
  });
  try {
    const limitedBase = `http://127.0.0.1:${limited.port}`;
    const username = `fg${Date.now()}`;
    await api(limitedBase, cookieJar(), '/api/register', {
      method: 'POST',
      body: JSON.stringify({ username, password: 'password1' })
    });
    await api(limitedBase, cookieJar(), '/api/login', {
      method: 'POST',
      headers: {
        'X-Forwarded-For': '9.9.9.9',
        'X-Real-IP': '9.9.9.9',
        'X-Origin-Secret': 'wrong-secret'
      },
      body: JSON.stringify({ username, password: 'wrong-password' })
    });
    await api(limitedBase, cookieJar(), '/api/login', {
      method: 'POST',
      headers: {
        'X-Forwarded-For': '8.8.8.8',
        'X-Real-IP': '8.8.8.8',
        'X-Origin-Secret': 'wrong-secret'
      },
      body: JSON.stringify({ username, password: 'wrong-password' })
    });
    const third = await api(limitedBase, cookieJar(), '/api/login', {
      method: 'POST',
      headers: {
        'X-Forwarded-For': '7.7.7.7',
        'X-Real-IP': '7.7.7.7'
      },
      body: JSON.stringify({ username, password: 'password1' })
    });
    assert.equal(third.res.status, 429);
  } finally {
    await limited.close();
  }
});

test('forged X-Forwarded-For does not create a separate IP bucket', async () => {
  const limited = await startLocalServer({
    port: 4194,
    sqlitePath: path.join(tmpDir, 'ip.sqlite'),
    mock: true,
    userId: 'mock-user',
    token: 'mock-token',
    planId: MOCK_PLAN,
    rateLimits: { RATE_LIMIT_LOGIN_IP: 2, RATE_LIMIT_LOGIN_ACCOUNT: 50 }
  });
  try {
    const limitedBase = `http://127.0.0.1:${limited.port}`;
    const username = `ip${Date.now()}`;
    await api(limitedBase, cookieJar(), '/api/register', {
      method: 'POST',
      body: JSON.stringify({ username, password: 'password1' })
    });
    await api(limitedBase, cookieJar(), '/api/login', {
      method: 'POST',
      headers: { 'X-Forwarded-For': '9.9.9.9' },
      body: JSON.stringify({ username, password: 'wrong-password' })
    });
    await api(limitedBase, cookieJar(), '/api/login', {
      method: 'POST',
      headers: { 'X-Forwarded-For': '8.8.8.8' },
      body: JSON.stringify({ username, password: 'wrong-password' })
    });
    const third = await api(limitedBase, cookieJar(), '/api/login', {
      method: 'POST',
      headers: { 'X-Forwarded-For': '7.7.7.7' },
      body: JSON.stringify({ username, password: 'password1' })
    });
    assert.equal(third.res.status, 429);
  } finally {
    await limited.close();
  }
});

test('same new password is rejected', async () => {
  const jar = cookieJar();
  const username = `same${Date.now()}`;
  await api(base, jar, '/api/register', {
    method: 'POST',
    body: JSON.stringify({ username, password: 'password1' })
  });
  const same = await api(base, jar, '/api/password', {
    method: 'POST',
    body: JSON.stringify({ currentPassword: 'password1', newPassword: 'password1' })
  });
  assert.equal(same.res.status, 400);
  assert.equal(same.data.message, '新旧密码相同');
});

test('code_hashes.json is not publicly served', async () => {
  const res = await fetch(base + '/data/code_hashes.json');
  assert.equal(res.status, 404);
  assert.equal(fs.existsSync(new URL('../site/data/code_hashes.json', import.meta.url)), false);
});

test('password change updates login and drops other sessions', async () => {
  const username = `pw${Date.now()}`;
  const deviceA = cookieJar();
  const deviceB = cookieJar();
  await api(base, deviceA, '/api/register', {
    method: 'POST',
    body: JSON.stringify({ username, password: 'password1' })
  });
  await api(base, deviceB, '/api/login', {
    method: 'POST',
    body: JSON.stringify({ username, password: 'password1' })
  });
  const wrong = await api(base, deviceA, '/api/password', {
    method: 'POST',
    body: JSON.stringify({ currentPassword: 'bad-password', newPassword: 'password2' })
  });
  assert.equal(wrong.res.status, 401);
  const changed = await api(base, deviceA, '/api/password', {
    method: 'POST',
    body: JSON.stringify({ currentPassword: 'password1', newPassword: 'password2' })
  });
  assert.equal(changed.data.ok, true);
  const meA = await api(base, deviceA, '/api/me');
  assert.equal(meA.data.loggedIn, true);
  const meB = await api(base, deviceB, '/api/me');
  assert.equal(meB.data.loggedIn, false);
  const oldLogin = await api(base, cookieJar(), '/api/login', {
    method: 'POST',
    body: JSON.stringify({ username, password: 'password1' })
  });
  assert.equal(oldLogin.res.status, 401);
  const newLogin = await api(base, cookieJar(), '/api/login', {
    method: 'POST',
    body: JSON.stringify({ username, password: 'password2' })
  });
  assert.equal(newLogin.data.ok, true);
});

test('existing 1000 hashes can be imported', async () => {
  const hashes = JSON.parse(fs.readFileSync(new URL('../private/code_hashes.json', import.meta.url), 'utf8')).hashes;
  assert.equal(hashes.length, 1000);
  const insert = server.sqlite.prepare('INSERT OR IGNORE INTO codes (code_hash) VALUES (?)');
  for (const hash of hashes) insert.run(hash);
  const count = server.sqlite.prepare('SELECT COUNT(*) AS n FROM codes').get().n;
  assert.ok(count >= 1000);
});

test('old mbd webhook is no longer a payment path', async () => {
  const hook = await api(base, null, '/api/mbd/webhook', {
    method: 'POST',
    body: JSON.stringify({ type: 'charge_succeeded', data: { out_trade_no: 'x' } })
  });
  assert.equal(hook.res.status, 404);
});
