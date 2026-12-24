'use strict';
/**
 * magpie-tavern —— 零依赖本地服务
 * 作用：
 *   1. 托管 public/ 下的中文前端
 *   2. /api/chat  把浏览器请求转发给 Magpie（或任意 OpenAI 兼容端点），SSE 流式回传
 *   3. /api/config 读写 config.json
 *   4. provider = mock 时本地生成演示回复，不联网即可跑通全链路
 */
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const PUB = path.join(ROOT, 'public');
const CFG_FILE = path.join(ROOT, 'config.json');
const PORT = Number(process.env.PORT || process.argv[2] || 8787);
const APP_VERSION = (() => {
  try { return fs.readFileSync(path.join(ROOT, '..', 'VERSION'), 'utf8').trim(); }
  catch (e) { return '0.0.0'; }
})();

const DEFAULTS = {
  provider: 'magpie',
  baseURL: 'http://127.0.0.1:8080/v1',
  chatPath: '/chat/completions',
  apiKey: '',
  model: '',
  modelIfEmpty: 'auto',
  extraHeaders: {},
  stream: true,
  temperature: 0.9,
  topP: 0.95,
  maxTokens: 4096,
  outWords: '1200',
  presencePenalty: 0.3,
  frequencyPenalty: 0.3,
  contextTokens: 65536,
  scanDepth: 4,
  wiRecursive: true,
  systemExtra: ''
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8'
};

function readCfg() {
  let disk = {};
  try { disk = JSON.parse(fs.readFileSync(CFG_FILE, 'utf8')); } catch (e) { disk = {}; }
  return Object.assign({}, DEFAULTS, disk);
}

function saveCfg(patch) {
  const next = Object.assign(readCfg(), patch || {});
  fs.writeFileSync(CFG_FILE, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

function json(res, obj, code = 200) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length });
  res.end(body);
}

function readBody(req, limit = 24 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (e) { reject(new Error('JSON 解析失败：' + e.message)); }
    });
    req.on('error', reject);
  });
}

function num(v, fb) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fb;
}

/* ---------------- 静态资源 ---------------- */

function serveStatic(res, pathname, method) {
  if (method !== 'GET' && method !== 'HEAD') return json(res, { error: 'method not allowed' }, 405);
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const full = path.normalize(path.join(PUB, rel));
  if (!full.startsWith(PUB)) return json(res, { error: 'forbidden' }, 403);
  fs.stat(full, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('404 未找到：' + rel);
    }
    const ext = path.extname(full).toLowerCase();
    if (ext === '.html') {
      // 给静态资源加上 mtime 版本号，避免浏览器缓存住旧版前端
      const stamp = (rel) => {
        try { return Math.round(fs.statSync(path.join(PUB, rel)).mtimeMs).toString(36); } catch (e) { return '0'; }
      };
      let html = fs.readFileSync(full, 'utf8');
      html = html
        .replace('./app.js', './app.js?v=' + stamp('app.js'))
        .replace('./style.css', './style.css?v=' + stamp('style.css'));
      const body = Buffer.from(html, 'utf8');
      res.writeHead(200, {
        'Content-Type': MIME['.html'],
        'Content-Length': body.length,
        'Cache-Control': 'no-store'
      });
      return res.end(body);
    }
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': 'no-cache'
    });
    if (method === 'HEAD') return res.end();
    fs.createReadStream(full).pipe(res);
  });
}

/* ---------------- 上游调用 ---------------- */

function targetUrl(base, chatPath) {
  const b = String(base || '').replace(/\/+$/, '');
  let p = String(chatPath || '/chat/completions');
  if (!p.startsWith('/')) p = '/' + p;
  return b + p;
}

async function listModels(cfg, overrides) {
  const o = overrides || {};
  const base = String(o.baseURL || cfg.baseURL || '').replace(/\/+$/, '');
  const key = o.apiKey !== undefined && o.apiKey !== '' ? o.apiKey : cfg.apiKey;
  const headers = Object.assign({}, cfg.extraHeaders || {});
  if (key) headers['Authorization'] = 'Bearer ' + key;
  const r = await fetch(base + '/models', { headers, signal: AbortSignal.timeout(8000) });
  const text = await r.text();
  if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + text.slice(0, 200));
  let j = null;
  try { j = JSON.parse(text); } catch (e) { throw new Error('返回的不是 JSON'); }
  const raw = (j && (j.data || j.models)) || j || [];
  const arr = Array.isArray(raw) ? raw : [];
  return arr
    .map((m) => {
      if (typeof m === 'string') return { id: m, owned_by: '' };
      return {
        id: String(m.id || m.name || m.model || ''),
        owned_by: String(m.owned_by || m.provider || m.vendor || m.ownedBy || '')
      };
    })
    .filter((m) => m.id);
}

async function modelsRoute(res, body) {
  const cfg = readCfg();
  const provider = body.provider || cfg.provider;
  if (provider === 'mock') {
    return json(res, { ok: true, models: [{ id: 'magpie-mock', owned_by: '本地演示' }] });
  }
  try {
    const models = await listModels(cfg, body);
    return json(res, { ok: true, models });
  } catch (e) {
    return json(res, { ok: false, error: String(e.message || e), baseURL: cfg.baseURL }, 502);
  }
}

/* ---------------- 备份到磁盘 ---------------- */

// 数据目录在程序目录的上一层（大文件夹里按内容分了类）
const DATA_ROOT = path.resolve(ROOT, '..');
const SAVE_DIRS = {
  card: '02-角色卡',
  worldbook: '03-世界书',
  chat: '04-对话记录',
  preset: '05-预设',
  backup: '06-备份'
};
const BACKUP_DIR = path.join(DATA_ROOT, SAVE_DIRS.backup);

function backup(res, body) {
  try {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const text = JSON.stringify(body, null, 2);
    const file = path.join(BACKUP_DIR, 'tavern-' + stamp + '.json');
    fs.writeFileSync(file, text, 'utf8');
    fs.writeFileSync(path.join(BACKUP_DIR, 'latest.json'), text, 'utf8');
    const files = fs.readdirSync(BACKUP_DIR).filter((f) => f.startsWith('tavern-')).sort();
    while (files.length > 50) {
      try { fs.unlinkSync(path.join(BACKUP_DIR, files.shift())); } catch (e) { break; }
    }
    return json(res, { ok: true, file: path.relative(DATA_ROOT, file), size: text.length, count: files.length });
  } catch (e) {
    return json(res, { ok: false, error: String(e.message || e) }, 500);
  }
}

function listBackups(res) {
  try {
    if (!fs.existsSync(BACKUP_DIR)) return json(res, { ok: true, dir: path.relative(DATA_ROOT, BACKUP_DIR), files: [] });
    const files = fs.readdirSync(BACKUP_DIR)
      .filter((f) => f.endsWith('.json'))
      .map((f) => {
        const st = fs.statSync(path.join(BACKUP_DIR, f));
        return { name: f, size: st.size, mtime: st.mtimeMs };
      })
      .sort((a, b) => b.mtime - a.mtime);
    return json(res, { ok: true, dir: path.relative(DATA_ROOT, BACKUP_DIR), files });
  } catch (e) {
    return json(res, { ok: false, error: String(e.message || e) }, 500);
  }
}

function safeFileName(s) {
  return String(s || '未命名')
    .replace(/[\\/:*?"<>|\r\n]/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 120) || '未命名';
}

function saveToDisk(res, body) {
  try {
    const kind = String(body.kind || 'chat');
    const sub = SAVE_DIRS[kind] || SAVE_DIRS.chat;
    const dir = path.join(DATA_ROOT, sub);
    fs.mkdirSync(dir, { recursive: true });
    let name = safeFileName(body.name || ('未命名-' + Date.now() + '.txt'));
    if (!/\.[a-z0-9]{1,8}$/i.test(name)) name += kind === 'card' || kind === 'preset' || kind === 'worldbook' ? '.json' : '.md';
    let file = path.join(dir, name);
    // 同名不覆盖：加 (2)(3)
    let i = 2;
    while (fs.existsSync(file)) {
      const ext = path.extname(name);
      const base = name.slice(0, name.length - ext.length);
      file = path.join(dir, base + '(' + i + ')' + ext);
      i++;
    }
    fs.writeFileSync(file, String(body.content == null ? '' : body.content), 'utf8');
    return json(res, { ok: true, path: path.relative(DATA_ROOT, file), dir: sub });
  } catch (e) {
    return json(res, { ok: false, error: String(e.message || e) }, 500);
  }
}

function saveBinaryToDisk(res, body) {
  try {
    const kind = String(body.kind || 'card');
    const sub = SAVE_DIRS[kind] || SAVE_DIRS.card;
    const dir = path.join(DATA_ROOT, sub);
    fs.mkdirSync(dir, { recursive: true });
    let name = safeFileName(body.name || ('card-' + Date.now() + '.png'));
    let file = path.join(dir, name);
    let i = 2;
    while (fs.existsSync(file)) {
      const ext = path.extname(name);
      const base = name.slice(0, name.length - ext.length);
      file = path.join(dir, base + '(' + i + ')' + ext);
      i++;
    }
    fs.writeFileSync(file, Buffer.from(String(body.contentBase64 || ''), 'base64'));
    return json(res, { ok: true, path: path.relative(DATA_ROOT, file), dir: sub });
  } catch (e) {
    return json(res, { ok: false, error: String(e.message || e) }, 500);
  }
}

async function ping(res, body) {
  const cfg = readCfg();
  const provider = body.provider || cfg.provider;
  if (provider === 'mock') return json(res, { ok: true, detail: '本地演示模型，无需联网' });
  const base = body.baseURL || cfg.baseURL;
  const key = body.apiKey !== undefined && body.apiKey !== '' ? body.apiKey : cfg.apiKey;
  const headers = Object.assign({}, cfg.extraHeaders || {});
  if (key) headers['Authorization'] = 'Bearer ' + key;
  const url = String(base || '').replace(/\/+$/, '') + '/models';
  const t0 = Date.now();
  try {
    const r = await fetch(url, { headers, signal: AbortSignal.timeout(8000) });
    const text = await r.text();
    let names = [];
    try {
      const j = JSON.parse(text);
      const list = j.data || j.models || j;
      if (Array.isArray(list)) names = list.map((m) => (typeof m === 'string' ? m : (m.id || m.name))).filter(Boolean).slice(0, 40);
    } catch (e) { /* 非 JSON 也算连通 */ }
    return json(res, { ok: r.ok, status: r.status, ms: Date.now() - t0, models: names, raw: r.ok ? undefined : text.slice(0, 600) });
  } catch (e) {
    return json(res, { ok: false, error: String(e.message || e), url });
  }
}

async function chat(res, body) {
  const cfg = readCfg();
  const provider = body.provider || cfg.provider || 'magpie';
  if (provider === 'mock') return mockStream(res, body);

  const base = body.baseURL || cfg.baseURL;
  if (!base) return json(res, { error: '未配置 baseURL，请在设置里填写 Magpie 的地址' }, 400);

  const url = targetUrl(base, body.chatPath || cfg.chatPath);
  const key = body.apiKey !== undefined && body.apiKey !== '' ? body.apiKey : cfg.apiKey;
  const model = body.model !== undefined ? body.model : cfg.model;
  const stream = body.stream !== false;

  const payload = {
    messages: Array.isArray(body.messages) ? body.messages : [],
    stream,
    temperature: num(body.temperature, cfg.temperature),
    top_p: num(body.topP, cfg.topP),
    max_tokens: num(body.maxTokens, cfg.maxTokens),
    presence_penalty: num(body.presencePenalty, cfg.presencePenalty),
    frequency_penalty: num(body.frequencyPenalty, cfg.frequencyPenalty)
  };

  // 关键：model 留空 => 不发送 model 字段，交给 Magpie 路由决定用哪个模型
  if (model && String(model).trim() !== '') payload.model = String(model).trim();
  else if (cfg.modelIfEmpty && String(cfg.modelIfEmpty).trim() !== '' && String(cfg.modelIfEmpty).trim() !== 'auto') {
    payload.model = String(cfg.modelIfEmpty).trim();
  }

  if (body.extra && typeof body.extra === 'object') {
    for (const k of Object.keys(body.extra)) payload[k] = body.extra[k];
  }

  const headers = Object.assign({ 'Content-Type': 'application/json' }, cfg.extraHeaders || {}, body.extraHeaders || {});
  if (key) headers['Authorization'] = 'Bearer ' + key;

  const ctrl = new AbortController();
  res.on('close', () => ctrl.abort());

  let upstream;
  try {
    upstream = await fetch(url, { method: 'POST', headers, body: JSON.stringify(payload), signal: ctrl.signal });
  } catch (e) {
    if (ctrl.signal.aborted) return;
    return json(res, { error: '连接 Magpie 失败：' + (e.message || e), url }, 502);
  }

  if (!upstream.ok) {
    const t = await upstream.text().catch(() => '');
    return json(res, { error: '上游返回 ' + upstream.status, detail: t.slice(0, 2000), url }, 502);
  }

  const ct = (upstream.headers.get('content-type') || '').toLowerCase();

  // 上游忽略了 stream，直接给 JSON：拆成 SSE 让前端只走一条解析路径
  if (ct.includes('application/json')) {
    const raw = await upstream.text();
    let content = '';
    try {
      const j = JSON.parse(raw);
      content = j?.choices?.[0]?.message?.content ?? j?.choices?.[0]?.text ?? j?.content ?? j?.response ?? '';
    } catch (e) { content = raw; }
    res.writeHead(200, sseHeaders());
    if (content) res.write('data: ' + JSON.stringify({ model: j && j.model, choices: [{ delta: { content } }] }) + '\n\n');
    res.write('data: [DONE]\n\n');
    return res.end();
  }

  if (!ct.includes('text/event-stream') && !ct.includes('text/plain')) {
    const raw = await upstream.text().catch(() => '');
    return json(res, { error: '无法识别的上游响应类型：' + ct, detail: raw.slice(0, 1500) }, 502);
  }

  res.writeHead(200, sseHeaders());
  try {
    for await (const chunk of upstream.body) {
      res.write(Buffer.from(chunk));
    }
  } catch (e) {
    if (!ctrl.signal.aborted) {
      res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: '\n\n[连接中断：' + (e.message || e) + ']' } }] }) + '\n\n');
    }
  }
  res.end();
}

function sseHeaders() {
  return {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  };
}

/* ---------------- 本地演示模型 ---------------- */

function mockReply(body) {
  const msgs = Array.isArray(body.messages) ? body.messages : [];
  const lastUser = [...msgs].reverse().find((m) => m.role === 'user');
  const sys = msgs.find((m) => m.role === 'system');
  const nameMatch = (sys?.content || '').match(/你将扮演「(.+?)」/);
  const name = nameMatch ? nameMatch[1] : '旅伴';
  const q = (lastUser?.content || '……').slice(0, 60);
  return (
    `（烛火在窗棂上跳了一下，${name}把手里的杯子放下，抬眼看过来。）\n\n` +
    `你说的「${q}」——我听见了，一个字都没漏。\n\n` +
    `「那就坐下说吧。」${name}把椅子往你这边推了推，声音压得很低，像是怕惊动夜色里的什么东西，` +
    `「从这里走出去的人，要么带着答案，要么什么都不会剩。」\n\n` +
    `你现在看到的是 **本地演示模型 Magpie-Mock** 的输出。把设置里的 provider 改成 magpie，` +
    `填上地址和密钥，同样的输入就会由 Magpie 路由到的真实模型来接。`
  );
}

function mockStream(res, body) {
  res.writeHead(200, sseHeaders());
  const text = mockReply(body);
  const chars = [...text];
  let i = 0;
  const timer = setInterval(() => {
    if (i >= chars.length) {
      clearInterval(timer);
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }
    const piece = chars.slice(i, i + 3).join('');
    i += 3;
    res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: piece } }] }) + '\n\n');
  }, 16);
  res.on('close', () => clearInterval(timer));
}

/* ---------------- 路由 ---------------- */

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  try {
    if (u.pathname === '/api/config' && req.method === 'GET') return json(res, readCfg());
    if (u.pathname === '/api/config' && req.method === 'POST') return json(res, saveCfg(await readBody(req)));
    if (u.pathname === '/api/ping' && req.method === 'POST') return ping(res, await readBody(req));
    if (u.pathname === '/api/models' && req.method === 'POST') return await modelsRoute(res, await readBody(req));
    if (u.pathname === '/api/backup' && req.method === 'POST') return backup(res, await readBody(req));
    if (u.pathname === '/api/backup' && req.method === 'GET') return listBackups(res);
    if (u.pathname === '/api/save' && req.method === 'POST') { const b = await readBody(req); return b.contentBase64 ? saveBinaryToDisk(res, b) : saveToDisk(res, b); }
    if (u.pathname === '/api/chat' && req.method === 'POST') return await chat(res, await readBody(req));
    if (u.pathname === '/api/health') return json(res, { ok: true, port: PORT, version: APP_VERSION });
    if (u.pathname === '/api/version' && req.method === 'GET') return json(res, { version: APP_VERSION });
    return serveStatic(res, u.pathname, req.method);
  } catch (e) {
    if (!res.headersSent) return json(res, { error: String(e.message || e) }, 500);
    try { res.end(); } catch (_) { /* ignore */ }
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log('');
  console.log('  喜鹊酒馆 / magpie-tavern 已启动');
  console.log('  本机地址: http://127.0.0.1:' + PORT);
  console.log('  配置文件: ' + CFG_FILE);
  console.log('  当前上游: ' + readCfg().provider + '  ' + (readCfg().baseURL || ''));
  console.log('');
});

// 额外监听 80：方便直接敲 127.0.0.1 也能进（端口被占用就静默跳过）
const ALIAS_PORT = Number(process.env.ALIAS_PORT || 80);
if (ALIAS_PORT && ALIAS_PORT !== PORT) {
  const handler = server.listeners('request')[0];
  const alias = http.createServer((req, res) => handler(req, res));
  alias.on('error', (e) => {
    console.log('  (可选) 别名端口 ' + ALIAS_PORT + ' 不可用：' + (e.code || e.message) + '，用 http://127.0.0.1:' + PORT + ' 即可');
  });
  alias.listen(ALIAS_PORT, '127.0.0.1', () => {
    console.log('  别名地址: http://127.0.0.1  (端口 ' + ALIAS_PORT + ')');
  });
}
