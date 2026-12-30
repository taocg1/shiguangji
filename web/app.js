/* 拾光集 — front-end application
   Vanilla JS, no build step. All user-provided strings are escaped before
   being inserted into HTML templates. */
(function () {
  'use strict';

  const VIDEO_EXTS = new Set(['mp4', 'm4v', 'webm', 'mov', 'ogv', 'mkv', 'avi', 'wmv', 'flv', 'mpg', 'mpeg', '3gp']);
  const AUDIO_EXTS = new Set(['mp3', 'wav', 'm4a', 'aac', 'ogg', 'oga', 'flac', 'opus', 'wma']);

  const KIND_LABEL = { file: '文件', video: '视频', audio: '音频', link: '链接' };
  const KIND_ICON = { file: 'file', video: 'video', audio: 'audio', link: 'link' };
  const KIND_META = {
    all: { eyebrow: 'MY LIBRARY', title: '我的资料库', sub: '把值得留下的内容，安放在这里。' },
    file: { eyebrow: 'MY FILES', title: '我的文件', sub: '文档、图片与其他资料，都收在这个分类里。' },
    video: { eyebrow: 'MY VIDEOS', title: '我的视频', sub: '想再看一遍的画面，随时打开。' },
    audio: { eyebrow: 'MY AUDIO', title: '我的音频', sub: '喜欢的音乐、录音和声音片段都留在这里。' },
    link: { eyebrow: 'MY LINKS', title: '我的链接', sub: '值得回看的网站与灵感，不再淹没在聊天记录里。' },
  };

  const FALLBACK_PERMISSIONS = [
    { key: 'upload_files', label: '上传文件', description: '上传文档、图片及其他普通文件' },
    { key: 'upload_media', label: '上传视频 / 音频', description: '上传视频和音频文件并在线播放' },
    { key: 'save_links', label: '保存网站链接', description: '收藏网页链接并添加备注' },
    { key: 'download_files', label: '下载原文件', description: '将已保存的文件下载到本地' },
    { key: 'delete_items', label: '删除个人收藏', description: '删除自己资料库中的条目' },
  ];
  const FALLBACK_ACTIONS = [
    { key: 'account.bootstrap_admin', label: '系统初始化' },
    { key: 'account.registered', label: '账号注册' },
    { key: 'account.created_by_admin', label: '管理员创建账号' },
    { key: 'account.role_changed', label: '角色变更' },
    { key: 'account.status_changed', label: '状态变更' },
    { key: 'account.permissions_changed', label: '权限变更' },
    { key: 'account.password_reset', label: '重置密码' },
    { key: 'account.password_changed', label: '修改密码' },
    { key: 'account.profile_updated', label: '资料更新' },
    { key: 'auth.login', label: '登录' },
    { key: 'auth.login_failed', label: '登录失败' },
  ];

  const state = {
    user: null,
    csrf: null,
    limits: { maxUploadMb: 2048, maxUploadBytes: 2 * 1024 * 1024 * 1024 },
    app: { name: '拾光集', version: '1.1.0', publicUrl: '' },
    features: { registration: true },
    items: [],
    stats: { all: 0, file: 0, video: 0, audio: 0, link: 0, storageBytes: 0 },
    filter: { kind: 'all', q: '', sort: 'newest' },
    view: 'grid',
    activeView: 'library',
    loading: false,
    itemsRequestSeq: 0,
    authMode: 'login',
    modal: null,
    uploading: false,
    add: { tab: 'file', queue: [], uploadSeq: 0 },
    admin: {
      tab: 'users',
      users: [],
      permissionDefs: FALLBACK_PERMISSIONS,
      actionDefs: FALLBACK_ACTIONS,
      audit: [],
      auditTotal: 0,
      auditSeq: 0,
      filters: { target: '', action: '' },
      loaded: false,
    },
  };

  let searchTimer = null;
  let popoverAnchor = null;

  // ---------------------------------------------------------------------------
  // Small utilities
  // ---------------------------------------------------------------------------

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[ch]));
  }

  function icon(name, cls = '') {
    return `<svg class="icon ${cls}" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
  }

  function pad2(n) { return String(n).padStart(2, '0'); }

  function parseDate(value) {
    if (!value) return null;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  function formatDateTime(value, withSeconds = false) {
    const d = parseDate(value);
    if (!d) return '—';
    const base = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    return withSeconds ? `${base}:${pad2(d.getSeconds())}` : base;
  }

  function formatDateShort(value) {
    const d = parseDate(value);
    if (!d) return '—';
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  function formatClock(value) {
    const d = parseDate(value);
    if (!d) return '—';
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  }

  function formatRelative(value) {
    const d = parseDate(value);
    if (!d) return '—';
    const diff = Date.now() - d.getTime();
    if (diff < 60 * 1000 && diff >= -60 * 1000) return '刚刚';
    if (diff >= 0 && diff < 60 * 60 * 1000) return `${Math.floor(diff / 60000)} 分钟前`;
    if (diff >= 0 && diff < 24 * 60 * 60 * 1000) return `${Math.floor(diff / 3600000)} 小时前`;
    if (diff >= 0 && diff < 7 * 24 * 60 * 60 * 1000) return `${Math.floor(diff / 86400000)} 天前`;
    return `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
  }

  function formatSize(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
    return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }

  function firstChar(user) {
    const name = String(user.displayName || user.username || '?').trim();
    return Array.from(name)[0] || '?';
  }

  function avatarHtml(user) {
    return `<span class="avatar" aria-hidden="true">${esc(firstChar(user).toUpperCase())}</span>`;
  }

  function fileExt(name) {
    const idx = String(name || '').lastIndexOf('.');
    return idx > -1 ? String(name).slice(idx + 1).toLowerCase() : '';
  }

  function baseTitleFromFile(name) {
    return String(name || '').replace(/\.[^.]+$/, '') || String(name || '未命名');
  }

  function kindFromFile(file) {
    const ext = fileExt(file.name);
    if (VIDEO_EXTS.has(ext)) return 'video';
    if (AUDIO_EXTS.has(ext)) return 'audio';
    return 'file';
  }

  function permissionForKind(kind) {
    return kind === 'video' || kind === 'audio' ? 'upload_media' : 'upload_files';
  }

  function permissionLabel(key) {
    const def = (state.admin.permissionDefs || FALLBACK_PERMISSIONS).find((p) => p.key === key);
    return def ? def.label : key;
  }

  function can(permission) {
    if (!state.user) return false;
    return state.user.role === 'admin' || Boolean(state.user.permissions && state.user.permissions[permission]);
  }

  function parseTagsInput(value) {
    const seen = new Set();
    const result = [];
    for (const raw of String(value || '').split(/[,，\n]/)) {
      const tag = raw.trim().replace(/^#+/, '').trim();
      if (!tag) continue;
      const key = tag.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(tag);
    }
    return result;
  }

  function generatePassword(length = 14) {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
    const values = new Uint32Array(length);
    if (window.crypto && window.crypto.getRandomValues) {
      window.crypto.getRandomValues(values);
    } else {
      for (let i = 0; i < length; i += 1) values[i] = Math.floor(Math.random() * 1e9);
    }
    let out = '';
    for (let i = 0; i < length; i += 1) out += alphabet[values[i] % alphabet.length];
    if (!/[A-Za-z]/.test(out) || !/\d/.test(out)) {
      return `Sg${out.slice(2)}7`;
    }
    return out;
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (err) { /* fall through to legacy method */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      ta.style.top = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (err) {
      return false;
    }
  }

  // ---------------------------------------------------------------------------
  // Toast + API
  // ---------------------------------------------------------------------------

  function showToast(message, type = 'success') {
    const root = $('#toast-root');
    if (!root) return;
    const icons = { success: 'check', error: 'alert', info: 'info' };
    const node = document.createElement('div');
    node.className = `toast ${type}`;
    node.setAttribute('role', type === 'error' ? 'alert' : 'status');
    node.innerHTML = `<span class="toast-icon">${icon(icons[type] || 'info')}</span><span class="toast-message">${esc(message)}</span><button type="button" class="toast-close" aria-label="关闭提示">${icon('close')}</button>`;
    root.appendChild(node);
    let removed = false;
    const remove = () => {
      if (removed) return;
      removed = true;
      node.classList.add('is-leaving');
      setTimeout(() => node.remove(), 220);
    };
    const timer = setTimeout(remove, type === 'error' ? 6000 : 3800);
    $('.toast-close', node).addEventListener('click', () => { clearTimeout(timer); remove(); });
    while (root.children.length > 4) root.firstElementChild.remove();
  }

  function notifyError(err, fallback = '操作失败，请稍后重试。') {
    if (err && err.handled) return;
    showToast((err && err.message) || fallback, 'error');
  }

  async function api(path, options = {}) {
    const method = options.method || 'GET';
    const headers = Object.assign({}, options.headers || {});
    const init = { method, headers, credentials: 'same-origin' };
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && state.csrf) {
      headers['X-CSRF-Token'] = state.csrf;
    }
    if (options.body !== undefined) {
      if (options.body instanceof Blob) {
        init.body = options.body;
        if (!headers['Content-Type']) headers['Content-Type'] = 'application/octet-stream';
      } else {
        headers['Content-Type'] = 'application/json';
        init.body = JSON.stringify(options.body);
      }
    }
    let response;
    try {
      response = await fetch(path, init);
    } catch (err) {
      const error = new Error('网络连接失败，请检查网络或确认服务正在运行。');
      error.status = 0;
      throw error;
    }
    const text = await response.text();
    let data = null;
    if (text) { try { data = JSON.parse(text); } catch (err) { data = null; } }
    if (!response.ok) {
      const error = new Error((data && data.error) || `请求失败（${response.status}）`);
      error.status = response.status;
      error.code = data && data.code;
      if (response.status === 401 && state.user && !options.skipAuth) {
        error.handled = true;
        handleSessionLost((data && data.error) || '登录已过期，请重新登录。');
      }
      throw error;
    }
    return data;
  }

  function handleSessionLost(message) {
    state.user = null;
    state.csrf = null;
    state.items = [];
    closePopover();
    closeModal(true);
    showAuth('login', message || '登录已过期，请重新登录。');
  }

  // ---------------------------------------------------------------------------
  // Splash / auth / view switching
  // ---------------------------------------------------------------------------

  function hideSplash() {
    const splash = $('#splash');
    if (!splash) return;
    splash.classList.add('is-leaving');
    setTimeout(() => splash.remove(), 420);
  }

  function applyAuthFeatures() {
    const authView = $('#auth-view');
    if (!authView) return;
    const allowed = state.features.registration !== false;
    authView.classList.toggle('no-registration', !allowed);
    if (!allowed && state.authMode === 'register') state.authMode = 'login';
  }

  function setAuthMode(mode, focus = false) {
    state.authMode = mode === 'register' && state.features.registration !== false ? 'register' : 'login';
    const isRegister = state.authMode === 'register';
    $('#login-form').classList.toggle('hidden', isRegister);
    $('#register-form').classList.toggle('hidden', !isRegister);
    $('#tab-login').classList.toggle('active', !isRegister);
    $('#tab-register').classList.toggle('active', isRegister);
    $('#tab-login').setAttribute('aria-selected', String(!isRegister));
    $('#tab-register').setAttribute('aria-selected', String(isRegister));
    $('#auth-eyebrow').textContent = isRegister ? 'JOIN SHIGUANG' : 'WELCOME BACK';
    $('#auth-title').textContent = isRegister ? '创建你的私人空间' : '欢迎回来';
    $('#auth-subtitle').textContent = isRegister
      ? '只需一个用户名和密码，就能开始收藏。'
      : '登录后，继续整理你的私人收藏。';
    hideFormError('login-error');
    hideFormError('register-error');
    if (focus) {
      const target = isRegister ? $('#register-username') : $('#login-username');
      if (target) target.focus({ preventScroll: true });
    }
  }

  function showFormError(id, message) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = message;
    el.classList.remove('hidden');
  }

  function hideFormError(id) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = '';
    el.classList.add('hidden');
  }

  function showAuth(mode = 'login', message = '') {
    state.user = null;
    state.csrf = null;
    state.items = [];
    state.activeView = 'auth';
    closePopover();
    closeModal(true);
    $('#app-view').classList.add('hidden');
    $('#auth-view').classList.remove('hidden');
    applyAuthFeatures();
    setAuthMode(mode);
    ['login-password', 'register-password', 'register-confirm'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.value = '';
    });
    if (message) showFormError(mode === 'register' ? 'register-error' : 'login-error', message);
    const first = mode === 'register' ? $('#register-username') : $('#login-username');
    if (first) setTimeout(() => { try { first.focus({ preventScroll: true }); } catch (err) {} }, 60);
    window.scrollTo(0, 0);
  }

  function setBusy(button, busy, text = '处理中…') {
    if (!button) return;
    if (busy) {
      if (!button.dataset.originalHtml) button.dataset.originalHtml = button.innerHTML;
      button.disabled = true;
      button.innerHTML = `<span class="spinner" aria-hidden="true"></span><span>${esc(text)}</span>`;
    } else {
      button.disabled = false;
      if (button.dataset.originalHtml) button.innerHTML = button.dataset.originalHtml;
    }
  }

  function applyAuthSession(data) {
    state.user = data.user;
    state.csrf = data.csrfToken;
    state.limits = data.limits || state.limits;
    state.app = data.app || state.app;
    state.features = data.features || state.features;
    applyAuthFeatures();
    state.items = [];
    state.stats = { all: 0, file: 0, video: 0, audio: 0, link: 0, storageBytes: 0 };
    state.filter = { kind: 'all', q: '', sort: 'newest' };
    state.activeView = 'library';
    state.itemsRequestSeq += 1;
    state.admin = Object.assign(state.admin, {
      tab: 'users', users: [], audit: [], auditTotal: 0, loaded: false,
      filters: { target: '', action: '' },
    });
    syncFilterControls();
    $('#auth-view').classList.add('hidden');
    $('#app-view').classList.remove('hidden');
    $('#login-form').reset();
    $('#register-form').reset();
    updateUserChrome();
    switchAdminTab('users', false);
    showLibraryView(false);
    loadItems();
    window.scrollTo(0, 0);
  }

  function updateUserChrome() {
    const user = state.user;
    if (!user) return;
    $$('[data-avatar]').forEach((el) => { el.textContent = firstChar(user).toUpperCase(); });
    $('#side-user-name').textContent = user.displayName || user.username;
    $('#side-user-role').textContent = user.role === 'admin' ? '管理员 · 全部权限' : `@${user.username}`;
    const adminSection = $('#side-admin-section');
    adminSection.classList.toggle('hidden', user.role !== 'admin');
    if (user.role !== 'admin') closePopover();
  }

  async function onAuthenticated(data, isNew = false) {
    applyAuthSession(data);
    showToast(isNew ? '账号已创建，欢迎加入拾光集' : `欢迎回来，${data.user.displayName || data.user.username}`);
  }

  async function handleLoginSubmit(event) {
    event.preventDefault();
    hideFormError('login-error');
    const username = $('#login-username').value.trim().toLowerCase();
    const password = $('#login-password').value;
    const remember = $('#login-remember').checked;
    if (!username || !password) {
      showFormError('login-error', '请输入用户名和密码。');
      return;
    }
    const btn = $('#login-submit');
    setBusy(btn, true, '正在登录…');
    try {
      const data = await api('/api/auth/login', { method: 'POST', body: { username, password, remember }, skipAuth: true });
      await onAuthenticated(data, false);
    } catch (err) {
      showFormError('login-error', err.message || '登录失败，请稍后重试。');
    } finally {
      setBusy(btn, false);
    }
  }

  async function handleRegisterSubmit(event) {
    event.preventDefault();
    hideFormError('register-error');
    const username = $('#register-username').value.trim().toLowerCase();
    const displayName = $('#register-display-name').value.trim();
    const password = $('#register-password').value;
    const confirm = $('#register-confirm').value;
    if (!/^[a-z0-9][a-z0-9_.-]{2,23}$/.test(username)) {
      showFormError('register-error', '用户名需为 3–24 位，只能包含字母、数字、下划线、点或连字符，并以字母或数字开头。');
      return;
    }
    if (password.length < 8) {
      showFormError('register-error', '密码至少需要 8 位。');
      return;
    }
    if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) {
      showFormError('register-error', '密码需同时包含字母和数字。');
      return;
    }
    if (password !== confirm) {
      showFormError('register-error', '两次输入的密码不一致，请重新确认。');
      return;
    }
    const btn = $('#register-submit');
    setBusy(btn, true, '正在创建账号…');
    try {
      const data = await api('/api/auth/register', {
        method: 'POST',
        body: { username, displayName, password },
        skipAuth: true,
      });
      await onAuthenticated(data, true);
    } catch (err) {
      showFormError('register-error', err.message || '创建账号失败，请稍后重试。');
    } finally {
      setBusy(btn, false);
    }
  }

  function togglePasswordVisibility(button) {
    const input = document.getElementById(button.dataset.togglePassword);
    if (!input) return;
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    button.setAttribute('aria-label', show ? '隐藏密码' : '显示密码');
    button.innerHTML = icon(show ? 'eye-off' : 'eye');
  }

  // ---------------------------------------------------------------------------
  // Popover
  // ---------------------------------------------------------------------------

  function closePopover() {
    const pop = $('#user-popover');
    if (!pop || pop.classList.contains('hidden')) return;
    pop.classList.add('hidden');
    pop.innerHTML = '';
    $('#side-user-btn').setAttribute('aria-expanded', 'false');
    $('#mobile-user-btn').setAttribute('aria-expanded', 'false');
    popoverAnchor = null;
  }

  function togglePopover(anchor) {
    const pop = $('#user-popover');
    if (!pop.classList.contains('hidden') && popoverAnchor === anchor) {
      closePopover();
      return;
    }
    if (!state.user) return;
    popoverAnchor = anchor;
    const user = state.user;
    pop.innerHTML = `
      <div class="popover-head">
        <strong>${esc(user.displayName || user.username)}</strong>
        <small>@${esc(user.username)} · ${user.role === 'admin' ? '管理员' : '普通成员'}</small>
      </div>
      <button type="button" class="popover-item" role="menuitem" data-popover="profile">${icon('settings')}<span>个人设置</span></button>
      ${user.role === 'admin' ? `<button type="button" class="popover-item" role="menuitem" data-popover="admin">${icon('shield')}<span>权限管理</span></button>` : ''}
      <div class="popover-divider"></div>
      <button type="button" class="popover-item danger" role="menuitem" data-popover="logout">${icon('logout')}<span>退出登录</span></button>
    `;
    pop.classList.remove('hidden');
    const rect = anchor.getBoundingClientRect();
    const popRect = pop.getBoundingClientRect();
    let top;
    let left;
    if (anchor.id === 'side-user-btn') {
      left = Math.max(10, Math.min(rect.left, window.innerWidth - popRect.width - 10));
      top = Math.max(10, rect.top - popRect.height - 8);
    } else {
      left = Math.max(10, Math.min(window.innerWidth - popRect.width - 12, rect.right - popRect.width));
      top = Math.min(window.innerHeight - popRect.height - 10, rect.bottom + 8);
    }
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
    anchor.setAttribute('aria-expanded', 'true');
  }

  async function logout() {
    closePopover();
    try {
      await api('/api/auth/logout', { method: 'POST' });
    } catch (err) {
      if (!err.handled) notifyError(err);
      return;
    }
    state.user = null;
    state.csrf = null;
    state.items = [];
    showAuth('login');
    showToast('已安全退出登录', 'info');
  }

  // ---------------------------------------------------------------------------
  // Modal machinery
  // ---------------------------------------------------------------------------

  function focusableIn(container) {
    return $$('a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])', container)
      .filter((el) => el.offsetParent !== null || el === document.activeElement);
  }

  function trapFocus(container, event) {
    if (event.key !== 'Tab') return;
    const items = focusableIn(container);
    if (!items.length) { event.preventDefault(); container.focus(); return; }
    const first = items[0];
    const last = items[items.length - 1];
    if (event.shiftKey && (document.activeElement === first || document.activeElement === container)) {
      event.preventDefault(); last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault(); first.focus();
    }
  }

  function openModal(html, options = {}) {
    const root = $('#modal-root');
    // Old status toasts must not sit on top of a freshly opened dialog.
    const toastRoot = $('#toast-root');
    if (toastRoot) toastRoot.replaceChildren();
    root.innerHTML = `<div class="modal-overlay" data-modal-overlay><div class="modal-card ${esc(options.className || '')}" role="dialog" aria-modal="true" tabindex="-1">${html}</div></div>`;
    const overlay = root.firstElementChild;
    const card = $('.modal-card', overlay);
    const modal = {
      overlay, card,
      closable: options.closable !== false,
      onClose: typeof options.onClose === 'function' ? options.onClose : null,
      previousFocus: document.activeElement && document.activeElement !== document.body ? document.activeElement : null,
    };
    state.modal = modal;
    document.body.classList.add('modal-open');
    overlay.addEventListener('mousedown', (event) => {
      if (event.target === overlay) requestCloseModal();
    });
    card.addEventListener('keydown', (event) => {
      const overlays = $$('.modal-overlay');
      if (overlays[overlays.length - 1] !== overlay) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        requestCloseModal();
        return;
      }
      trapFocus(card, event);
    });
    const closeBtn = $('[data-close-modal]', card);
    if (closeBtn) closeBtn.addEventListener('click', () => requestCloseModal());
    if (typeof options.onMount === 'function') options.onMount(card, overlay);
    setTimeout(() => {
      if (!state.modal || state.modal.card !== card) return;
      const autofocus = $('[autofocus]', card);
      const focusable = focusableIn(card);
      const target = autofocus || focusable[0] || card;
      try { target.focus({ preventScroll: true }); } catch (err) {}
    }, 30);
  }

  function closeModal(force = false) {
    const modal = state.modal;
    if (!modal) return;
    if (!force && !modal.closable) return;
    state.modal = null;
    $('#modal-root').innerHTML = '';
    syncModalBodyClass();
    if (typeof modal.onClose === 'function') {
      try { modal.onClose(); } catch (err) { console.error(err); }
    }
    if (modal.previousFocus && document.contains(modal.previousFocus)) {
      try { modal.previousFocus.focus({ preventScroll: true }); } catch (err) {}
    }
  }

  function requestCloseModal() {
    if (!state.modal || !state.modal.closable) return;
    closeModal(false);
  }

  function syncModalBodyClass() {
    const hasOverlay = Boolean($('#modal-root .modal-overlay'));
    document.body.classList.toggle('modal-open', hasOverlay);
  }

  function confirmDialog({ title = '确认操作', message = '', confirmText = '确认', cancelText = '取消', danger = true, iconName = 'alert' }) {
    return new Promise((resolve) => {
      const root = $('#modal-root');
      const overlay = document.createElement('div');
      overlay.className = 'modal-overlay confirm-overlay';
      overlay.style.zIndex = '180';
      overlay.innerHTML = `
        <div class="modal-card modal-sm" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title" tabindex="-1">
          <div class="modal-body" style="padding:24px 24px 18px">
            <div class="confirm-icon">${icon(iconName)}</div>
            <h2 id="confirm-title" style="margin:0 0 8px;font-family:var(--font-display);font-size:22px;line-height:1.35">${esc(title)}</h2>
            <p class="confirm-copy">${message}</p>
          </div>
          <div class="modal-foot">
            <button type="button" class="btn btn-ghost" data-confirm-cancel>${esc(cancelText)}</button>
            <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-confirm-ok>${esc(confirmText)}</button>
          </div>
        </div>`;
      root.appendChild(overlay);
      document.body.classList.add('modal-open');
      const card = $('.modal-card', overlay);
      const previous = document.activeElement;
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        overlay.remove();
        syncModalBodyClass();
        if (previous && document.contains(previous)) {
          try { previous.focus({ preventScroll: true }); } catch (err) {}
        }
        resolve(value);
      };
      overlay.addEventListener('mousedown', (event) => { if (event.target === overlay) finish(false); });
      overlay.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') { event.preventDefault(); finish(false); return; }
        trapFocus(card, event);
      });
      $('[data-confirm-cancel]', overlay).addEventListener('click', () => finish(false));
      $('[data-confirm-ok]', overlay).addEventListener('click', () => finish(true));
      setTimeout(() => { try { $('[data-confirm-ok]', overlay).focus({ preventScroll: true }); } catch (err) {} }, 20);
    });
  }

  // ---------------------------------------------------------------------------
  // Library state & rendering
  // ---------------------------------------------------------------------------

  function syncFilterControls() {
    const search = $('#search-input');
    if (search) search.value = state.filter.q;
    const clear = $('#search-clear');
    if (clear) clear.classList.toggle('hidden', !search || !search.value);
    const sort = $('#sort-select');
    if (sort) sort.value = state.filter.sort;
    $$('.side-link[data-kind], .bottom-link[data-kind]').forEach((btn) => {
      btn.classList.toggle('active', state.activeView === 'library' && btn.dataset.kind === state.filter.kind);
    });
  }

  function renderHeading() {
    const meta = KIND_META[state.filter.kind] || KIND_META.all;
    $('#library-eyebrow').textContent = meta.eyebrow;
    $('#library-title').textContent = meta.title;
    $('#library-sub').textContent = meta.sub;
    document.title = `${meta.title} · 拾光集`;
  }

  function renderStats() {
    const s = state.stats || {};
    const total = s.all || 0;
    const media = (s.video || 0) + (s.audio || 0);
    $('#stat-total').textContent = String(total);
    $('#stat-storage').textContent = formatSize(s.storageBytes || 0);
    $('#stat-media').textContent = String(media);
    $('#stat-links').textContent = String(s.link || 0);
    $('#stat-total-note').textContent = total ? '继续收集喜欢的内容' : '从第一件开始';
    $('#stat-media-note').textContent = media ? '记录声音与画面' : '随时播放';
    $$('[data-count]').forEach((el) => { el.textContent = String(s[el.dataset.count] || 0); });
  }

  function updateResultSummary() {
    const summary = $('#result-summary');
    const clearBtn = $('#clear-filter');
    if (!summary) return;
    const { q, kind, sort } = state.filter;
    const count = state.items.length;
    if (q) summary.textContent = `「${q}」 · 找到 ${count} 条相关收藏`;
    else if (kind !== 'all') summary.textContent = `${KIND_LABEL[kind]} · 共 ${count} 件`;
    else summary.textContent = `共 ${count} 件收藏 · 只有你能看见`;
    clearBtn.classList.toggle('hidden', !(q || kind !== 'all' || sort !== 'newest'));
  }

  function showSkeleton() {
    const container = $('#items-container');
    container.className = `items-grid${state.view === 'list' ? ' list-view' : ''}`;
    container.innerHTML = Array.from({ length: 8 }, () => `
      <div class="skeleton-card" aria-hidden="true">
        <div class="skeleton-cover"></div>
        <div class="skeleton-line w-60"></div>
        <div class="skeleton-line w-85"></div>
        <div class="skeleton-line w-60"></div>
      </div>`).join('');
    $('#result-summary').textContent = '正在整理你的收藏…';
    $('#clear-filter').classList.add('hidden');
  }

  function emptyStateHTML() {
    const kind = state.filter.kind;
    const q = state.filter.q;
    if (q) {
      return `
        <div class="empty-state">
          <div class="empty-art" aria-hidden="true">
            <span class="empty-sheet s1"></span><span class="empty-sheet s2"></span>
            <span class="empty-sheet s3">${icon('search')}</span>
            <span class="empty-spark e1"></span><span class="empty-spark e2"></span>
          </div>
          <h3>没有找到匹配的收藏</h3>
          <p>换一个关键词试试，或者清除筛选条件，看看全部内容。</p>
          <button type="button" class="btn btn-primary" data-empty-action="clear">${icon('refresh')}<span>清除筛选</span></button>
        </div>`;
    }
    if (kind !== 'all') {
      return `
        <div class="empty-state">
          <div class="empty-art" aria-hidden="true">
            <span class="empty-sheet s1"></span><span class="empty-sheet s2"></span>
            <span class="empty-sheet s3">${icon(KIND_ICON[kind])}</span>
            <span class="empty-spark e1"></span><span class="empty-spark e2"></span>
          </div>
          <h3>这个分类还空着</h3>
          <p>添加一件${KIND_LABEL[kind]}类的收藏，它会出现在这里，并且只有你自己能看到。</p>
          <button type="button" class="btn btn-primary" data-empty-action="add">${icon('plus')}<span>添加${KIND_LABEL[kind]}</span></button>
        </div>`;
    }
    return `
      <div class="empty-state">
        <div class="empty-art" aria-hidden="true">
          <span class="empty-sheet s1"></span><span class="empty-sheet s2"></span>
          <span class="empty-sheet s3">${icon('bookmark')}</span>
          <span class="empty-spark e1"></span><span class="empty-spark e2"></span>
        </div>
        <h3>这里还空着，等你放入第一件喜欢的东西</h3>
        <p>上传一个文件、一段视频或音乐，或者保存一条网页链接。你的收藏只对你自己可见。</p>
        <button type="button" class="btn btn-primary" data-empty-action="add">${icon('plus')}<span>添加第一条收藏</span></button>
      </div>`;
  }

  function paletteFor(item) {
    const seed = Number(item.id) || 0;
    return `palette-${seed % 5}`;
  }

  function coverHTML(item) {
    const id = Number(item.id);
    const titleAttr = esc(item.title);
    const palette = paletteFor(item);
    const ext = esc(item.extension || '');
    const openAttr = `data-open-id="${id}"`;
    if (item.kind === 'link') {
      const monogram = Array.from(String(item.domain || item.title || 'L').replace(/^www\./, ''))[0] || 'L';
      return `
        <div class="item-cover cover-link ${palette}" ${openAttr} role="button" tabindex="0" aria-label="查看链接：${titleAttr}">
          <span class="cover-badge">${icon('link')}链接</span>
          <div class="link-art">
            <div class="link-art-top"><i></i><i></i><i></i><span>${esc(item.domain || 'website')}</span></div>
            <div class="link-art-body">
              <span class="link-monogram">${esc(monogram.toUpperCase())}</span>
              <span class="link-art-copy"><strong>${titleAttr}</strong><small>${esc(item.url || '')}</small></span>
            </div>
          </div>
        </div>`;
    }
    if (item.kind === 'video') {
      return `
        <div class="item-cover cover-video ${palette}" ${openAttr} role="button" tabindex="0" aria-label="查看视频：${titleAttr}">
          <span class="cover-badge">${icon('video')}视频</span>
          ${ext ? `<span class="cover-ext">${ext}</span>` : ''}
          ${item.canInline
            ? `<span class="cover-play">${icon('play')}</span><span class="cover-title">${titleAttr}</span>`
            : `<span class="cover-note">${icon('download')} 此格式需下载后播放</span>`}
        </div>`;
    }
    if (item.kind === 'audio') {
      return `
        <div class="item-cover cover-audio ${palette}" ${openAttr}>
          <span class="cover-badge">${icon('audio')}音频</span>
          ${ext ? `<span class="cover-ext">${ext}</span>` : ''}
          <div class="audio-art"><span class="audio-meta">AUDIO · ${ext || 'AUDIO'}</span><span class="audio-disc"></span></div>
          ${item.canInline
            ? `<audio controls preload="metadata" src="/api/items/${id}/media" aria-label="播放：${titleAttr}"></audio>`
            : `<span class="audio-unsupported">此音频格式暂不支持在线播放，请下载后收听</span>`}
        </div>`;
    }
    if (item.isImage) {
      return `
        <div class="item-cover cover-image ${palette}" ${openAttr} role="button" tabindex="0" aria-label="查看图片：${titleAttr}">
          <span class="cover-badge">${icon('image')}图片</span>
          ${ext ? `<span class="cover-ext">${ext}</span>` : ''}
          <img src="/api/items/${id}/media" alt="${titleAttr}" loading="lazy" draggable="false">
          <span class="image-fallback">${icon('image')}</span>
        </div>`;
    }
    return `
      <div class="item-cover cover-file ${palette}" ${openAttr} role="button" tabindex="0" aria-label="查看文件：${titleAttr}">
        <span class="cover-badge">${icon('file')}文件</span>
        ${ext ? `<span class="cover-ext">${ext}</span>` : ''}
        <div class="file-art">
          <span class="file-sheet">${icon('file')}<span>${ext || 'FILE'}</span></span>
          <span class="file-art-copy"><strong>${ext ? `${ext} 文件` : '普通文件'}</strong><small>${esc(item.fileName || '点击查看详情')}</small></span>
        </div>
      </div>`;
  }

  function itemCardHTML(item) {
    const id = Number(item.id);
    const titleAttr = esc(item.title);
    const desc = item.description && item.description.trim()
      ? esc(item.description)
      : (item.kind === 'link'
        ? (item.domain ? `来自 ${esc(item.domain)} 的链接` : '网页链接')
        : '暂无备注');
    const placeholderClass = item.description && item.description.trim() ? '' : ' is-placeholder';
    const tags = Array.isArray(item.tags) && item.tags.length
      ? `<div class="tag-list">${item.tags.slice(0, 4).map((t) => `<span class="tag">#${esc(t)}</span>`).join('')}${item.tags.length > 4 ? `<span class="tag">+${item.tags.length - 4}</span>` : ''}</div>`
      : '';
    const meta = [
      `<span title="${esc(formatDateTime(item.createdAt, true))}">${esc(formatRelative(item.createdAt))}</span>`,
    ];
    if (item.sizeBytes > 0) meta.push(`<span class="dot"></span><span>${esc(formatSize(item.sizeBytes))}</span>`);
    const actionButtons = [];
    actionButtons.push(`<button type="button" class="card-open" data-action="open" aria-label="查看 ${titleAttr}">${icon('eye')}<span>查看</span></button>`);
    actionButtons.push(`<button type="button" class="icon-btn" data-action="edit" title="编辑信息" aria-label="编辑 ${titleAttr}">${icon('edit')}</button>`);
    if (item.kind === 'link') {
      actionButtons.push(`<a class="icon-btn" href="${esc(item.url || '#')}" target="_blank" rel="noopener noreferrer" title="打开原链接" aria-label="打开原链接">${icon('external')}</a>`);
    } else if (can('download_files')) {
      actionButtons.push(`<button type="button" class="icon-btn" data-action="download" title="下载原文件" aria-label="下载 ${titleAttr}">${icon('download')}</button>`);
    }
    if (can('delete_items')) {
      actionButtons.push(`<button type="button" class="icon-btn danger" data-action="delete" title="删除收藏" aria-label="删除 ${titleAttr}">${icon('trash')}</button>`);
    }
    return `
      <article class="item-card kind-${esc(item.kind)}" data-id="${id}">
        ${coverHTML(item)}
        <div class="item-body">
          <button type="button" class="item-title" data-action="open" title="查看详情">${titleAttr}</button>
          <p class="item-desc${placeholderClass}">${desc}</p>
          ${item.kind === 'link'
            ? `<div class="item-origin">${icon('globe')}<span>${esc(item.domain || '')}</span></div>`
            : (item.kind === 'file' && item.fileName ? `<div class="item-origin">${icon('file')}<span>${esc(item.fileName)}</span></div>` : '')}
          ${tags}
          <div class="item-meta">${meta.join('')}</div>
        </div>
        <div class="card-actions">${actionButtons.join('')}</div>
      </article>`;
  }

  function renderItems() {
    const container = $('#items-container');
    container.className = `items-grid${state.view === 'list' ? ' list-view' : ''}`;
    if (!state.items.length) {
      container.innerHTML = emptyStateHTML();
    } else {
      container.innerHTML = state.items.map(itemCardHTML).join('');
    }
    updateResultSummary();
  }

  function renderItemsError(message) {
    const container = $('#items-container');
    container.className = `items-grid${state.view === 'list' ? ' list-view' : ''}`;
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-art" aria-hidden="true">
          <span class="empty-sheet s1"></span><span class="empty-sheet s2"></span>
          <span class="empty-sheet s3">${icon('alert')}</span>
        </div>
        <h3>暂时没能读取收藏</h3>
        <p>${esc(message || '请稍后重试。')}</p>
        <button type="button" class="btn btn-primary" data-empty-action="retry">${icon('refresh')}<span>重新加载</span></button>
      </div>`;
    $('#result-summary').textContent = '加载失败';
    $('#clear-filter').classList.add('hidden');
  }

  async function loadItems() {
    if (!state.user) return;
    clearTimeout(searchTimer);
    const seq = ++state.itemsRequestSeq;
    state.loading = true;
    showSkeleton();
    const params = new URLSearchParams();
    params.set('kind', state.filter.kind);
    params.set('sort', state.filter.sort);
    if (state.filter.q) params.set('q', state.filter.q);
    try {
      const data = await api(`/api/items?${params.toString()}`);
      if (seq !== state.itemsRequestSeq || !state.user) return;
      state.items = Array.isArray(data.items) ? data.items : [];
      state.stats = Object.assign({ all: 0, file: 0, video: 0, audio: 0, link: 0, storageBytes: 0 }, data.stats || {});
      renderStats();
      renderItems();
    } catch (err) {
      if (seq !== state.itemsRequestSeq) return;
      if (!err.handled) {
        state.items = [];
        renderStats();
        renderItemsError(err.message);
      }
    } finally {
      if (seq === state.itemsRequestSeq) state.loading = false;
    }
  }

  function showLibraryView(shouldLoad = true) {
    state.activeView = 'library';
    $('#admin-view').classList.add('hidden');
    $('#library-view').classList.remove('hidden');
    $('#side-admin-link').classList.remove('active');
    const fab = $('#mobile-fab');
    if (fab) fab.classList.remove('hidden');
    syncFilterControls();
    renderHeading();
    if (shouldLoad) loadItems();
  }

  function navigateKind(kind) {
    if (!KIND_META[kind]) return;
    clearTimeout(searchTimer);
    const search = $('#search-input');
    state.filter.q = search ? search.value.trim() : state.filter.q;
    state.filter.kind = kind;
    closePopover();
    showLibraryView(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function resetFilters() {
    state.filter = { kind: 'all', q: '', sort: 'newest' };
    syncFilterControls();
    renderHeading();
    loadItems();
  }

  function findItem(id) {
    return state.items.find((item) => Number(item.id) === Number(id));
  }

  function downloadItem(item) {
    if (!item) return;
    if (!can('download_files')) {
      showToast('当前账号没有「下载原文件」权限，请联系管理员。', 'error');
      return;
    }
    const link = document.createElement('a');
    link.href = `/api/items/${Number(item.id)}/download`;
    link.download = item.fileName || item.title || 'download';
    link.rel = 'noopener';
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    setTimeout(() => link.remove(), 100);
  }

  async function deleteItem(item) {
    if (!item) return false;
    const ok = await confirmDialog({
      title: '删除这条收藏？',
      message: `将永久删除「<strong>${esc(item.title)}</strong>」${item.kind === 'link' ? '' : '及其保存的文件'}，删除后无法恢复。`,
      confirmText: '确认删除',
      danger: true,
      iconName: 'trash',
    });
    if (!ok) return false;
    try {
      await api(`/api/items/${Number(item.id)}`, { method: 'DELETE' });
      showToast('收藏已删除', 'info');
      return true;
    } catch (err) {
      notifyError(err, '删除失败，请稍后重试。');
      return false;
    }
  }

  // ---------------------------------------------------------------------------
  // Preview modal
  // ---------------------------------------------------------------------------

  function fileFallbackHTML(item, message) {
    return `
      <div class="preview-file-art">
        <span class="file-sheet">${icon('file')}<span>${esc(item.extension || 'FILE')}</span></span>
        <strong>${esc(item.fileName || item.title)}</strong>
        <small>${esc(message || '该文件暂不支持在线预览，请下载后查看。')}</small>
      </div>`;
  }

  function previewStageHTML(item) {
    const id = Number(item.id);
    if (item.kind === 'link') {
      const monogram = Array.from(String(item.domain || item.title || 'L').replace(/^www\./, ''))[0] || 'L';
      return `
        <div class="preview-stage is-link">
          <div class="preview-link-art">
            <span class="link-monogram">${esc(monogram.toUpperCase())}</span>
            <strong>${esc(item.title)}</strong>
            <small>${esc(item.domain || '')} · ${esc(item.url || '')}</small>
          </div>
        </div>`;
    }
    if (item.kind === 'video') {
      if (!item.canInline) return `<div class="preview-stage is-file" data-preview-stage>${fileFallbackHTML(item, '该视频格式无法在当前浏览器中直接播放，请下载后使用本地播放器打开。')}</div>`;
      return `<div class="preview-stage" data-preview-stage><video controls playsinline preload="metadata" src="/api/items/${id}/media" aria-label="${esc(item.title)}"></video></div>`;
    }
    if (item.kind === 'audio') {
      if (!item.canInline) return `<div class="preview-stage is-file" data-preview-stage>${fileFallbackHTML(item, '该音频格式无法在当前浏览器中直接播放，请下载后收听。')}</div>`;
      return `
        <div class="preview-stage is-audio" data-preview-stage>
          <div class="preview-audio-art">
            <span class="preview-audio-disc" aria-hidden="true"></span>
            <div class="preview-audio-copy">
              <span>AUDIO · ${esc(item.extension || 'AUDIO')}</span>
              <strong>${esc(item.title)}</strong>
              <audio controls preload="metadata" src="/api/items/${id}/media" aria-label="${esc(item.title)}"></audio>
            </div>
          </div>
        </div>`;
    }
    if (item.isImage) {
      return `<div class="preview-stage is-image" data-preview-stage><img src="/api/items/${id}/media" alt="${esc(item.title)}" data-preview-image></div>`;
    }
    return `<div class="preview-stage is-file" data-preview-stage>${fileFallbackHTML(item)}</div>`;
  }

  function previewDetailsHTML(item) {
    const id = Number(item.id);
    const tags = Array.isArray(item.tags) && item.tags.length
      ? `<div class="tag-list">${item.tags.map((t) => `<span class="tag">#${esc(t)}</span>`).join('')}</div>`
      : '';
    const desc = item.description && item.description.trim()
      ? `<p class="preview-desc">${esc(item.description)}</p>`
      : '<p class="preview-desc is-empty">还没有添加备注。</p>';
    const meta = [];
    if (item.kind === 'link') {
      meta.push(`<span>${icon('globe')}${esc(item.domain || '')}</span>`);
    } else {
      if (item.fileName) meta.push(`<span>${icon('file')}${esc(item.fileName)}</span>`);
      if (item.sizeBytes > 0) meta.push(`<span>${icon('cloud')}${esc(formatSize(item.sizeBytes))}</span>`);
    }
    meta.push(`<span>${icon('clock')}收藏于 ${esc(formatDateTime(item.createdAt, false))}</span>`);
    if (item.updatedAt && item.updatedAt !== item.createdAt) meta.push(`<span>${icon('edit')}更新于 ${esc(formatDateTime(item.updatedAt, false))}</span>`);

    const buttons = [];
    if (item.kind === 'link') {
      buttons.push(`<a class="btn btn-primary" href="${esc(item.url || '#')}" target="_blank" rel="noopener noreferrer" data-preview-action="external">${icon('external')}<span>访问网站</span></a>`);
      buttons.push(`<button type="button" class="btn btn-ghost" data-preview-action="copy-link">${icon('copy')}<span>复制链接</span></button>`);
    } else {
      if (can('download_files')) {
        buttons.push(`<button type="button" class="btn btn-primary" data-preview-action="download">${icon('download')}<span>下载原文件</span></button>`);
      }
      if (!item.canInline && item.kind === 'file') {
        buttons.push(`<span class="inline-hint" style="margin:0;align-self:center">${icon('info')} 此格式不支持直接预览</span>`);
      }
    }
    buttons.push('<span class="spacer"></span>');
    buttons.push(`<button type="button" class="btn btn-ghost" data-preview-action="edit">${icon('edit')}<span>编辑信息</span></button>`);
    if (can('delete_items')) buttons.push(`<button type="button" class="btn btn-ghost" data-preview-action="delete" style="color:var(--danger)">${icon('trash')}<span>删除</span></button>`);

    const notices = [];
    if (item.kind !== 'link' && !can('download_files')) {
      notices.push('当前账号没有「下载原文件」权限，仅可在线查看。');
    }
    if (item.kind === 'link') {
      notices.push('即将打开外部网站，请确认链接来源可信。');
    }
    const noticeHTML = notices.length
      ? `<div class="preview-unavailable">${icon('info')}<span>${notices.map(esc).join('<br>')}</span></div>`
      : '';

    return `
      <div class="preview-info">
        <div class="preview-badges">
          <span class="badge ${item.kind === 'link' ? 'badge-user' : 'badge-user'}">${icon(KIND_ICON[item.kind])}${esc(KIND_LABEL[item.kind])}${item.extension ? ` · ${esc(item.extension)}` : ''}</span>
        </div>
        <h2 class="preview-title">${esc(item.title)}</h2>
        ${desc}
        ${tags}
        <div class="detail-meta">${meta.join('')}</div>
        <div class="preview-actions">${buttons.join('')}</div>
        ${noticeHTML}
      </div>`;
  }

  function openPreview(itemId) {
    const item = findItem(itemId);
    if (!item) { showToast('该收藏已不存在，请刷新列表。', 'error'); return; }
    openModal(`
      <div class="modal-head">
        <div><h2>查看详情</h2><p>${item.kind === 'link' ? '网页链接' : item.kind === 'video' ? '视频' : item.kind === 'audio' ? '音频' : '文件'} · ${esc(formatDateTime(item.createdAt, false))}</p></div>
        <button type="button" class="modal-close" data-close-modal aria-label="关闭预览">${icon('close')}</button>
      </div>
      <div class="modal-body">
        <div id="preview-media-slot">${previewStageHTML(item)}</div>
        <div id="preview-info-slot">${previewDetailsHTML(item)}</div>
      </div>`, {
      className: 'modal-preview',
      onMount(card) {
        bindPreviewActions(card, item);
      },
    });
  }

  function bindPreviewActions(card, item) {
    const img = $('[data-preview-image]', card);
    if (img) {
      img.addEventListener('error', () => {
        if (!document.contains(img)) return;
        const slot = $('#preview-media-slot', card);
        if (slot) slot.innerHTML = `<div class="preview-stage is-file">${fileFallbackHTML(item, '图片加载失败，可能文件已被移除或格式不受支持。')}</div>`;
      });
    }
    card.addEventListener('click', async (event) => {
      const button = event.target.closest('[data-preview-action]');
      if (!button) return;
      const action = button.dataset.previewAction;
      if (action === 'download') {
        downloadItem(item);
      } else if (action === 'copy-link') {
        const ok = await copyText(item.url || '');
        showToast(ok ? '链接已复制到剪贴板' : '复制失败，请手动复制链接', ok ? 'success' : 'error');
      } else if (action === 'edit') {
        openEditModal(item, true);
      } else if (action === 'delete') {
        const deleted = await deleteItem(item);
        if (deleted) {
          closeModal(true);
          state.items = state.items.filter((it) => Number(it.id) !== Number(item.id));
          loadItems();
        }
      }
    });
  }

  // ---------------------------------------------------------------------------
  // Add modal (upload + link)
  // ---------------------------------------------------------------------------

  function openAddModal(initialTab = 'file') {
    closePopover();
    if (!state.user) return;
    state.add = { tab: initialTab === 'link' ? 'link' : 'file', queue: [], uploadSeq: 0 };
    const maxMb = state.limits.maxUploadMb || 2048;
    openModal(`
      <div class="modal-head">
        <div><h2>添加收藏</h2><p>把文件、视频、音乐或网页链接，收进你的私人空间。</p></div>
        <button type="button" class="modal-close" data-close-modal aria-label="关闭添加窗口">${icon('close')}</button>
      </div>
      <div class="modal-body">
        <div class="add-tabs" role="tablist" aria-label="收藏类型">
          <button type="button" class="add-tab ${initialTab === 'link' ? '' : 'active'}" role="tab" aria-selected="${initialTab === 'link' ? 'false' : 'true'}" data-add-tab="file">${icon('upload')}<span>上传文件</span></button>
          <button type="button" class="add-tab ${initialTab === 'link' ? 'active' : ''}" role="tab" aria-selected="${initialTab === 'link' ? 'true' : 'false'}" data-add-tab="link">${icon('link')}<span>保存链接</span></button>
        </div>

        <div id="add-file-panel" class="${initialTab === 'link' ? 'hidden' : ''}">
          <label class="dropzone" id="dropzone" for="file-input">
            <span class="dropzone-icon">${icon('cloud')}</span>
            <h3>拖拽文件到这里，或点击选择</h3>
            <p>支持文档、图片、视频、音频等任意文件，可一次选择多个<br>单个文件最大 ${esc(maxMb)} MB · 视频与音频会自动识别</p>
            <input type="file" id="file-input" multiple aria-label="选择要上传的文件">
          </label>
          <div class="queue-section hidden" id="queue-section">
            <div class="queue-head"><strong>待上传文件</strong><span id="queue-summary"></span></div>
            <div class="queue-list" id="queue-list"></div>
            <div class="upload-progress-line hidden" id="upload-progress-line"><span class="spinner"></span><span id="upload-progress-text"></span></div>
          </div>
          <div class="form-divider">为这批文件补充信息（选填）</div>
          <div class="field">
            <label for="add-file-tags">标签</label>
            <div class="input-shell"><input id="add-file-tags" type="text" placeholder="用逗号分隔，例如：旅行，灵感，2026" maxlength="200" autocomplete="off"></div>
          </div>
          <div class="field">
            <label for="add-file-desc">备注</label>
            <textarea id="add-file-desc" class="textarea" maxlength="800" placeholder="给这批文件写一点说明，之后更容易想起来…"></textarea>
          </div>
          <div class="form-error hidden" id="add-file-error" role="alert"></div>
        </div>

        <div id="add-link-panel" class="${initialTab === 'link' ? '' : 'hidden'}">
          <form id="link-form" novalidate>
            <div class="field">
              <label for="add-link-url">网站链接</label>
              <div class="input-shell"><span class="input-icon">${icon('globe')}</span><input id="add-link-url" type="url" inputmode="url" autocomplete="url" placeholder="https://example.com/article" maxlength="2048" required></div>
              <p class="field-hint">支持以 http:// 或 https:// 开头的网址</p>
            </div>
            <div class="field">
              <label for="add-link-title">标题 <span class="optional">选填</span></label>
              <div class="input-shell"><input id="add-link-title" type="text" placeholder="不填则使用网站域名" maxlength="120" autocomplete="off"></div>
            </div>
            <div class="field">
              <label for="add-link-desc">备注</label>
              <textarea id="add-link-desc" class="textarea" maxlength="800" placeholder="这条链接为什么值得收藏？"></textarea>
            </div>
            <div class="field">
              <label for="add-link-tags">标签</label>
              <div class="input-shell"><input id="add-link-tags" type="text" placeholder="用逗号分隔，例如：阅读，设计" maxlength="200" autocomplete="off"></div>
            </div>
            <div class="form-error hidden" id="add-link-error" role="alert"></div>
          </form>
        </div>
      </div>
      <div class="modal-foot">
        <button type="button" class="btn btn-ghost" id="add-cancel">取消</button>
        <button type="button" class="btn btn-primary" id="add-file-submit" disabled>${icon('upload')}<span>开始上传</span></button>
        <button type="submit" form="link-form" class="btn btn-primary ${initialTab === 'link' ? '' : 'hidden'}" id="add-link-submit">${icon('bookmark')}<span>保存链接</span></button>
      </div>`, {
      className: 'modal-lg',
      onMount(card) { bindAddModal(card); },
    });
  }

  function bindAddModal(card) {
    const dropzone = $('#dropzone', card);
    const fileInput = $('#file-input', card);
    const addCancel = $('#add-cancel', card);
    const addFileSubmit = $('#add-file-submit', card);
    const addLinkSubmit = $('#add-link-submit', card);

    const switchTab = (tab) => {
      if (state.add.uploading) return;
      state.add.tab = tab;
      $$('.add-tab', card).forEach((btn) => {
        const active = btn.dataset.addTab === tab;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-selected', String(active));
      });
      $('#add-file-panel', card).classList.toggle('hidden', tab !== 'file');
      $('#add-link-panel', card).classList.toggle('hidden', tab !== 'link');
      addFileSubmit.classList.toggle('hidden', tab !== 'file');
      addLinkSubmit.classList.toggle('hidden', tab !== 'link');
      setTimeout(() => {
        const target = tab === 'link' ? $('#add-link-url', card) : fileInput;
        if (target) { try { target.focus({ preventScroll: true }); } catch (err) {} }
      }, 20);
    };
    $$('.add-tab', card).forEach((btn) => btn.addEventListener('click', () => switchTab(btn.dataset.addTab)));

    const addError = (message) => {
      const el = $('#add-file-error', card);
      el.textContent = message;
      el.classList.remove('hidden');
    };
    const clearAddError = () => { $('#add-file-error', card).classList.add('hidden'); };

    const refreshSubmitState = () => {
      const queue = state.add.queue;
      const uploading = state.add.uploading;
      const blocked = queue.some((q) => q.blocked);
      const pending = queue.some((q) => !q.blocked && q.status !== 'done');
      addFileSubmit.disabled = uploading || blocked || !pending;
      addFileSubmit.classList.toggle('hidden', state.add.tab !== 'file');
      const label = addFileSubmit.querySelector('span:last-child');
      if (uploading) { addFileSubmit.innerHTML = `<span class="spinner" aria-hidden="true"></span><span>正在上传…</span>`; }
      else if (queue.some((q) => q.status === 'error' && !q.blocked)) { addFileSubmit.innerHTML = `${icon('refresh')}<span>重试上传</span>`; }
      else { addFileSubmit.innerHTML = `${icon('upload')}<span>开始上传</span>`; }
      if (label) { /* label reference is only relevant before re-render */ }
    };

    const updateQueueDom = () => {
      const queue = state.add.queue;
      const section = $('#queue-section', card);
      section.classList.toggle('hidden', queue.length === 0);
      if (!queue.length) {
        $('#queue-list', card).innerHTML = '';
        refreshSubmitState();
        return;
      }
      const totalSize = queue.reduce((sum, q) => sum + q.file.size, 0);
      $('#queue-summary', card).textContent = `${queue.length} 个文件 · ${formatSize(totalSize)}`;
      const uploading = state.add.uploading;
      $('#queue-list', card).innerHTML = queue.map((q) => {
        const status = q.status === 'uploading' ? `上传中 ${q.progress}%`
          : q.status === 'done' ? '<span class="queue-success-text">已保存</span>'
          : q.status === 'error' ? `<span class="queue-error-text">${esc(q.error || '上传失败')}</span>`
          : q.blocked ? `<span class="queue-error-text">${esc(q.error || '无法上传')}</span>`
          : '等待上传';
        const showProgress = q.status === 'uploading';
        return `
          <div class="queue-item ${q.status === 'error' ? 'is-error' : ''} ${q.status === 'done' ? 'is-done' : ''}" data-queue-key="${q.key}">
            <span class="queue-icon kind-${esc(q.kind)}">${icon(KIND_ICON[q.kind] || 'file')}</span>
            <div class="queue-info">
              <div class="queue-name" title="${esc(q.name)}">${esc(q.name)}</div>
              <div class="queue-sub"><span>${esc(formatSize(q.file.size))}</span><span>·</span><span>${esc(KIND_LABEL[q.kind] || '文件')}</span><span>·</span><span data-queue-status>${status}</span></div>
              ${showProgress ? `<div class="queue-progress"><i style="width:${q.progress}%"></i></div>` : ''}
            </div>
            <button type="button" class="queue-remove" data-queue-remove="${q.key}" aria-label="移除 ${esc(q.name)}" ${uploading || q.status === 'done' ? 'disabled' : ''}>${icon('close')}</button>
          </div>`;
      }).join('');
      refreshSubmitState();
    };

    const blockReasonFor = (file) => {
      const kind = kindFromFile(file);
      if (file.size === 0) return { kind, blocked: true, error: '空文件无法上传' };
      if (file.size > state.limits.maxUploadBytes) return { kind, blocked: true, error: `超过 ${state.limits.maxUploadMb} MB 限制` };
      if (!can(permissionForKind(kind))) {
        const need = permissionForKind(kind) === 'upload_media' ? '上传视频 / 音频' : '上传文件';
        return { kind, blocked: true, error: `当前账号没有「${need}」权限` };
      }
      return { kind, blocked: false, error: '' };
    };

    const addFiles = (fileList) => {
      if (state.add.uploading) return;
      clearAddError();
      const files = Array.from(fileList || []);
      if (!files.length) return;
      if (state.add.queue.length + files.length > 60) {
        addError('一次最多添加 60 个文件，请分批次上传。');
        return;
      }
      for (const file of files) {
        const info = blockReasonFor(file);
        state.add.queue.push({
          key: ++state.add.uploadSeq,
          file, name: file.name || '未命名文件', kind: info.kind,
          status: info.blocked ? 'error' : 'waiting', blocked: info.blocked,
          progress: 0, error: info.error, retryable: !info.blocked,
        });
      }
      updateQueueDom();
      if (files.some((f) => blockReasonFor(f).blocked)) {
        const blockedCount = state.add.queue.filter((q) => q.blocked).length;
        addError(`有 ${blockedCount} 个文件暂时无法上传，请查看列表中的原因并移除后再试。`);
      }
      const q = $('#queue-list', card);
      if (q) q.scrollTop = q.scrollHeight;
    };

    fileInput.addEventListener('change', () => {
      addFiles(fileInput.files);
      fileInput.value = '';
    });
    dropzone.addEventListener('dragover', (event) => {
      if (state.add.uploading) return;
      event.preventDefault();
      dropzone.classList.add('is-dragover');
    });
    dropzone.addEventListener('dragleave', (event) => {
      if (event.target === dropzone) dropzone.classList.remove('is-dragover');
    });
    dropzone.addEventListener('drop', (event) => {
      event.preventDefault();
      dropzone.classList.remove('is-dragover');
      if (state.add.uploading) return;
      if (event.dataTransfer && event.dataTransfer.files) addFiles(event.dataTransfer.files);
    });
    $('#queue-list', card).addEventListener('click', (event) => {
      const btn = event.target.closest('[data-queue-remove]');
      if (!btn || btn.disabled || state.add.uploading) return;
      const key = Number(btn.dataset.queueRemove);
      state.add.queue = state.add.queue.filter((q) => q.key !== key);
      clearAddError();
      updateQueueDom();
    });

    const uploadSingle = (q, tagsText, descText) => new Promise((resolve, reject) => {
      const params = new URLSearchParams();
      params.set('filename', q.name);
      params.set('title', baseTitleFromFile(q.name).slice(0, 120));
      if (tagsText) params.set('tags', tagsText);
      if (descText) params.set('description', descText);
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `/api/items/upload?${params.toString()}`);
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.setRequestHeader('X-CSRF-Token', state.csrf || '');
      xhr.upload.onprogress = (event) => {
        if (!event.lengthComputable) return;
        q.progress = Math.max(0, Math.min(99, Math.round((event.loaded / event.total) * 100)));
        const row = card.querySelector(`[data-queue-key="${q.key}"]`);
        if (row) {
          const bar = row.querySelector('.queue-progress > i');
          if (bar) bar.style.width = `${q.progress}%`;
          const status = row.querySelector('[data-queue-status]');
          if (status) status.textContent = `上传中 ${q.progress}%`;
        }
      };
      xhr.onload = () => {
        let data = null;
        try { data = JSON.parse(xhr.responseText); } catch (err) { data = null; }
        if (xhr.status >= 200 && xhr.status < 300) {
          q.progress = 100;
          resolve(data);
        } else {
          const err = new Error((data && data.error) || `上传失败（${xhr.status}）`);
          err.status = xhr.status;
          if (xhr.status === 401) handleSessionLost((data && data.error) || '登录已过期，请重新登录。');
          reject(err);
        }
      };
      xhr.onerror = () => reject(new Error('网络连接中断，请检查网络后重试'));
      xhr.onabort = () => reject(new Error('上传已取消'));
      xhr.send(q.file);
    });

    const startUpload = async () => {
      if (state.add.uploading) return;
      clearAddError();
      const queue = state.add.queue;
      if (!queue.length) { addError('请先选择至少一个文件。'); return; }
      if (queue.some((q) => q.blocked)) { addError('请先移除列表中无法上传的文件。'); return; }
      const targets = queue.filter((q) => q.status !== 'done');
      if (!targets.length) return;
      const tagsText = $('#add-file-tags', card).value.trim();
      const descText = $('#add-file-desc', card).value.trim();
      if (parseTagsInput(tagsText).length > 8) { addError('最多添加 8 个标签，请精简后再试。'); return; }
      state.add.uploading = true;
      state.uploading = true;
      if (state.modal) state.modal.closable = false;
      const closeBtn = card.querySelector('[data-close-modal]');
      if (closeBtn) closeBtn.disabled = true;
      addCancel.disabled = true;
      $$('.add-tab', card).forEach((btn) => { btn.disabled = true; });
      const progressLine = $('#upload-progress-line', card);
      progressLine.classList.remove('hidden');
      for (const q of targets) { q.status = 'waiting'; q.error = ''; q.progress = 0; }
      updateQueueDom();
      let doneCount = 0;
      let failCount = 0;
      for (let i = 0; i < targets.length; i += 1) {
        const q = targets[i];
        if (state.add.queue.indexOf(q) === -1 || q.blocked) continue;
        q.status = 'uploading';
        q.progress = 0;
        $('#upload-progress-text', card).textContent = `正在上传 ${i + 1} / ${targets.length}：${q.name}`;
        updateQueueDom();
        try {
          await uploadSingle(q, tagsText, descText);
          q.status = 'done';
          doneCount += 1;
        } catch (err) {
          q.status = 'error';
          q.error = err.message || '上传失败';
          if (err.status === 403) {
            q.blocked = true;
            q.retryable = false;
          }
          failCount += 1;
          if (err.status === 401) break;
        }
        updateQueueDom();
      }
      state.add.uploading = false;
      state.uploading = false;
      progressLine.classList.add('hidden');
      addCancel.disabled = false;
      $$('.add-tab', card).forEach((btn) => { btn.disabled = false; });
      if (state.modal && state.modal.card === card) {
        state.modal.closable = true;
        if (closeBtn) closeBtn.disabled = false;
      }
      updateQueueDom();
      if (failCount === 0) {
        closeModal(true);
        loadItems();
        showToast(doneCount > 1 ? `已保存 ${doneCount} 个文件` : '文件已保存到你的资料库');
      } else if (doneCount > 0) {
        loadItems();
        addError(`已保存 ${doneCount} 个文件，另有 ${failCount} 个失败。请查看原因，修正后可以重试。`);
      } else {
        addError(`有 ${failCount} 个文件上传失败，请查看列表中的原因后重试。`);
      }
    };

    addFileSubmit.addEventListener('click', startUpload);
    addCancel.addEventListener('click', () => requestCloseModal());
    updateQueueDom();

    // Link form
    const linkForm = $('#link-form', card);
    const linkUrl = $('#add-link-url', card);
    const linkTitle = $('#add-link-title', card);
    let linkSubmitting = false;
    linkUrl.addEventListener('blur', () => {
      if (linkTitle.value.trim() || !linkUrl.value.trim()) return;
      try {
        const u = new URL(linkUrl.value.trim());
        if (u.protocol === 'http:' || u.protocol === 'https:') {
          linkTitle.value = u.hostname.replace(/^www\./, '');
        }
      } catch (err) { /* ignore invalid URL until submit */ }
    });
    linkForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (linkSubmitting) return;
      hideFormError('add-link-error');
      const urlValue = linkUrl.value.trim();
      const titleValue = linkTitle.value.trim();
      const descValue = $('#add-link-desc', card).value.trim();
      const tagsValue = $('#add-link-tags', card).value.trim();
      let parsed;
      try { parsed = new URL(urlValue); } catch (err) { parsed = null; }
      if (!parsed || !['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname) {
        showFormError('add-link-error', '请输入以 http:// 或 https:// 开头的有效网址。');
        linkUrl.focus();
        return;
      }
      if (parseTagsInput(tagsValue).length > 8) {
        showFormError('add-link-error', '最多添加 8 个标签，请精简后再试。');
        return;
      }
      linkSubmitting = true;
      if (state.modal) state.modal.closable = false;
      setBusy(addLinkSubmit, true, '正在保存…');
      try {
        await api('/api/items/link', {
          method: 'POST',
          body: { url: urlValue, title: titleValue, description: descValue, tags: tagsValue },
        });
        linkSubmitting = false;
        closeModal(true);
        showToast('链接已收藏到你的资料库');
        loadItems();
      } catch (err) {
        linkSubmitting = false;
        if (state.modal) state.modal.closable = true;
        setBusy(addLinkSubmit, false);
        if (!err.handled) showFormError('add-link-error', err.message || '保存失败，请稍后重试。');
      }
    });
  }

  // ---------------------------------------------------------------------------
  // Edit modal
  // ---------------------------------------------------------------------------

  function openEditModal(item, fromPreview = false) {
    if (!item) return;
    const isLink = item.kind === 'link';
    openModal(`
      <div class="modal-head">
        <div><h2>编辑信息</h2><p>修改标题、备注或标签，让这条收藏更容易被找到。</p></div>
        <button type="button" class="modal-close" data-close-modal aria-label="关闭编辑窗口">${icon('close')}</button>
      </div>
      <div class="modal-body">
        <form id="edit-form" novalidate>
          <div class="field">
            <label for="edit-title">标题</label>
            <div class="input-shell"><input id="edit-title" type="text" maxlength="120" value="${esc(item.title)}" required></div>
          </div>
          ${isLink ? `
          <div class="field">
            <label for="edit-url">网站链接</label>
            <div class="input-shell"><span class="input-icon">${icon('globe')}</span><input id="edit-url" type="url" maxlength="2048" value="${esc(item.url || '')}" required></div>
          </div>` : ''}
          <div class="field">
            <label for="edit-desc">备注</label>
            <textarea id="edit-desc" class="textarea" maxlength="800" placeholder="写一点备注…">${esc(item.description || '')}</textarea>
          </div>
          <div class="field">
            <label for="edit-tags">标签</label>
            <div class="input-shell"><input id="edit-tags" type="text" maxlength="200" value="${esc((item.tags || []).join('，'))}" placeholder="用逗号分隔，最多 8 个"></div>
          </div>
          <div class="form-error hidden" id="edit-error" role="alert"></div>
        </form>
      </div>
      <div class="modal-foot">
        <button type="button" class="btn btn-ghost" data-close-modal>取消</button>
        <button type="submit" form="edit-form" class="btn btn-primary" id="edit-submit">${icon('check')}<span>保存修改</span></button>
      </div>`, {
      className: 'modal-md',
      onMount(card) {
        card.querySelectorAll('[data-close-modal]').forEach((btn) => btn.addEventListener('click', () => requestCloseModal()));
        const form = $('#edit-form', card);
        const submit = $('#edit-submit', card);
        form.addEventListener('submit', async (event) => {
          event.preventDefault();
          hideFormError('edit-error');
          const title = $('#edit-title', card).value.trim();
          const description = $('#edit-desc', card).value.trim();
          const tagText = $('#edit-tags', card).value.trim();
          const url = isLink ? $('#edit-url', card).value.trim() : undefined;
          if (!title) { showFormError('edit-error', '请填写标题。'); $('#edit-title', card).focus(); return; }
          if (parseTagsInput(tagText).length > 8) { showFormError('edit-error', '最多添加 8 个标签，请精简后再试。'); return; }
          const payload = { title, description, tags: parseTagsInput(tagText) };
          if (isLink) {
            try {
              const parsed = new URL(url);
              if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname) throw new Error('bad');
            } catch (err) {
              showFormError('edit-error', '请输入以 http:// 或以 https:// 开头的有效网址。');
              $('#edit-url', card).focus();
              return;
            }
            payload.url = url;
          }
          setBusy(submit, true, '正在保存…');
          try {
            await api(`/api/items/${Number(item.id)}`, { method: 'PATCH', body: payload });
            closeModal(true);
            showToast('修改已保存');
            loadItems();
          } catch (err) {
            setBusy(submit, false);
            if (!err.handled) {
              const msg = err.code === 'NO_CHANGES' ? '内容没有变化，无需保存。' : (err.message || '保存失败，请稍后重试。');
              showFormError('edit-error', msg);
            }
          }
        });
      },
    });
  }

  // ---------------------------------------------------------------------------
  // Profile modal
  // ---------------------------------------------------------------------------

  function openProfileModal() {
    if (!state.user) return;
    closePopover();
    openModal(`
      <div class="modal-head">
        <div><h2>个人设置</h2><p>更新显示名称，或修改你的登录密码。</p></div>
        <button type="button" class="modal-close" data-close-modal aria-label="关闭个人设置">${icon('close')}</button>
      </div>
      <div class="modal-body">
        <form id="profile-form" novalidate>
          <div class="field">
            <label for="profile-display-name">显示名称</label>
            <div class="input-shell"><span class="input-icon">${icon('users')}</span><input id="profile-display-name" type="text" maxlength="40" value="${esc(state.user.displayName || '')}" placeholder="你的显示名称"></div>
            <p class="field-hint">用户名 @${esc(state.user.username)} 用于登录，不可修改。</p>
          </div>
          <div class="form-divider">修改密码（不修改请留空）</div>
          <div class="field">
            <label for="profile-current-password">当前密码</label>
            <div class="input-shell"><span class="input-icon">${icon('lock')}</span><input id="profile-current-password" type="password" autocomplete="current-password" maxlength="128" placeholder="输入当前密码"></div>
          </div>
          <div class="field">
            <label for="profile-new-password">新密码</label>
            <div class="input-shell"><span class="input-icon">${icon('key')}</span><input id="profile-new-password" type="password" autocomplete="new-password" maxlength="128" placeholder="至少 8 位，包含字母和数字"></div>
          </div>
          <div class="field">
            <label for="profile-confirm-password">确认新密码</label>
            <div class="input-shell"><span class="input-icon">${icon('lock')}</span><input id="profile-confirm-password" type="password" autocomplete="new-password" maxlength="128" placeholder="再输入一次新密码"></div>
          </div>
          <p class="inline-hint">${icon('info')}<span>修改密码后，其他设备上的登录会话会自动退出，当前设备保持登录。</span></p>
          <div class="form-error hidden" id="profile-error" role="alert"></div>
        </form>
      </div>
      <div class="modal-foot">
        <button type="button" class="btn btn-ghost" data-close-modal>取消</button>
        <button type="submit" form="profile-form" class="btn btn-primary" id="profile-submit">${icon('check')}<span>保存设置</span></button>
      </div>`, {
      className: 'modal-md',
      onMount(card) {
        card.querySelectorAll('[data-close-modal]').forEach((btn) => btn.addEventListener('click', () => requestCloseModal()));
        const form = $('#profile-form', card);
        const submit = $('#profile-submit', card);
        form.addEventListener('submit', async (event) => {
          event.preventDefault();
          hideFormError('profile-error');
          const displayName = $('#profile-display-name', card).value.trim();
          const current = $('#profile-current-password', card).value;
          const next = $('#profile-new-password', card).value;
          const confirm = $('#profile-confirm-password', card).value;
          if (!displayName) { showFormError('profile-error', '显示名称不能为空。'); return; }
          const payload = {};
          if (displayName !== (state.user.displayName || '')) payload.displayName = displayName;
          const wantsPassword = Boolean(current || next || confirm);
          if (wantsPassword) {
            if (!current) { showFormError('profile-error', '请输入当前密码。'); return; }
            if (next.length < 8) { showFormError('profile-error', '新密码至少需要 8 位。'); return; }
            if (!/[A-Za-z]/.test(next) || !/\d/.test(next)) { showFormError('profile-error', '新密码需同时包含字母和数字。'); return; }
            if (next !== confirm) { showFormError('profile-error', '两次输入的新密码不一致。'); return; }
            payload.currentPassword = current;
            payload.newPassword = next;
          }
          if (!Object.keys(payload).length) { showFormError('profile-error', '没有做任何修改。'); return; }
          setBusy(submit, true, '正在保存…');
          try {
            const data = await api('/api/me', { method: 'PATCH', body: payload });
            state.user = data.user;
            updateUserChrome();
            closeModal(true);
            showToast(data.passwordChanged ? '设置已保存，登录密码已更新' : '显示名称已更新');
          } catch (err) {
            setBusy(submit, false);
            if (!err.handled) showFormError('profile-error', err.message || '保存失败，请稍后重试。');
          }
        });
      },
    });
  }

  // ---------------------------------------------------------------------------
  // Admin
  // ---------------------------------------------------------------------------

  function switchAdminTab(tab, shouldLoad = true) {
    state.admin.tab = tab === 'audit' ? 'audit' : 'users';
    const isAudit = state.admin.tab === 'audit';
    $$('.admin-tab').forEach((btn) => {
      const active = btn.dataset.adminTab === state.admin.tab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    $('#admin-users-panel').classList.toggle('hidden', isAudit);
    $('#admin-audit-panel').classList.toggle('hidden', !isAudit);
    if (shouldLoad && state.user && state.user.role === 'admin') loadAdminData();
  }

  async function showAdmin() {
    if (!state.user || state.user.role !== 'admin') {
      showToast('只有管理员可以进入权限管理。', 'error');
      return;
    }
    closePopover();
    closeModal(true);
    state.activeView = 'admin';
    $('#library-view').classList.add('hidden');
    $('#admin-view').classList.remove('hidden');
    $('#mobile-fab').classList.add('hidden');
    $$('.side-link[data-kind], .bottom-link[data-kind]').forEach((btn) => btn.classList.remove('active'));
    $('#side-admin-link').classList.add('active');
    switchAdminTab('users', false);
    window.scrollTo(0, 0);
    await loadAdminData();
  }

  async function loadAdminData() {
    if (!state.user || state.user.role !== 'admin') return;
    const summary = $('#admin-users-list');
    if (summary && !state.admin.loaded) {
      summary.innerHTML = `<div class="loading-inline"><span class="spinner"></span><span>正在读取账号与权限…</span></div>`;
    }
    try {
      const usersData = await api('/api/admin/users');
      state.admin.users = Array.isArray(usersData.users) ? usersData.users : [];
      state.admin.permissionDefs = Array.isArray(usersData.permissionDefs) ? usersData.permissionDefs : FALLBACK_PERMISSIONS;
      state.admin.actionDefs = Array.isArray(usersData.actionDefs) ? usersData.actionDefs : FALLBACK_ACTIONS;
      state.admin.loaded = true;
      renderAdminOverview();
      renderAdminUsers();
      await loadAudit();
    } catch (err) {
      if (err.status === 403) {
        showToast(err.message || '你没有访问权限管理的权限。', 'error');
        await refreshSessionAndReturn();
        return;
      }
      if (!err.handled && summary) {
        summary.innerHTML = `<div class="empty-state"><div class="empty-art" aria-hidden="true"><span class="empty-sheet s1"></span><span class="empty-sheet s2"></span><span class="empty-sheet s3">${icon('alert')}</span></div><h3>暂时没能读取账号列表</h3><p>${esc(err.message || '请稍后重试。')}</p><button type="button" class="btn btn-primary" data-empty-action="retry-admin">${icon('refresh')}<span>重新加载</span></button></div>`;
      }
    }
  }

  async function refreshSessionAndReturn() {
    try {
      const data = await api('/api/session', { skipAuth: true });
      state.user = data.user;
      state.csrf = data.csrfToken;
      updateUserChrome();
      if (data.user.role !== 'admin') {
        state.activeView = 'library';
        $('#admin-view').classList.add('hidden');
        $('#library-view').classList.remove('hidden');
        $('#mobile-fab').classList.remove('hidden');
        $('#side-admin-link').classList.remove('active');
        syncFilterControls();
        renderHeading();
        loadItems();
      }
    } catch (err) {
      if (!err.handled) handleSessionLost('登录已过期，请重新登录。');
    }
  }

  function renderAdminOverview() {
    const users = state.admin.users;
    $('#admin-stat-total').textContent = String(users.length);
    $('#admin-stat-admins').textContent = String(users.filter((u) => u.role === 'admin').length);
    $('#admin-stat-disabled').textContent = String(users.filter((u) => !u.isActive).length);
    $('#admin-users-count').textContent = String(users.length);
    const sideCount = $('#side-admin-count');
    if (sideCount) { sideCount.textContent = String(users.length); sideCount.hidden = !users.length; }
  }

  function permissionChipsHTML(user) {
    if (user.role === 'admin') return '<span class="perm-chip is-all">全部权限</span>';
    const granted = (state.admin.permissionDefs || FALLBACK_PERMISSIONS).filter((def) => user.permissions && user.permissions[def.key]);
    if (!granted.length) return '<span class="perm-none">未授予操作权限</span>';
    return granted.map((def) => `<span class="perm-chip">${esc(def.label)}</span>`).join('');
  }

  function renderAdminUsers() {
    const container = $('#admin-users-list');
    const users = state.admin.users;
    if (!container) return;
    if (!users.length) {
      container.innerHTML = `<div class="empty-state"><h3>还没有成员账号</h3><p>点击右上角「新建账号」添加第一位成员。</p></div>`;
      return;
    }
    const head = `
      <div class="admin-list-head" aria-hidden="true">
        <span>成员账号</span><span>角色</span><span>状态</span><span>已授予权限</span><span class="col-login">最近登录</span><span>操作</span>
      </div>`;
    const cards = users.map((user) => {
      const isSelf = Number(user.id) === Number(state.user.id);
      const roleBadge = user.role === 'admin'
        ? `<span class="badge badge-admin">${icon('shield')}管理员</span>`
        : `<span class="badge badge-user">${icon('users')}用户</span>`;
      const statusBadge = user.isActive
        ? `<span class="badge badge-active">已启用</span>`
        : `<span class="badge badge-disabled">已停用</span>`;
      const lastLogin = user.lastLoginAt
        ? `<strong>${esc(formatDateShort(user.lastLoginAt))}</strong><small>${esc(formatClock(user.lastLoginAt).slice(0, 5))}</small>`
        : '<span>尚未登录</span>';
      const action = isSelf
        ? `<button type="button" class="btn btn-ghost btn-sm" data-admin-action="profile">${icon('settings')}<span>个人设置</span></button>`
        : `<button type="button" class="btn btn-soft btn-sm" data-admin-action="edit" data-user-id="${Number(user.id)}">${icon('settings')}<span>编辑权限</span></button>`;
      return `
        <div class="admin-user-card ${isSelf ? 'is-self' : ''}" data-admin-user="${Number(user.id)}">
          <div class="admin-user-main">
            ${avatarHtml(user)}
            <div class="admin-user-copy">
              <strong>${esc(user.displayName || user.username)}${isSelf ? '<span class="self-tag">我</span>' : ''}</strong>
              <small>@${esc(user.username)} · 创建于 ${esc(formatDateShort(user.createdAt))}</small>
            </div>
          </div>
          <div class="admin-cell admin-role"><span class="cell-label">角色</span>${roleBadge}</div>
          <div class="admin-cell admin-status"><span class="cell-label">状态</span>${statusBadge}</div>
          <div class="admin-cell admin-perms"><span class="cell-label">权限</span><div class="perm-chips">${permissionChipsHTML(user)}</div></div>
          <div class="admin-cell admin-login">${lastLogin}</div>
          <div class="admin-cell admin-actions">${action}</div>
        </div>`;
    }).join('');
    container.innerHTML = head + cards;
  }

  async function loadAudit(silent = false) {
    if (!state.user || state.user.role !== 'admin') return;
    const seq = ++state.admin.auditSeq;
    const list = $('#audit-list');
    if (list && !silent) list.innerHTML = `<div class="loading-inline"><span class="spinner"></span><span>正在读取权限记录…</span></div>`;
    const params = new URLSearchParams();
    if (state.admin.filters.target) params.set('target', state.admin.filters.target);
    if (state.admin.filters.action) params.set('action', state.admin.filters.action);
    params.set('limit', '200');
    try {
      const data = await api(`/api/admin/audit?${params.toString()}`);
      if (seq !== state.admin.auditSeq) return;
      state.admin.audit = Array.isArray(data.logs) ? data.logs : [];
      state.admin.auditTotal = Number(data.total) || 0;
      if (Array.isArray(data.actionDefs) && data.actionDefs.length) state.admin.actionDefs = data.actionDefs;
      populateAuditFilters();
      renderAudit();
    } catch (err) {
      if (seq !== state.admin.auditSeq) return;
      if (err.status === 403) {
        showToast(err.message || '你没有访问权限记录的权限。', 'error');
        await refreshSessionAndReturn();
        return;
      }
      if (!err.handled && list) {
        list.innerHTML = `<div class="empty-state"><h3>暂时没能读取权限记录</h3><p>${esc(err.message || '请稍后重试。')}</p><button type="button" class="btn btn-primary" data-empty-action="retry-audit">${icon('refresh')}<span>重新加载</span></button></div>`;
      }
    }
  }

  function populateAuditFilters() {
    const targetSelect = $('#audit-filter-target');
    const actionSelect = $('#audit-filter-action');
    if (!targetSelect || !actionSelect) return;
    const targetValue = state.admin.filters.target;
    const actionValue = state.admin.filters.action;
    targetSelect.innerHTML = '<option value="">全部账号</option>' + state.admin.users
      .map((u) => `<option value="${Number(u.id)}">${esc(u.displayName || u.username)}（@${esc(u.username)}）</option>`).join('');
    targetSelect.value = targetValue;
    if (targetSelect.value !== targetValue) targetSelect.value = '';
    actionSelect.innerHTML = '<option value="">全部操作</option>' + (state.admin.actionDefs || FALLBACK_ACTIONS)
      .map((a) => `<option value="${esc(a.key)}">${esc(a.label)}</option>`).join('');
    actionSelect.value = actionValue;
    if (actionSelect.value !== actionValue) actionSelect.value = '';
  }

  function auditTone(action) {
    if (action === 'auth.login_failed') return 'tone-danger';
    if (['account.role_changed', 'account.status_changed', 'account.permissions_changed', 'account.password_reset'].includes(action)) return 'tone-warn';
    if (action === 'auth.login') return 'tone-success';
    if (['account.registered', 'account.created_by_admin', 'account.bootstrap_admin'].includes(action)) return 'tone-info';
    return 'tone-neutral';
  }

  function renderAudit() {
    const list = $('#audit-list');
    const summary = $('#audit-summary');
    const logs = state.admin.audit;
    const filtersActive = Boolean(state.admin.filters.target || state.admin.filters.action);
    const meta = filtersActive
      ? `共 ${state.admin.auditTotal} 条符合条件的记录 · 显示最近 ${logs.length} 条`
      : `全部账号共 ${state.admin.auditTotal} 条记录 · 显示最近 ${logs.length} 条`;
    if (summary) summary.textContent = meta;
    const logsCount = $('#admin-logs-count');
    if (logsCount) logsCount.textContent = String(state.admin.auditTotal);
    if (!list) return;
    if (!logs.length) {
      list.innerHTML = `
        <div class="empty-state">
          <div class="empty-art" aria-hidden="true">
            <span class="empty-sheet s1"></span><span class="empty-sheet s2"></span>
            <span class="empty-sheet s3">${icon('clock')}</span>
          </div>
          <h3>${filtersActive ? '没有符合条件的记录' : '还没有权限记录'}</h3>
          <p>${filtersActive ? '调整筛选条件，或清除筛选查看全部记录。' : '当有人注册、登录或权限发生变化时，记录会自动出现在这里。'}</p>
          ${filtersActive ? `<button type="button" class="btn btn-primary" data-empty-action="clear-audit">${icon('refresh')}<span>清除筛选</span></button>` : ''}
        </div>`;
      return;
    }
    list.innerHTML = logs.map((log) => {
      const targetName = log.targetUsername ? `@${log.targetUsername}` : '未识别账号';
      const actorName = log.actorUsername || '系统';
      const ip = log.ip && log.ip !== 'unknown' ? log.ip : '—';
      return `
        <div class="audit-item" data-audit-id="${Number(log.id)}">
          <div class="audit-time">${icon('clock')}<span>${esc(formatDateShort(log.createdAt))}<small>${esc(formatClock(log.createdAt))}</small></span></div>
          <div class="audit-action-cell"><span class="audit-badge ${auditTone(log.action)}">${esc(log.actionLabel || log.action)}</span></div>
          <div class="audit-who"><strong>${esc(targetName)}</strong><small>操作人：${esc(actorName)}</small></div>
          <p class="audit-summary">${esc(log.summary || '')}</p>
          <div class="audit-ip" title="来源 IP">${esc(ip)}</div>
        </div>`;
    }).join('');
  }

  // -- Admin permission modal -------------------------------------------------

  function permissionRowsHTML(selected, disabled = false) {
    const perms = selected || {};
    return (state.admin.permissionDefs || FALLBACK_PERMISSIONS).map((def) => `
      <label class="perm-row ${disabled ? 'is-disabled' : ''}">
        <span><strong>${esc(def.label)}</strong><small>${esc(def.description || '')}</small></span>
        <span class="switch"><input type="checkbox" data-perm="${esc(def.key)}" ${perms[def.key] ? 'checked' : ''} ${disabled ? 'disabled' : ''}><span class="switch-track"></span></span>
      </label>`).join('');
  }

  function openPermissionModal(userId) {
    const user = state.admin.users.find((u) => Number(u.id) === Number(userId));
    if (!user) { showToast('账号不存在或列表已过期，请刷新。', 'error'); return; }
    if (Number(user.id) === Number(state.user.id)) { showToast('请通过「个人设置」修改自己的账号。', 'info'); return; }
    const isAdmin = user.role === 'admin';
    openModal(`
      <div class="modal-head">
        <div><h2>编辑权限</h2><p>调整角色、账号状态和可执行的操作。修改会立即生效并记入权限记录。</p></div>
        <button type="button" class="modal-close" data-close-modal aria-label="关闭编辑权限">${icon('close')}</button>
      </div>
      <div class="modal-body">
        <div class="target-summary">
          ${avatarHtml(user)}
          <div><strong>${esc(user.displayName || user.username)}</strong><small>@${esc(user.username)} · 创建于 ${esc(formatDateShort(user.createdAt))}</small></div>
        </div>
        <div class="field-row">
          <div class="field">
            <label for="perm-role">角色</label>
            <div class="select-wrap" style="width:100%">
              <select id="perm-role" style="width:100%">
                <option value="user" ${isAdmin ? '' : 'selected'}>普通用户</option>
                <option value="admin" ${isAdmin ? 'selected' : ''}>管理员</option>
              </select>
              <svg class="icon select-chevron"><use href="#i-chevron"></use></svg>
            </div>
          </div>
          <div class="field">
            <label>账号状态</label>
            <label class="perm-row" style="min-height:46px">
              <span><strong id="perm-active-label">${user.isActive ? '启用账号' : '停用账号'}</strong><small>停用后该账号将立即退出且无法登录</small></span>
              <span class="switch"><input type="checkbox" id="perm-active" ${user.isActive ? 'checked' : ''}><span class="switch-track"></span></span>
            </label>
          </div>
        </div>
        <div class="field">
          <label>操作权限</label>
          <div class="form-note hidden" id="perm-admin-note">${icon('shield')}<span>管理员默认拥有全部权限，无需单独配置。若改回普通用户，可以在下方重新设置权限。</span></div>
          <div class="perm-editor" id="perm-editor">${permissionRowsHTML(user.permissions || {}, isAdmin)}</div>
        </div>
        <div class="reset-block">
          <div><strong>重置登录密码</strong><small>生成一个新的临时密码，并让该账号在所有设备上退出登录。</small></div>
          <button type="button" class="btn btn-ghost btn-sm" id="perm-reset-btn">${icon('key')}<span>重置密码</span></button>
        </div>
        <div class="form-error hidden" id="perm-error" role="alert"></div>
      </div>
      <div class="modal-foot">
        <button type="button" class="btn btn-ghost" data-close-modal>取消</button>
        <button type="button" class="btn btn-primary" id="perm-save-btn">${icon('check')}<span>保存修改</span></button>
      </div>`, {
      className: 'modal-lg',
      onMount(card) { bindPermissionModal(card, user); },
    });
  }

  function bindPermissionModal(card, user) {
    card.querySelectorAll('[data-close-modal]').forEach((btn) => btn.addEventListener('click', () => requestCloseModal()));
    const roleSelect = $('#perm-role', card);
    const activeInput = $('#perm-active', card);
    const activeLabel = $('#perm-active-label', card);
    const adminNote = $('#perm-admin-note', card);
    const permInputs = () => $$('[data-perm]', card);
    const syncRoleUI = () => {
      const admin = roleSelect.value === 'admin';
      adminNote.classList.toggle('hidden', !admin);
      permInputs().forEach((input) => {
        input.disabled = admin;
        const row = input.closest('.perm-row');
        if (row) row.classList.toggle('is-disabled', admin);
      });
    };
    roleSelect.addEventListener('change', syncRoleUI);
    activeInput.addEventListener('change', () => {
      activeLabel.textContent = activeInput.checked ? '启用账号' : '停用账号';
    });
    syncRoleUI();

    const saveBtn = $('#perm-save-btn', card);
    saveBtn.addEventListener('click', async () => {
      hideFormError('perm-error');
      const role = roleSelect.value;
      const isActive = activeInput.checked;
      const permissions = {};
      permInputs().forEach((input) => { permissions[input.dataset.perm] = input.checked; });
      const payload = { role, isActive, permissions };
      if (role === 'admin' && user.role === 'admin' && isActive === user.isActive) {
        showFormError('perm-error', '没有任何变更。');
        return;
      }
      setBusy(saveBtn, true, '正在保存…');
      try {
        const data = await api(`/api/admin/users/${Number(user.id)}`, { method: 'PATCH', body: payload });
        closeModal(true);
        showToast(`已更新 @${user.username} 的权限设置`);
        await loadAdminData();
        void data;
      } catch (err) {
        setBusy(saveBtn, false);
        if (!err.handled) {
          const msg = err.code === 'NO_CHANGES' ? '没有任何变更，无需保存。' : (err.message || '保存失败，请稍后重试。');
          showFormError('perm-error', msg);
        }
      }
    });

    const resetBtn = $('#perm-reset-btn', card);
    resetBtn.addEventListener('click', async () => {
      const ok = await confirmDialog({
        title: '重置登录密码？',
        message: `将为 <strong>@${esc(user.username)}</strong> 生成一个新的临时密码，该账号在所有设备上的登录会话会立即失效。`,
        confirmText: '确认重置',
        danger: false,
        iconName: 'key',
      });
      if (!ok) return;
      setBusy(resetBtn, true, '正在重置…');
      try {
        const data = await api(`/api/admin/users/${Number(user.id)}/reset-password`, { method: 'POST' });
        closeModal(true);
        await loadAdminData();
        openCredentialsModal({
          title: '密码已重置',
          subtitle: `@${user.username} 的旧密码已失效，请在关闭本窗口前保存或告知对方新的临时密码。`,
          username: data.username,
          password: data.tempPassword,
          note: '请通过安全的方式将临时密码告知对方，并提醒对方登录后在「个人设置」中修改密码。',
        });
      } catch (err) {
        setBusy(resetBtn, false);
        if (!err.handled) showFormError('perm-error', err.message || '重置密码失败，请稍后重试。');
      }
    });
  }

  // -- Admin create-account modal --------------------------------------------

  function openCreateUserModal() {
    const initialPassword = generatePassword(14);
    openModal(`
      <div class="modal-head">
        <div><h2>新建账号</h2><p>为团队成员创建一个账号，并设置初始角色与操作权限。</p></div>
        <button type="button" class="modal-close" data-close-modal aria-label="关闭新建账号">${icon('close')}</button>
      </div>
      <div class="modal-body">
        <div class="field-row">
          <div class="field">
            <label for="new-username">用户名</label>
            <div class="input-shell"><span class="input-icon">${icon('users')}</span><input id="new-username" type="text" maxlength="24" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="3–24 位字母、数字、_ . -" required></div>
          </div>
          <div class="field">
            <label for="new-display-name">显示名称 <span class="optional">选填</span></label>
            <div class="input-shell"><input id="new-display-name" type="text" maxlength="40" autocomplete="off" placeholder="不填则使用用户名"></div>
          </div>
        </div>
        <div class="field">
          <div class="label-row"><label for="new-password">初始密码</label><button type="button" class="text-link" id="new-password-regenerate" style="font-size:11.5px">重新生成</button></div>
          <div class="input-shell">
            <span class="input-icon">${icon('key')}</span>
            <input id="new-password" type="text" maxlength="128" autocomplete="off" spellcheck="false" value="${esc(initialPassword)}">
            <button type="button" class="input-action" data-copy="new-password" aria-label="复制初始密码" title="复制初始密码">${icon('copy')}</button>
          </div>
          <p class="field-hint">至少 8 位，同时包含字母和数字。请复制并告知对方，首次登录后建议修改。</p>
        </div>
        <div class="field-row">
          <div class="field">
            <label for="new-role">角色</label>
            <div class="select-wrap" style="width:100%">
              <select id="new-role" style="width:100%">
                <option value="user" selected>普通用户</option>
                <option value="admin">管理员</option>
              </select>
              <svg class="icon select-chevron"><use href="#i-chevron"></use></svg>
            </div>
          </div>
          <div class="field">
            <label>账号状态</label>
            <label class="perm-row" style="min-height:46px">
              <span><strong id="new-active-label">启用账号</strong><small>允许该成员立即登录</small></span>
              <span class="switch"><input type="checkbox" id="new-active" checked><span class="switch-track"></span></span>
            </label>
          </div>
        </div>
        <div class="field">
          <label>操作权限</label>
          <div class="form-note hidden" id="new-admin-note">${icon('shield')}<span>管理员默认拥有全部权限。</span></div>
          <div class="perm-editor" id="new-perm-editor">${permissionRowsHTML(
            (state.admin.permissionDefs || FALLBACK_PERMISSIONS).reduce((acc, def) => { acc[def.key] = true; return acc; }, {}),
            false,
          )}</div>
        </div>
        <div class="form-error hidden" id="new-user-error" role="alert"></div>
      </div>
      <div class="modal-foot">
        <button type="button" class="btn btn-ghost" data-close-modal>取消</button>
        <button type="button" class="btn btn-primary" id="new-user-submit">${icon('user-plus')}<span>创建账号</span></button>
      </div>`, {
      className: 'modal-lg',
      onMount(card) { bindCreateUserModal(card, initialPassword); },
    });
  }

  function bindCreateUserModal(card, initialPassword) {
    card.querySelectorAll('[data-close-modal]').forEach((btn) => btn.addEventListener('click', () => requestCloseModal()));
    const roleSelect = $('#new-role', card);
    const activeInput = $('#new-active', card);
    const activeLabel = $('#new-active-label', card);
    const adminNote = $('#new-admin-note', card);
    const passwordInput = $('#new-password', card);
    const syncRoleUI = () => {
      const admin = roleSelect.value === 'admin';
      adminNote.classList.toggle('hidden', !admin);
      $$('[data-perm]', card).forEach((input) => {
        input.disabled = admin;
        const row = input.closest('.perm-row');
        if (row) row.classList.toggle('is-disabled', admin);
      });
    };
    roleSelect.addEventListener('change', syncRoleUI);
    activeInput.addEventListener('change', () => { activeLabel.textContent = activeInput.checked ? '启用账号' : '停用账号'; });
    $('#new-password-regenerate', card).addEventListener('click', () => {
      passwordInput.type = 'text';
      passwordInput.value = generatePassword(14);
    });
    syncRoleUI();

    const submitBtn = $('#new-user-submit', card);
    submitBtn.addEventListener('click', async () => {
      hideFormError('new-user-error');
      const username = $('#new-username', card).value.trim().toLowerCase();
      const displayName = $('#new-display-name', card).value.trim();
      const password = passwordInput.value;
      const role = roleSelect.value;
      const isActive = activeInput.checked;
      if (!/^[a-z0-9][a-z0-9_.-]{2,23}$/.test(username)) {
        showFormError('new-user-error', '用户名需为 3–24 位，只能包含字母、数字、下划线、点或连字符，并以字母或数字开头。');
        $('#new-username', card).focus();
        return;
      }
      if (password.length < 8 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
        showFormError('new-user-error', '初始密码至少 8 位，并且同时包含字母和数字。');
        passwordInput.focus();
        return;
      }
      const permissions = {};
      $$('[data-perm]', card).forEach((input) => { permissions[input.dataset.perm] = input.checked; });
      setBusy(submitBtn, true, '正在创建…');
      try {
        await api('/api/admin/users', { method: 'POST', body: { username, displayName, password, role, isActive, permissions } });
        closeModal(true);
        await loadAdminData();
        openCredentialsModal({
          title: '账号已创建',
          subtitle: `账号 @${username} 已创建成功。请复制以下登录信息并安全地告知对方。`,
          username,
          password,
          note: '请提醒对方在首次登录后，点击头像 →「个人设置」修改初始密码。',
        });
      } catch (err) {
        setBusy(submitBtn, false);
        if (!err.handled) showFormError('new-user-error', err.message || '创建账号失败，请稍后重试。');
      }
    });
  }

  function openCredentialsModal({ title, subtitle, username, password, note }) {
    openModal(`
      <div class="modal-head">
        <div><h2>${esc(title)}</h2><p>${esc(subtitle)}</p></div>
        <button type="button" class="modal-close" data-close-modal aria-label="关闭凭据窗口">${icon('close')}</button>
      </div>
      <div class="modal-body">
        <div class="credential-box">
          <div class="credential-row">
            <span class="cred-label">用户名</span>
            <strong id="cred-username">${esc(username)}</strong>
            <button type="button" class="copy-btn" data-copy="cred-username">${icon('copy')}<span>复制</span></button>
          </div>
          <div class="credential-row">
            <span class="cred-label">${title === '密码已重置' ? '临时密码' : '初始密码'}</span>
            <strong id="cred-password">${esc(password)}</strong>
            <button type="button" class="copy-btn" data-copy="cred-password">${icon('copy')}<span>复制</span></button>
          </div>
          <div class="credential-row">
            <span class="cred-label">登录地址</span>
            <strong id="cred-url">${esc(state.app.publicUrl || (window.location.origin + '/'))}</strong>
            <button type="button" class="copy-btn" data-copy="cred-url">${icon('copy')}<span>复制</span></button>
          </div>
        </div>
        <div class="credential-warning">${icon('alert')}<span>${esc(note || '请妥善保管这些信息，不要分享给无关的人。')}</span></div>
      </div>
      <div class="modal-foot">
        <button type="button" class="btn btn-primary" data-close-modal>我已保存，关闭</button>
      </div>`, {
      className: 'modal-md',
      onMount(card) {
        card.querySelectorAll('[data-close-modal]').forEach((btn) => btn.addEventListener('click', () => requestCloseModal()));
      },
    });
  }

  // ---------------------------------------------------------------------------
  // Event wiring
  // ---------------------------------------------------------------------------

  function bindEvents() {
    // Auth
    $('#login-form').addEventListener('submit', handleLoginSubmit);
    $('#register-form').addEventListener('submit', handleRegisterSubmit);
    $('#auth-view').addEventListener('click', (event) => {
      const modeBtn = event.target.closest('[data-auth-mode]');
      if (modeBtn) { setAuthMode(modeBtn.dataset.authMode, true); return; }
      const toggle = event.target.closest('[data-toggle-password]');
      if (toggle) togglePasswordVisibility(toggle);
    });

    // Library navigation
    $$('.side-link[data-kind], .bottom-link[data-kind]').forEach((btn) => {
      btn.addEventListener('click', () => navigateKind(btn.dataset.kind));
    });
    $('#side-admin-link').addEventListener('click', showAdmin);
    $('#admin-back').addEventListener('click', () => navigateKind(state.filter.kind || 'all'));
    ['#head-add', '#side-add', '#mobile-fab'].forEach((selector) => {
      const btn = $(selector);
      if (btn) btn.addEventListener('click', () => openAddModal('file'));
    });
    $('#admin-create-btn').addEventListener('click', openCreateUserModal);

    // Search / sort / view
    const searchInput = $('#search-input');
    searchInput.addEventListener('input', () => {
      $('#search-clear').classList.toggle('hidden', !searchInput.value);
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        state.filter.q = searchInput.value.trim();
        if (state.activeView === 'library') loadItems();
      }, 260);
    });
    $('#search-clear').addEventListener('click', () => {
      searchInput.value = '';
      $('#search-clear').classList.add('hidden');
      clearTimeout(searchTimer);
      state.filter.q = '';
      if (state.activeView === 'library') loadItems();
      searchInput.focus();
    });
    $('#sort-select').addEventListener('change', (event) => {
      state.filter.sort = event.target.value;
      if (state.activeView === 'library') loadItems();
    });
    $$('.view-btn').forEach((btn) => {
      btn.addEventListener('click', () => setView(btn.dataset.view));
    });
    $('#clear-filter').addEventListener('click', resetFilters);

    // Items
    const itemsContainer = $('#items-container');
    itemsContainer.addEventListener('click', async (event) => {
      const emptyBtn = event.target.closest('[data-empty-action]');
      if (emptyBtn) {
        const action = emptyBtn.dataset.emptyAction;
        if (action === 'add') openAddModal('file');
        else if (action === 'clear') resetFilters();
        else if (action === 'retry') loadItems();
        return;
      }
      if (event.target.closest('audio, a')) return;
      const actionBtn = event.target.closest('[data-action]');
      if (actionBtn) {
        const card = actionBtn.closest('[data-id]');
        if (!card) return;
        const item = findItem(card.dataset.id);
        if (!item) return;
        const action = actionBtn.dataset.action;
        if (action === 'open') openPreview(item.id);
        else if (action === 'edit') openEditModal(item);
        else if (action === 'download') downloadItem(item);
        else if (action === 'delete') {
          const deleted = await deleteItem(item);
          if (deleted) {
            state.items = state.items.filter((it) => Number(it.id) !== Number(item.id));
            loadItems();
          }
        }
        return;
      }
      const cover = event.target.closest('[data-open-id]');
      if (cover) {
        const item = findItem(cover.dataset.openId);
        if (item) openPreview(item.id);
      }
    });
    itemsContainer.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      if (event.target.closest('audio, a, button')) return;
      const cover = event.target.closest('[data-open-id]');
      if (!cover) return;
      event.preventDefault();
      const item = findItem(cover.dataset.openId);
      if (item) openPreview(item.id);
    });
    itemsContainer.addEventListener('error', (event) => {
      const target = event.target;
      if (target && target.tagName === 'IMG' && target.closest('.cover-image')) target.closest('.cover-image').classList.add('is-broken');
    }, true);

    // User menu
    $('#side-user-btn').addEventListener('click', (event) => { event.stopPropagation(); togglePopover(event.currentTarget); });
    $('#mobile-user-btn').addEventListener('click', (event) => { event.stopPropagation(); togglePopover(event.currentTarget); });
    $('#user-popover').addEventListener('click', async (event) => {
      const btn = event.target.closest('[data-popover]');
      if (!btn) return;
      const action = btn.dataset.popover;
      closePopover();
      if (action === 'profile') openProfileModal();
      else if (action === 'admin') await showAdmin();
      else if (action === 'logout') await logout();
    });
    document.addEventListener('click', (event) => {
      const pop = $('#user-popover');
      if (!pop || pop.classList.contains('hidden')) return;
      if (event.target.closest('#user-popover, #side-user-btn, #mobile-user-btn')) return;
      closePopover();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') closePopover();
    });
    window.addEventListener('resize', closePopover);

    // Admin
    $$('.admin-tab').forEach((btn) => btn.addEventListener('click', () => switchAdminTab(btn.dataset.adminTab)));
    $('#admin-refresh-users').addEventListener('click', () => loadAdminData());
    $('#admin-refresh-audit').addEventListener('click', () => loadAdminData());
    $('#audit-filter-target').addEventListener('change', (event) => {
      state.admin.filters.target = event.target.value;
      loadAudit();
    });
    $('#audit-filter-action').addEventListener('change', (event) => {
      state.admin.filters.action = event.target.value;
      loadAudit();
    });
    $('#admin-users-list').addEventListener('click', (event) => {
      const btn = event.target.closest('[data-admin-action]');
      if (!btn) return;
      const action = btn.dataset.adminAction;
      if (action === 'profile') openProfileModal();
      else if (action === 'edit') openPermissionModal(btn.dataset.userId);
    });
    $('#audit-list').addEventListener('click', (event) => {
      const btn = event.target.closest('[data-empty-action="retry-audit"]');
      if (btn) { loadAudit(); return; }
      const clear = event.target.closest('[data-empty-action="clear-audit"]');
      if (clear) {
        state.admin.filters = { target: '', action: '' };
        const ts = $('#audit-filter-target'); const as = $('#audit-filter-action');
        if (ts) ts.value = ''; if (as) as.value = '';
        loadAudit();
      }
    });
    $('#admin-users-list').addEventListener('click', (event) => {
      const retry = event.target.closest('[data-empty-action="retry-admin"]');
      if (retry) { loadAdminData(); return; }
      const retryAudit = event.target.closest('[data-empty-action="retry-audit"]');
      if (retryAudit) loadAudit();
    });

    // Modal-root delegated clicks (copy buttons work for every credentials dialog)
    $('#modal-root').addEventListener('click', async (event) => {
      const btn = event.target.closest('[data-copy]');
      if (!btn) return;
      const target = document.getElementById(btn.dataset.copy);
      if (!target) return;
      const isField = target.tagName === 'INPUT' || target.tagName === 'TEXTAREA';
      const ok = await copyText(String(isField ? target.value : target.textContent).trim());
      if (ok) {
        const label = btn.querySelector('span');
        if (label) {
          const original = label.textContent;
          label.textContent = '已复制';
          setTimeout(() => { if (label && label.isConnected) label.textContent = original; }, 1500);
        }
      }
      showToast(ok ? '已复制到剪贴板' : '复制失败，请手动选择复制', ok ? 'success' : 'error');
    });

    // Warn before leaving during an active upload
    window.addEventListener('beforeunload', (event) => {
      if (!state.uploading) return;
      event.preventDefault();
      event.returnValue = '';
    });

    // Ctrl/Cmd+K focuses search
    document.addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        if (state.activeView !== 'library' || !state.user) return;
        if (state.modal) return;
        event.preventDefault();
        const input = $('#search-input');
        if (input) { input.focus(); input.select(); }
      }
    });
  }

  function setView(view) {
    state.view = view === 'list' ? 'list' : 'grid';
    try { localStorage.setItem('shiguang_view', state.view); } catch (err) {}
    $$('.view-btn').forEach((btn) => {
      const active = btn.dataset.view === state.view;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    const container = $('#items-container');
    if (container) container.classList.toggle('list-view', state.view === 'list');
  }

  async function bootstrap() {
    $('#auth-year').textContent = String(new Date().getFullYear());
    try {
      const savedView = localStorage.getItem('shiguang_view');
      if (savedView === 'list') state.view = 'list';
    } catch (err) {}
    $$('.view-btn').forEach((btn) => {
      const active = btn.dataset.view === state.view;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    try {
      const publicConfig = await api('/api/config', { skipAuth: true });
      state.app = publicConfig.app || state.app;
      state.features = publicConfig.features || state.features;
    } catch (err) {
      // A failed config request is handled by the session request below.
    }
    applyAuthFeatures();
    try {
      const data = await api('/api/session', { skipAuth: true });
      state.user = data.user;
      state.csrf = data.csrfToken;
      state.limits = data.limits || state.limits;
      state.app = data.app || state.app;
      state.features = data.features || state.features;
      applyAuthFeatures();
      state.items = [];
      state.filter = { kind: 'all', q: '', sort: 'newest' };
      syncFilterControls();
      $('#auth-view').classList.add('hidden');
      $('#app-view').classList.remove('hidden');
      updateUserChrome();
      showLibraryView(false);
      hideSplash();
      await loadItems();
    } catch (err) {
      hideSplash();
      showAuth('login', err && err.status === 0 ? '无法连接服务器，请确认服务已启动后刷新页面。' : '');
    }
  }

  // Expose a tiny debug surface for automated checks (no secrets).
  window.__shiguang = {
    get state() { return state; },
    version: '1.1.0',
  };

  bindEvents();
  bootstrap();
})();
