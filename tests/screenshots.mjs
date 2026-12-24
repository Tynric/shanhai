import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startLocalServer } from '../server/local.mjs';

const OUT = '/opt/cursor/artifacts';
const port = 4191;
const debugPort = 9224;

fs.mkdirSync(OUT, { recursive: true });
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shanhai-shot-'));
const server = await startLocalServer({
  port,
  sqlitePath: path.join(tmpDir, 'shot.sqlite'),
  mock: true,
  appId: 'mock-app',
  appKey: 'mock-key'
});

const chrome = spawn('google-chrome', [
  '--headless=new',
  '--disable-gpu',
  '--no-sandbox',
  `--remote-debugging-port=${debugPort}`,
  `--user-data-dir=${path.join(tmpDir, 'chrome')}`,
  'about:blank'
], { stdio: 'ignore' });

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

await waitForDebug();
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

async function evaluate(expression) {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  return result.result.result.value;
}

async function shot(name) {
  const img = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  const file = path.join(OUT, name);
  fs.writeFileSync(file, Buffer.from(img.result.data, 'base64'));
  console.log(file);
}

await send('Page.navigate', { url: `http://127.0.0.1:${port}/` });
await new Promise(r => setTimeout(r, 1400));
await evaluate(`document.getElementById('headerPayBtn').click()`);
await new Promise(r => setTimeout(r, 400));
await shot('unlock-modal-mobile.png');

await evaluate(`document.getElementById('tabLogin').click()`);
await new Promise(r => setTimeout(r, 200));
await shot('login-mobile.png');

await evaluate(`document.getElementById('tabRegister').click()`);
await new Promise(r => setTimeout(r, 200));
await shot('register-mobile.png');

await evaluate(`document.getElementById('tabLogin').click()`);
await evaluate(`(() => { const el = document.getElementById('unlockcode'); el.value = 'SH26-TEST-CODE'; el.focus(); })()`);
await new Promise(r => setTimeout(r, 200));
await shot('redeem-input-mobile.png');

const username = `shot${Date.now()}`;
await evaluate(`
  (async () => {
    await fetch('/api/register', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: ${JSON.stringify(username)}, password: 'password1' })
    });
    const order = await fetch('/api/orders', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ payway: 'alipay' })
    }).then(r => r.json());
    await fetch('/mock-mbd/seed', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ out_trade_no: order.out_trade_no, amount: 99, state: 1 })
    });
    await fetch('/api/mbd/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'charge_succeeded', data: { out_trade_no: order.out_trade_no, amount: 99 } })
    });
  })()
`);
await send('Page.navigate', { url: `http://127.0.0.1:${port}/` });
await new Promise(r => setTimeout(r, 1400));
await shot('paid-unlocked-mobile.png');

ws.close();
chrome.kill('SIGKILL');
await server.close();
