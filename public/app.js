'use strict';

const state = {
  meta: { tiers: [], categories: [] },
  stats: { total: 0, byTier: {}, byCategory: {} },
  services: [],
  entries: [],
  filter: { q: '', tier: '', category: '' },
  detail: null,
  secretCache: new Map(),
};

const $ = (id) => document.getElementById(id);

/* ------------------------------------------------------------------ 工具 */

function escapeHtml(text) {
  return String(text == null ? '' : text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function tierInfo(id) {
  return state.meta.tiers.find((tier) => tier.id === id) || { id, name: id, color: '#cbd5e1' };
}

function formatDate(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso).slice(0, 10);
  return date.toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' });
}

let toastTimer = null;
function toast(message) {
  const el = $('toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
}

async function api(path, options) {
  const response = await fetch(path, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  let data = {};
  try {
    data = await response.json();
  } catch (err) {
    data = {};
  }
  if (!response.ok) {
    if (response.status === 401) {
      showLogin();
      throw new Error(data.error || '登录状态已失效');
    }
    throw new Error(data.error || `请求失败（${response.status}）`);
  }
  return data;
}

/* ------------------------------------------------------------------ 登录 */

function showLogin() {
  $('app').classList.add('hidden');
  $('login').classList.remove('hidden');
  $('login-password').value = '';
  $('login-password').focus();
}

function showApp() {
  $('login').classList.add('hidden');
  $('app').classList.remove('hidden');
}

async function submitLogin(event) {
  event.preventDefault();
  const button = $('login-btn');
  const error = $('login-error');
  const password = $('login-password').value;
  if (!password) return;

  button.disabled = true;
  button.textContent = '校验中…';
  error.textContent = '';
  try {
    const data = await api('/api/login', {
      method: 'POST',
      body: JSON.stringify({ password }),
    });
    applySession(data);
    showApp();
    await loadEntries();
  } catch (err) {
    error.textContent = err.message;
    $('login-password').value = '';
    $('login-password').focus();
  } finally {
    button.disabled = false;
    button.textContent = '进入空间';
  }
}

/* ------------------------------------------------------------------ 渲染 */

function applySession(data) {
  state.meta = data.meta || state.meta;
  state.stats = data.stats || state.stats;
  state.services = data.services || [];
  renderNav();
  renderStats();
  fillSelects();
}

function renderNav() {
  const tiers = state.meta.tiers || [];
  const categories = state.meta.categories || [];

  const tierHtml = [
    `<button class="nav-item ${state.filter.tier === '' ? 'active' : ''}" data-tier="">`,
    `<span class="ico">◍</span><span class="name">全部条目</span>`,
    `<span class="count">${state.stats.total || 0}</span></button>`,
  ];
  tiers.forEach((tier) => {
    tierHtml.push(
      `<button class="nav-item ${state.filter.tier === tier.id ? 'active' : ''}" data-tier="${tier.id}" title="${escapeHtml(tier.rule || '')}">`,
      `<span class="swatch" style="background:${tier.color}"></span>`,
      `<span class="name">${escapeHtml(tier.name)}</span>`,
      `<span class="count">${state.stats.byTier?.[tier.id] || 0}</span></button>`,
    );
  });
  $('nav-tiers').innerHTML = tierHtml.join('');

  const categoryHtml = [
    `<button class="nav-item ${state.filter.category === '' ? 'active' : ''}" data-category="">`,
    `<span class="ico">◌</span><span class="name">全部分类</span></button>`,
  ];
  categories.forEach((category) => {
    categoryHtml.push(
      `<button class="nav-item ${state.filter.category === category.id ? 'active' : ''}" data-category="${category.id}">`,
      `<span class="ico">${category.icon || '·'}</span>`,
      `<span class="name">${escapeHtml(category.name)}</span>`,
      `<span class="count">${state.stats.byCategory?.[category.id] || 0}</span></button>`,
    );
  });
  $('nav-categories').innerHTML = categoryHtml.join('');

  const serviceHtml = (state.services || []).map((service) => {
    if (service.url) {
      return `<a class="service-item ready" href="${escapeHtml(service.url)}" target="_blank" rel="noopener">`
        + `<strong>${escapeHtml(service.name)}</strong><small>${escapeHtml(service.hint || '')} · 已配置</small></a>`;
    }
    return `<div class="service-item"><strong>${escapeHtml(service.name)}</strong>`
      + `<small>${escapeHtml(service.hint || '')} · 待配置（环境变量）</small></div>`;
  });
  $('nav-services').innerHTML = serviceHtml.join('') || '<div class="service-item"><small>未配置</small></div>';
}

function renderStats() {
  const tiers = state.meta.tiers || [];
  const blocks = [
    `<div class="stat"><b>${state.stats.total || 0}</b> 条目总数</div>`,
  ];
  tiers.forEach((tier) => {
    blocks.push(
      `<div class="stat"><span class="swatch" style="background:${tier.color}"></span>`
      + `<b>${state.stats.byTier?.[tier.id] || 0}</b> ${escapeHtml(tier.name)}</div>`,
    );
  });
  $('stats').innerHTML = blocks.join('');
}

function renderList() {
  const list = state.entries || [];
  $('empty').classList.toggle('hidden', list.length > 0);

  $('list').innerHTML = list
    .map((entry) => {
      const tier = tierInfo(entry.tier);
      const tags = (entry.tags || []).slice(0, 3)
        .map((tag) => `<span class="tag">${escapeHtml(tag)}</span>`)
        .join('');
      return `<article class="card" data-id="${entry.id}" style="--tier-color:${tier.color}">
  <div class="card-top">
    <span class="chip" style="background:${tier.color}1a;color:${tier.color}">${escapeHtml(tier.name)}</span>
    <span class="chip soft">${escapeHtml(entry.categoryName || '')}</span>
  </div>
  <h3>${escapeHtml(entry.title)}</h3>
  <p>${escapeHtml(entry.summary || (entry.hasSecret ? '已加密保存的凭据条目' : '暂无摘要'))}</p>
  <div class="card-foot">
    <div class="card-tags">${tags}</div>
    <span>${formatDate(entry.updatedAt)}</span>
  </div>
</article>`;
    })
    .join('');
}

/* ------------------------------------------------------------------ 数据 */

async function loadEntries() {
  const params = new URLSearchParams();
  if (state.filter.q) params.set('q', state.filter.q);
  if (state.filter.tier) params.set('tier', state.filter.tier);
  if (state.filter.category) params.set('category', state.filter.category);
  const data = await api(`/api/entries?${params.toString()}`);
  state.entries = data.entries || [];
  state.stats = data.stats || state.stats;
  renderNav();
  renderStats();
  renderList();
}

/* ------------------------------------------------------------------ 详情 */

async function openDetail(id) {
  const entry = state.entries.find((item) => item.id === id);
  if (!entry) return;
  state.detail = entry;

  const tier = tierInfo(entry.tier);
  $('detail-tier').textContent = tier.name;
  $('detail-tier').style.background = `${tier.color}1a`;
  $('detail-tier').style.color = tier.color;
  $('detail-category').textContent = entry.categoryName || '';
  $('detail-title').textContent = entry.title;
  $('detail-meta').textContent = `更新于 ${formatDate(entry.updatedAt)}${(entry.tags || []).length ? ' · ' + entry.tags.join('、') : ''}`;
  $('detail-summary').textContent = entry.summary || '暂无摘要';
  $('detail-summary').classList.toggle('hidden', !entry.summary);
  $('detail-body').textContent = entry.body || '';

  const isVault = entry.category === 'vault';
  $('detail-vault').classList.toggle('hidden', !isVault);
  if (isVault) {
    $('detail-username').textContent = entry.username || '—';
    $('detail-url').textContent = entry.url || '—';
    const cached = state.secretCache.get(entry.id);
    $('detail-secret').textContent = cached || '••••••••••';
    $('btn-reveal').textContent = cached ? '隐藏密码' : '显示密码';
  }

  $('drawer').classList.remove('hidden');
  $('drawer-mask').classList.remove('hidden');
}

function closeDetail() {
  $('drawer').classList.add('hidden');
  $('drawer-mask').classList.add('hidden');
  state.detail = null;
}

async function toggleReveal() {
  const entry = state.detail;
  if (!entry) return;
  if (state.secretCache.has(entry.id)) {
    state.secretCache.delete(entry.id);
    $('detail-secret').textContent = '••••••••••';
    $('btn-reveal').textContent = '显示密码';
    return;
  }
  try {
    const data = await api(`/api/entries/${encodeURIComponent(entry.id)}/reveal`, { method: 'POST' });
    const secret = data.secret || '';
    state.secretCache.set(entry.id, secret);
    $('detail-secret').textContent = secret || '（空）';
    $('btn-reveal').textContent = '隐藏密码';
  } catch (err) {
    toast(err.message);
  }
}

async function copySecret() {
  const entry = state.detail;
  if (!entry) return;
  let secret = state.secretCache.get(entry.id);
  if (!secret) {
    try {
      const data = await api(`/api/entries/${encodeURIComponent(entry.id)}/reveal`, { method: 'POST' });
      secret = data.secret || '';
      state.secretCache.set(entry.id, secret);
    } catch (err) {
      toast(err.message);
      return;
    }
  }
  try {
    await navigator.clipboard.writeText(secret);
    toast('密码已复制到剪贴板');
  } catch (err) {
    toast('复制失败，请手动选择文本');
  }
}

/* ------------------------------------------------------------------ 编辑 */

function fillSelects() {
  $('f-category').innerHTML = (state.meta.categories || [])
    .map((category) => `<option value="${category.id}">${escapeHtml(category.name)}</option>`)
    .join('');
  $('f-tier').innerHTML = (state.meta.tiers || [])
    .map((tier) => `<option value="${tier.id}">${escapeHtml(tier.name)}</option>`)
    .join('');
}

function syncVaultFields() {
  const isVault = $('f-category').value === 'vault';
  $('vault-fields').classList.toggle('hidden', !isVault);
}

function openEditor(entry) {
  $('form-error').textContent = '';
  fillSelects();
  $('f-id').value = entry ? entry.id : '';
  $('modal-title').textContent = entry ? '编辑条目' : '新建条目';
  $('f-title').value = entry ? entry.title : '';
  $('f-category').value = entry ? entry.category : (state.meta.categories[0]?.id || 'life');
  $('f-tier').value = entry ? entry.tier : ((state.meta.categories[0]?.tier) || 'L1');
  $('f-tags').value = entry ? (entry.tags || []).join(', ') : '';
  $('f-summary').value = entry ? entry.summary : '';
  $('f-body').value = entry ? entry.body : '';
  $('f-username').value = entry ? entry.username : '';
  $('f-url').value = entry ? entry.url : '';
  $('f-secret').value = '';
  syncVaultFields();
  $('modal').classList.remove('hidden');
  $('f-title').focus();
}

function closeEditor() {
  $('modal').classList.add('hidden');
}

async function saveEntry(event) {
  event.preventDefault();
  const id = $('f-id').value;
  const payload = {
    title: $('f-title').value,
    category: $('f-category').value,
    tier: $('f-tier').value,
    tags: $('f-tags').value,
    summary: $('f-summary').value,
    body: $('f-body').value,
    username: $('f-username').value,
    url: $('f-url').value,
  };
  const secret = $('f-secret').value;
  if (secret) payload.secret = secret;
  if (id) payload.id = id;

  const button = $('btn-save');
  button.disabled = true;
  button.textContent = '保存中…';
  try {
    await api('/api/entries', { method: 'POST', body: JSON.stringify(payload) });
    closeEditor();
    state.secretCache.delete(id);
    await loadEntries();
    if (id && state.detail && state.detail.id === id) {
      await openDetail(id);
    }
    toast('已保存');
  } catch (err) {
    $('form-error').textContent = err.message;
  } finally {
    button.disabled = false;
    button.textContent = '保存';
  }
}

async function deleteEntry() {
  const entry = state.detail;
  if (!entry) return;
  if (!window.confirm(`确认删除「${entry.title}」？此操作不可撤销。`)) return;
  try {
    await api(`/api/entries/${encodeURIComponent(entry.id)}`, { method: 'DELETE' });
    closeDetail();
    await loadEntries();
    toast('已删除');
  } catch (err) {
    toast(err.message);
  }
}

/* ------------------------------------------------------------------ 导出 */

function buildExportUrl(format, scope) {
  const params = new URLSearchParams();
  params.set('format', format);
  if (scope === 'all') {
    params.set('scope', 'all');
  } else {
    if (state.filter.q) params.set('q', state.filter.q);
    if (state.filter.tier) params.set('tier', state.filter.tier);
    if (state.filter.category) params.set('category', state.filter.category);
  }
  return `/api/export?${params.toString()}`;
}

function triggerDownload(url) {
  const link = document.createElement('a');
  link.href = url;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function exportCurrent(format, scope) {
  triggerDownload(buildExportUrl(format, scope));
  toast(format === 'doc' ? '已生成 Word 文档，可用 WPS 直接打开' : '已开始下载');
  $('export-panel').classList.add('hidden');
}

function exportOne() {
  const entry = state.detail;
  if (!entry) return;
  const params = new URLSearchParams({ format: 'doc', ids: entry.id });
  triggerDownload(`/api/export?${params.toString()}`);
  toast('已导出该条目，可用 WPS 打开');
}

/* ------------------------------------------------------------------ 绑定 */

function bindEvents() {
  $('login-form').addEventListener('submit', submitLogin);

  $('btn-logout').addEventListener('click', async () => {
    try {
      await api('/api/logout', { method: 'POST' });
    } catch (err) {
      /* 忽略登出异常 */
    }
    state.secretCache.clear();
    showLogin();
  });

  $('nav-tiers').addEventListener('click', (event) => {
    const button = event.target.closest('[data-tier]');
    if (!button) return;
    state.filter.tier = button.dataset.tier;
    loadEntries();
  });

  $('nav-categories').addEventListener('click', (event) => {
    const button = event.target.closest('[data-category]');
    if (!button) return;
    state.filter.category = button.dataset.category;
    loadEntries();
  });

  let searchTimer = null;
  $('q').addEventListener('input', (event) => {
    state.filter.q = event.target.value.trim();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => loadEntries().catch((err) => toast(err.message)), 220);
  });

  $('list').addEventListener('click', (event) => {
    const card = event.target.closest('.card');
    if (card) openDetail(card.dataset.id);
  });

  $('btn-new').addEventListener('click', () => openEditor(null));
  $('btn-empty-new').addEventListener('click', () => openEditor(null));

  $('btn-export').addEventListener('click', (event) => {
    event.stopPropagation();
    $('export-panel').classList.toggle('hidden');
  });

  $('export-panel').addEventListener('click', (event) => {
    const button = event.target.closest('[data-format]');
    if (!button) return;
    exportCurrent(button.dataset.format, button.dataset.scope);
  });

  document.addEventListener('click', (event) => {
    if (!event.target.closest('.menu')) {
      $('export-panel').classList.add('hidden');
    }
  });

  $('detail-close').addEventListener('click', closeDetail);
  $('drawer-mask').addEventListener('click', closeDetail);
  $('btn-reveal').addEventListener('click', toggleReveal);
  $('btn-copy').addEventListener('click', copySecret);
  $('btn-export-one').addEventListener('click', exportOne);
  $('btn-delete').addEventListener('click', deleteEntry);
  $('btn-edit').addEventListener('click', () => {
    if (state.detail) openEditor(state.detail);
  });

  $('modal-close').addEventListener('click', closeEditor);
  $('btn-cancel').addEventListener('click', closeEditor);
  $('entry-form').addEventListener('submit', saveEntry);
  $('f-category').addEventListener('change', () => {
    const category = (state.meta.categories || []).find((item) => item.id === $('f-category').value);
    if (category) $('f-tier').value = category.tier;
    syncVaultFields();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      closeDetail();
      closeEditor();
      $('export-panel').classList.add('hidden');
    }
    if (event.key === '/' && document.activeElement !== $('q') && !$('app').classList.contains('hidden')) {
      event.preventDefault();
      $('q').focus();
    }
  });
}

async function boot() {
  bindEvents();
  try {
    const session = await api('/api/session');
    if (!session.authed) {
      showLogin();
      return;
    }
    applySession(session);
    showApp();
    await loadEntries();
  } catch (err) {
    showLogin();
  }
}

boot();
