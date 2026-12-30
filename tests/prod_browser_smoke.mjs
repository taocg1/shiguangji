/**
 * Read-only production UI smoke check: opens the deployed app in headless
 * Chrome, confirms the login screen, logs in as admin, visits permission
 * management and logs out. No accounts, items or permissions are changed.
 *
 * Required env: ADMIN_PASS. Optional: BASE_URL (default http://127.0.0.1:8787),
 * ADMIN_USER (default admin), ARTIFACT_DIR (default .e2e/screens).
 */

import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

const BASE_URL = (process.env.BASE_URL || 'http://127.0.0.1:8787').replace(/\/$/, '');
const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASS = process.env.ADMIN_PASS || '';
const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = process.env.ARTIFACT_DIR || path.join(ROOT, '.e2e', 'screens');
const CHROME = process.env.CHROME_PATH || [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].find((p) => fs.existsSync(p));
if (!CHROME) throw new Error('Chrome or Edge not found');
if (!ADMIN_PASS) throw new Error('ADMIN_PASS is required');
fs.mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = 9300 + Math.floor(Math.random() * 400);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'shiguang-prod-'));
const pending = new Map();
const results = [];
const consoleErrors = [];
const pageErrors = [];
const badResponses = [];
let ws;
let chrome;
let seq = 0;

function assert(ok, message) {
  results.push({ ok: Boolean(ok), message });
  if (!ok) throw new Error(`FAILED: ${message}`);
  console.log(`  ok  ${message}`);
}

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function js(expression) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result?.value;
}

async function waitFor(expression, label = expression, timeout = 12000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try { if (await js(`Boolean(${expression})`)) return; } catch (err) { /* retry */ }
    await sleep(120);
  }
  throw new Error(`Timed out: ${label}`);
}

async function fill(selector, value) {
  const ok = await js(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  if (!ok) throw new Error(`Missing field: ${selector}`);
}

async function click(selector) {
  const ok = await js(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el || el.disabled) return false; el.click(); return true; })()`);
  if (!ok) throw new Error(`Cannot click: ${selector}`);
  await sleep(160);
}

async function screenshot(name) {
  await js("(() => { const tr = document.querySelector('#toast-root'); if (tr) tr.replaceChildren(); return true; })()");
  const res = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  const file = path.join(OUT, name);
  fs.writeFileSync(file, Buffer.from(res.data, 'base64'));
  console.log(`  img ${name}`);
}

async function main() {
  chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-background-networking', '--disable-sync', '--force-color-profile=srgb',
    `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--window-size=1440,1000', 'about:blank',
  ], { stdio: 'ignore', windowsHide: true });
  let target;
  for (let i = 0; i < 80; i += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      target = list.find((t) => t.type === 'page');
      if (target) break;
    } catch (err) { /* starting */ }
    await sleep(150);
  }
  if (!target) throw new Error('Chrome debugging endpoint unavailable');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }); });
  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message)); else p.resolve(msg.result);
      return;
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      consoleErrors.push(msg.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
    } else if (msg.method === 'Runtime.exceptionThrown') {
      pageErrors.push(msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text || 'exception');
    } else if (msg.method === 'Network.responseReceived' && msg.params.response.status >= 400) {
      badResponses.push({ status: msg.params.response.status, url: msg.params.response.url });
    }
  });
  await Promise.all([send('Page.enable'), send('Runtime.enable'), send('Network.enable')]);
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `${BASE_URL}/` });
  await waitFor("document.readyState === 'complete'", 'page load');
  await waitFor("document.querySelector('#auth-view') && !document.querySelector('#auth-view').classList.contains('hidden')", 'auth view');
  await sleep(650);

  assert((await js("document.querySelector('#auth-title').textContent")) === '欢迎回来', 'production login screen renders');
  assert((await js("document.querySelector('#splash') === null")) === true, 'loading splash is dismissed');
  const registrationAllowed = await js("fetch('/api/config').then((r) => r.json()).then((c) => c.features.registration !== false)");
  const registrationVisible = await js("(() => { const el = document.querySelector('#tab-register'); const auth = document.querySelector('#auth-view'); if (!el || !auth) return false; return getComputedStyle(el).display !== 'none' && !auth.classList.contains('no-registration'); })()");
  assert(registrationVisible === registrationAllowed, `registration controls match public config (registration=${registrationAllowed})`);
  await screenshot('prod-01-login.png');

  await fill('#login-username', ADMIN_USER);
  await fill('#login-password', ADMIN_PASS);
  await click('#login-submit');
  await waitFor("document.querySelector('#app-view') && !document.querySelector('#app-view').classList.contains('hidden')", 'app view after login', 15000);
  await waitFor("!document.querySelector('#result-summary').textContent.includes('正在整理') && !document.querySelector('.skeleton-card')", 'library loaded', 15000);
  await sleep(350);
  assert((await js("document.querySelector('#library-title').textContent")) === '我的资料库', 'admin lands in their private library');
  assert((await js("document.querySelector('#user-popover') !== null")) === true, 'account menu is present');
  assert((await js("document.querySelector('#side-admin-section').classList.contains('hidden')")) === false, 'admin navigation is visible');
  assert((await js("document.querySelector('#items-container') !== null && !document.querySelector('#result-summary').textContent.includes('加载失败')")) === true, 'admin library renders without a loading error');
  await screenshot('prod-02-library.png');

  await click('#side-admin-link');
  await waitFor("!document.querySelector('#admin-view').classList.contains('hidden') && document.querySelectorAll('.admin-user-card').length >= 1", 'admin view loaded', 12000);
  await sleep(350);
  assert((await js("document.querySelectorAll('.admin-user-card').length")) >= 1, 'permission management lists accounts');
  assert((await js("document.querySelector('#admin-users-list').textContent.includes('@admin')")) === true, 'admin card shows @admin');
  await screenshot('prod-03-admin.png');

  await click('#admin-tab-audit');
  await waitFor("!document.querySelector('#admin-audit-panel').classList.contains('hidden') && document.querySelectorAll('#audit-list .audit-item').length >= 1", 'audit list loaded', 12000);
  await sleep(250);
  assert((await js("document.querySelector('#audit-list').textContent.includes('系统初始化')")) === true, 'audit log contains the bootstrap record');
  await screenshot('prod-04-audit.png');

  await click('#side-user-btn');
  await waitFor("!document.querySelector('#user-popover').classList.contains('hidden')", 'user menu open');
  await click('#user-popover [data-popover="logout"]');
  await waitFor("document.querySelector('#auth-view') && !document.querySelector('#auth-view').classList.contains('hidden')", 'auth view after logout');
  await sleep(300);
  assert((await js("document.querySelector('#login-username').value === ''")) === true, 'logout returns a clean login form');

  const expectedBad = badResponses.filter((r) => r.status === 401 && r.url.endsWith('/api/session'));
  const unexpectedBad = badResponses.filter((r) => !(r.status === 401 && r.url.endsWith('/api/session')));
  assert(unexpectedBad.length === 0, `no unexpected HTTP errors (${JSON.stringify(unexpectedBad)})`);
  assert(pageErrors.length === 0, `no uncaught page errors (${JSON.stringify(pageErrors)})`);
  const unexpectedConsole = consoleErrors.filter((text) => !/401 \(Unauthorized\)|status of 401/.test(text));
  assert(unexpectedConsole.length === 0, `no unexpected console errors (${JSON.stringify(unexpectedConsole)})`);
  console.log(`\nProduction browser smoke OK: ${results.length} checks. Expected session 401 noise: ${expectedBad.length}`);
}

let code = 0;
try {
  await main();
} catch (err) {
  code = 1;
  console.error(`\nPRODUCTION BROWSER SMOKE FAILED: ${err.message}`);
  try {
    const snap = await js("({ url: location.href, title: document.title, body: document.body.innerText.slice(0, 800) })");
    console.error('Snapshot:', JSON.stringify(snap));
    await screenshot('prod-failure.png');
  } catch (inner) { console.error(inner.message); }
} finally {
  try { if (ws && ws.readyState === 1) await send('Browser.close'); } catch (err) { /* ignore */ }
  try { ws?.close(); } catch (err) { /* ignore */ }
  await sleep(300);
  if (chrome?.pid) { try { execFileSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' }); } catch (err) { /* ignore */ } }
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch (err) { /* ignore */ }
  process.exit(code);
}
