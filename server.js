/* 轻食记后端：静态托管 + 用户注册登录 + 每人独立数据（Supabase Postgres） */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = parseInt(process.env.PORT, 10) || 8000;
const SUPABASE_URL = (process.env.APP_DB_URL || process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SUPABASE_KEY = process.env.APP_DB_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
// 视觉识别模型（OpenAI 兼容接口），仅后端调用、前端不外显
const VISION_API_URL = (process.env.VISION_API_URL || 'https://open.bigmodel.cn/api/paas/v4').replace(/\/+$/, '');
const VISION_API_KEY = process.env.VISION_API_KEY || '';
const VISION_MODEL = process.env.VISION_MODEL || 'glm-4.6v-flash';

// 部署产物中静态文件在 public/ 下；本地开发时直接以项目根目录为静态目录
const PUBLIC_DIR = fs.existsSync(path.join(__dirname, 'public', 'index.html'))
  ? path.join(__dirname, 'public')
  : __dirname;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 6 * 1024 * 1024) { reject(new Error('body too large')); req.destroy(); return; }
      data += chunk;
    });
    req.on('end', () => {
      try { resolve(data ? JSON.parse(data) : {}); } catch (e) { reject(new Error('invalid json')); }
    });
    req.on('error', reject);
  });
}

// 与边缘函数保持一致：PBKDF2-SHA256（WebCrypto），本地与线上共用同一套账号数据
async function hashPassword(password, salt) {
  const key = await crypto.webcrypto.subtle.importKey('raw', Buffer.from(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.webcrypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: Buffer.from(salt), iterations: 100000, hash: 'SHA-256' },
    key,
    256
  );
  return Buffer.from(bits).toString('hex');
}

function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ============ 视觉识别 / 文字估算（调用 OpenAI 兼容的多模态模型） ============
const UNITS = ['克', '个', '颗', '份', '碗', '杯', '片', '块', '勺', '串', '根', '瓣', '只', '盒', '袋', '瓶', '罐'];
const ITEM_FORMAT = '只返回 JSON 数组，不要 markdown 代码块、不要任何解释文字。每项格式：'
  + '{"name":"食物中文名","grams":估计该份重量克数,"kcal":该份总热量千卡,"p":蛋白质克,"c":碳水克,"f":脂肪克,'
  + '"unit":"最自然的计量单位，从 ' + UNITS.join('/') + ' 中选一个","unitGrams":1个该单位的大约克数}。';

async function callModel(messages) {
  const resp = await fetch(VISION_API_URL + '/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + VISION_API_KEY },
    body: JSON.stringify({ model: VISION_MODEL, messages, max_tokens: 1000, temperature: 0.1 })
  });
  if (!resp.ok) {
    const t = await resp.text().catch(() => '');
    throw new Error('HTTP ' + resp.status + (t ? ' ' + t.slice(0, 150) : ''));
  }
  const data = await resp.json();
  return (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || '';
}

function parseItems(text) {
  const m = String(text).match(/\[[\s\S]*\]/);
  if (!m) throw new Error('模型返回格式异常');
  const arr = JSON.parse(m[0]);
  if (!Array.isArray(arr)) throw new Error('返回不是数组');
  return arr.filter(it => it && it.name).map(it => ({
    name: String(it.name),
    grams: Math.max(0, Math.round(Number(it.grams) || 0)),
    kcal: Math.max(0, Math.round(Number(it.kcal) || 0)),
    p: Math.max(0, Math.round(Number(it.p) || 0)),
    c: Math.max(0, Math.round(Number(it.c) || 0)),
    f: Math.max(0, Math.round(Number(it.f) || 0)),
    unit: UNITS.includes(String(it.unit)) ? String(it.unit) : '克',
    unitGrams: Number(it.unitGrams) > 0 ? Math.round(Number(it.unitGrams)) : 0
  }));
}

async function recognizeFood(imageDataUrl) {
  const prompt = '你是专业的营养师和食物识别专家。仔细观察这张图片，识别其中实际可见的食物或食材。'
    + ITEM_FORMAT
    + '要求：只识别图片中真实可见的食物，不要猜测或补充；按分量从多到少排序，最多 6 项；若无食物则返回 []。';
  return parseItems(await callModel([{ role: 'user', content: [
    { type: 'text', text: prompt },
    { type: 'image_url', image_url: { url: imageDataUrl } }
  ] }]));
}

async function estimateFood(description) {
  const prompt = '你是专业的营养师。用户描述了一份食物：「' + description + '」。请把它拆成其中实际包含的食物或食材并估算营养。'
    + ITEM_FORMAT
    + '要求：只拆分用户提到的食物，不要补充未提及的配料；按分量从多到少排序，最多 6 项。';
  return parseItems(await callModel([{ role: 'user', content: prompt }]));
}

// ============ Supabase PostgREST 访问层 ============
async function sb(method, table, opts = {}) {
  const { query = '', body, prefer } = opts;
  const url = `${SUPABASE_URL}/rest/v1/${table}${query ? '?' + query : ''}`;
  const headers = {
    'apikey': SUPABASE_KEY,
    'Authorization': 'Bearer ' + SUPABASE_KEY,
    'Content-Type': 'application/json'
  };
  if (prefer) headers['Prefer'] = prefer;
  const res = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`db ${method} ${table}: ${res.status} ${text.slice(0, 200)}`);
  }
  const ct = res.headers.get('content-type') || '';
  return ct.includes('json') ? await res.json() : null;
}

async function authUser(req) {
  const h = req.headers['authorization'] || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  if (!token) return null;
  const sess = await sb('GET', 'sessions', { query: 'token=eq.' + encodeURIComponent(token) + '&select=user_id' });
  if (!sess || !sess.length) return null;
  const users = await sb('GET', 'users', { query: 'id=eq.' + sess[0].user_id + '&select=id,username' });
  return users && users.length ? users[0] : null;
}

async function handleApi(req, res, pathname) {
  const body = (req.method === 'POST' || req.method === 'PUT') ? await readBody(req) : {};

  if (pathname === '/api/register' && req.method === 'POST') {
    const username = String(body.username || '').trim();
    const password = String(body.password || '');
    if (!/^[\w一-龥-]{2,20}$/.test(username)) return sendJson(res, 400, { error: '用户名需为 2-20 位中英文、数字或下划线' });
    if (password.length < 6) return sendJson(res, 400, { error: '密码至少 6 位' });
    const existing = await sb('GET', 'users', { query: 'username=eq.' + encodeURIComponent(username) + '&select=id' });
    if (existing && existing.length) return sendJson(res, 409, { error: '用户名已被注册' });
    const salt = crypto.randomBytes(16).toString('hex');
    const inserted = await sb('POST', 'users', {
      body: { username, pass_hash: await hashPassword(password, salt), salt, created_at: Date.now() },
      prefer: 'return=representation'
    });
    const user = inserted && inserted[0];
    const token = crypto.randomBytes(24).toString('hex');
    await sb('POST', 'sessions', { body: { token, user_id: user.id, created_at: Date.now() } });
    return sendJson(res, 200, { token, username });
  }

  if (pathname === '/api/login' && req.method === 'POST') {
    const username = String(body.username || '').trim();
    const password = String(body.password || '');
    const users = await sb('GET', 'users', { query: 'username=eq.' + encodeURIComponent(username) + '&select=id,username,pass_hash,salt' });
    const user = users && users[0];
    if (!user || !safeEqual(await hashPassword(password, user.salt), user.pass_hash)) {
      return sendJson(res, 401, { error: '用户名或密码错误' });
    }
    const token = crypto.randomBytes(24).toString('hex');
    await sb('POST', 'sessions', { body: { token, user_id: user.id, created_at: Date.now() } });
    return sendJson(res, 200, { token, username: user.username });
  }

  if (pathname === '/api/logout' && req.method === 'POST') {
    const h = req.headers['authorization'] || '';
    const token = h.startsWith('Bearer ') ? h.slice(7) : '';
    if (token) await sb('DELETE', 'sessions', { query: 'token=eq.' + encodeURIComponent(token) });
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === '/api/me' && req.method === 'GET') {
    const user = await authUser(req);
    if (!user) return sendJson(res, 401, { error: '未登录' });
    return sendJson(res, 200, { username: user.username });
  }

  if (pathname === '/api/data' && req.method === 'GET') {
    const user = await authUser(req);
    if (!user) return sendJson(res, 401, { error: '未登录' });
    const rows = await sb('GET', 'user_data', { query: 'user_id=eq.' + user.id + '&select=json,updated_at' });
    const row = rows && rows[0];
    return sendJson(res, 200, { data: row ? JSON.parse(row.json) : null, updated_at: row ? row.updated_at : 0 });
  }

  if (pathname === '/api/data' && req.method === 'PUT') {
    const user = await authUser(req);
    if (!user) return sendJson(res, 401, { error: '未登录' });
    if (typeof body.data !== 'object' || body.data === null) return sendJson(res, 400, { error: '数据格式错误' });
    const json = JSON.stringify(body.data);
    if (json.length > 5 * 1024 * 1024) return sendJson(res, 400, { error: '数据过大' });
    await sb('POST', 'user_data', {
      query: 'on_conflict=user_id',
      body: { user_id: user.id, json, updated_at: Date.now() },
      prefer: 'resolution=merge-duplicates'
    });
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === '/api/recognize' && req.method === 'POST') {
    const user = await authUser(req);
    if (!user) return sendJson(res, 401, { error: '未登录' });
    const image = String(body.image || '');
    if (!image) return sendJson(res, 400, { error: '缺少图片' });
    if (image.length > 2 * 1024 * 1024) return sendJson(res, 400, { error: '图片过大' });
    if (!VISION_API_KEY) return sendJson(res, 503, { error: '识别服务未配置' });
    try {
      const items = await recognizeFood(image);
      return sendJson(res, 200, { items });
    } catch (e) {
      console.error('recognize error:', e.message);
      return sendJson(res, 500, { error: '识别失败：' + e.message });
    }
  }

  if (pathname === '/api/estimate' && req.method === 'POST') {
    const user = await authUser(req);
    if (!user) return sendJson(res, 401, { error: '未登录' });
    const text = String(body.text || '').trim();
    if (!text) return sendJson(res, 400, { error: '缺少描述' });
    if (text.length > 200) return sendJson(res, 400, { error: '描述过长' });
    if (!VISION_API_KEY) return sendJson(res, 503, { error: '识别服务未配置' });
    try {
      const items = await estimateFood(text);
      return sendJson(res, 200, { items });
    } catch (e) {
      console.error('estimate error:', e.message);
      return sendJson(res, 500, { error: '估算失败：' + e.message });
    }
  }

  return sendJson(res, 404, { error: 'not found' });
}

function serveStatic(req, res, pathname) {
  if (pathname === '/') pathname = '/index.html';
  const filePath = path.normalize(path.join(PUBLIC_DIR, pathname));
  if (!filePath.startsWith(PUBLIC_DIR)) { res.writeHead(403); res.end('Forbidden'); return; }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      fs.readFile(path.join(PUBLIC_DIR, 'index.html'), (e2, html) => {
        if (e2) { res.writeHead(404); res.end('Not Found'); return; }
        res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' });
        res.end(html);
      });
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const isHtml = ext === '.html';
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': isHtml ? 'no-store' : 'public, max-age=300'
    });
    res.end(data);
  });
}

async function main() {
  const server = http.createServer(async (req, res) => {
    const pathname = decodeURIComponent((req.url || '/').split('?')[0])
      .replace(/^\/functions\/v1\/app(?=\/|$)/, '') || '/';
    try {
      if (pathname.startsWith('/api/')) {
        await handleApi(req, res, pathname);
      } else if (req.method === 'GET') {
        serveStatic(req, res, pathname);
      } else {
        res.writeHead(405); res.end('Method Not Allowed');
      }
    } catch (e) {
      console.error('api error:', e.message);
      sendJson(res, 500, { error: '服务器内部错误' });
    }
  });
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`qingshiji listening on 0.0.0.0:${PORT}`);
  });
}

main().catch((e) => {
  console.error('startup failed:', e);
  process.exit(1);
});
