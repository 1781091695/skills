'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT || 8000);
const HOST = '0.0.0.0';
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const SEED_FILE = path.join(ROOT, 'data', 'seed.json');

// 运行期数据只写在临时目录，重启后可能丢失，导出/备份为持久化手段
const TMP_ROOT = process.env.TMPDIR || '/tmp';
const DATA_DIR = path.join(TMP_ROOT, 'personal-portal');
const DB_FILE = path.join(DATA_DIR, 'db.json');

const PORTAL_PASSWORD = process.env.PORTAL_PASSWORD || 'Admin@2026';
const SESSION_TTL = 12 * 60 * 60 * 1000;
const SESSION_COOKIE = 'portal_sid';
const MAX_BODY = 1024 * 1024;

/* ------------------------------------------------------------------ 数据层 */

let db = null;
let vaultKey = null;

const sessions = new Map();
const loginGuards = new Map();

function ensureDataDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function persist() {
  fs.writeFileSync(`${DB_FILE}.tmp`, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(`${DB_FILE}.tmp`, DB_FILE);
}

function initStore() {
  ensureDataDir();

  let stored = null;
  if (fs.existsSync(DB_FILE)) {
    try {
      stored = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    } catch (err) {
      stored = null;
    }
  }

  const seed = JSON.parse(fs.readFileSync(SEED_FILE, 'utf8'));
  db = stored || seed;
  db.meta = db.meta || seed.meta;
  if (!Array.isArray(db.entries)) {
    db.entries = [];
  }
  if (!db.meta.vaultSalt) {
    db.meta.vaultSalt = crypto.randomBytes(16).toString('base64');
  }

  vaultKey = crypto.scryptSync(PORTAL_PASSWORD, Buffer.from(db.meta.vaultSalt, 'base64'), 32);
  persist();
}

function encryptSecret(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', vaultKey, iv);
  const payload = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  return `v1:${iv.toString('base64')}:${cipher.getAuthTag().toString('base64')}:${payload.toString('base64')}`;
}

function decryptSecret(storedValue) {
  const raw = String(storedValue || '');
  if (!raw.startsWith('v1:')) {
    return raw;
  }
  try {
    const [, ivB64, tagB64, dataB64] = raw.split(':');
    const decipher = crypto.createDecipheriv('aes-256-gcm', vaultKey, Buffer.from(ivB64, 'base64'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
    return Buffer.concat([
      decipher.update(Buffer.from(dataB64, 'base64')),
      decipher.final(),
    ]).toString('utf8');
  } catch (err) {
    return '';
  }
}

/* ------------------------------------------------------------------ 鉴权 */

const PASSWORD_HASH = crypto.scryptSync(PORTAL_PASSWORD, 'portal-auth-v1', 32);

function verifyPassword(input) {
  const candidate = crypto.scryptSync(String(input || ''), 'portal-auth-v1', 32);
  return crypto.timingSafeEqual(candidate, PASSWORD_HASH);
}

function parseCookies(header) {
  const out = {};
  String(header || '')
    .split(';')
    .forEach((part) => {
      const idx = part.indexOf('=');
      if (idx > 0) {
        out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
      }
    });
  return out;
}

function currentSession(req) {
  const sid = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  if (!sid) return null;
  const session = sessions.get(sid);
  if (!session) return null;
  if (Date.now() - session.lastSeen > SESSION_TTL) {
    sessions.delete(sid);
    return null;
  }
  session.lastSeen = Date.now();
  return session;
}

function clientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket.remoteAddress || 'unknown';
}

function guardState(ip) {
  const record = loginGuards.get(ip);
  if (!record) return { locked: false, fails: 0 };
  if (record.lockedUntil && record.lockedUntil > Date.now()) {
    return { locked: true, retryAfter: Math.ceil((record.lockedUntil - Date.now()) / 1000) };
  }
  return { locked: false, fails: record.fails };
}

function registerFailure(ip) {
  const record = loginGuards.get(ip) || { fails: 0, lockedUntil: 0 };
  record.fails += 1;
  if (record.fails >= 5) {
    record.lockedUntil = Date.now() + 60 * 1000;
    record.fails = 0;
  }
  loginGuards.set(ip, record);
}

/* ------------------------------------------------------------------ HTTP 工具 */

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function sendText(res, status, text, headers = {}) {
  const body = Buffer.from(text, 'utf8');
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (err) {
        reject(new Error('请求体不是合法 JSON'));
      }
    });
    req.on('error', reject);
  });
}

/* ------------------------------------------------------------------ 业务逻辑 */

function tierOrder(tierId) {
  return db.meta.tiers.findIndex((t) => t.id === tierId);
}

function categoryOf(id) {
  return db.meta.categories.find((c) => c.id === id) || db.meta.categories[0];
}

function publicEntry(entry) {
  return {
    id: entry.id,
    title: entry.title,
    category: entry.category,
    categoryName: categoryOf(entry.category).name,
    tier: entry.tier,
    tags: entry.tags || [],
    summary: entry.summary || '',
    body: entry.body || '',
    username: entry.username || '',
    url: entry.url || '',
    hasSecret: Boolean(entry.secret),
    updatedAt: entry.updatedAt,
  };
}

function matchesQuery(entry, keyword) {
  if (!keyword) return true;
  const haystack = [
    entry.title,
    entry.summary,
    entry.body,
    entry.username,
    entry.url,
    (entry.tags || []).join(' '),
    categoryOf(entry.category).name,
  ]
    .join(' ')
    .toLowerCase();
  return keyword
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => haystack.includes(word));
}

function filteredEntries(query) {
  const keyword = (query.get('q') || '').trim();
  const tier = query.get('tier') || '';
  const category = query.get('category') || '';

  return db.entries
    .filter((entry) => (tier ? entry.tier === tier : true))
    .filter((entry) => (category ? entry.category === category : true))
    .filter((entry) => matchesQuery(entry, keyword))
    .sort((a, b) => {
      const diff = tierOrder(b.tier) - tierOrder(a.tier);
      if (diff !== 0) return diff;
      return String(b.updatedAt).localeCompare(String(a.updatedAt));
    });
}

function statsOf(entries) {
  const byTier = {};
  const byCategory = {};
  db.meta.tiers.forEach((t) => {
    byTier[t.id] = 0;
  });
  db.meta.categories.forEach((c) => {
    byCategory[c.id] = 0;
  });
  entries.forEach((entry) => {
    byTier[entry.tier] = (byTier[entry.tier] || 0) + 1;
    byCategory[entry.category] = (byCategory[entry.category] || 0) + 1;
  });
  return { total: entries.length, byTier, byCategory };
}

function normalizeEntry(payload, existing) {
  const category = payload.category && categoryOf(payload.category).id === payload.category
    ? payload.category
    : (existing ? existing.category : 'life');
  const validTiers = db.meta.tiers.map((t) => t.id);
  const tier = validTiers.includes(payload.tier)
    ? payload.tier
    : (existing ? existing.tier : categoryOf(category).tier);

  const tags = Array.isArray(payload.tags)
    ? payload.tags.map((tag) => String(tag).trim()).filter(Boolean).slice(0, 12)
    : String(payload.tags || '')
      .split(/[,，\s]+/)
      .map((tag) => tag.trim())
      .filter(Boolean)
      .slice(0, 12);

  return {
    title: String(payload.title || '').trim().slice(0, 160) || '未命名条目',
    category,
    tier,
    tags,
    summary: String(payload.summary || '').trim().slice(0, 400),
    body: String(payload.body || '').slice(0, 20000),
    username: String(payload.username || '').trim().slice(0, 160),
    url: String(payload.url || '').trim().slice(0, 400),
  };
}

/* ------------------------------------------------------------------ 导出 */

function stamp() {
  const now = new Date(Date.now() + 8 * 3600 * 1000);
  return now.toISOString().slice(0, 10);
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildDoc(entries, scopeLabel) {
  const rows = entries
    .map((entry) => {
      const tags = (entry.tags || []).join('、');
      const extra = entry.category === 'vault'
        ? `<p><b>账号：</b>${escapeHtml(entry.username || '—')}<br/><b>密码：</b>（出于安全原因不导出，请在门户内查看）<br/><b>地址：</b>${escapeHtml(entry.url || '—')}</p>`
        : '';
      const body = (entry.body || '')
        .split(/\n/)
        .map((line) => `<p>${escapeHtml(line) || '&nbsp;'}</p>`)
        .join('');
      return `<div class="item">
<h2>${escapeHtml(entry.title)}</h2>
<p class="meta">${escapeHtml(entry.tier)} · ${escapeHtml(categoryOf(entry.category).name)}${tags ? ' · ' + escapeHtml(tags) : ''} · 更新于 ${escapeHtml(String(entry.updatedAt).slice(0, 10))}</p>
<p class="summary">${escapeHtml(entry.summary || '')}</p>
${extra}
${body}
</div>`;
    })
    .join('\n');

  return `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40">
<head>
<meta charset="utf-8"/>
<title>个人综合管理空间-${escapeHtml(scopeLabel)}</title>
<style>
@page { size: A4; margin: 2cm; }
body { font-family: "Microsoft YaHei", "SimSun", sans-serif; font-size: 11pt; color: #1f2937; line-height: 1.7; }
h1 { font-size: 18pt; margin: 0 0 4pt; }
h2 { font-size: 13pt; margin: 0 0 4pt; color: #111827; }
.sub { color: #6b7280; font-size: 9pt; margin-bottom: 18pt; }
.item { border-bottom: 1px solid #e5e7eb; padding: 10pt 0; }
.meta { color: #6b7280; font-size: 9pt; margin: 0 0 6pt; }
.summary { background: #f9fafb; padding: 6pt 8pt; border-left: 3px solid #cbd5e1; margin: 0 0 6pt; }
p { margin: 3pt 0; }
</style>
</head>
<body>
<h1>个人综合管理空间</h1>
<p class="sub">导出范围：${escapeHtml(scopeLabel)} · 共 ${entries.length} 条 · 生成于 ${stamp()}</p>
${rows}
</body>
</html>`;
}

function buildCsv(entries) {
  const header = ['保密等级', '分类', '标题', '标签', '摘要', '账号', '更新日期'];
  const escape = (value) => `"${String(value == null ? '' : value).replace(/"/g, '""').replace(/\r?\n/g, ' ')}"`;
  const lines = [header.map(escape).join(',')];
  entries.forEach((entry) => {
    lines.push([
      entry.tier,
      categoryOf(entry.category).name,
      entry.title,
      (entry.tags || []).join('、'),
      entry.summary,
      entry.category === 'vault' ? entry.username : '',
      String(entry.updatedAt).slice(0, 10),
    ].map(escape).join(','));
  });
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

function buildMarkdown(entries, scopeLabel) {
  const parts = [`# 个人综合管理空间`, '', `> 导出范围：${scopeLabel} · 共 ${entries.length} 条 · 生成于 ${stamp()}`, ''];
  db.meta.tiers.forEach((tier) => {
    const group = entries.filter((entry) => entry.tier === tier.id);
    if (group.length === 0) return;
    parts.push(`## ${tier.name}（${group.length}）`, '');
    group.forEach((entry) => {
      parts.push(`### ${entry.title}`, '');
      parts.push(`- 分类：${categoryOf(entry.category).name}`);
      if ((entry.tags || []).length) parts.push(`- 标签：${entry.tags.join('、')}`);
      parts.push(`- 更新：${String(entry.updatedAt).slice(0, 10)}`);
      if (entry.summary) parts.push('', `> ${entry.summary}`);
      if (entry.category === 'vault') {
        parts.push('', `- 账号：${entry.username || '—'}`, `- 密码：已加密，仅在门户内查看`, `- 地址：${entry.url || '—'}`);
      } else if (entry.body) {
        parts.push('', entry.body);
      }
      parts.push('', '---', '');
    });
  });
  return parts.join('\n');
}

function buildBackup(entries) {
  return JSON.stringify({
    exportedAt: new Date().toISOString(),
    note: '密码字段不参与导出备份',
    meta: db.meta,
    entries: entries.map(publicEntry),
  }, null, 2);
}

/* ------------------------------------------------------------------ 静态资源 */

const STATIC_FILES = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/index.html': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/styles.css': { file: 'styles.css', type: 'text/css; charset=utf-8' },
  '/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
};

function serveStatic(res, pathname) {
  const item = STATIC_FILES[pathname];
  if (!item) {
    sendText(res, 404, 'Not Found');
    return;
  }
  fs.readFile(path.join(PUBLIC_DIR, item.file), (err, data) => {
    if (err) {
      sendText(res, 500, '资源读取失败');
      return;
    }
    res.writeHead(200, {
      'Content-Type': item.type,
      'Content-Length': data.length,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'SAMEORIGIN',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy':
        "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'",
    });
    res.end(data);
  });
}

/* ------------------------------------------------------------------ 路由 */

function sessionPayload() {
  return {
    authed: true,
    stats: statsOf(db.entries),
    meta: { tiers: db.meta.tiers, categories: db.meta.categories },
    services: [
      { id: 'nextcloud', name: 'Nextcloud 私有云盘', url: process.env.NEXTCLOUD_URL || '', hint: '文件、文档协同' },
      { id: 'gitea', name: 'Gitea 代码托管', url: process.env.GITEA_URL || '', hint: '设计与代码资料' },
    ],
  };
}

async function handleLogin(req, res) {
  const ip = clientIp(req);
  const guard = guardState(ip);
  if (guard.locked) {
    sendJson(res, 429, { error: `尝试过于频繁，请 ${guard.retryAfter} 秒后重试` });
    return;
  }

  const body = await readBody(req);
  if (!verifyPassword(body.password)) {
    registerFailure(ip);
    sendJson(res, 401, { error: '访问密码不正确' });
    return;
  }

  loginGuards.delete(ip);
  const sid = crypto.randomBytes(32).toString('hex');
  sessions.set(sid, { createdAt: Date.now(), lastSeen: Date.now() });

  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL / 1000)}`);
  sendJson(res, 200, sessionPayload());
}

function handleExport(res, query) {
  const ids = (query.get('ids') || '').split(',').map((id) => id.trim()).filter(Boolean);
  const entries = ids.length > 0
    ? db.entries.filter((entry) => ids.includes(entry.id))
    : (query.get('scope') === 'all' ? db.entries.slice() : filteredEntries(query));
  const scopeLabel = ids.length > 0
    ? '指定条目'
    : (query.get('scope') === 'all'
      ? '全部条目'
      : [query.get('tier'), query.get('category'), query.get('q')].filter(Boolean).join(' / ') || '当前视图');
  const format = query.get('format') || 'doc';
  const nameBase = `个人综合管理空间-${stamp()}`;
  const asciiName = `personal-portal-${stamp()}`;

  let payload = '';
  let type = 'application/octet-stream';
  let ext = 'doc';

  if (format === 'csv') {
    payload = buildCsv(entries);
    type = 'text/csv; charset=utf-8';
    ext = 'csv';
  } else if (format === 'md') {
    payload = buildMarkdown(entries, scopeLabel);
    type = 'text/markdown; charset=utf-8';
    ext = 'md';
  } else if (format === 'json') {
    payload = buildBackup(entries);
    type = 'application/json; charset=utf-8';
    ext = 'json';
  } else {
    payload = buildDoc(entries, scopeLabel);
    type = 'application/msword; charset=utf-8';
    ext = 'doc';
  }

  const body = Buffer.from(payload, 'utf8');
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'Content-Disposition': `attachment; filename="${asciiName}.${ext}"; filename*=UTF-8''${encodeURIComponent(`${nameBase}.${ext}`)}`,
  });
  res.end(body);
}

async function handleEntries(req, res, url) {
  const segments = url.pathname.split('/').filter(Boolean); // api, entries, :id, reveal

  if (req.method === 'GET' && segments.length === 2) {
    const list = filteredEntries(url.searchParams).map(publicEntry);
    sendJson(res, 200, { entries: list, stats: statsOf(filteredEntries(url.searchParams)) });
    return;
  }

  if (req.method === 'POST' && segments.length === 2) {
    const body = await readBody(req);
    const now = new Date().toISOString();

    if (body.id) {
      const existing = db.entries.find((entry) => entry.id === body.id);
      if (!existing) {
        sendJson(res, 404, { error: '条目不存在' });
        return;
      }
      Object.assign(existing, normalizeEntry(body, existing));
      if (typeof body.secret === 'string' && body.secret.length > 0) {
        existing.secret = encryptSecret(body.secret);
      }
      if (body.clearSecret === true) {
        existing.secret = '';
      }
      existing.updatedAt = now;
      persist();
      sendJson(res, 200, { entry: publicEntry(existing) });
      return;
    }

    const entry = {
      id: `e-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
      ...normalizeEntry(body, null),
      secret: typeof body.secret === 'string' && body.secret.length > 0 ? encryptSecret(body.secret) : '',
      updatedAt: now,
    };
    db.entries.push(entry);
    persist();
    sendJson(res, 201, { entry: publicEntry(entry) });
    return;
  }

  if (req.method === 'DELETE' && segments.length === 3) {
    const id = decodeURIComponent(segments[2]);
    const index = db.entries.findIndex((entry) => entry.id === id);
    if (index === -1) {
      sendJson(res, 404, { error: '条目不存在' });
      return;
    }
    db.entries.splice(index, 1);
    persist();
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === 'POST' && segments.length === 4 && segments[3] === 'reveal') {
    const id = decodeURIComponent(segments[2]);
    const entry = db.entries.find((item) => item.id === id);
    if (!entry) {
      sendJson(res, 404, { error: '条目不存在' });
      return;
    }
    sendJson(res, 200, { secret: decryptSecret(entry.secret) });
    return;
  }

  sendJson(res, 405, { error: '不支持的操作' });
}

async function handleImport(req, res) {
  const body = await readBody(req);
  const incoming = Array.isArray(body.entries) ? body.entries : [];
  if (incoming.length === 0) {
    sendJson(res, 400, { error: '备份文件为空或格式不正确' });
    return;
  }

  let added = 0;
  incoming.forEach((raw) => {
    const entry = {
      id: `e-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}-${added}`,
      ...normalizeEntry(raw, null),
      secret: '',
      updatedAt: new Date().toISOString(),
    };
    db.entries.push(entry);
    added += 1;
  });
  persist();
  sendJson(res, 200, { imported: added, stats: statsOf(db.entries) });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');

  try {
    if (url.pathname === '/api/health') {
      sendJson(res, 200, { ok: true });
      return;
    }

    if (url.pathname === '/api/session' && req.method === 'GET') {
      const session = currentSession(req);
      if (!session) {
        sendJson(res, 200, { authed: false });
        return;
      }
      sendJson(res, 200, sessionPayload());
      return;
    }

    if (url.pathname === '/api/login' && req.method === 'POST') {
      await handleLogin(req, res);
      return;
    }

    if (url.pathname === '/api/logout' && req.method === 'POST') {
      const sid = parseCookies(req.headers.cookie)[SESSION_COOKIE];
      if (sid) sessions.delete(sid);
      res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
      sendJson(res, 200, { ok: true });
      return;
    }

    // 以下接口均需登录
    if (!currentSession(req)) {
      if (url.pathname.startsWith('/api/')) {
        sendJson(res, 401, { error: '登录状态已失效，请重新登录' });
        return;
      }
    }

    if (url.pathname === '/api/entries' || url.pathname.startsWith('/api/entries/')) {
      await handleEntries(req, res, url);
      return;
    }

    if (url.pathname === '/api/export' && req.method === 'GET') {
      handleExport(res, url.searchParams);
      return;
    }

    if (url.pathname === '/api/import' && req.method === 'POST') {
      await handleImport(req, res);
      return;
    }

    if (url.pathname.startsWith('/api/')) {
      sendJson(res, 404, { error: '接口不存在' });
      return;
    }

    serveStatic(res, url.pathname);
  } catch (err) {
    if (!res.headersSent) {
      sendJson(res, 400, { error: err.message || '请求处理失败' });
    }
  }
});

initStore();

server.listen(PORT, HOST, () => {
  console.log(`personal portal listening on http://${HOST}:${PORT}`);
});

process.on('SIGTERM', () => {
  server.close(() => process.exit(0));
});
