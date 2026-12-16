// 轻食记后端 API（Qoder Sites Edge Function）
// 通过 PostgREST 访问 Supabase；连接信息由站点 Secret 注入，不写入源码。

const DB_URL = (Deno.env.get('APP_DB_URL') || '').replace(/\/+$/, '');
const DB_KEY = Deno.env.get('APP_DB_SERVICE_KEY') || '';
// 默认接智谱 GLM-4.6V-Flash（免费）；只需在站点设置里提供 APP_VISION_API_KEY
const VISION_API_URL = (Deno.env.get('APP_VISION_API_URL') || 'https://open.bigmodel.cn/api/paas/v4').replace(/\/+$/, '');
const VISION_API_KEY = Deno.env.get('APP_VISION_API_KEY') || '';
const VISION_MODEL = Deno.env.get('APP_VISION_MODEL') || 'glm-4.6v-flash';
// 主模型被限流（智谱 1305）时依次尝试的备用免费视觉模型
const VISION_MODELS = Array.from(new Set([VISION_MODEL, 'glm-4v-flash'].filter(Boolean)));

const MAX_BODY = 6 * 1024 * 1024;
const MAX_DATA_JSON = 5 * 1024 * 1024;
const MAX_IMAGE = 2 * 1024 * 1024;
const USERNAME_RE = /^[\w一-龥-]{2,20}$/;
const encoder = new TextEncoder();

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

// 网关会把逻辑名 app 换成物理函数名 app-d{32位十六进制}，两种前缀都要支持
function routeOf(request: Request): string {
  const pathname = new URL(request.url).pathname;
  return pathname.replace(/^\/(?:functions\/v1\/)?app(?:-d[0-9a-f]{32})?(?=\/|$)/, '') || '/';
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (text.length > MAX_BODY) throw new HttpError(413, '数据过大');
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    throw new HttpError(400, '请求格式错误');
  }
}

async function sb(
  method: string,
  table: string,
  opts: { query?: string; body?: unknown; prefer?: string } = {},
): Promise<any> {
  const { query = '', body, prefer } = opts;
  const res = await fetch(`${DB_URL}/rest/v1/${table}${query ? '?' + query : ''}`, {
    method,
    headers: {
      apikey: DB_KEY,
      Authorization: 'Bearer ' + DB_KEY,
      'Content-Type': 'application/json',
      ...(prefer ? { Prefer: prefer } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`db ${method} ${table}: ${res.status} ${text.slice(0, 200)}`);
  }
  const ct = res.headers.get('content-type') || '';
  return ct.includes('json') ? await res.json() : null;
}

function randomHex(bytes: number): string {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return Array.from(arr).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function hashPassword(password: string, salt: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: encoder.encode(salt), iterations: 100000, hash: 'SHA-256' },
    key,
    256,
  );
  return Array.from(new Uint8Array(bits)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function authUser(request: Request): Promise<{ id: number; username: string } | null> {
  const header = request.headers.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) return null;
  const sess = await sb('GET', 'sessions', { query: 'token=eq.' + encodeURIComponent(token) + '&select=user_id' });
  if (!sess || !sess.length) return null;
  const users = await sb('GET', 'users', { query: 'id=eq.' + sess[0].user_id + '&select=id,username' });
  return users && users.length ? users[0] : null;
}

const UNITS = ['克', '个', '颗', '份', '碗', '杯', '片', '块', '勺', '串', '根', '瓣', '只', '盒', '袋', '瓶', '罐'];

function parseItems(text: string) {
  const matched = String(text).match(/\[[\s\S]*\]/);
  if (!matched) throw new Error('model response has no json array');
  const arr = JSON.parse(matched[0]);
  if (!Array.isArray(arr)) throw new Error('model response is not an array');
  return arr.filter((it: any) => it && it.name).map((it: any) => ({
    name: String(it.name),
    grams: Math.max(0, Math.round(Number(it.grams) || 0)),
    kcal: Math.max(0, Math.round(Number(it.kcal) || 0)),
    p: Math.max(0, Math.round(Number(it.p) || 0)),
    c: Math.max(0, Math.round(Number(it.c) || 0)),
    f: Math.max(0, Math.round(Number(it.f) || 0)),
    unit: UNITS.includes(String(it.unit)) ? String(it.unit) : '克',
    unitGrams: Number(it.unitGrams) > 0 ? Math.round(Number(it.unitGrams)) : 0,
  }));
}

async function askModel(messages: unknown[]): Promise<string> {
  let lastError = '';
  for (const model of VISION_MODELS) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const resp = await fetch(VISION_API_URL + '/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + VISION_API_KEY },
        body: JSON.stringify({ model, messages, max_tokens: 1000, temperature: 0.1 }),
        signal: AbortSignal.timeout(30000),
      });
      if (resp.ok) {
        const data = await resp.json();
        return String(data?.choices?.[0]?.message?.content || '');
      }
      const text = await resp.text().catch(() => '');
      lastError = `model ${model} HTTP ${resp.status} ${text.slice(0, 300)}`;
      // 429 限流：等待后重试同一模型；404 模型不可用：直接换下一个模型；其余错误视为配置问题
      if (resp.status === 429) {
        if (attempt === 0) await new Promise((r) => setTimeout(r, 1200));
        continue;
      }
      if (resp.status === 404) break;
      throw new Error(lastError);
    }
  }
  throw new Error(lastError || 'model request failed');
}

const ITEM_FORMAT = '只返回 JSON 数组，不要 markdown 代码块、不要任何解释文字。每项格式：'
  + '{"name":"食物中文名","grams":估计该份重量克数,"kcal":该份总热量千卡,"p":蛋白质克,"c":碳水克,"f":脂肪克,'
  + '"unit":"最自然的计量单位，从 ' + UNITS.join('/') + ' 中选一个","unitGrams":1个该单位的大约克数}。';

async function recognizeFood(imageDataUrl: string) {
  const prompt = '你是专业的营养师和食物识别专家。仔细观察这张图片，识别其中实际可见的食物或食材。'
    + ITEM_FORMAT
    + '要求：只识别图片中真实可见的食物，不要猜测或补充；按分量从多到少排序，最多 6 项；若无食物则返回 []。';
  const text = await askModel([{
    role: 'user',
    content: [
      { type: 'text', text: prompt },
      { type: 'image_url', image_url: { url: imageDataUrl } },
    ],
  }]);
  return parseItems(text);
}

async function estimateFood(description: string) {
  const prompt = '你是专业的营养师。用户描述了一份食物：「' + description + '」。请把它拆成其中实际包含的食物或食材并估算营养。'
    + ITEM_FORMAT
    + '要求：只拆分用户提到的食物，不要补充未提及的配料；按分量从多到少排序，最多 6 项。';
  return parseItems(await askModel([{ role: 'user', content: prompt }]));
}

function aiFailure(e: unknown): Response {
  const msg = e instanceof Error ? e.message : String(e);
  console.error('ai error:', msg);
  const busy = msg.includes('HTTP 429');
  return json({ error: busy ? '识别服务繁忙，请稍后重试' : '识别失败，请稍后重试' }, busy ? 503 : 502);
}

async function handle(request: Request, route: string): Promise<Response> {
  const method = request.method;
  const isPost = method === 'POST';
  const body = (isPost || method === 'PUT') ? await readJson(request) : {};

  if (route === '/api/register') {
    if (!isPost) return json({ error: 'method not allowed' }, 405);
    const username = String(body.username || '').trim();
    const password = String(body.password || '');
    if (!USERNAME_RE.test(username)) return json({ error: '用户名需为 2-20 位中英文、数字或下划线' }, 400);
    if (password.length < 6) return json({ error: '密码至少 6 位' }, 400);
    const existing = await sb('GET', 'users', { query: 'username=eq.' + encodeURIComponent(username) + '&select=id' });
    if (existing && existing.length) return json({ error: '用户名已被注册' }, 409);
    const salt = randomHex(16);
    const inserted = await sb('POST', 'users', {
      body: { username, pass_hash: await hashPassword(password, salt), salt, created_at: Date.now() },
      prefer: 'return=representation',
    });
    const user = inserted && inserted[0];
    const token = randomHex(24);
    await sb('POST', 'sessions', { body: { token, user_id: user.id, created_at: Date.now() } });
    return json({ token, username });
  }

  if (route === '/api/login') {
    if (!isPost) return json({ error: 'method not allowed' }, 405);
    const username = String(body.username || '').trim();
    const password = String(body.password || '');
    const users = await sb('GET', 'users', { query: 'username=eq.' + encodeURIComponent(username) + '&select=id,username,pass_hash,salt' });
    const user = users && users[0];
    if (!user || !safeEqual(await hashPassword(password, user.salt), user.pass_hash)) {
      return json({ error: '用户名或密码错误' }, 401);
    }
    const token = randomHex(24);
    await sb('POST', 'sessions', { body: { token, user_id: user.id, created_at: Date.now() } });
    return json({ token, username: user.username });
  }

  if (route === '/api/logout') {
    if (!isPost) return json({ error: 'method not allowed' }, 405);
    const header = request.headers.get('authorization') || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (token) await sb('DELETE', 'sessions', { query: 'token=eq.' + encodeURIComponent(token) });
    return json({ ok: true });
  }

  if (route === '/api/me') {
    if (method !== 'GET') return json({ error: 'method not allowed' }, 405);
    const user = await authUser(request);
    if (!user) return json({ error: '未登录' }, 401);
    return json({ username: user.username });
  }

  if (route === '/api/data') {
    if (method === 'GET') {
      const user = await authUser(request);
      if (!user) return json({ error: '未登录' }, 401);
      const rows = await sb('GET', 'user_data', { query: 'user_id=eq.' + user.id + '&select=json,updated_at' });
      const row = rows && rows[0];
      return json({ data: row ? JSON.parse(row.json) : null, updated_at: row ? row.updated_at : 0 });
    }
    if (method === 'PUT') {
      const user = await authUser(request);
      if (!user) return json({ error: '未登录' }, 401);
      if (typeof body.data !== 'object' || body.data === null) return json({ error: '数据格式错误' }, 400);
      const payload = JSON.stringify(body.data);
      if (payload.length > MAX_DATA_JSON) return json({ error: '数据过大' }, 400);
      await sb('POST', 'user_data', {
        query: 'on_conflict=user_id',
        body: { user_id: user.id, json: payload, updated_at: Date.now() },
        prefer: 'resolution=merge-duplicates',
      });
      return json({ ok: true });
    }
    return json({ error: 'method not allowed' }, 405);
  }

  if (route === '/api/recognize') {
    if (!isPost) return json({ error: 'method not allowed' }, 405);
    const user = await authUser(request);
    if (!user) return json({ error: '未登录' }, 401);
    const image = String(body.image || '');
    if (!image) return json({ error: '缺少图片' }, 400);
    if (image.length > MAX_IMAGE) return json({ error: '图片过大' }, 400);
    if (!VISION_API_KEY || !VISION_API_URL) return json({ error: '识别服务未配置' }, 503);
    try {
      return json({ items: await recognizeFood(image) });
    } catch (e) {
      return aiFailure(e);
    }
  }

  if (route === '/api/estimate') {
    if (!isPost) return json({ error: 'method not allowed' }, 405);
    const user = await authUser(request);
    if (!user) return json({ error: '未登录' }, 401);
    const text = String(body.text || '').trim();
    if (!text) return json({ error: '缺少描述' }, 400);
    if (text.length > 200) return json({ error: '描述过长' }, 400);
    if (!VISION_API_KEY || !VISION_API_URL) return json({ error: '识别服务未配置' }, 503);
    try {
      return json({ items: await estimateFood(text) });
    } catch (e) {
      return aiFailure(e);
    }
  }

  return json({ error: 'not found' }, 404);
}

export async function handler(request: Request): Promise<Response> {
  try {
    if (!DB_URL || !DB_KEY) return json({ error: '服务未配置' }, 503);
    return await handle(request, routeOf(request));
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    console.error('api error:', e instanceof Error ? e.message : String(e));
    return json({ error: '服务器内部错误' }, 500);
  }
}

Deno.serve(handler);
