/* 轻食记 - 饮食热量记录 PWA */
(function () {
  'use strict';

  // ============ 数据层 ============
  const LS_KEY = 'qsj_data_v1';
  const DEFAULT_SETTINGS = {
    budget: 2000, carb: 250, protein: 100, fat: 67, bmr: 0,
    sex: 'male', age: '', height: '', weight: '', goal: 'keep', activity: '1.375',
    apiUrl: '', apiKey: '', apiModel: ''
  };
  const MEALS = [
    { key: 'breakfast', name: '早餐', icon: '🍳', ratio: 0.30 },
    { key: 'lunch', name: '午餐', icon: '🍜', ratio: 0.40 },
    { key: 'dinner', name: '晚餐', icon: '🍲', ratio: 0.30 },
    { key: 'snack', name: '加餐', icon: '🍎', ratio: 0 }
  ];

  let state = load();

  function load() {
    try {
      const raw = localStorage.getItem(LS_KEY);
      if (raw) {
        const d = JSON.parse(raw);
        d.settings = Object.assign({}, DEFAULT_SETTINGS, d.settings || {});
        d.days = d.days || {};
        d.customFoods = d.customFoods || [];
        return d;
      }
    } catch (e) { /* ignore */ }
    return { settings: Object.assign({}, DEFAULT_SETTINGS), days: {}, customFoods: [] };
  }
  function save() {
    localStorage.setItem(LS_KEY, JSON.stringify(state));
    scheduleSync();
  }

  // ============ 工具（须先于其他顶层调用定义） ============
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));
  const round = (n) => Math.round(n);

  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(t._timer);
    t._timer = setTimeout(() => t.classList.remove('show'), 1800);
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }

  // ============ 账号与云同步 ============
  const TOKEN_KEY = 'qsj_token';
  const GUEST_KEY = 'qsj_guest';
  let currentUser = null;
  let syncTimer = null;

  function getToken() { return localStorage.getItem(TOKEN_KEY) || ''; }
  function isGuest() { return localStorage.getItem(GUEST_KEY) === '1'; }

  // 部署到 Qoder Sites 时接口挂在边缘函数下；本地 server.js 同样接受该前缀
  const API_BASE = '/functions/v1/app';

  async function api(path, method, body) {
    const resp = await fetch(API_BASE + path, {
      method,
      headers: Object.assign({ 'Content-Type': 'application/json' },
        getToken() ? { 'Authorization': 'Bearer ' + getToken() } : {}),
      body: body ? JSON.stringify(body) : undefined
    });
    if (resp.status === 401 && getToken()) {
      // 会话失效，回到登录页
      localStorage.removeItem(TOKEN_KEY);
      showAuth();
      throw new Error('登录已过期，请重新登录');
    }
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data.error || ('请求失败 ' + resp.status));
    return data;
  }

  function scheduleSync() {
    if (!getToken()) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      api('/api/data', 'PUT', { data: state }).catch(() => {});
    }, 800);
  }

  function showAuth() {
    $('#auth-screen').classList.remove('hidden');
  }
  function hideAuth() {
    $('#auth-screen').classList.add('hidden');
  }

  let authMode = 'login';
  function setAuthMode(mode) {
    authMode = mode;
    $$('#auth-tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === mode));
    $('#auth-password2-row').style.display = mode === 'register' ? 'block' : 'none';
    $('#auth-submit').textContent = mode === 'register' ? '注 册' : '登 录';
    $('#auth-error').textContent = '';
  }
  $$('#auth-tabs button').forEach(b => b.addEventListener('click', () => setAuthMode(b.dataset.tab)));

  async function doAuth() {
    const username = $('#auth-username').value.trim();
    const password = $('#auth-password').value;
    const errEl = $('#auth-error');
    errEl.textContent = '';
    if (!username || !password) { errEl.textContent = '请输入用户名和密码'; return; }
    if (authMode === 'register' && password !== $('#auth-password2').value) {
      errEl.textContent = '两次输入的密码不一致'; return;
    }
    $('#auth-submit').disabled = true;
    try {
      const res = await api(authMode === 'register' ? '/api/register' : '/api/login', 'POST', { username, password });
      localStorage.setItem(TOKEN_KEY, res.token);
      localStorage.removeItem(GUEST_KEY);
      currentUser = res.username;
      await pullServerData();
      hideAuth();
      render();
      toast('欢迎，' + res.username);
    } catch (e) {
      errEl.textContent = e.message;
    } finally {
      $('#auth-submit').disabled = false;
    }
  }
  $('#auth-submit').addEventListener('click', doAuth);
  $('#auth-password').addEventListener('keydown', (e) => { if (e.key === 'Enter') doAuth(); });
  $('#auth-password2').addEventListener('keydown', (e) => { if (e.key === 'Enter') doAuth(); });

  $('#auth-guest').addEventListener('click', () => {
    localStorage.setItem(GUEST_KEY, '1');
    hideAuth(); render();
    toast('本地模式：数据仅保存在本设备');
  });

  async function pullServerData() {
    try {
      const res = await api('/api/data', 'GET');
      if (res.data && typeof res.data === 'object') {
        state = {
          settings: Object.assign({}, DEFAULT_SETTINGS, res.data.settings || {}),
          days: res.data.days || {},
          customFoods: res.data.customFoods || []
        };
        localStorage.setItem(LS_KEY, JSON.stringify(state));
      } else {
        // 服务器无数据：把本机数据同步上去
        scheduleSync();
      }
    } catch (e) { /* 离线时保持本地数据 */ }
  }

  async function initAuth() {
    if (isGuest()) { hideAuth(); render(); return; }
    if (!getToken()) { showAuth(); return; }
    try {
      const me = await api('/api/me', 'GET');
      currentUser = me.username;
      await pullServerData();
      hideAuth();
      render();
    } catch (e) {
      // api() 已处理 401；其他错误（如离线）也用本地数据进入
      if (getToken()) { hideAuth(); render(); }
    }
  }

  $('#btn-logout').addEventListener('click', async () => {
    try { await api('/api/logout', 'POST', {}); } catch (e) {}
    localStorage.removeItem(TOKEN_KEY);
    currentUser = null;
    closeSheet();
    showAuth();
  });
  $('#btn-gologin').addEventListener('click', () => {
    closeSheet();
    setAuthMode('login');
    showAuth();
  });

  function dateKey(d) {
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function dayData(key) {
    if (!state.days[key]) {
      state.days[key] = { meals: { breakfast: [], lunch: [], dinner: [], snack: [] }, exercise: [] };
    }
    const dd = state.days[key];
    MEALS.forEach(m => { if (!dd.meals[m.key]) dd.meals[m.key] = []; });
    if (!dd.exercise) dd.exercise = [];
    return dd;
  }

  let curDate = new Date();
  let curMeal = 'breakfast';

  // ============ 工具 ============
  const EMOJI_MAP = [
    // 甜点烘焙（放在「蛋」「面」等通用词之前）
    [/蛋挞/, '🥧'], [/蛋糕|甜点|慕斯|布丁/, '🍰'], [/三明治/, '🥪'], [/面包|吐司|贝果/, '🍞'],
    [/饼干|曲奇/, '🍪'], [/巧克力/, '🍫'], [/冰淇淋|雪糕/, '🍦'], [/糖果/, '🍬'],
    [/爆米花/, '🍿'], [/月饼/, '🥮'], [/甜甜圈/, '🍩'],
    // 奶类与玉米（放在「牛」「米」等通用词之前）
    [/奶茶/, '🧋'], [/奶酪|芝士|干酪/, '🧀'], [/牛奶|酸奶|奶|豆浆/, '🥛'], [/玉米/, '🌽'],
    // 主食
    [/燕麦|麦片|谷物|粥|杂粮/, '🥣'], [/面|粉|拉面|米线|馄饨|云吞/, '🍜'], [/饭|米/, '🍚'],
    [/饺/, '🥟'], [/包子|小笼|馒头|花卷/, '🥟'], [/饼|烧饼|煎饼|卷饼/, '🫓'],
    [/汉堡/, '🍔'], [/披萨/, '🍕'], [/寿司/, '🍣'], [/薯条|薯片/, '🍟'], [/年糕/, '🍡'],
    // 蛋类（须在「鸡」之前）
    [/蛋/, '🥚'],
    // 肉禽
    [/鸡|鸭|鹅/, '🍗'], [/牛|羊/, '🥩'], [/猪|肉|排骨|培根|火腿|香肠|腊/, '🥓'],
    // 水产
    [/虾/, '🦐'], [/蟹/, '🦀'], [/鱼|鲑|鳕|鲈|带|三文鱼|金枪鱼/, '🐟'],
    [/鱿鱼|墨鱼/, '🦑'], [/贝|蛤|扇贝|牡蛎|生蚝/, '🦪'], [/龙虾/, '🦞'],
    // 水果
    [/蓝莓/, '🫐'], [/草莓/, '🍓'], [/樱桃|车厘子/, '🍒'], [/葡萄|提子/, '🍇'],
    [/西瓜|哈密瓜|甜瓜/, '🍉'], [/香蕉/, '🍌'], [/苹果/, '🍎'], [/橙|橘|柚|柑/, '🍊'],
    [/柠檬/, '🍋'], [/桃|杏/, '🍑'], [/梨/, '🍐'], [/菠萝|凤梨/, '🍍'],
    [/猕猴桃|奇异果/, '🥝'], [/芒果/, '🥭'], [/牛油果/, '🥑'], [/椰子/, '🥥'],
    // 蔬菜
    [/西兰花|花菜|菜花/, '🥦'], [/番茄|西红柿/, '🍅'], [/土豆|马铃薯/, '🥔'],
    [/红薯|地瓜|紫薯/, '🍠'], [/胡萝卜/, '🥕'], [/蘑菇|香菇|金针菇|菌/, '🍄'],
    [/茄子/, '🍆'], [/黄瓜|青瓜/, '🥒'], [/辣椒|青椒|彩椒/, '🌶️'], [/洋葱/, '🧅'],
    [/南瓜/, '🎃'], [/生菜|菠菜|白菜|青菜|油麦|韭菜|沙拉|蔬菜|菜/, '🥬'],
    // 奶豆
    [/豆腐|豆干|腐竹|千张|豆/, '🫘'],
    // 饮品
    [/咖啡|拿铁|美式/, '☕'], [/茶/, '🍵'], [/可乐|雪碧|汽水|饮料|汁/, '🥤'],
    [/啤酒/, '🍺'], [/红酒|葡萄酒/, '🍷'], [/酒/, '🍶'],
    // 坚果与汤
    [/坚果|花生|核桃|杏仁|腰果|瓜子|松子|开心果/, '🥜'], [/汤/, '🍲']
  ];
  function foodEmoji(name) {
    for (const [re, e] of EMOJI_MAP) if (re.test(name)) return e;
    return '🍽️';
  }

  // ============ 弹层 ============
  const mask = $('#mask');
  let openSheetEl = null;
  // 「更换食物」：借用添加食物弹层选一个食物，替换识别结果里的某一行
  let swapTarget = null;
  let swapOrigin = null;
  function openSheet(id) {
    closeSheet(true);
    openSheetEl = $(id);
    mask.classList.add('open');
    openSheetEl.classList.add('open');
  }
  function closeSheet(silent) {
    if (openSheetEl) openSheetEl.classList.remove('open');
    openSheetEl = null;
    if (!silent) mask.classList.remove('open');
    else mask.classList.remove('open');
  }
  function openSwap(apply) {
    swapOrigin = openSheetEl ? openSheetEl.id : null;
    openSheet('#sheet-add');
    swapTarget = apply;
    $('#add-title').textContent = '更换食物';
    $('#search-input').value = '';
    catFilter = '全部';
    renderCatTabs();
    renderFoodList();
    setTimeout(() => $('#search-input').focus(), 300);
  }
  function applySwap(food) {
    const apply = swapTarget;
    const origin = swapOrigin;
    swapTarget = null;
    swapOrigin = null;
    if (origin) openSheet('#' + origin);
    if (apply) apply(food);
    toast('已更换为 ' + food.name);
  }
  function cancelSwap() {
    const origin = swapOrigin;
    swapTarget = null;
    swapOrigin = null;
    if (origin) openSheet('#' + origin); else closeSheet();
  }
  mask.addEventListener('click', () => { if (swapTarget) cancelSwap(); else closeSheet(); });
  $$('[data-close]').forEach(b => b.addEventListener('click', () => { if (swapTarget) cancelSwap(); else closeSheet(); }));

  // ============ 渲染 ============
  function render() {
    renderWeek();
    renderSummary();
    renderMeals();
    renderExercise();
  }

  function renderWeek() {
    const ws = $('#weekstrip');
    ws.innerHTML = '';
    const labels = ['日', '一', '二', '三', '四', '五', '六'];
    const start = new Date(curDate);
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7)); // 周一开头
    const todayKey = dateKey(new Date());
    for (let i = 0; i < 7; i++) {
      const d = new Date(start);
      d.setDate(start.getDate() + i);
      const key = dateKey(d);
      const cell = document.createElement('div');
      cell.className = 'day-cell' + (key === todayKey ? ' today' : '') + (key === dateKey(curDate) ? ' selected' : '');
      cell.innerHTML = `<span class="day-label">${labels[d.getDay()]}</span><span class="day-dot">${d.getDate()}</span>`;
      cell.addEventListener('click', () => { curDate = new Date(d); render(); });
      ws.appendChild(cell);
    }
    const k = dateKey(curDate);
    $('#date-label').textContent = k === todayKey ? '今天' : (curDate.getMonth() + 1) + '月' + curDate.getDate() + '日';
  }

  function totals() {
    const dd = dayData(dateKey(curDate));
    let kcal = 0, p = 0, c = 0, f = 0;
    MEALS.forEach(m => dd.meals[m.key].forEach(it => { kcal += it.kcal; p += it.p; c += it.c; f += it.f; }));
    const ex = dd.exercise.reduce((s, e) => s + e.kcal, 0);
    return { kcal, p, c, f, ex };
  }

  // ============ 基础代谢与热量缺口 ============
  // Mifflin-St Jeor：男 BMR = 10w + 6.25h - 5a + 5；女 = 10w + 6.25h - 5a - 161
  function mifflin(w, h, a, sex) {
    return round(10 * w + 6.25 * h - 5 * a + (sex === 'male' ? 5 : -161));
  }
  function effectiveBMR() {
    const s = state.settings;
    if (s.bmr > 0) return round(s.bmr);
    const w = parseFloat(s.weight), h = parseFloat(s.height), a = parseFloat(s.age);
    if (w > 0 && h > 0 && a > 0) return mifflin(w, h, a, s.sex);
    return null;
  }
  // 市面通用：总消耗 TDEE = 基础代谢 × 活动系数 + 运动消耗；热量缺口 = TDEE − 饮食摄入
  function calcDeficit() {
    const bmr = effectiveBMR();
    if (!bmr) return null;
    const t = totals();
    const base = round(bmr * parseFloat(state.settings.activity || 1.375));
    const tdee = base + round(t.ex);
    return { bmr, base, exercise: round(t.ex), tdee, intake: round(t.kcal), deficit: tdee - round(t.kcal) };
  }

  function renderDeficitPill() {
    const btn = $('#btn-deficit');
    const d = calcDeficit();
    if (!d) {
      btn.classList.add('no-data');
      btn.innerHTML = '🔥 填写基础代谢，计算热量缺口 <span class="arrow">›</span>';
      return;
    }
    btn.classList.remove('no-data');
    btn.innerHTML = d.deficit >= 0
      ? `🔥 今日热量缺口 <b>${d.deficit}</b> 千卡 <span class="arrow">›</span>`
      : `🔥 今日热量盈余 <b>${-d.deficit}</b> 千卡 <span class="arrow">›</span>`;
  }

  $('#btn-deficit').addEventListener('click', () => {
    const d = calcDeficit();
    const body = $('#deficit-body');
    if (!d) {
      body.innerHTML = `<div class="deficit-tip">还没有基础代谢数据。请在 ⚙️ 设置中填写身高、体重、年龄（自动估算），或直接手动填写基础代谢。</div>
        <div style="height:14px"></div><button class="primary-btn" id="deficit-go-settings">去设置</button>`;
      body.querySelector('#deficit-go-settings').addEventListener('click', () => { openSettings(); });
      openSheet('#sheet-deficit');
      return;
    }
    const cls = d.deficit >= 300 && d.deficit <= 700 ? 'good' : (d.deficit > 0 ? 'warn' : 'bad');
    let verdict;
    if (d.deficit < 0) verdict = '今日为热量盈余，不利于减脂，可适当增加运动或减少摄入。';
    else if (d.deficit < 300) verdict = '缺口偏小，减脂速度较慢；可适当减少主食或增加运动。';
    else if (d.deficit <= 700) verdict = '缺口处于理想区间，保持！👍';
    else verdict = '缺口偏大，长期超过 1000 千卡可能掉肌肉、影响代谢，建议多吃一些优质蛋白。';
    body.innerHTML = `
      <div class="deficit-hero">
        <div class="num ${cls}">${d.deficit >= 0 ? d.deficit : '-' + (-d.deficit)}</div>
        <div class="lab">${d.deficit >= 0 ? '今日热量缺口（千卡）' : '今日热量盈余（千卡）'}</div>
      </div>
      <div class="deficit-formula">
        📐 计算公式（市面通用）：<br>
        维持消耗 = 基础代谢 <b>${d.bmr}</b> × 活动系数 <b>${state.settings.activity}</b> = <b>${d.base}</b> 千卡<br>
        总消耗 TDEE = 维持消耗 <b>${d.base}</b> + 运动消耗 <b>${d.exercise}</b> = <b>${d.tdee}</b> 千卡<br>
        热量缺口 = 总消耗 <b>${d.tdee}</b> − 饮食摄入 <b>${d.intake}</b> = <b>${d.deficit}</b> 千卡
      </div>
      <div class="deficit-tip">💡 减脂期推荐每日热量缺口 <b>300~500 千卡</b> 最优（约每周减脂 0.3~0.5 kg），不建议长期超过 1000 千卡。<br><br>${verdict}</div>`;
    openSheet('#sheet-deficit');
  });

  function renderSummary() {
    const s = state.settings;
    const t = totals();
    const remain = round(s.budget - t.kcal + t.ex);
    $('#sum-intake').textContent = round(t.kcal);
    $('#sum-exercise').textContent = round(t.ex);
    const rv = $('#ring-value');
    rv.textContent = Math.abs(remain);
    $('#ring-label').textContent = remain >= 0 ? '还可以吃(千卡)' : '已超出(千卡)';
    rv.classList.toggle('over', remain < 0);
    $('#ring-sub').textContent = '推荐预算 ' + s.budget;
    const pct = Math.min(1, Math.max(0, t.kcal / (s.budget + t.ex || 1)));
    const C = 389.5;
    const fg = $('#ring-fg');
    fg.style.strokeDashoffset = String(C * (1 - pct));
    fg.style.stroke = remain < 0 ? '#ff6b81' : '#00c16e';

    setMacro('carb', t.c, s.carb);
    setMacro('protein', t.p, s.protein);
    setMacro('fat', t.f, s.fat);
    renderDeficitPill();
  }
  function setMacro(key, val, target) {
    $('#bar-' + key).style.width = Math.min(100, (val / (target || 1)) * 100) + '%';
    $('#val-' + key).textContent = round(val) + ' / ' + target + '克';
  }

  function renderMeals() {
    const wrap = $('#meals');
    wrap.innerHTML = '';
    const dd = dayData(dateKey(curDate));
    MEALS.forEach(m => {
      const items = dd.meals[m.key];
      const kcal = items.reduce((s, i) => s + i.kcal, 0);
      const sug = m.ratio > 0 ? `建议 ${round(state.settings.budget * m.ratio * 0.85)} - ${round(state.settings.budget * m.ratio * 1.15)} 千卡` : '少量加餐更健康';
      const card = document.createElement('section');
      card.className = 'card';
      card.innerHTML = `
        <div class="meal-head">
          <div><span class="meal-name">${m.icon} ${m.name}</span><span class="meal-suggest">${sug}</span></div>
          <div class="meal-kcal">${round(kcal)} <span class="unit">千卡</span></div>
        </div>
        <div class="meal-foods"></div>
        <button class="meal-add" data-meal-add="${m.key}">+ 添加食物</button>`;
      const list = card.querySelector('.meal-foods');
      if (!items.length) {
        list.innerHTML = `<div class="meal-empty">还没有记录，点击下方添加</div>`;
      } else {
        items.forEach(it => {
          const row = document.createElement('div');
          row.className = 'food-item';
          row.innerHTML = `
            <div class="food-icon">${it.icon || foodEmoji(it.name)}</div>
            <div class="food-info">
              <div class="food-name">${escapeHtml(it.name)}</div>
              <div class="food-qty">${escapeHtml(it.qtyText)}</div>
            </div>
            <div class="food-kcal">${round(it.kcal)} <span class="unit">千卡</span></div>
            <button class="food-del" title="删除">✕</button>`;
          row.querySelector('.food-del').addEventListener('click', () => {
            dd.meals[m.key] = dd.meals[m.key].filter(x => x.id !== it.id);
            save(); render(); toast('已删除');
          });
          list.appendChild(row);
        });
      }
      wrap.appendChild(card);
    });
    $$('[data-meal-add]').forEach(b => b.addEventListener('click', () => openAdd(b.dataset.mealAdd)));
  }

  function renderExercise() {
    const dd = dayData(dateKey(curDate));
    const list = $('#exercise-list');
    list.innerHTML = '';
    $('#exercise-kcal').textContent = round(dd.exercise.reduce((s, e) => s + e.kcal, 0));
    dd.exercise.forEach(ex => {
      const row = document.createElement('div');
      row.className = 'food-item';
      row.innerHTML = `
        <div class="food-icon" style="background:#eef2ff">🏃</div>
        <div class="food-info"><div class="food-name">${escapeHtml(ex.name)}</div><div class="food-qty">${ex.mins > 0 ? ex.mins + ' 分钟' : '手动填写'}</div></div>
        <div class="food-kcal">-${round(ex.kcal)} <span class="unit">千卡</span></div>
        <button class="food-del">✕</button>`;
      row.querySelector('.food-del').addEventListener('click', () => {
        dd.exercise = dd.exercise.filter(x => x.id !== ex.id);
        save(); render();
      });
      list.appendChild(row);
    });
  }

  // ============ 添加食物 ============
  let catFilter = '全部';
  const CATS = ['全部', '主食', '肉蛋', '蔬菜', '水果', '奶豆', '零食饮料', '快餐', '⭐自定义'];

  function openAdd(meal) {
    curMeal = meal;
    swapTarget = null;
    const m = MEALS.find(x => x.key === meal);
    $('#add-title').textContent = '添加' + m.name;
    $('#search-input').value = '';
    $('#ai-estimate').innerHTML = '';
    renderCatTabs();
    renderFoodList();
    openSheet('#sheet-add');
    setTimeout(() => $('#search-input').focus(), 300);
  }

  function renderCatTabs() {
    const wrap = $('#cat-tabs');
    wrap.innerHTML = '';
    CATS.forEach(c => {
      const b = document.createElement('button');
      b.className = 'cat-tab' + (c === catFilter ? ' active' : '');
      b.textContent = c;
      b.addEventListener('click', () => { catFilter = c; renderCatTabs(); renderFoodList(); });
      wrap.appendChild(b);
    });
  }

  function allFoods() {
    return FOOD_DB.concat(state.customFoods.map(f => ({ ...f, cat: '⭐自定义' })));
  }

  function renderFoodList() {
    const q = $('#search-input').value.trim();
    const wrap = $('#food-list');
    wrap.innerHTML = '';
    let list = allFoods();
    if (catFilter !== '全部') list = list.filter(f => f.cat === catFilter);
    if (q) list = allFoods().filter(f => f.name.includes(q));
    if (!list.length) {
      wrap.innerHTML = `<div class="meal-empty">没有找到「${escapeHtml(q)}」</div>`;
    } else {
      list.forEach(f => {
        const row = document.createElement('div');
        row.className = 'db-item';
        row.innerHTML = `
          <div class="food-icon">${foodEmoji(f.name)}</div>
          <div class="food-info">
            <div class="food-name">${escapeHtml(f.name)}</div>
            <div class="food-qty">${f.unit === '克' ? '每100克' : '每' + f.unit + '(约' + f.grams + '克)'}</div>
          </div>
          <div class="db-kcal"><b>${f.kcal}</b> 千卡</div>`;
        row.addEventListener('click', () => (swapTarget ? applySwap(f) : openQty(f)));
        wrap.appendChild(row);
      });
    }
    if (q) {
      const b = document.createElement('button');
      b.className = 'meal-add';
      b.textContent = swapTarget
        ? `🤖 列表里没有「${q}」？让 AI 估算并直接更换`
        : `🤖 列表里没有「${q}」？让 AI 估算并加入列表`;
      b.addEventListener('click', () => runAiEstimate(q));
      wrap.appendChild(b);
    }
  }
  $('#search-input').addEventListener('input', () => {
    if (!swapTarget) $('#ai-estimate').innerHTML = '';
    renderFoodList();
  });

  // 列表里没有的食物：交给 AI 拆解估算，确认后存进自定义食物列表
  async function runAiEstimate(q) {
    const wrap = $('#ai-estimate');
    const swapping = !!swapTarget;
    const status = document.createElement('div');
    status.className = 'ai-tip';
    // 更换模式下目标行可能就渲染在这里，不能清空整个容器
    const say = (t) => {
      if (swapping) { status.textContent = t; wrap.appendChild(status); }
      else wrap.innerHTML = `<div class="ai-tip">${t}</div>`;
    };
    if (!getToken()) {
      say('AI 估算需登录账号后使用。');
      return;
    }
    say('AI 估算中…');
    try {
      const res = await api('/api/estimate', 'POST', { text: q });
      if (!res.items || !res.items.length) {
        say('AI 没能拆出食物，可换个说法再试。');
        return;
      }
      // AI 拆出的食材合并成一道菜，按菜名整体加入列表
      const merged = res.items.reduce((acc, it) => ({
        name: acc.name,
        grams: acc.grams + (it.grams || 0),
        kcal: acc.kcal + (it.kcal || 0),
        p: acc.p + (it.p || 0),
        c: acc.c + (it.c || 0),
        f: acc.f + (it.f || 0)
      }), { name: q, grams: 0, kcal: 0, p: 0, c: 0, f: 0 });
      if (res.items.length === 1) {
        merged.unit = res.items[0].unit;
        merged.unitGrams = res.items[0].unitGrams;
      }
      if (swapping) {
        status.remove();
        if (!swapTarget) { toast('已取消更换'); return; }
        const kk = merged.grams > 0 ? 100 / merged.grams : 0;
        applySwap({ name: q, kcal: merged.kcal * kk, p: merged.p * kk, c: merged.c * kk, f: merged.f * kk, unit: '克' });
        return;
      }
      renderRecogItems(wrap, [merged], {
        tip: 'AI 估算结果（数量和单位可改），加入列表后可直接搜索到：',
        btnText: '+ 加入列表',
        onAdd: (d, btn) => {
          state.customFoods.push({
            name: d.name, kcal: one(d.per100.kcal), p: one(d.per100.p), c: one(d.per100.c), f: one(d.per100.f),
            unit: '克', cat: '⭐自定义'
          });
          save();
          markAdded(btn, '✓ 已在列表');
          toast('已加入自定义食物');
          renderFoodList();
        }
      });
    } catch (err) {
      say(`⚠️ AI 估算失败（${escapeHtml(err.message)}）`);
    }
  }

  // ============ 数量选择 ============
  let qtyFood = null;
  function openQty(food) {
    qtyFood = food;
    $('#qty-icon').textContent = foodEmoji(food.name);
    $('#qty-name').textContent = food.name;
    $('#qty-base').textContent = `${food.kcal} 千卡 / 100克 · 蛋白质${food.p}g · 碳水${food.c}g · 脂肪${food.f}g`;
    $('#qty-unit').textContent = food.unit;
    const chips = $('#qty-chips');
    chips.innerHTML = '';
    if (food.unit === '克') {
      [50, 100, 150, 200, 300].forEach(g => {
        const b = document.createElement('button');
        b.className = 'qty-chip'; b.textContent = g + '克';
        b.addEventListener('click', () => { $('#qty-input').value = g; updateQtyResult(); markChip(b); });
        chips.appendChild(b);
      });
      $('#qty-input').value = 100;
    } else {
      [0.5, 1, 1.5, 2, 3].forEach(n => {
        const b = document.createElement('button');
        b.className = 'qty-chip'; b.textContent = n + food.unit;
        b.addEventListener('click', () => { $('#qty-input').value = n; updateQtyResult(); markChip(b); });
        chips.appendChild(b);
      });
      $('#qty-input').value = 1;
    }
    updateQtyResult();
    openSheet('#sheet-qty');
  }
  function markChip(btn) {
    $$('#qty-chips .qty-chip').forEach(c => c.classList.remove('active'));
    btn.classList.add('active');
  }
  function qtyGrams() {
    const v = parseFloat($('#qty-input').value) || 0;
    return qtyFood.unit === '克' ? v : v * qtyFood.grams;
  }
  function updateQtyResult() {
    const g = qtyGrams();
    const k = qtyFood.kcal * g / 100;
    $('#qty-result').innerHTML = `约 <b>${round(k)}</b> 千卡`;
  }
  $('#qty-input').addEventListener('input', () => {
    $$('#qty-chips .qty-chip').forEach(c => c.classList.remove('active'));
    updateQtyResult();
  });
  $('#qty-confirm').addEventListener('click', () => {
    const g = qtyGrams();
    if (g <= 0) { toast('请输入分量'); return; }
    addFoodEntry(curMeal, {
      name: qtyFood.name,
      kcal: qtyFood.kcal * g / 100, p: qtyFood.p * g / 100,
      c: qtyFood.c * g / 100, f: qtyFood.f * g / 100,
      qtyText: qtyFood.unit === '克' ? round(g) + '克' : (parseFloat($('#qty-input').value)) + qtyFood.unit + '(约' + round(g) + '克)'
    });
    closeSheet();
    toast('已加入' + MEALS.find(m => m.key === curMeal).name);
  });

  function addFoodEntry(meal, entry) {
    const dd = dayData(dateKey(curDate));
    dd.meals[meal].push(Object.assign({ id: Date.now() + Math.random().toString(16).slice(2), icon: foodEmoji(entry.name) }, entry));
    save(); render();
  }

  // ============ 自定义食物 ============
  $('#quick-text').addEventListener('click', () => {
    renderCustomList();
    openSheet('#sheet-custom');
  });
  $('#cf-save').addEventListener('click', () => {
    const name = $('#cf-name').value.trim();
    const kcal = parseFloat($('#cf-kcal').value);
    if (!name || !(kcal >= 0)) { toast('请填写名称和热量'); return; }
    const food = {
      name, kcal,
      p: parseFloat($('#cf-p').value) || 0,
      c: parseFloat($('#cf-c').value) || 0,
      f: parseFloat($('#cf-f').value) || 0,
      unit: '克', cat: '⭐自定义'
    };
    state.customFoods.push(food);
    save();
    $('#cf-name').value = $('#cf-kcal').value = $('#cf-p').value = $('#cf-c').value = $('#cf-f').value = '';
    toast('已保存到自定义食物');
    openQty(food);
  });
  function renderCustomList() {
    const wrap = $('#custom-list');
    if (!state.customFoods.length) { wrap.innerHTML = ''; return; }
    wrap.innerHTML = '<div class="section-title" style="margin-bottom:6px">我的自定义食物</div>';
    state.customFoods.forEach((f, i) => {
      const row = document.createElement('div');
      row.className = 'db-item';
      row.innerHTML = `
        <div class="food-icon">${foodEmoji(f.name)}</div>
        <div class="food-info"><div class="food-name">${escapeHtml(f.name)}</div></div>
        <div class="db-kcal"><b>${f.kcal}</b> 千卡</div>
        <button class="food-del">✕</button>`;
      row.querySelector('.food-del').addEventListener('click', () => {
        state.customFoods.splice(i, 1); save(); renderCustomList();
      });
      wrap.appendChild(row);
    });
  }

  // ============ 拍照识别 ============
  let photoDataUrl = null;
  const photoInput = $('#photo-input');
  const galleryInput = $('#photo-input-gallery');

  $('#quick-photo').addEventListener('click', () => {
    photoDataUrl = null;
    $('#photo-preview').style.display = 'none';
    $('#photo-placeholder').style.display = 'block';
    $('#recog-result').innerHTML = '';
    $('#ai-tip').textContent = '拍摄或选择食物照片后，将自动识别并估算热量';
    openSheet('#sheet-photo');
  });
  function onPhotoPicked(e) {
    const input = e.target;
    const file = input.files[0];
    if (!file) return;
    // 选完再清空：部分安卓 WebView 在 change 里立刻清空会让 FileReader 读不到文件
    const done = () => { input.value = ''; };
    const reader = new FileReader();
    reader.onerror = () => { done(); toast('图片读取失败，请换一张或直接拍照'); };
    reader.onload = () => {
      // 压缩图片，避免接口/存储过大
      const img = new Image();
      img.onerror = () => { done(); toast('这张图片无法解析，请换一张或直接拍照'); };
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const scale = Math.min(1, 900 / Math.max(img.width, img.height));
        canvas.width = img.width * scale;
        canvas.height = img.height * scale;
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        photoDataUrl = canvas.toDataURL('image/jpeg', 0.75);
        const pv = $('#photo-preview');
        pv.src = photoDataUrl;
        pv.style.display = 'block';
        $('#photo-placeholder').style.display = 'none';
        done();
        recognizePhoto();
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }
  photoInput.addEventListener('change', onPhotoPicked);
  galleryInput.addEventListener('change', onPhotoPicked);

  function aiConfigured() {
    const s = state.settings;
    return !!(s.apiUrl && s.apiKey && s.apiModel);
  }

  async function recognizePhoto() {
    const wrap = $('#recog-result');
    wrap.innerHTML = '<div class="ai-tip">识别中…</div>';
    if (!getToken()) {
      wrap.innerHTML = '<div class="ai-tip">拍照识别需登录账号后使用，可先登录或手动搜索添加。</div>';
      return;
    }
    try {
      const res = await api('/api/recognize', 'POST', { image: photoDataUrl });
      if (!res.items || !res.items.length) {
        wrap.innerHTML = '<div class="ai-tip">未识别到食物，可手动搜索添加。</div>';
        return;
      }
      renderRecogItems(wrap, res.items, addToMealOpts('识别结果（数量和单位可改）：'));
    } catch (err) {
      wrap.innerHTML = `<div class="ai-tip">⚠️ 识别失败（${escapeHtml(err.message)}），可手动搜索添加。</div>`;
    }
  }

  // 识别/估算结果列表：每项可改数量、换单位（克/个/颗…），热量按比例联动
  const UNITS = ['克', '毫升', '个', '颗', '份', '碗', '杯', '片', '块', '勺', '串', '根', '瓣', '只', '盒', '袋', '瓶', '罐'];
  const one = (n) => Math.round(n * 10) / 10;

  function renderRecogItems(wrap, items, opts) {
    wrap.innerHTML = opts.tip ? `<div class="ai-tip">${opts.tip}</div>` : '';
    items.forEach(it => {
      const k = it.grams > 0 ? 100 / it.grams : 0;
      let per100 = it.ref
        ? { kcal: it.ref.kcal, p: it.ref.p, c: it.ref.c, f: it.ref.f }
        : { kcal: it.kcal * k, p: (it.p || 0) * k, c: (it.c || 0) * k, f: (it.f || 0) * k };
      let name = it.ref ? it.ref.name : it.name;
      let isRef = !!it.ref;
      // 每单位克数：优先用模型建议，其次用库内食物的份量
      const unitGrams = {};
      let unit = '克';
      let perUnit = 0;
      if (it.ref && it.ref.unit && it.ref.unit !== '克' && UNITS.includes(it.ref.unit) && it.ref.grams > 0) {
        unit = it.ref.unit; perUnit = it.ref.grams;
      } else if (it.unit && it.unit !== '克' && UNITS.includes(it.unit) && it.unitGrams > 0) {
        unit = it.unit; perUnit = it.unitGrams;
      }
      if (unit !== '克') unitGrams[unit] = perUnit;
      let grams = it.grams;

      const row = document.createElement('div');
      row.className = 'recog-item';
      row.innerHTML = `
        <div class="food-icon" style="width:38px;height:38px;font-size:18px">${foodEmoji(name)}</div>
        <div class="recog-main">
          <div class="recog-name"><span class="recog-name-text">${escapeHtml(name)}</span><button type="button" class="recog-swap">更换</button></div>
          <div class="recog-qty">
            <input type="number" class="recog-qty-input" inputmode="decimal" min="0" step="any">
            <select class="recog-unit">${UNITS.map(u => `<option value="${u}"${u === unit ? ' selected' : ''}>${u}</option>`).join('')}</select>
          </div>
          <div class="recog-sub">
            <span class="recog-per" style="display:${unit === '克' ? 'none' : 'inline-flex'}">1<b class="recog-per-unit"></b> ≈ <input type="number" class="recog-per-grams" inputmode="decimal" min="1" step="any"> 克</span>
            <span class="recog-kcal"></span>
          </div>
        </div>
        <button class="add-mini">${opts.btnText || '+ 添加'}</button>`;
      const qtyInput = row.querySelector('.recog-qty-input');
      const unitSel = row.querySelector('.recog-unit');
      const perWrap = row.querySelector('.recog-per');
      const perLabel = row.querySelector('.recog-per-unit');
      const perInput = row.querySelector('.recog-per-grams');
      const kcalEl = row.querySelector('.recog-kcal');
      const iconEl = row.querySelector('.food-icon');
      const nameEl = row.querySelector('.recog-name-text');

      const refresh = () => {
        const q = Math.max(0, parseFloat(qtyInput.value) || 0);
        grams = unit === '克' ? q : q * perUnit;
        kcalEl.textContent = `约 ${round(grams)} 克 · ${round(per100.kcal * grams / 100)} 千卡`;
      };
      const showUnit = () => {
        perLabel.textContent = unit;
        perInput.value = one(perUnit);
        perWrap.style.display = unit === '克' ? 'none' : 'inline-flex';
      };
      qtyInput.value = one(unit === '克' ? grams : grams / perUnit);
      showUnit();
      refresh();

      qtyInput.addEventListener('input', refresh);
      perInput.addEventListener('input', () => {
        const v = parseFloat(perInput.value) || 0;
        if (v <= 0) return;
        perUnit = v; unitGrams[unit] = v; refresh();
      });
      unitSel.addEventListener('change', () => {
        const next = unitSel.value;
        if (next === '克') {
          unit = '克';
          qtyInput.value = one(grams);
        } else {
          if (!(unitGrams[next] > 0)) unitGrams[next] = one(grams); // 未知单位：先按当前克数折成 1 份，可再改
          perUnit = unitGrams[next];
          unit = next;
          qtyInput.value = one(grams / perUnit);
        }
        showUnit();
        refresh();
      });
      row.querySelector('.recog-swap').addEventListener('click', () => openSwap(f => {
        name = f.name;
        per100 = { kcal: f.kcal, p: f.p, c: f.c, f: f.f };
        isRef = true;
        nameEl.textContent = name;
        iconEl.textContent = foodEmoji(name);
        if (f.unit && f.unit !== '克' && UNITS.includes(f.unit) && f.grams > 0) {
          unit = f.unit;
          perUnit = f.grams;
          unitGrams[unit] = perUnit;
          unitSel.value = unit;
          qtyInput.value = one(grams / perUnit);
          showUnit();
        } else if (f.unit === '克') {
          unit = '克';
          unitSel.value = unit;
          qtyInput.value = one(grams);
          showUnit();
        }
        refresh();
      }));
      row.querySelector('.add-mini').addEventListener('click', () => {
        const q = parseFloat(qtyInput.value) || 0;
        if (q <= 0 || grams <= 0) { toast('请输入数量'); return; }
        const qtyText = (unit === '克' ? '约' + round(grams) + '克' : one(q) + unit + '(约' + round(grams) + '克)') + (isRef ? '' : '(AI估算)');
        opts.onAdd({ name, grams, per100, ai: !isRef, qtyText }, row.querySelector('.add-mini'));
      });
      wrap.appendChild(row);
    });
  }

  function markAdded(btn, text) {
    btn.textContent = text || '✓ 已添加';
    btn.style.background = '#b7bcb9';
  }

  function mealEntryFrom(d) {
    return {
      name: d.name,
      kcal: d.per100.kcal * d.grams / 100, p: d.per100.p * d.grams / 100,
      c: d.per100.c * d.grams / 100, f: d.per100.f * d.grams / 100,
      qtyText: d.qtyText || ('约' + round(d.grams) + '克' + (d.ai ? '(AI估算)' : ''))
    };
  }

  function addToMealOpts(tip) {
    return {
      tip,
      onAdd: (d, btn) => {
        addFoodEntry(curMeal, mealEntryFrom(d));
        markAdded(btn);
        toast('已添加 ' + d.name);
      }
    };
  }

  function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
  function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

  // ============ AI 文字算热量 ============
  $('#quick-ai').addEventListener('click', () => {
    $('#ai-result').innerHTML = '';
    $('#ai-input').value = '';
    $('#ai-sheet-tip').textContent = '用一句话描述食物，自动匹配数据库估算热量';
    openSheet('#sheet-ai');
  });
  $('#ai-run').addEventListener('click', async () => {
    const q = $('#ai-input').value.trim();
    if (!q) { toast('请先描述食物'); return; }
    const wrap = $('#ai-result');
    wrap.innerHTML = '<div class="ai-tip">估算中…</div>';
    if (aiConfigured()) {
      try {
        const prompt = '用户吃了：「' + q + '」。请估算其中每种食物。只返回JSON数组，不要markdown，每项：{"name":"食物中文名","grams":估计克数,"kcal":该份热量千卡,"p":蛋白质克,"c":碳水克,"f":脂肪克}。';
        const resp = await fetch(state.settings.apiUrl.replace(/\/$/, '') + '/chat/completions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + state.settings.apiKey },
          body: JSON.stringify({ model: state.settings.apiModel, messages: [{ role: 'user', content: prompt }], max_tokens: 800 })
        });
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        const data = await resp.json();
        const arr = JSON.parse(data.choices[0].message.content.replace(/```json|```/g, '').match(/\[[\s\S]*\]/)[0]);
        renderRecogItems(wrap, arr.map(it => ({ name: it.name, grams: round(it.grams || 100), kcal: round(it.kcal || 0), p: it.p || 0, c: it.c || 0, f: it.f || 0, unit: it.unit, unitGrams: it.unitGrams })), addToMealOpts('AI 估算结果（数量和单位可改）：'));
        return;
      } catch (e) {
        wrap.innerHTML = `<div class="ai-tip">⚠️ AI 估算失败，已改用内置库匹配</div>`;
      }
    }
    // 内置库匹配
    const matches = allFoods().filter(f => q.includes(f.name) || f.name.includes(q));
    if (!matches.length) {
      wrap.innerHTML = '<div class="ai-tip">未匹配到食物，请换个描述或搜索添加 / 创建自定义食物</div>';
      return;
    }
    renderRecogItems(wrap, matches.slice(0, 6).map(f => ({
      name: f.name, grams: f.unit === '克' ? 100 : f.grams,
      kcal: round(f.kcal * (f.unit === '克' ? 100 : f.grams) / 100), ref: f
    })), addToMealOpts('库内匹配（数量和单位可改）：'));
  });
  // ============ 运动 ============
  $('#nav-exercise').addEventListener('click', openExercise);
  $('[data-add-exercise]').addEventListener('click', openExercise);

  function exerciseWeight() {
    const w = parseFloat(state.settings.weight);
    return w > 0 ? w : 60;
  }

  function openExercise() {
    $('#ex-weight').textContent = exerciseWeight();
    $('#ex-manual-form').style.display = 'none';
    renderMinsChips();
    renderExerciseDb();
    openSheet('#sheet-exercise');
  }

  function renderMinsChips() {
    const wrap = $('#ex-mins-chips');
    wrap.innerHTML = '';
    [15, 30, 45, 60, 90].forEach(m => {
      const b = document.createElement('button');
      b.className = 'qty-chip' + (String($('#ex-mins').value || '30') === String(m) ? ' active' : '');
      b.textContent = m + '分钟';
      b.addEventListener('click', () => {
        $('#ex-mins').value = m;
        $$('#ex-mins-chips .qty-chip').forEach(c => c.classList.toggle('active', c === b));
        renderExerciseDb();
      });
      wrap.appendChild(b);
    });
  }
  $('#ex-mins').addEventListener('input', renderExerciseDb);

  function addExercise(name, mins, kcal) {
    const dd = dayData(dateKey(curDate));
    dd.exercise.push({ id: Date.now() + Math.random().toString(16).slice(2), name, mins, kcal });
    save(); render(); toast(`已记录 ${name}，消耗 ${round(kcal)} 千卡`);
  }

  function renderExerciseDb() {
    const mins = Math.max(1, parseInt($('#ex-mins').value, 10) || 30);
    const w = exerciseWeight();
    const wrap = $('#exercise-db-list');
    wrap.innerHTML = '';
    EXERCISE_DB.forEach(ex => {
      const kcal = round(ex.met * w * mins / 60);
      const row = document.createElement('div');
      row.className = 'db-item';
      row.innerHTML = `
        <div class="food-icon" style="background:#eef2ff">🏃</div>
        <div class="food-info"><div class="food-name">${ex.name}</div><div class="food-qty">MET ${ex.met} · ${mins}分钟</div></div>
        <div class="db-kcal"><b>${kcal}</b> 千卡</div>`;
      row.addEventListener('click', () => { addExercise(ex.name, mins, kcal); closeSheet(); });
      wrap.appendChild(row);
    });
  }

  $('#ex-manual-toggle').addEventListener('click', () => {
    const f = $('#ex-manual-form');
    f.style.display = f.style.display === 'none' ? 'block' : 'none';
  });
  $('#ex-manual-add').addEventListener('click', () => {
    const name = $('#ex-manual-name').value.trim() || '自定义运动';
    const kcal = parseFloat($('#ex-manual-kcal').value);
    if (!(kcal > 0)) { toast('请填写消耗千卡数'); return; }
    addExercise(name, 0, kcal);
    $('#ex-manual-name').value = ''; $('#ex-manual-kcal').value = '';
    closeSheet();
  });

  // ============ 日期 ============
  $('#btn-date').addEventListener('click', () => {
    $('#date-picker').value = dateKey(curDate);
    openSheet('#sheet-date');
  });
  $('#date-jump').addEventListener('click', () => {
    const v = $('#date-picker').value;
    if (v) { curDate = new Date(v + 'T00:00:00'); render(); }
    closeSheet();
  });

  // ============ 设置 / 规划 ============
  $('#btn-settings').addEventListener('click', openSettings);
  $('#btn-plan').addEventListener('click', openSettings);
  function openSettings() {
    const s = state.settings;
    $('#set-budget').value = s.budget;
    $('#set-carb').value = s.carb;
    $('#set-protein').value = s.protein;
    $('#set-fat').value = s.fat;
    $('#set-bmr').value = s.bmr > 0 ? s.bmr : '';
    updateBmrPlaceholder();
    $('#set-age').value = s.age; $('#set-height').value = s.height; $('#set-weight').value = s.weight;
    $('#set-goal').value = s.goal; $('#set-activity').value = s.activity;
    // 账号区域
    const loggedIn = !!getToken() && !!currentUser;
    $('#account-row').style.display = loggedIn ? 'flex' : 'none';
    $('#btn-gologin').style.display = loggedIn ? 'none' : 'block';
    if (loggedIn) $('#account-name').textContent = currentUser;
    $$('#set-sex button').forEach(b => {
      b.classList.toggle('active', b.dataset.v === s.sex);
      b.onclick = () => { s.sex = b.dataset.v; $$('#set-sex button').forEach(x => x.classList.toggle('active', x === b)); updateBmrPlaceholder(); };
    });
    openSheet('#sheet-settings');
  }

  // 填写体重/身高/年龄时实时估算基础代谢，作为输入提示
  function updateBmrPlaceholder() {
    const w = parseFloat($('#set-weight').value), h = parseFloat($('#set-height').value), a = parseFloat($('#set-age').value);
    $('#set-bmr').placeholder = (w > 0 && h > 0 && a > 0)
      ? '留空自动估算 ≈ ' + mifflin(w, h, a, state.settings.sex) + ' 千卡'
      : '留空则按身高体重年龄自动估算';
  }
  ['#set-weight', '#set-height', '#set-age'].forEach(sel => $(sel).addEventListener('input', updateBmrPlaceholder));
  $('#btn-calc').addEventListener('click', () => {
    const age = parseFloat($('#set-age').value), h = parseFloat($('#set-height').value), w = parseFloat($('#set-weight').value);
    if (!age || !h || !w) { toast('请填写年龄、身高、体重'); return; }
    const sex = state.settings.sex;
    const bmr = sex === 'male' ? 10 * w + 6.25 * h - 5 * age + 5 : 10 * w + 6.25 * h - 5 * age - 161;
    $('#set-bmr').value = round(bmr);
    let tdee = bmr * parseFloat($('#set-activity').value);
    const goal = $('#set-goal').value;
    if (goal === 'lose') tdee -= 400;
    if (goal === 'gain') tdee += 300;
    const budget = Math.max(1200, round(tdee));
    $('#set-budget').value = budget;
    $('#set-carb').value = round(budget * 0.5 / 4);
    $('#set-protein').value = round(budget * 0.2 / 4);
    $('#set-fat').value = round(budget * 0.3 / 9);
    toast('已按身体数据计算：每日约 ' + budget + ' 千卡');
  });
  $('#btn-save-settings').addEventListener('click', () => {
    const s = state.settings;
    s.budget = Math.max(800, parseInt($('#set-budget').value) || 2000);
    s.carb = parseInt($('#set-carb').value) || 0;
    s.protein = parseInt($('#set-protein').value) || 0;
    s.fat = parseInt($('#set-fat').value) || 0;
    s.bmr = parseInt($('#set-bmr').value) || 0;
    s.age = $('#set-age').value; s.height = $('#set-height').value; s.weight = $('#set-weight').value;
    s.goal = $('#set-goal').value; s.activity = $('#set-activity').value;
    save(); render(); closeSheet(); toast('设置已保存');
  });
  $('#btn-export').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = '轻食记数据_' + dateKey(new Date()) + '.json';
    a.click();
  });
  $('#btn-clear').addEventListener('click', () => {
    if (confirm('确定清空全部记录和设置？此操作不可恢复。')) {
      localStorage.removeItem(LS_KEY);
      state = load(); render(); closeSheet(); toast('已清空');
    }
  });

  // ============ 统计 ============
  $('#btn-stats').addEventListener('click', () => {
    const bars = $('#stats-bars');
    bars.innerHTML = '';
    const detail = $('#stats-detail');
    detail.innerHTML = '';
    const days = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date(); d.setDate(d.getDate() - i);
      const key = dateKey(d);
      const dd = state.days[key];
      let kcal = 0;
      if (dd) MEALS.forEach(m => (dd.meals[m.key] || []).forEach(it => kcal += it.kcal));
      days.push({ d, key, kcal });
    }
    const max = Math.max(...days.map(x => x.kcal), state.settings.budget, 1);
    days.forEach(x => {
      const el = document.createElement('div');
      el.className = 'mini-bar' + (x.key === dateKey(new Date()) ? ' today' : '');
      el.innerHTML = `<div class="col" style="height:${Math.max(3, x.kcal / max * 100)}%"></div><div class="lab">${x.d.getMonth() + 1}/${x.d.getDate()}</div>`;
      bars.appendChild(el);
    });
    const recorded = days.filter(x => x.kcal > 0);
    const avg = recorded.length ? round(recorded.reduce((s, x) => s + x.kcal, 0) / recorded.length) : 0;
    const overDays = days.filter(x => x.kcal > state.settings.budget).length;
    detail.innerHTML = `
      <div class="stat-row"><span>每日预算</span><span class="v">${state.settings.budget} 千卡</span></div>
      <div class="stat-row"><span>近7日平均摄入</span><span class="v">${avg} 千卡</span></div>
      <div class="stat-row"><span>记录天数</span><span class="v">${recorded.length} / 7 天</span></div>
      <div class="stat-row"><span>超出预算天数</span><span class="v" style="color:${overDays ? 'var(--pink)' : 'var(--green)'}">${overDays} 天</span></div>`;
    openSheet('#sheet-stats');
  });

  // ============ 饮食建议 ============
  $('#btn-advice').addEventListener('click', () => {
    const s = state.settings;
    const t = totals();
    const remain = s.budget - t.kcal + t.ex;
    const tips = [];
    if (remain > 800) tips.push('🥗 今天还有较多热量额度，可以正常安排三餐，注意营养均衡。');
    else if (remain > 0) tips.push('👍 今天控制得不错，剩余额度不多，加餐请选择低热量食物，如黄瓜、圣女果。');
    else tips.push('⚠️ 今天已超出预算，建议晚餐清淡一些，并适当增加运动。');
    if (t.p < s.protein * 0.6) tips.push('🥚 蛋白质摄入偏少（' + round(t.p) + '/' + s.protein + '克），推荐鸡胸肉、鱼虾、鸡蛋、希腊酸奶、豆腐。');
    else if (t.p >= s.protein) tips.push('💪 蛋白质已达标，很棒！');
    if (t.c > s.carb) tips.push('🍚 碳水已超标，接下来少吃精米白面，可用玉米、红薯替代。');
    if (t.f > s.fat) tips.push('🧈 脂肪已超标，避免油炸、肥肉和坚果过量。');
    if (t.kcal === 0) tips.push('📝 还没有记录今天吃了什么，点击底部「+早餐」开始记录吧。');
    if (t.ex > 0) tips.push('🏃 今天已运动消耗 ' + round(t.ex) + ' 千卡，可以多吃一点优质蛋白帮助恢复。');
    $('#advice-body').innerHTML = tips.map(t => `<div class="recog-item" style="align-items:flex-start"><div style="font-size:14px;line-height:1.7">${t}</div></div>`).join('');
    openSheet('#sheet-advice');
  });

  // ============ 底部导航 ============
  $$('.nav-item[data-meal]').forEach(b => b.addEventListener('click', () => openAdd(b.dataset.meal)));

  // ============ PWA ============
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }

  initAuth();
})();
