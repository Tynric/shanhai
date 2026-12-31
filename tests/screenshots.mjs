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
  userId: 'mock-user',
  token: 'mock-token',
  planId: '06dc97f8000211f28653525400c8052f'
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

await send('Page.enable');
await send('Runtime.enable');

async function setViewport(width, height) {
  await send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 2,
    mobile: true
  });
}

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

async function openHome() {
  await send('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await new Promise(r => setTimeout(r, 1400));
}

async function openModal() {
  await evaluate(`document.getElementById('headerPayBtn').click()`);
  await new Promise(r => setTimeout(r, 350));
}

for (const width of [390, 360]) {
  const height = width === 360 ? 640 : 844;
  await setViewport(width, height);
  await openHome();
  await openModal();
  await shot(`modal-login-${width}.png`);
  await evaluate(`document.getElementById('tabRegister').click()`);
  await new Promise(r => setTimeout(r, 200));
  await shot(`modal-register-${width}.png`);
}

const username = `shot${Date.now()}`;
await setViewport(390, 844);
await openHome();
await evaluate(`
  fetch('/api/register', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: ${JSON.stringify(username)}, password: 'password1' })
  })
`);
await openHome();
await shot('account-entry-390.png');
await evaluate(`document.getElementById('accountStripName').click()`);
await new Promise(r => setTimeout(r, 350));
await shot('modal-logged-in-390.png');
await evaluate(`document.getElementById('changePassOpenBtn').click()`);
await new Promise(r => setTimeout(r, 250));
await shot('change-password-390.png');

await setViewport(360, 640);
await openHome();
await shot('account-entry-360.png');
await evaluate(`document.getElementById('accountStripName').click()`);
await new Promise(r => setTimeout(r, 350));
await shot('modal-logged-in-360.png');

const desktopUser = 'desktoplongusername';
await setViewport(1280, 800);
await send('Emulation.setDeviceMetricsOverride', {
  width: 1280,
  height: 800,
  deviceScaleFactor: 1,
  mobile: false
});
await openHome();
await evaluate(`
  fetch('/api/register', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: ${JSON.stringify(desktopUser)}, password: 'password1' })
  })
`);
await openHome();
await shot('desktop-header-1280.png');

ws.close();
chrome.kill('SIGKILL');
await server.close();
