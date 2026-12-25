import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startLocalServer } from '../server/local.mjs';

let server;
let chrome;
let tmpDir;
const port = 4190;
const debugPort = 9223;

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shanhai-layout-'));
  server = await startLocalServer({
    port,
    sqlitePath: path.join(tmpDir, 'layout.sqlite'),
    mock: true,
    userId: 'mock-user',
    token: 'mock-token',
    planId: '06dc97f8000211f28653525400c8052f'
  });
  chrome = spawn('google-chrome', [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${path.join(tmpDir, 'chrome')}`,
    'about:blank'
  ], { stdio: 'ignore' });
  await waitForDebug();
});

after(async () => {
  if (chrome) chrome.kill('SIGKILL');
  if (server) await server.close();
});

async function waitForDebug() {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${debugPort}/json/version`);
      if (res.ok) return;
    } catch {}
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error('chrome debug port not ready');
}

async function withPage(fn, width = 390, height = 844) {
  const created = await fetch(`http://127.0.0.1:${debugPort}/json/new?http://127.0.0.1:${port}/`, { method: 'PUT' });
  const target = await created.json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve);
    ws.addEventListener('error', reject);
  });
  let id = 0;
  const pending = new Map();
  ws.addEventListener('message', ev => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  });
  const send = (method, params = {}) => new Promise(resolve => {
    const next = ++id;
    pending.set(next, resolve);
    ws.send(JSON.stringify({ id: next, method, params }));
  });
  await send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 2,
    mobile: true
  });
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await new Promise(r => setTimeout(r, 1200));
  try {
    return await fn(send);
  } finally {
    ws.close();
    await fetch(`http://127.0.0.1:${debugPort}/json/close/${target.id}`);
  }
}

async function evaluate(send, expression) {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  return result.result.result.value;
}

test('logged-out modal hides redeem and payment controls and stays aligned', async () => {
  await withPage(async send => {
    await evaluate(send, `document.getElementById('headerPayBtn').click()`);
    await new Promise(r => setTimeout(r, 300));
    const metrics = await evaluate(send, `(() => {
      const box = document.querySelector('.pay-box');
      const redeem = document.getElementById('loggedPanel');
      const user = document.getElementById('accountUser');
      const rect = box.getBoundingClientRect();
      const style = getComputedStyle(box);
      const userStyle = getComputedStyle(user);
      user.value = 'Victim';
      return {
        hidden: document.getElementById('paymodal').hidden,
        left: rect.left,
        right: rect.right,
        viewport: window.innerWidth,
        height: window.innerHeight,
        transform: style.transform,
        redeemHidden: redeem.hidden,
        payHidden: document.getElementById('payActions').hidden || redeem.hidden,
        later: !!document.getElementById('payLaterBtn'),
        userTransform: userStyle.textTransform,
        typed: user.value,
        overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
        boxBottom: rect.bottom
      };
    })()`);
    assert.equal(metrics.hidden, false);
    assert.equal(metrics.redeemHidden, true);
    assert.equal(metrics.later, false);
    assert.equal(metrics.userTransform, 'none');
    assert.equal(metrics.typed, 'Victim');
    assert.ok(metrics.left >= 0);
    assert.ok(metrics.right <= metrics.viewport + 1);
    assert.equal(metrics.transform, 'none');
    assert.equal(metrics.overflowX, false);
  });
});

test('legacy device unlock stays unlocked from localStorage', async () => {
  await withPage(async send => {
    await evaluate(send, `localStorage.setItem('shanhai-collection-v1', JSON.stringify({ paid: true, favs: [], records: [], unlocked: {} }))`);
    await send('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await new Promise(r => setTimeout(r, 1200));
    const text = await evaluate(send, `document.getElementById('headerPayBtn').textContent`);
    assert.match(text, /已解锁/);
  });
});

async function assertLoggedInHeaderFits(send, width) {
  const username = `shot${Date.now()}${width}`;
  await evaluate(send, `
    fetch('/api/register', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: ${JSON.stringify(username)}, password: 'password1' })
    })
  `);
  await send('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await new Promise(r => setTimeout(r, 1200));
  const metrics = await evaluate(send, `(() => {
    const pay = document.getElementById('headerPayBtn').getBoundingClientRect();
    const gender = document.getElementById('genderBtn').getBoundingClientRect();
    const strip = document.getElementById('accountStrip');
    const name = document.getElementById('accountStripName').textContent;
    return {
      viewport: window.innerWidth,
      payRight: pay.right,
      payLeft: pay.left,
      genderRight: gender.right,
      stripHidden: strip.hidden,
      name,
      overflowX: document.documentElement.scrollWidth > window.innerWidth + 1
    };
  })()`);
  assert.equal(metrics.stripHidden, false);
  assert.equal(metrics.name, username);
  assert.ok(metrics.payRight <= metrics.viewport + 0.5);
  assert.ok(metrics.payLeft >= 0);
  assert.ok(metrics.genderRight <= metrics.viewport + 0.5);
  assert.equal(metrics.overflowX, false);
}

test('logged-in phone header keeps the pay button fully visible at 390px', async () => {
  await withPage(async send => {
    await assertLoggedInHeaderFits(send, 390);
  }, 390, 844);
});

test('logged-in phone header keeps the pay button fully visible at 360px', async () => {
  await withPage(async send => {
    await assertLoggedInHeaderFits(send, 360);
  }, 360, 640);
});

test('change-password panel uses its own title', async () => {
  await withPage(async send => {
    const username = `pwd${Date.now()}`;
    await evaluate(send, `
      fetch('/api/register', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: ${JSON.stringify(username)}, password: 'password1' })
      })
    `);
    await send('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await new Promise(r => setTimeout(r, 1200));
    await evaluate(send, `document.getElementById('accountStripName').click()`);
    await new Promise(r => setTimeout(r, 250));
    await evaluate(send, `document.getElementById('changePassOpenBtn').click()`);
    await new Promise(r => setTimeout(r, 200));
    const opened = await evaluate(send, `({
      title: document.getElementById('paytitle').textContent,
      descHidden: document.getElementById('payDesc').hidden
    })`);
    assert.equal(opened.title, '修改密码');
    assert.equal(opened.descHidden, true);
    await evaluate(send, `document.getElementById('changePassBackBtn').click()`);
    await new Promise(r => setTimeout(r, 200));
    const back = await evaluate(send, `({
      title: document.getElementById('paytitle').textContent,
      descHidden: document.getElementById('payDesc').hidden,
      desc: document.getElementById('payDesc').textContent
    })`);
    assert.equal(back.title, '解锁全部测试');
    assert.equal(back.descHidden, false);
    assert.match(back.desc, /永久有效/);
  });
});

test('free trial entry is still present', async () => {
  await withPage(async send => {
    await evaluate(send, `localStorage.removeItem('shanhai-collection-v1')`);
    await send('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await new Promise(r => setTimeout(r, 1200));
    const text = await evaluate(send, `document.getElementById('payhint').textContent`);
    assert.match(text, /免费/);
  });
});
