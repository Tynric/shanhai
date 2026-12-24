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
    appId: 'mock-app',
    appKey: 'mock-key'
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

async function withPage(fn) {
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
    width: 390,
    height: 844,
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

test('free trial entry is still present', async () => {
  await withPage(async send => {
    await evaluate(send, `localStorage.removeItem('shanhai-collection-v1')`);
    await send('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await new Promise(r => setTimeout(r, 1200));
    const text = await evaluate(send, `document.getElementById('payhint').textContent`);
    assert.match(text, /免费/);
  });
});
