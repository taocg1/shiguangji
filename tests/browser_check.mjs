/**
 * Browser end-to-end checks for 拾光集, driven through Chrome DevTools Protocol.
 * No third-party packages are required (Node 22+ for global WebSocket/fetch).
 *
 * Usage:
 *   BASE_URL=http://127.0.0.1:8788 ADMIN_USER=admin ADMIN_PASS=... node tests/browser_check.mjs
 */

import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

const BASE_URL = (process.env.BASE_URL || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASS = process.env.ADMIN_PASS || '';
const ROOT = path.resolve(import.meta.dirname, '..');
const FIXTURES = process.env.FIXTURES_DIR || path.join(ROOT, 'tests', 'e2e_fixtures');
const ARTIFACTS = process.env.ARTIFACT_DIR || path.join(ROOT, '.e2e', 'screens');
const CHROME = process.env.CHROME_PATH || [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].find((candidate) => fs.existsSync(candidate));

if (!CHROME) throw new Error('Chrome or Edge not found');
if (!ADMIN_PASS) throw new Error('ADMIN_PASS is required');
fs.mkdirSync(ARTIFACTS, { recursive: true });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const debugPort = 9300 + Math.floor(Math.random() * 400);
const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shiguang-chrome-'));
const checks = [];
const consoleErrors = [];
const pageErrors = [];
const failedResponses = [];
const requestFailures = [];
let chrome;
let cdp;
let msgId = 0;
const pending = new Map();

function check(condition, message, detail = undefined) {
  checks.push({ ok: Boolean(condition), message, detail });
  if (!condition) {
    const error = new Error(`CHECK FAILED: ${message}${detail === undefined ? '' : ` | ${JSON.stringify(detail)}`}`);
    error.isCheck = true;
    throw error;
  }
  console.log(`  ok  ${message}`);
}

function cdpSend(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++msgId;
    pending.set(id, { resolve, reject });
    cdp.send(JSON.stringify({ id, method, params }));
  });
}

async function evalJS(expression, { awaitPromise = true } = {}) {
  const response = await cdpSend('Runtime.evaluate', {
    expression, awaitPromise, returnByValue: true, userGesture: true,
  });
  if (response.exceptionDetails) {
    const desc = response.exceptionDetails.exception?.description || response.exceptionDetails.text || 'evaluation error';
    throw new Error(`JS error: ${desc}\nExpression: ${expression.slice(0, 300)}`);
  }
  return response.result?.value;
}

async function waitFor(expression, { timeout = 12000, label = expression, interval = 100 } = {}) {
  const start = Date.now();
  let lastError = null;
  while (Date.now() - start < timeout) {
    try {
      if (await evalJS(`Boolean(${expression})`)) return true;
    } catch (err) { lastError = err; }
    await sleep(interval);
  }
  throw new Error(`Timed out waiting for: ${label}${lastError ? ` (${lastError.message})` : ''}`);
}

async function click(selector) {
  const ok = await evalJS(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    if (el.disabled) return false;
    el.click();
    return true;
  })()`);
  if (!ok) throw new Error(`Could not click: ${selector}`);
  await sleep(140);
}

async function fill(selector, value) {
  const result = await evalJS(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype
      : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return el.value;
  })()`);
  if (result === null) throw new Error(`Could not fill missing element: ${selector}`);
  await sleep(60);
}

async function pressKey(key) {
  await cdpSend('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: key === 'Escape' ? 27 : 0 });
  await cdpSend('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: key === 'Escape' ? 27 : 0 });
  await sleep(160);
}

async function setViewport(width, height, mobile = false) {
  await cdpSend('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: mobile ? 2 : 1, mobile,
    screenWidth: width, screenHeight: height,
  });
  await cdpSend('Emulation.setTouchEmulationEnabled', { enabled: mobile, maxTouchPoints: mobile ? 5 : 1 });
  await sleep(450);
}

async function screenshot(name, { fullPage = false } = {}) {
  // Capture clean artifacts: transient status toasts are verified via app state,
  // not via screenshots, so dismiss any that are still on screen.
  await evalJS("(() => { const tr = document.querySelector('#toast-root'); if (tr) tr.replaceChildren(); return true; })()");
  const params = { format: 'png', fromSurface: true, captureBeyondViewport: false };
  if (fullPage) {
    const metrics = await cdpSend('Page.getLayoutMetrics');
    const size = metrics.cssContentSize;
    params.clip = { x: 0, y: 0, width: Math.ceil(size.width), height: Math.ceil(size.height), scale: 1 };
    params.captureBeyondViewport = true;
  }
  const response = await cdpSend('Page.captureScreenshot', params);
  const file = path.join(ARTIFACTS, name);
  fs.writeFileSync(file, Buffer.from(response.data, 'base64'));
  console.log(`  img ${name}`);
  return file;
}

async function setFileInputFiles(selector, files) {
  await cdpSend('DOM.enable');
  const doc = await cdpSend('DOM.getDocument', { depth: -1, pierce: true });
  const found = await cdpSend('DOM.querySelector', { nodeId: doc.root.nodeId, selector });
  if (!found.nodeId) throw new Error(`File input not found: ${selector}`);
  await cdpSend('DOM.setFileInputFiles', { files: files.map((f) => path.resolve(f)), nodeId: found.nodeId });
  await sleep(300);
}

const state = () => evalJS('window.__shiguang.state');
const itemSummaries = () => evalJS(`window.__shiguang.state.items.map((i) => ({ id: i.id, kind: i.kind, title: i.title, fileName: i.fileName, url: i.url, tags: i.tags }))`);

async function loginUI(username, password) {
  await fill('#login-username', username);
  await fill('#login-password', password);
  await click('#login-submit');
  await waitFor("document.querySelector('#app-view') && !document.querySelector('#app-view').classList.contains('hidden')", { timeout: 15000, label: 'app visible after login' });
  await waitFor("!document.querySelector('#result-summary').textContent.includes('正在整理') && !document.querySelector('.skeleton-card')", { timeout: 15000, label: 'library loaded after login' });
  await sleep(250);
}

async function logoutUI() {
  if (await evalJS("document.querySelector('#mobile-user-btn').offsetParent !== null")) {
    await click('#mobile-user-btn');
  } else {
    await click('#side-user-btn');
  }
  await waitFor("document.querySelector('#user-popover') && !document.querySelector('#user-popover').classList.contains('hidden')", { label: 'user popover open' });
  await click('#user-popover [data-popover="logout"]');
  await waitFor("document.querySelector('#auth-view') && !document.querySelector('#auth-view').classList.contains('hidden')", { label: 'auth visible after logout' });
  await sleep(350);
}

async function main() {
  const stamp = Date.now().toString(36).slice(-5);
  const username = `e2e_${stamp}`;
  const password = 'E2ePass123!';
  const createdUsername = `new_${stamp}`;
  const createdPassword = 'NewMember123!';
  const report = { baseUrl: BASE_URL, checks, consoleErrors, pageErrors, failedResponses, requestFailures, screenshots: [] };

  console.log(`Launching ${path.basename(CHROME)} on port ${debugPort}`);
  chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-background-networking', '--disable-sync', '--disable-component-update',
    '--autoplay-policy=no-user-gesture-required', '--force-color-profile=srgb', '--font-render-hinting=none',
    `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profileDir}`, '--window-size=1440,1000', 'about:blank',
  ], { stdio: 'ignore', windowsHide: true });

  let target;
  for (let i = 0; i < 80; i += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
      target = list.find((t) => t.type === 'page');
      if (target) break;
    } catch (err) { /* not ready */ }
    await sleep(150);
  }
  if (!target) throw new Error('Chrome DevTools endpoint did not start');

  cdp = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    cdp.addEventListener('open', resolve, { once: true });
    cdp.addEventListener('error', reject, { once: true });
  });
  cdp.addEventListener('message', (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const entry = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) entry.reject(new Error(`${msg.error.message} (${msg.error.code})`));
      else entry.resolve(msg.result);
      return;
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      consoleErrors.push({ source: 'console', text: msg.params.args.map((a) => a.value ?? a.description ?? '').join(' ') });
    } else if (msg.method === 'Runtime.exceptionThrown') {
      pageErrors.push({ source: 'exception', text: msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text || 'unknown' });
    } else if (msg.method === 'Log.entryAdded' && msg.params.entry?.level === 'error') {
      consoleErrors.push({ source: 'log', text: msg.params.entry.text, url: msg.params.entry.url });
    } else if (msg.method === 'Network.responseReceived') {
      const res = msg.params.response;
      if (res.status >= 400) failedResponses.push({ status: res.status, url: res.url, type: msg.params.type });
    } else if (msg.method === 'Network.loadingFailed') {
      requestFailures.push({ errorText: msg.params.errorText, canceled: msg.params.canceled, type: msg.params.type });
    }
  });

  await Promise.all([
    cdpSend('Page.enable'), cdpSend('Runtime.enable'), cdpSend('Network.enable'), cdpSend('Log.enable'), cdpSend('DOM.enable'),
  ]);
  await setViewport(1440, 1000, false);

  // ------------------------------------------------------------------ Auth page
  console.log('\n[1] Auth page');
  await cdpSend('Page.navigate', { url: `${BASE_URL}/` });
  await waitFor("document.readyState === 'complete'", { label: 'page load' });
  await waitFor("document.querySelector('#auth-view') && !document.querySelector('#auth-view').classList.contains('hidden')", { label: 'auth view visible' });
  await sleep(700);
  check(await evalJS("document.querySelector('#splash') === null"), 'splash screen is removed');
  check((await evalJS("document.querySelector('#auth-title').textContent")) === '欢迎回来', 'auth page shows login heading');
  await click('#login-submit');
  await waitFor("!document.querySelector('#login-error').classList.contains('hidden')", { label: 'empty login validation error' });
  check((await evalJS("document.querySelector('#login-error').textContent")).includes('请输入用户名和密码'), 'empty login shows inline validation');
  report.screenshots.push(await screenshot('01-auth-desktop.png'));
  await screenshot('01b-auth-desktop-full.png', { fullPage: true });

  // ------------------------------------------------------------------ Register
  console.log('\n[2] Register + empty library');
  await click('#tab-register');
  await waitFor("!document.querySelector('#register-form').classList.contains('hidden')", { label: 'register form visible' });
  check((await evalJS("document.querySelector('#auth-title').textContent")) === '创建你的私人空间', 'register heading switches');
  await screenshot('02-register-desktop.png');
  await fill('#register-username', username);
  await fill('#register-display-name', '小满');
  await fill('#register-password', password);
  await fill('#register-confirm', 'Mismatch123');
  await click('#register-submit');
  await waitFor("!document.querySelector('#register-error').classList.contains('hidden')", { label: 'password mismatch error' });
  check((await evalJS("document.querySelector('#register-error').textContent")).includes('两次输入的密码不一致'), 'register validates password confirmation');
  await fill('#register-confirm', password);
  await click('#register-submit');
  await waitFor("document.querySelector('#app-view') && !document.querySelector('#app-view').classList.contains('hidden')", { timeout: 15000, label: 'app visible after registration' });
  await waitFor("document.querySelector('#items-container .empty-state') !== null", { timeout: 12000, label: 'empty state visible' });
  await sleep(500);
  check((await evalJS("document.querySelector('#library-title').textContent")) === '我的资料库', 'library heading is visible');
  check((await evalJS("document.querySelector('#side-admin-section').classList.contains('hidden')")) === true, 'normal user does not see admin navigation');
  check((await evalJS("document.querySelector('#stat-total').textContent")) === '0', 'new account starts with zero items');
  check((await evalJS("document.querySelector('#user-popover').classList.contains('hidden')")) === true, 'user popover starts hidden');
  report.screenshots.push(await screenshot('03-library-empty.png'));

  // ------------------------------------------------------------------ Upload
  console.log('\n[3] Upload files, mp3, mp4 via the add modal');
  await click('#head-add');
  await waitFor("document.querySelector('#file-input') !== null", { label: 'add modal open' });
  check((await evalJS("document.querySelector('.modal-head h2').textContent")) === '添加收藏', 'add modal opens');
  report.screenshots.push(await screenshot('04-add-modal-upload.png'));
  const uploadFiles = ['cover.png', '旅行清单.txt', '设计参考.html', '夜航.mp3', '海边的傍晚.mp4', '项目资料.pdf'].map((name) => path.join(FIXTURES, name));
  await setFileInputFiles('#file-input', uploadFiles);
  await waitFor("document.querySelectorAll('#queue-list .queue-item').length === 6", { label: 'six files queued' });
  const queueSummary = await evalJS("document.querySelector('#queue-summary').textContent");
  check(queueSummary.includes('6 个文件'), 'queue shows six files', queueSummary);
  check((await evalJS("document.querySelector('#add-file-submit').disabled")) === false, 'upload button is enabled with valid files');
  await fill('#add-file-tags', '旅行，灵感, 测试');
  await fill('#add-file-desc', '来自浏览器端到端检查的收藏');
  report.screenshots.push(await screenshot('05-add-modal-queue.png'));
  await click('#add-file-submit');
  await waitFor("document.querySelector('#modal-root .modal-card') === null", { timeout: 30000, label: 'add modal closes after upload' });
  await waitFor("document.querySelectorAll('#items-container .item-card').length === 6 && !document.querySelector('.skeleton-card')", { timeout: 15000, label: 'six uploaded items listed' });
  await sleep(700);
  let items = await itemSummaries();
  check(items.length === 6, 'six uploaded items are in the library', items.length);
  check(items.filter((i) => i.kind === 'file').length === 4, 'four regular files are detected');
  check(items.filter((i) => i.kind === 'audio').length === 1, 'mp3 is detected as audio');
  check(items.filter((i) => i.kind === 'video').length === 1, 'mp4 is detected as video');
  check(items.every((i) => i.tags.includes('旅行')), 'shared tags are applied to uploaded files');
  check((await evalJS("document.querySelector('#stat-total').textContent")) === '6', 'total stat shows 6');
  check((await evalJS("document.querySelector('#stat-media').textContent")) === '2', 'media stat shows video + audio = 2');
  check((await evalJS("document.querySelector('#side-user-name').textContent")) === '小满', 'display name shown in sidebar');
  await waitFor("Array.from(document.querySelectorAll('.cover-image img')).every((img) => img.complete && img.naturalWidth > 0)", { label: 'image cover loaded' });
  report.screenshots.push(await screenshot('06-library-grid.png'));
  report.screenshots.push(await screenshot('06b-library-grid-full.png', { fullPage: true }));

  // ------------------------------------------------------------------ Audio/Video playback
  console.log('\n[4] Playback in the browser (real mp3 and mp4)');
  const audioItem = items.find((i) => i.kind === 'audio');
  const audioPlayback = await evalJS(`(async () => {
    const a = document.querySelector('.item-card[data-id="${audioItem.id}"] audio');
    if (!a) return { error: 'audio element missing' };
    a.muted = true;
    try { await a.play(); } catch (e) { return { error: String(e) }; }
    await new Promise((r) => setTimeout(r, 800));
    const out = { paused: a.paused, currentTime: a.currentTime, readyState: a.readyState, duration: a.duration, error: a.error ? a.error.code : null };
    a.pause();
    return out;
  })()`);
  check(!audioPlayback.error && audioPlayback.currentTime > 0, 'mp3 plays in the browser', audioPlayback);
  check(Number.isFinite(audioPlayback.duration) && audioPlayback.duration > 0.5, 'mp3 duration is recognized', audioPlayback.duration);

  const videoItem = items.find((i) => i.kind === 'video');
  await click(`.item-card[data-id="${videoItem.id}"] [data-action="open"]`);
  await waitFor("document.querySelector('#modal-root .preview-stage video') !== null", { label: 'video preview opens' });
  await waitFor("document.querySelector('#modal-root .preview-stage video').readyState >= 1", { timeout: 12000, label: 'video metadata loaded' });
  const videoPlayback = await evalJS(`(async () => {
    const v = document.querySelector('#modal-root .preview-stage video');
    v.muted = true;
    try { await v.play(); } catch (e) { return { error: String(e) }; }
    await new Promise((r) => setTimeout(r, 1100));
    const out = { paused: v.paused, currentTime: v.currentTime, readyState: v.readyState, duration: v.duration, videoWidth: v.videoWidth, error: v.error ? v.error.code : null };
    v.pause();
    v.currentTime = 0.8;
    return out;
  })()`);
  check(!videoPlayback.error && videoPlayback.currentTime > 0, 'mp4 plays in the browser', videoPlayback);
  check(videoPlayback.videoWidth > 0 && videoPlayback.duration > 0.5, 'mp4 video dimensions and duration recognized', videoPlayback);
  check((await evalJS("document.querySelector('#modal-root .preview-title').textContent")) === '海边的傍晚', 'video preview shows its title');
  await sleep(300);
  report.screenshots.push(await screenshot('07-preview-video.png'));
  await pressKey('Escape');
  await waitFor("document.querySelector('#modal-root .modal-card') === null", { label: 'video preview closes with Esc' });

  // Image preview
  const imageItem = items.find((i) => i.kind === 'file' && i.fileName === 'cover.png');
  await click(`.item-card[data-id="${imageItem.id}"] [data-action="open"]`);
  await waitFor("document.querySelector('#modal-root .preview-stage img') && document.querySelector('#modal-root .preview-stage img').complete && document.querySelector('#modal-root .preview-stage img').naturalWidth > 0", { label: 'image preview loaded' });
  report.screenshots.push(await screenshot('08-preview-image.png'));
  await click('#modal-root [data-close-modal]');
  await waitFor("document.querySelector('#modal-root .modal-card') === null", { label: 'image preview closes' });

  // ------------------------------------------------------------------ Save a link
  console.log('\n[5] Save a website link');
  await click('#head-add');
  await waitFor("document.querySelector('#add-link-url') !== null", { label: 'add modal open for link' });
  await click('.add-tab[data-add-tab="link"]');
  await waitFor("!document.querySelector('#add-link-panel').classList.contains('hidden')", { label: 'link panel visible' });
  await fill('#add-link-url', 'https://example.com/design-notes');
  await fill('#add-link-title', '设计灵感笔记');
  await fill('#add-link-desc', '一个值得反复翻看的灵感合集，记录配色与版式。');
  await fill('#add-link-tags', '阅读，设计');
  report.screenshots.push(await screenshot('09-add-modal-link.png'));
  await click('#add-link-submit');
  await waitFor("document.querySelector('#modal-root .modal-card') === null", { label: 'link modal closes' });
  await waitFor("document.querySelectorAll('#items-container .item-card').length === 7 && !document.querySelector('.skeleton-card')", { timeout: 12000, label: 'seven items listed' });
  await sleep(300);
  items = await itemSummaries();
  const linkItem = items.find((i) => i.kind === 'link');
  check(Boolean(linkItem), 'saved link appears in the library');
  check(linkItem.title === '设计灵感笔记', 'link title saved');
  check((await evalJS(`document.querySelector('.item-card[data-id="${linkItem.id}"]').textContent.includes('example.com')`)) === true, 'link card shows the domain');
  check((await evalJS("document.querySelector('#stat-links').textContent")) === '1', 'link stat shows 1');
  await click(`.item-card[data-id="${linkItem.id}"] [data-action="open"]`);
  await waitFor("document.querySelector('#modal-root .preview-link-art') !== null", { label: 'link preview opens' });
  check((await evalJS("document.querySelector('#modal-root [data-preview-action=external]').getAttribute('href')")) === 'https://example.com/design-notes', 'link preview has an external link');
  check((await evalJS("document.querySelector('#modal-root [data-preview-action=external]').getAttribute('rel')")) === 'noopener noreferrer', 'external link uses safe rel attributes');
  report.screenshots.push(await screenshot('10-preview-link.png'));
  await click('#modal-root [data-close-modal]');
  await waitFor("document.querySelector('#modal-root .modal-card') === null", { label: 'link preview closes' });

  // ------------------------------------------------------------------ Search / views / edit / delete
  console.log('\n[6] Search, sort, views, edit and delete');
  await fill('#search-input', '旅行');
  await waitFor("document.querySelector('#result-summary').textContent.includes('找到 6 条')", { timeout: 8000, label: 'search results update' });
  check((await evalJS("document.querySelectorAll('#items-container .item-card').length")) === 6, 'search finds six tagged items');
  check((await evalJS("document.querySelector('#search-clear').classList.contains('hidden')")) === false, 'search clear button appears');
  report.screenshots.push(await screenshot('11-search-results.png'));
  await click('#search-clear');
  await waitFor("document.querySelectorAll('#items-container .item-card').length === 7 && document.querySelector('#search-input').value === ''", { timeout: 8000, label: 'search cleared' });

  await click('#view-list');
  await waitFor("document.querySelector('#items-container').classList.contains('list-view')", { label: 'list view active' });
  check((await evalJS("document.querySelector('#view-list').getAttribute('aria-pressed')")) === 'true', 'list view toggle state is accessible');
  report.screenshots.push(await screenshot('12-library-list.png'));
  await click('#view-grid');
  await waitFor("!document.querySelector('#items-container').classList.contains('list-view')", { label: 'grid view active' });

  const textItem = items.find((i) => i.kind === 'file' && i.fileName === '旅行清单.txt');
  await click(`.item-card[data-id="${textItem.id}"] [data-action="edit"]`);
  await waitFor("document.querySelector('#edit-form') !== null", { label: 'edit modal open' });
  await fill('#edit-title', '旅行清单 · 已编辑');
  await fill('#edit-desc', '海边散步与日落，记得带一本喜欢的书。');
  await fill('#edit-tags', '旅行，清单');
  report.screenshots.push(await screenshot('13-edit-modal.png'));
  await click('#edit-submit');
  await waitFor("document.querySelector('#modal-root .modal-card') === null", { label: 'edit modal closes' });
  await waitFor(`document.querySelector('.item-card[data-id="${textItem.id}"] .item-title') && document.querySelector('.item-card[data-id="${textItem.id}"] .item-title').textContent === '旅行清单 · 已编辑'`, { timeout: 8000, label: 'edited title appears' });
  check((await evalJS(`document.querySelector('.item-card[data-id="${textItem.id}"]').textContent.includes('#清单')`)) === true, 'edited tags appear on the card');

  const pdfItem = items.find((i) => i.kind === 'file' && i.fileName === '项目资料.pdf');
  await click(`.item-card[data-id="${pdfItem.id}"] [data-action="delete"]`);
  await waitFor("document.querySelector('.confirm-overlay') !== null", { label: 'delete confirmation opens' });
  await screenshot('14-delete-confirmation.png');
  await click('.confirm-overlay [data-confirm-cancel]');
  await waitFor("document.querySelector('.confirm-overlay') === null", { label: 'delete confirmation cancels' });
  check((await evalJS("document.querySelectorAll('#items-container .item-card').length")) === 7, 'cancelling delete keeps the item');
  await click(`.item-card[data-id="${pdfItem.id}"] [data-action="delete"]`);
  await waitFor("document.querySelector('.confirm-overlay') !== null", { label: 'delete confirmation opens again' });
  await click('.confirm-overlay [data-confirm-ok]');
  await waitFor("document.querySelectorAll('#items-container .item-card').length === 6 && document.querySelector('.confirm-overlay') === null", { timeout: 10000, label: 'item removed after confirmation' });
  await sleep(300);
  check(!(await itemSummaries()).some((i) => i.id === pdfItem.id), 'deleted item is gone from state');

  // ------------------------------------------------------------------ Tablet widths
  console.log('\n[6b] Tablet layouts (1024 and 768)');
  await setViewport(1024, 768, false);
  const tablet1024 = await evalJS("({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth })");
  check(tablet1024.scrollWidth <= tablet1024.innerWidth + 1, '1024px library has no horizontal overflow', tablet1024);
  report.screenshots.push(await screenshot('14-tablet-1024.png'));
  await setViewport(768, 1024, false);
  const tablet768 = await evalJS("({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth })");
  check(tablet768.scrollWidth <= tablet768.innerWidth + 1, '768px library has no horizontal overflow', tablet768);
  check((await evalJS("getComputedStyle(document.querySelector('.sidebar')).display")) === 'none', 'sidebar is hidden at 768px');
  report.screenshots.push(await screenshot('14b-tablet-768.png'));

  // ------------------------------------------------------------------ Mobile user experience
  console.log('\n[7] Mobile viewport (390x844)');
  await setViewport(390, 844, true);
  await sleep(300);
  const mobileOverflow = await evalJS("({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth, bodyScrollWidth: document.body.scrollWidth })");
  check(mobileOverflow.scrollWidth <= mobileOverflow.innerWidth + 1, 'mobile library has no horizontal overflow', mobileOverflow);
  check((await evalJS("getComputedStyle(document.querySelector('.sidebar')).display")) === 'none', 'sidebar is hidden on mobile');
  check((await evalJS("getComputedStyle(document.querySelector('.bottom-nav')).display")) === 'flex', 'bottom navigation is shown on mobile');
  check((await evalJS("getComputedStyle(document.querySelector('.mobile-fab')).display")) === 'grid', 'floating add button is shown on mobile');
  report.screenshots.push(await screenshot('15-library-mobile.png'));
  await screenshot('15b-library-mobile-full.png', { fullPage: true });

  await click('#view-list');
  await waitFor("document.querySelector('#items-container').classList.contains('list-view')", { label: 'mobile list view active' });
  const mobileListOverflow = await evalJS("document.documentElement.scrollWidth <= window.innerWidth + 1");
  check(mobileListOverflow, 'mobile list view has no horizontal overflow');
  report.screenshots.push(await screenshot('16-library-list-mobile.png'));
  await click('#view-grid');
  await waitFor("!document.querySelector('#items-container').classList.contains('list-view')", { label: 'mobile grid view active' });

  await click('#mobile-fab');
  await waitFor("document.querySelector('#file-input') !== null", { label: 'mobile add modal opens' });
  const mobileModalBox = await evalJS("(() => { const r = document.querySelector('.modal-card').getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: innerWidth, height: innerHeight }; })()");
  check(mobileModalBox.left >= -1 && mobileModalBox.right <= mobileModalBox.width + 1, 'mobile add sheet fits within viewport', mobileModalBox);
  report.screenshots.push(await screenshot('17-add-modal-mobile.png'));
  await click('#add-cancel');
  await waitFor("document.querySelector('#modal-root .modal-card') === null", { label: 'mobile add modal closes' });

  await click('#mobile-user-btn');
  await waitFor("!document.querySelector('#user-popover').classList.contains('hidden')", { label: 'mobile user menu opens' });
  const popBox = await evalJS("(() => { const r = document.querySelector('#user-popover').getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: innerWidth, height: innerHeight }; })()");
  check(popBox.left >= 0 && popBox.right <= popBox.width + 1, 'mobile user menu stays within viewport', popBox);
  report.screenshots.push(await screenshot('18-user-menu-mobile.png'));
  await pressKey('Escape');
  await waitFor("document.querySelector('#user-popover').classList.contains('hidden')", { label: 'mobile user menu closes with Esc' });

  await setViewport(1440, 1000, false);
  await logoutUI();
  check(await evalJS("document.querySelector('#login-username').value === ''"), 'login form is empty after logout');

  // ------------------------------------------------------------------ Admin
  console.log('\n[8] Admin account & permissions UI');
  await loginUI(ADMIN_USER, ADMIN_PASS);
  check((await evalJS("document.querySelector('#side-admin-section').classList.contains('hidden')")) === false, 'admin sees permission management navigation');
  await click('#side-admin-link');
  await waitFor("!document.querySelector('#admin-view').classList.contains('hidden') && document.querySelectorAll('.admin-user-card').length >= 2", { timeout: 12000, label: 'admin users loaded' });
  await sleep(400);
  check((await evalJS("document.querySelector('#library-view').classList.contains('hidden')")) === true, 'library view hides when admin view opens');
  check((await evalJS("document.querySelector('#admin-stat-total').textContent")) !== '0', 'admin overview shows account totals');
  const adminState = await state();
  const managed = adminState.admin.users.find((u) => u.username === username);
  check(Boolean(managed), 'newly registered user is listed for admin');
  const managedId = managed.id;
  check((await evalJS(`document.querySelector('[data-admin-user="${managedId}"]').textContent.includes('@${username}')`)) === true, 'admin user card shows the username');
  check((await evalJS("document.querySelector('#admin-users-list').textContent.includes('admin')")) === true, 'admin account is listed too');
  report.screenshots.push(await screenshot('19-admin-users.png'));
  await screenshot('19b-admin-users-full.png', { fullPage: true });

  await click(`[data-admin-user="${managedId}"] [data-admin-action="edit"]`);
  await waitFor("document.querySelector('#perm-editor') !== null", { label: 'permission modal opens' });
  check((await evalJS("document.querySelector('#perm-role').value")) === 'user', 'permission modal shows current role');
  check((await evalJS("document.querySelector('#perm-editor [data-perm=upload_media]').checked")) === true, 'upload_media permission starts enabled');
  await evalJS("document.querySelector('#perm-editor [data-perm=upload_media]').click(); document.querySelector('#perm-editor [data-perm=download_files]').click(); true");
  await sleep(150);
  check((await evalJS("document.querySelector('#perm-editor [data-perm=upload_media]').checked")) === false, 'permission switch can be toggled off');
  report.screenshots.push(await screenshot('20-admin-edit-permissions.png'));
  await click('#perm-save-btn');
  await waitFor("document.querySelector('#modal-root .modal-card') === null", { label: 'permission modal closes after save' });
  await waitFor(`!document.querySelector('[data-admin-user="${managedId}"] .admin-perms').textContent.includes('上传视频 / 音频')`, { timeout: 10000, label: 'permission chips refresh' });
  const updatedManaged = (await state()).admin.users.find((u) => u.id === managedId);
  check(updatedManaged.permissions.upload_media === false && updatedManaged.permissions.download_files === false, 'permissions are persisted on the server', updatedManaged.permissions);
  check((await evalJS(`document.querySelector('[data-admin-user="${managedId}"] .admin-status').textContent.includes('已启用')`)) === true, 'account remains active after permission edit');

  // Audit log
  await click('#admin-tab-audit');
  await waitFor("!document.querySelector('#admin-audit-panel').classList.contains('hidden') && document.querySelectorAll('#audit-list .audit-item').length > 0", { timeout: 12000, label: 'audit list loaded' });
  await sleep(350);
  check((await evalJS("document.querySelector('#admin-audit-panel').textContent.includes('权限变更')")) === true, 'audit log shows a permission change entry');
  report.screenshots.push(await screenshot('21-admin-audit.png'));
  await screenshot('21b-admin-audit-full.png', { fullPage: true });
  await fill('#audit-filter-target', String(managedId));
  await waitFor(`Array.from(document.querySelectorAll('#audit-list .audit-item')).every((el) => el.textContent.includes('@${username}'))`, { timeout: 8000, label: 'audit filtered by user' });
  check((await evalJS("document.querySelector('#audit-list').textContent.includes('收回：上传视频 / 音频、下载原文件')")) === true, 'audit summary lists revoked permissions');
  check((await evalJS("document.querySelector('#audit-summary').textContent.includes('符合条件的记录')")) === true, 'audit filter summary is shown');
  await fill('#audit-filter-action', 'account.permissions_changed');
  await waitFor("document.querySelectorAll('#audit-list .audit-item').length >= 1 && Array.from(document.querySelectorAll('#audit-list .audit-audit-action-cell, #audit-list .audit-badge')).every((el) => el.textContent.trim() === '权限变更')", { timeout: 8000, label: 'audit filtered by action' });
  report.screenshots.push(await screenshot('22-admin-audit-filtered.png'));
  await fill('#audit-filter-target', '');
  await fill('#audit-filter-action', '');
  await sleep(500);

  // Create account via UI
  await click('#admin-tab-users');
  await waitFor("!document.querySelector('#admin-users-panel').classList.contains('hidden')", { label: 'users tab visible' });
  await click('#admin-create-btn');
  await waitFor("document.querySelector('#new-username') !== null", { label: 'create account modal opens' });
  await fill('#new-username', createdUsername);
  await fill('#new-display-name', '新成员');
  await fill('#new-password', createdPassword);
  await evalJS("document.querySelector('#new-perm-editor [data-perm=delete_items]').click(); true");
  await screenshot('23-admin-create-user.png');
  await click('#new-user-submit');
  await waitFor("document.querySelector('.credential-box') !== null && document.querySelector('#cred-username')", { timeout: 10000, label: 'credentials modal appears' });
  check((await evalJS("document.querySelector('#cred-username').textContent")) === createdUsername, 'created account username is shown in credentials dialog');
  check((await evalJS("document.querySelector('#cred-password').textContent")) === createdPassword, 'created account password is shown for handoff');
  report.screenshots.push(await screenshot('24-account-created-credentials.png'));
  await click('.modal-foot [data-close-modal]');
  await waitFor("document.querySelector('#modal-root .modal-card') === null", { label: 'credentials modal closes' });
  await waitFor(`Array.from(document.querySelectorAll('.admin-user-card')).some((el) => el.textContent.includes('@${createdUsername}'))`, { timeout: 10000, label: 'created account listed' });
  const createdUser = (await state()).admin.users.find((u) => u.username === createdUsername);
  check(Boolean(createdUser), 'created account is present in admin state');
  check(createdUser.permissions.delete_items === false, 'created account uses the selected permissions');

  // Reset password via UI
  await click(`[data-admin-user="${createdUser.id}"] [data-admin-action="edit"]`);
  await waitFor("document.querySelector('#perm-reset-btn') !== null", { label: 'permission modal opens for reset' });
  await click('#perm-reset-btn');
  await waitFor("document.querySelector('.confirm-overlay') !== null", { label: 'reset confirmation opens' });
  await screenshot('25-reset-confirmation.png');
  await click('.confirm-overlay [data-confirm-ok]');
  await waitFor("document.querySelector('.credential-box') !== null && document.querySelector('#cred-username')", { timeout: 10000, label: 'reset credentials modal appears' });
  const tempPassword = await evalJS("document.querySelector('#cred-password').textContent");
  check(tempPassword && tempPassword !== createdPassword, 'reset generates a new temporary password');
  report.screenshots.push(await screenshot('26-password-reset-credentials.png'));
  await click('.modal-foot [data-close-modal]');
  await waitFor("document.querySelector('#modal-root .modal-card') === null", { label: 'reset credentials modal closes' });

  // ------------------------------------------------------------------ Admin mobile
  console.log('\n[9] Admin mobile layout');
  await setViewport(390, 844, true);
  await waitFor("!document.querySelector('#admin-users-panel').classList.contains('hidden') && document.querySelectorAll('.admin-user-card').length >= 2", { label: 'admin users visible on mobile' });
  await sleep(400);
  const adminMobileOverflow = await evalJS("({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth })");
  check(adminMobileOverflow.scrollWidth <= adminMobileOverflow.innerWidth + 1, 'admin users page has no horizontal overflow on mobile', adminMobileOverflow);
  report.screenshots.push(await screenshot('27-admin-users-mobile.png'));
  await screenshot('27b-admin-users-mobile-full.png', { fullPage: true });
  await click('#admin-tab-audit');
  await waitFor("!document.querySelector('#admin-audit-panel').classList.contains('hidden') && document.querySelectorAll('#audit-list .audit-item').length > 0", { timeout: 10000, label: 'admin audit visible on mobile' });
  await sleep(350);
  const auditMobileOverflow = await evalJS("({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth })");
  check(auditMobileOverflow.scrollWidth <= auditMobileOverflow.innerWidth + 1, 'admin audit page has no horizontal overflow on mobile', auditMobileOverflow);
  report.screenshots.push(await screenshot('28-admin-audit-mobile.png'));

  await setViewport(1440, 1000, false);
  await logoutUI();

  // ------------------------------------------------------------------ Permission effects in the user's UI
  console.log('\n[9b] Revoked permissions take effect in the user UI');
  await loginUI(username, password);
  const limitedUserState = await state();
  check(limitedUserState.user.permissions.upload_media === false && limitedUserState.user.permissions.download_files === false, 'user session reflects the admin permission change after re-login', limitedUserState.user.permissions);
  check((await evalJS("document.querySelectorAll('#items-container [data-action=\"download\"]').length")) === 0, 'download buttons are hidden when download permission is revoked');
  await click(`.item-card[data-id="${videoItem.id}"] [data-action="open"]`);
  await waitFor("document.querySelector('#modal-root .preview-stage video') !== null", { label: 'video preview opens for limited user' });
  check((await evalJS("document.querySelector('#modal-root .preview-info').textContent.includes('没有「下载原文件」权限')")) === true, 'preview explains that downloading is not permitted');
  check((await evalJS("document.querySelectorAll('#modal-root [data-preview-action=\"download\"]').length")) === 0, 'preview hides download action without permission');
  report.screenshots.push(await screenshot('29-permission-preview.png'));
  await pressKey('Escape');
  await waitFor("document.querySelector('#modal-root .modal-card') === null", { label: 'limited preview closes' });
  await click('#head-add');
  await waitFor("document.querySelector('#file-input') !== null", { label: 'add modal opens for limited user' });
  await setFileInputFiles('#file-input', [path.join(FIXTURES, '夜航.mp3')]);
  await waitFor("document.querySelectorAll('#queue-list .queue-item').length === 1", { label: 'mp3 queued for limited user' });
  check((await evalJS("document.querySelector('#queue-list').textContent.includes('没有「上传视频 / 音频」权限')")) === true, 'blocked audio upload explains the missing permission');
  check((await evalJS("document.querySelector('#add-file-submit').disabled")) === true, 'upload button is disabled for a blocked file');
  check((await evalJS("document.querySelector('#add-file-error').textContent.includes('暂时无法上传')")) === true, 'upload panel shows a clear blocked warning');
  report.screenshots.push(await screenshot('30-permission-upload-blocked.png'));
  await click('.queue-remove');
  await waitFor("document.querySelectorAll('#queue-list .queue-item').length === 0", { label: 'blocked file removed from queue' });
  await click('#add-cancel');
  await waitFor("document.querySelector('#modal-root .modal-card') === null", { label: 'add modal closes after blocked upload test' });
  await logoutUI();

  // ------------------------------------------------------------------ Mobile auth page
  console.log('\n[9c] Mobile auth page');
  await setViewport(390, 844, true);
  await waitFor("!document.querySelector('#auth-view').classList.contains('hidden')", { label: 'auth visible for mobile screenshot' });
  await sleep(400);
  const authMobile = await evalJS("({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth, artDisplay: getComputedStyle(document.querySelector('.auth-art')).display })");
  check(authMobile.scrollWidth <= authMobile.innerWidth + 1, 'mobile auth page has no horizontal overflow', authMobile);
  check(authMobile.artDisplay === 'none', 'desktop artwork is hidden on the mobile auth page');
  report.screenshots.push(await screenshot('31-auth-mobile.png'));
  await click('#tab-register');
  await sleep(250);
  report.screenshots.push(await screenshot('32-register-mobile.png'));
  await setViewport(1440, 1000, false);

  // ------------------------------------------------------------------ Error hygiene
  console.log('\n[10] Browser error hygiene');
  const expectedResponseNoise = failedResponses.filter((r) => r.url.endsWith('/api/session') && r.status === 401);
  const unexpectedResponses = failedResponses.filter((r) => !(r.url.endsWith('/api/session') && r.status === 401));
  check(unexpectedResponses.length === 0, 'no unexpected failed HTTP responses', unexpectedResponses);
  const expectedConsole = consoleErrors.filter((e) => /401 \(Unauthorized\)|status of 401/.test(e.text || '') && (e.url || '').includes('/api/session'));
  const unexpectedConsole = consoleErrors.filter((e) => !expectedConsole.includes(e));
  check(unexpectedConsole.length === 0, 'no unexpected console errors', unexpectedConsole);
  check(pageErrors.length === 0, 'no uncaught page exceptions', pageErrors);
  const realRequestFailures = requestFailures.filter((f) => !f.canceled && !/ERR_ABORTED/.test(f.errorText || ''));
  check(realRequestFailures.length === 0, 'no unexpected network request failures', realRequestFailures);

  report.expected = { session401Noise: expectedResponseNoise.length, expectedConsole: expectedConsole.length };
  fs.writeFileSync(path.join(ARTIFACTS, 'report.json'), JSON.stringify(report, null, 2));
  console.log(`\nAll ${checks.length} browser checks passed. Report: ${path.join(ARTIFACTS, 'report.json')}`);
  console.log(`Test account: ${username} (left in staging database only)`);
}

let exitCode = 0;
try {
  await main();
} catch (err) {
  exitCode = 1;
  console.error(`\nE2E FAILED: ${err.message}`);
  if (!err.isCheck && err.stack) console.error(err.stack);
  try {
    const got = await evalJS("({ url: location.href, title: document.title, authVisible: !!document.querySelector('#auth-view') && !document.querySelector('#auth-view').classList.contains('hidden'), appVisible: !!document.querySelector('#app-view') && !document.querySelector('#app-view').classList.contains('hidden'), modal: !!document.querySelector('#modal-root .modal-card'), bodyText: document.body.innerText.slice(0, 900) })");
    console.error('Page snapshot at failure:', JSON.stringify(got, null, 2));
    await screenshot('zz-failure.png');
  } catch (inner) {
    console.error('Could not capture failure snapshot:', inner.message);
  }
  fs.writeFileSync(path.join(ARTIFACTS, 'failure.json'), JSON.stringify({
    error: err.message, checks, consoleErrors, pageErrors, failedResponses, requestFailures,
  }, null, 2));
} finally {
  try { if (cdp && cdp.readyState === 1) await cdpSend('Browser.close'); } catch (err) { /* ignore */ }
  try { cdp?.close(); } catch (err) { /* ignore */ }
  await sleep(300);
  if (chrome?.pid) {
    try { execFileSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' }); } catch (err) { /* already closed */ }
  }
  try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch (err) { /* ignore */ }
  process.exit(exitCode);
}
