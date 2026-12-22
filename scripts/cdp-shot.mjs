/**
 * 开发用：用本机 Chrome + DevTools Protocol 截图并收集页面运行时异常。
 * 用法：node scripts/cdp-shot.mjs <url> <out.png> [width] [height] [waitMs]
 * 不依赖 npm 包（Node 22+ 自带 WebSocket / fetch）。
 */
import { spawn } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [url, outArg, widthArg, heightArg, waitArg, evalArg] = process.argv.slice(2);
if (!url || !outArg) {
  console.error('usage: node scripts/cdp-shot.mjs <url> <out.png> [width] [height] [waitMs]');
  process.exit(1);
}
const out = resolve(outArg);
const width = Number(widthArg || 1440);
const height = Number(heightArg || 1800);
const waitMs = Number(waitArg || 2500);
const profileDir = join(root, '.preview', 'chrome-cdp');
const chromePath = process.env.CHROME_BIN
  || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const port = 9300 + Math.floor(Math.random() * 400);
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

await rm(profileDir, { recursive: true, force: true }).catch(() => {});
await mkdir(dirname(out), { recursive: true });
const chrome = spawn(chromePath, [
  '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run',
  '--no-default-browser-check', '--disable-crash-reporter', '--disable-breakpad', '--no-sandbox',
  `--remote-debugging-port=${port}`, `--user-data-dir=${profileDir}`, 'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] });
let stderr = '';
chrome.stderr.on('data', (c) => { stderr += String(c); });

async function version() {
  for (let i = 0; i < 80; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (res.ok) return res.json();
    } catch {}
    await delay(150);
  }
  throw new Error(`Chrome DevTools not ready.\n${stderr.slice(-1000)}`);
}

try {
  await version();
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = list.find((t) => t.type === 'page');
  if (!page) throw new Error('No page target');

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolvePromise, rejectPromise) => {
    ws.addEventListener('open', resolvePromise, { once: true });
    ws.addEventListener('error', rejectPromise, { once: true });
  });

  let nextId = 0;
  const pending = new Map();
  const exceptions = [];
  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(String(event.data));
    if (msg.id && pending.has(msg.id)) {
      const { resolve: res, reject: rej } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) rej(new Error(JSON.stringify(msg.error))); else res(msg.result);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      exceptions.push(msg.params?.exceptionDetails?.exception?.description
        || msg.params?.exceptionDetails?.text || 'unknown exception');
    }
  });
  const send = (method, params = {}) => new Promise((res, rej) => {
    const id = ++nextId;
    pending.set(id, { resolve: res, reject: rej });
    ws.send(JSON.stringify({ id, method, params }));
  });

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: 1, mobile: false,
  });
  await send('Page.navigate', { url });
  await delay(waitMs);
  if (evalArg) {
    await send('Runtime.evaluate', { expression: evalArg, awaitPromise: true });
    await delay(500);
  }
  await send('Runtime.evaluate', { expression: 'window.scrollTo(0, 0)' });
  await delay(250);
  const metrics = await send('Page.getLayoutMetrics');
  const content = metrics.cssContentSize || metrics.contentSize;
  const captureHeight = Math.min(9000, Math.max(height, Math.ceil(content.height)));
  const shot = await send('Page.captureScreenshot', {
    format: 'png', captureBeyondViewport: true, fromSurface: true,
    clip: { x: 0, y: 0, width, height: captureHeight, scale: 1 },
  });
  await writeFile(out, Buffer.from(shot.data, 'base64'));
  const info = await send('Runtime.evaluate', {
    expression: '({title: document.title, textLength: document.body.innerText.length, hash: location.hash, bodyClass: document.body.className})',
    returnByValue: true,
  });
  console.log(JSON.stringify({
    out, width, height: captureHeight, ...info.result.value, exceptions,
  }, null, 2));
  ws.close();
} finally {
  chrome.kill('SIGTERM');
  setTimeout(() => { try { chrome.kill('SIGKILL'); } catch {} }, 1500).unref();
}
