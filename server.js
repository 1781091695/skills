const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const PORT = parseInt(process.env.PORT || '8000', 10);
const DATA_ROOT = process.env.DATA_DIR || path.join(process.env.TMPDIR || '/tmp', 'private-cloud-data');
const USERNAME = process.env.CLOUD_USER || 'admin';
const PASSWORD = process.env.CLOUD_PASS || 'Cloud@2026';

const app = express();
app.use(express.json({ limit: '25mb' }));

function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
}

const FILES_DIR = path.join(DATA_ROOT, 'files');
const DOCS_DIR = path.join(DATA_ROOT, 'documents');
const REPOS_DIR = path.join(DATA_ROOT, 'repositories');
[FILES_DIR, DOCS_DIR, REPOS_DIR].forEach(ensureDir);

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const sessions = new Map();

function newSession() {
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, { created: Date.now() });
  return token;
}

function clearExpired() {
  const now = Date.now();
  for (const [t, s] of sessions) {
    if (now - s.created > SESSION_TTL_MS) sessions.delete(t);
  }
}

function auth(req, res, next) {
  clearExpired();
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '')
    || (req.query.token || '');
  if (token && sessions.has(token)) {
    req.token = token;
    return next();
  }
  return res.status(401).json({ error: 'unauthorized' });
}

app.post('/api/login', (req, res) => {
  const { username, password } = req.body || {};
  if (username === USERNAME && password === PASSWORD) {
    const token = newSession();
    return res.json({ token, username });
  }
  return res.status(401).json({ error: 'invalid credentials' });
});

app.get('/api/me', auth, (req, res) => {
  res.json({ username: USERNAME });
});

function safeJoin(base, name) {
  const target = path.normalize(path.join(base, name));
  if (!target.startsWith(base)) return null;
  return target;
}

app.get('/api/files', auth, (req, res) => {
  const list = readDir(FILES_DIR);
  res.json({ files: list });
});

function readDir(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).map(d => {
    const full = path.join(dir, d.name);
    const stat = fs.statSync(full);
    return {
      name: d.name,
      size: stat.size,
      modified: stat.mtime.toISOString(),
      isDir: d.isDirectory()
    };
  });
}

app.post('/api/files', auth, (req, res) => {
  const { name, content } = req.body || {};
  if (!name || !/^[A-Za-z0-9._-]+$/.test(name)) {
    return res.status(400).json({ error: 'invalid file name' });
  }
  const target = safeJoin(FILES_DIR, name);
  if (!target) return res.status(400).json({ error: 'invalid path' });
  fs.writeFileSync(target, content || '');
  res.json({ ok: true, name });
});

app.get('/api/files/download', auth, (req, res) => {
  const name = req.query.name;
  if (!name) return res.status(400).json({ error: 'missing name' });
  const target = safeJoin(FILES_DIR, String(name));
  if (!target || !fs.existsSync(target)) return res.status(404).json({ error: 'not found' });
  res.download(target, name);
});

app.delete('/api/files', auth, (req, res) => {
  const name = req.body && req.body.name;
  if (!name) return res.status(400).json({ error: 'missing name' });
  const target = safeJoin(FILES_DIR, String(name));
  if (!target || !fs.existsSync(target)) return res.status(404).json({ error: 'not found' });
  fs.unlinkSync(target);
  res.json({ ok: true });
});

app.get('/api/documents', auth, (req, res) => {
  res.json({ documents: readDir(DOCS_DIR) });
});

app.get('/api/documents/content', auth, (req, res) => {
  const name = req.query.name;
  if (!name) return res.status(400).json({ error: 'missing name' });
  const target = safeJoin(DOCS_DIR, String(name));
  if (!target || !fs.existsSync(target)) return res.status(404).json({ error: 'not found' });
  res.json({ name, content: fs.readFileSync(target, 'utf8') });
});

app.post('/api/documents', auth, (req, res) => {
  let { name, content } = req.body || {};
  if (!name) return res.status(400).json({ error: 'missing name' });
  if (!name.endsWith('.md') && !name.endsWith('.txt')) name = name + '.md';
  if (!/^[A-Za-z0-9._-]+$/.test(name)) return res.status(400).json({ error: 'invalid name' });
  const target = safeJoin(DOCS_DIR, name);
  if (!target) return res.status(400).json({ error: 'invalid path' });
  fs.writeFileSync(target, content || '');
  res.json({ ok: true, name });
});

app.delete('/api/documents', auth, (req, res) => {
  const name = req.body && req.body.name;
  if (!name) return res.status(400).json({ error: 'missing name' });
  const target = safeJoin(DOCS_DIR, String(name));
  if (!target || !fs.existsSync(target)) return res.status(404).json({ error: 'not found' });
  fs.unlinkSync(target);
  res.json({ ok: true });
});

app.get('/api/repositories', auth, (req, res) => {
  const repos = readDir(REPOS_DIR).map(r => ({ ...r, files: readDir(path.join(REPOS_DIR, r.name)) }));
  res.json({ repositories: repos });
});

app.post('/api/repositories', auth, (req, res) => {
  const { name, description } = req.body || {};
  if (!name || !/^[A-Za-z0-9._-]+$/.test(name)) return res.status(400).json({ error: 'invalid repo name' });
  const target = safeJoin(REPOS_DIR, name);
  if (!target) return res.status(400).json({ error: 'invalid path' });
  if (fs.existsSync(target)) return res.status(409).json({ error: 'already exists' });
  ensureDir(target);
  fs.writeFileSync(path.join(target, 'README.md'), `# ${name}\n\n${description || ''}\n\nRepository hosted on this private cloud.\n`);
  fs.writeFileSync(path.join(target, '.gitignore'), 'node_modules/\n.env\n');
  res.json({ ok: true, name });
});

app.post('/api/repositories/commit', auth, (req, res) => {
  const { repo, path: relPath, content } = req.body || {};
  if (!repo || !relPath) return res.status(400).json({ error: 'missing repo/path' });
  const repoRoot = safeJoin(REPOS_DIR, repo);
  if (!repoRoot || !fs.existsSync(repoRoot)) return res.status(404).json({ error: 'repo not found' });
  const target = safeJoin(repoRoot, relPath);
  if (!target) return res.status(400).json({ error: 'invalid path' });
  ensureDir(path.dirname(target));
  fs.writeFileSync(target, content || '');
  res.json({ ok: true });
});

app.get('/api/stats', auth, (req, res) => {
  const sum = (dir) => readDir(dir).reduce((a, b) => a + b.size, 0);
  res.json({
    files: readDir(FILES_DIR).length,
    documents: readDir(DOCS_DIR).length,
    repositories: readDir(REPOS_DIR).length,
    storageBytes: sum(FILES_DIR) + sum(DOCS_DIR) + sum(REPOS_DIR)
  });
});

app.use(express.static(path.join(__dirname, 'public')));
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Private cloud portal listening on 0.0.0.0:${PORT}`);
});
