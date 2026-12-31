/**
 * 观己图鉴（GUANJI ATLAS）· 核心前端引擎 v3.0
 * - 正规 App 三栏 Tab 架构（探索测试 / 我的图鉴 / 双人对比）
 * - 测试预览抽屉（未解锁先预览 8 种工笔图鉴剪影与题数，再自然转化）
 * - 答题卡氛围插画头图 + 2 套纯视觉图选引擎（东方画境图测 & 审美测试）
 * - SVG + Canvas 六维东方雷达图 + 真二维码海报 + 一键复制小红书晒图配文
 * - 多渠道内购（小红书店铺 + 微信/支付宝直付并行）+ SHA-256 哈希白名单防破解验码
 */
(function () {
  'use strict';

  const CFG = window.SHANHAI_CONFIG || {
    brandName: '观己图鉴',
    brandSubtitle: '观山海，亦观己',
    siteUrl: 'https://test.tynriclab.cv/',
    price: '1',
    originalPrice: '9.90',
    currency: '¥',
    apiBase: '',
    xhsShopUrl: '',
    supportContact: ''
  };

  // ================= 全局状态 =================
  let CATALOG = null;
  let ATLAS = null;
  let CODE_HASHES = null;
  const TEST_CACHE = new Map();
  const INFLIGHT_TESTS = new Map();
  const PRELOADED_IMGS = new Set();
  let bundlePromise = null;

  let activeTab = 'explore'; // 'explore' | 'atlas' | 'compare'
  let curCat = '全部';
  let curSearch = '';
  let unlockedBeasts = new Set();
  let COL = { favs: [], records: [], unlocked: {}, freeId: null, paid: false, gender: null, unlockMeta: null };
  let LEGACY_DEVICE_PAID = false;
  let ACCOUNT = { loggedIn: false, username: '', unlocked: false, payConfigured: false, payCode: '', itemUrl: '' };
  let accountMode = 'login';

  let quizState = null;
  let lastResult = null;
  let payTarget = null;
  let pendingSave = null;
  let genderCb = null;
  let genderRequired = false;
  let compareSelA = 0;
  let compareSelB = 1;
  let compareURL = null;
  let saveCardURL = null;
  let toastTimer = null;
  const timers = new Set();

  // ================= 工具函数 =================
  const $ = id => document.getElementById(id);

  function later(fn, ms) {
    const id = setTimeout(() => {
      timers.delete(id);
      fn();
    }, ms);
    timers.add(id);
    return id;
  }

  function clearAllTimers() {
    timers.forEach(id => clearTimeout(id));
    timers.clear();
    if (quizState) quizState.pickLock = false;
  }

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function encodeImgPath(relPath) {
    if (!relPath) return '';
    return 'assets/img/' + relPath.split('/').map(encodeURIComponent).join('/');
  }

  function showToast(msg, duration = 2600) {
    const el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.hidden = true;
    }, duration);
  }

  function syncModalBodyClass() {
    const anyOpen = !$('modal').hidden || !$('paymodal').hidden || !$('privmodal').hidden;
    document.body.classList.toggle('modal-open', anyOpen);
  }

  // ================= 本地存储（100% 兼容旧版） =================
  function loadStorage() {
    try {
      const savedCol = JSON.parse(localStorage.getItem('shanhai-collection-v1') || '{}');
      COL = Object.assign(COL, savedCol);
    } catch {}
    LEGACY_DEVICE_PAID = !!COL.paid;
    try {
      const savedBeasts = JSON.parse(localStorage.getItem('shanhai-unlocked') || '[]');
      if (Array.isArray(savedBeasts)) unlockedBeasts = new Set(savedBeasts);
    } catch {}
  }

  function saveCol() {
    try {
      const persisted = Object.assign({}, COL, {
        paid: LEGACY_DEVICE_PAID,
        unlockMeta: LEGACY_DEVICE_PAID ? COL.unlockMeta : null
      });
      localStorage.setItem('shanhai-collection-v1', JSON.stringify(persisted));
    } catch {}
  }

  function apiUrl(path) {
    return `${String(CFG.apiBase || '').replace(/\/$/, '')}${path}`;
  }

  async function api(path, options = {}) {
    const res = await fetch(apiUrl(path), {
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options
    });
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    return { res, data };
  }

  function applyAccountUnlock() {
    COL.paid = LEGACY_DEVICE_PAID || !!ACCOUNT.unlocked;
  }

  async function refreshAccount() {
    try {
      const { data } = await api('/api/me', { method: 'GET' });
      ACCOUNT = {
        loggedIn: !!(data && data.loggedIn),
        username: (data && data.username) || '',
        unlocked: !!(data && data.unlocked),
        payConfigured: !!(data && data.payConfigured),
        payCode: (data && data.payCode) || '',
        itemUrl: (data && data.itemUrl) || ''
      };
    } catch {
      ACCOUNT = { loggedIn: false, username: '', unlocked: false, payConfigured: false, payCode: '', itemUrl: '' };
    }
    applyAccountUnlock();
    renderAccountBox();
  }

  function renderAccountBox() {
    const status = $('accountStatus');
    const accountBox = $('accountBox');
    const loggedPanel = $('loggedPanel');
    const passwordPanel = $('passwordPanel');
    const loginBtn = $('loginBtn');
    const registerBtn = $('registerBtn');
    if (!status) return;
    const changing = ACCOUNT.loggedIn && accountMode === 'password';
    if (passwordPanel) passwordPanel.hidden = !changing;
    if (ACCOUNT.loggedIn) {
      accountBox.hidden = true;
      loggedPanel.hidden = changing;
      $('accountName').textContent = ACCOUNT.username;
      const payCodeInput = $('payCodeValue');
      if (payCodeInput) payCodeInput.value = ACCOUNT.payCode || '';
    } else {
      accountBox.hidden = changing;
      loggedPanel.hidden = true;
      status.hidden = false;
      status.textContent = '请先登录或注册';
      loginBtn.hidden = accountMode !== 'login';
      registerBtn.hidden = accountMode !== 'register';
      $('tabLogin').classList.toggle('on', accountMode === 'login');
      $('tabRegister').classList.toggle('on', accountMode === 'register');
    }
    const headerBtn = $('headerAccountBtn');
    if (headerBtn) {
      headerBtn.hidden = !ACCOUNT.loggedIn;
      headerBtn.textContent = '账户';
      headerBtn.title = ACCOUNT.loggedIn ? ACCOUNT.username : '账户';
    }
    const strip = $('accountStrip');
    if (strip) {
      strip.hidden = !ACCOUNT.loggedIn;
      $('accountStripName').textContent = ACCOUNT.loggedIn ? ACCOUNT.username : '账户';
    }
    syncPayHeading();
  }

  function syncPayHeading() {
    const title = $('paytitle');
    const desc = $('payDesc');
    if (!title || !desc) return;
    if (ACCOUNT.loggedIn && accountMode === 'password') {
      title.textContent = '修改密码';
      desc.hidden = true;
      return;
    }
    const t = payTarget ? testMeta(payTarget) : null;
    title.textContent = t ? `解锁「${t.title}」` : '解锁全部测试';
    desc.hidden = false;
    desc.textContent = `¥${CFG.price || '1'} · 永久有效`;
  }

  function setAccountMode(mode) {
    accountMode = mode === 'register' || mode === 'password' ? mode : 'login';
    renderAccountBox();
  }

  function saveUnlockedBeasts() {
    try { localStorage.setItem('shanhai-unlocked', JSON.stringify([...unlockedBeasts])); } catch {}
  }

  // ================= 性别措辞适配 =================
  function shTxt(t, swap) {
    if (!t || !COL.gender || COL.gender === 'f') return t || '';
    const M = COL.gender === 'm';
    const pairs = M
      ? [['闺蜜','兄弟'],['姐妹','兄弟'],['新男友','新女友'],['渣男','渣女'],['直女','直男'],['仙女','神仙'],['女王','王者'],['女神','大神'],['暖心姐姐','暖心哥哥'],['长裙','长袍'],['裙子','裤子'],['化妆品','护肤品'],['化妆包','洗漱包'],['不化妆','不打扮'],['口红','润唇膏'],['补妆粉饼','吸油纸'],['美甲工作室','理发工作室'],['发圈','手绳'],['丰腴美','壮实'],['首饰盒','收纳盒']]
      : [['闺蜜','好友'],['姐妹','朋友'],['新男友','新对象'],['渣男','渣人'],['直女','直性子'],['仙女','神仙'],['女王','王者'],['女神','大神'],['暖心姐姐','暖心人'],['长裙','长袍'],['裙子','裤子'],['化妆品','护肤品'],['化妆包','洗漱包'],['不化妆','不打扮'],['口红','润唇膏'],['补妆粉饼','吸油纸'],['美甲工作室','理发工作室'],['发圈','手绳'],['丰腴美','壮实'],['首饰盒','收纳盒']];
    let x = String(t);
    pairs.forEach(([a, b]) => { x = x.split(a).join(b); });
    if (M) {
      x = swap ? x.split('她').join('\uE000').split('他').join('她').split('\uE000').join('他') : x.split('她').join('他');
    } else {
      x = x.split('她').join('对方').split('他').join('对方');
    }
    return x;
  }

  // ================= 数据加载（后台预加载全库 + 悬停预取 + 图片提前解码） =================
  async function fetchJSON(url, opts) {
    const res = await fetch(url, opts);
    if (!res.ok) throw new Error(`加载失败 (${res.status}): ${url}`);
    return res.json();
  }

  function preloadBundleQuietly() {
    if (bundlePromise) return bundlePromise;
    bundlePromise = fetchJSON('data/tests_bundle.json?v=20261231b')
      .then(all => {
        Object.entries(all).forEach(([id, data]) => {
          if (!TEST_CACHE.has(id)) TEST_CACHE.set(id, data);
        });
        return all;
      })
      .catch(() => null);
    return bundlePromise;
  }

  function prefetchTest(id) {
    if (!id || TEST_CACHE.has(id) || INFLIGHT_TESTS.has(id)) return;
    const p = fetchJSON(`data/tests/${encodeURIComponent(id)}.json?v=20261231b`)
      .then(data => {
        TEST_CACHE.set(id, data);
        INFLIGHT_TESTS.delete(id);
        return data;
      })
      .catch(() => {
        INFLIGHT_TESTS.delete(id);
        return null;
      });
    INFLIGHT_TESTS.set(id, p);
  }

  async function loadTest(id) {
    if (TEST_CACHE.has(id)) return TEST_CACHE.get(id);
    if (INFLIGHT_TESTS.has(id)) {
      const hit = await INFLIGHT_TESTS.get(id);
      if (hit) return hit;
    }
    const p = fetchJSON(`data/tests/${encodeURIComponent(id)}.json?v=20261231b`, { priority: 'high' })
      .then(data => {
        TEST_CACHE.set(id, data);
        INFLIGHT_TESTS.delete(id);
        return data;
      })
      .catch(err => {
        INFLIGHT_TESTS.delete(id);
        throw err;
      });
    INFLIGHT_TESTS.set(id, p);
    return p;
  }

  function preloadImage(relPath) {
    if (!relPath || PRELOADED_IMGS.has(relPath)) return;
    PRELOADED_IMGS.add(relPath);
    const im = new Image();
    im.decoding = 'async';
    im.src = encodeImgPath(relPath);
  }

  function preloadUpcomingVisuals(deck, fromIdx, ahead = 3) {
    for (let i = fromIdx; i < Math.min(deck.length, fromIdx + ahead); i++) {
      const opts = deck[i] && deck[i][1];
      if (!Array.isArray(opts)) continue;
      opts.forEach(o => { if (o[2]) preloadImage(o[2]); });
    }
  }

  // ================= 付费墙 & 账户解锁 =================
  function isPaid() { return !!COL.paid; }
  function testMeta(id) { return CATALOG ? CATALOG.tests.find(t => t.id === id) : null; }
  function isLocked(id) { return !COL.paid && !!COL.freeId && COL.freeId !== id; }

  function consumeFree(id) {
    if (!COL.paid && !COL.freeId) {
      COL.freeId = id;
      saveCol();
    }
  }

  function normalizeCode(raw) {
    return String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  }

  async function verifyUnlockCode(rawInput) {
    const trimmed = String(rawInput || '').trim();
    if (!trimmed) return { ok: false, reason: '请输入兑换码' };
    const norm = normalizeCode(trimmed);
    if (norm.length < 8) return { ok: false, reason: '兑换码不完整' };
    if (!ACCOUNT.loggedIn) return { ok: false, reason: '请先登录或注册' };
    try {
      const { res, data } = await api('/api/redeem', {
        method: 'POST',
        body: JSON.stringify({ code: trimmed })
      });
      if (res.ok && data && data.ok) return { ok: true, mode: 'account' };
      return { ok: false, reason: (data && data.message) || '兑换码无效' };
    } catch {
      return { ok: false, reason: '暂时无法验证' };
    }
  }

  function renderPayModal(targetId) {
    payTarget = targetId || null;
    const t = targetId ? testMeta(targetId) : null;

    $('paytitle').textContent = t ? `解锁「${t.title}」` : '解锁全部测试';
    $('payDesc').textContent = `¥${CFG.price || '1'} · 永久有效`;

    $('paystatus').textContent = '';
    $('paystatus').className = 'status-msg';
    $('payChannelNotice').hidden = true;
    $('unlockcode').value = '';
    if (accountMode === 'password') accountMode = 'login';
    renderAccountBox();

    $('paymodal').hidden = false;
    syncModalBodyClass();
    refreshAccount();
  }

  function closePay() {
    $('paymodal').hidden = true;
    syncModalBodyClass();
  }

  async function handleSubmitCode(explicitCode) {
    const inputEl = $('unlockcode');
    const statusEl = $('paystatus');
    const btn = $('submitCodeBtn');
    const code = explicitCode !== undefined ? explicitCode : inputEl.value;

    btn.disabled = true;
    statusEl.textContent = '验证中…';
    statusEl.className = 'status-msg';

    const res = await verifyUnlockCode(code);
    btn.disabled = false;

    if (res.ok) {
      ACCOUNT.unlocked = true;
      applyAccountUnlock();
      closePay();
      renderHome();
      showToast('已解锁', 3400);
      if (payTarget) {
        const goId = payTarget;
        payTarget = null;
        startTest(goId);
      }
    } else {
      statusEl.textContent = res.reason;
      statusEl.className = 'status-msg err';
      if (explicitCode === undefined) inputEl.focus();
    }
  }

  // ================= 测试预览抽屉（未解锁先种草再转化） =================
  function openPreview(testId) {
    const t = testMeta(testId);
    if (!t) return;
    const items = resultItems(testId).slice(0, 8);
    const totalRes = resultItems(testId).length;
    const locked = isLocked(testId);
    const favOn = isFav(testId);
    const qInfo = t.visual ? `${t.id === 'oriental_realm' ? '16 题纯图选' : '24 题纯图选'} · 约 2 分钟` : (t.id === 'shanhai' ? '25 题精选 · 约 3 分钟' : '20 题情景 · 约 2 分钟');

    $('mbox').innerHTML = `
      <button type="button" class="modal-x" id="modalCloseX" aria-label="关闭预览">×</button>
      <div class="eyebrow">${esc(t.cat)}类 · 测试预览</div>
      <h3 class="pay-title">${esc(t.title)}</h3>
      <p class="pay-desc">${esc(t.desc)}</p>
      <div class="preview-cover">
        <img src="${encodeImgPath(t.cover)}" alt="${esc(t.title)}主题封面">
      </div>
      <div class="preview-meta-row">
        <span>${qInfo}</span>
        <span>${totalRes} 幅专属工笔图鉴</span>
        <span>${t.visual ? '纯视觉选图' : '九维深度心理志'}</span>
        ${t.private ? '<span>支持不留痕私密查看</span>' : ''}
      </div>
      <div class="preview-roster-title">可解锁的专属工笔图鉴预览（共 ${totalRes} 幅）</div>
      <div class="preview-roster">
        ${items.map(r => `
          <div class="preview-chip">
            <div class="preview-chip-img"><img src="${encodeImgPath(r.img)}" alt="" loading="lazy"></div>
            <span>${esc(r.n)}</span>
          </div>
        `).join('')}
      </div>
      <div class="modal-actions">
        <button type="button" class="btn ghost" id="prevFavBtn">${favOn ? '★ 已收藏' : '☆ 先收藏'}</button>
        <button type="button" class="btn primary" id="prevStartBtn">${locked ? `¥${esc(CFG.price)} 解锁全站畅测` : '立即开始测试 →'}</button>
      </div>
    `;

    $('modalCloseX').addEventListener('click', closeModal);
    $('prevFavBtn').addEventListener('click', e => {
      toggleFav(testId, e);
      $('prevFavBtn').textContent = isFav(testId) ? '★ 已收藏' : '☆ 先收藏';
    });
    $('prevStartBtn').addEventListener('click', () => {
      closeModal();
      if (locked) renderPayModal(testId);
      else startTest(testId);
    });
    $('modal').hidden = false;
    syncModalBodyClass();
  }

  // ================= 数学 / 百分比 / 雷达图 =================
  function pct100(vals) {
    const tot = vals.reduce((a, v) => a + v, 0);
    if (!tot) return vals.map(() => 0);
    const raw = vals.map(v => (v / tot) * 100);
    const base = raw.map(Math.floor);
    let left = 100 - base.reduce((a, v) => a + v, 0);
    raw.map((r, i) => [r - base[i], i])
      .sort((a, b) => b[0] - a[0])
      .forEach(([, i]) => { if (left > 0) { base[i]++; left--; } });
    return base;
  }

  function shuffleArr(a) {
    const arr = [...a];
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  function vrow(label, pct, cls) {
    const w = Math.max(0, Math.min(100, pct));
    return `<div class="vrow ${cls || ''}"><span>${esc(label)}</span><div class="vbar"><i style="width:${w}%"></i></div><b>${Math.round(pct)}%</b></div>`;
  }

  function vrows(sorted, nameFn) {
    const ps = pct100(sorted.map(([, v]) => v));
    return sorted
      .map(([k], i) => (ps[i] > 0 ? vrow(nameFn(k, i), ps[i], i === 0 ? 'main' : i === 1 ? 'sub' : '') : ''))
      .filter(Boolean);
  }

  function buildRadarData(sorted, nameFn) {
    const ps = pct100(sorted.map(([, v]) => v));
    const slice = sorted.slice(0, 6).map(([k], i) => ({
      label: nameFn(k, i).replace(/ · [主副]$/, ''),
      pct: ps[i]
    }));
    while (slice.length < 6) slice.push({ label: '', pct: 0 });
    const maxV = Math.max(25, ...slice.map(s => s.pct));
    return { items: slice, maxV };
  }

  function renderRadarSVG(sorted, nameFn) {
    const { items, maxV } = buildRadarData(sorted, nameFn);
    const cx = 140;
    const cy = 140;
    const R = 86;
    const n = items.length;
    const pt = (i, ratio) => {
      const ang = -Math.PI / 2 + (i * Math.PI * 2) / n;
      return [cx + Math.cos(ang) * R * ratio, cy + Math.sin(ang) * R * ratio];
    };

    const rings = [0.33, 0.66, 1].map(r => {
      const pts = Array.from({ length: n }, (_, i) => pt(i, r).map(v => v.toFixed(1)).join(',')).join(' ');
      return `<polygon points="${pts}" fill="none" stroke="#DFD2BC" stroke-width="${r === 1 ? 1.4 : 1}" />`;
    }).join('');

    const axes = Array.from({ length: n }, (_, i) => {
      const [x, y] = pt(i, 1);
      return `<line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="#E6DAC6" stroke-width="1" />`;
    }).join('');

    const dataPts = items.map((it, i) => {
      const ratio = Math.max(0.14, Math.min(1, it.pct / maxV));
      return pt(i, ratio);
    });
    const poly = dataPts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
    const dots = dataPts.map(([x, y], i) => `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${i === 0 ? 4.5 : 3.2}" fill="#B3402A" stroke="#FFFDF9" stroke-width="1.5" />`).join('');

    const labels = items.map((it, i) => {
      if (!it.label) return '';
      const [lx, ly] = pt(i, 1.24);
      const anchor = Math.abs(lx - cx) < 12 ? 'middle' : (lx > cx ? 'start' : 'end');
      const shortLbl = it.label.length > 4 ? it.label.slice(0, 4) : it.label;
      return `<text x="${lx.toFixed(1)}" y="${(ly + 4).toFixed(1)}" text-anchor="${anchor}" font-size="11.5" font-weight="${i === 0 ? '700' : '600'}" fill="${i === 0 ? '#B3402A' : '#5C5244'}">${esc(shortLbl)}</text>`;
    }).join('');

    return `<div class="radar-wrap"><svg viewBox="0 0 280 280" role="img" aria-label="六维性格雷达图">${rings}${axes}<polygon points="${poly}" fill="rgba(179,64,42,0.18)" stroke="#B3402A" stroke-width="2" stroke-linejoin="round" />${dots}${labels}</svg></div>`;
  }

  function drawCanvasRadar(ctx, cx, cy, R, sorted, nameFn) {
    const { items, maxV } = buildRadarData(sorted, nameFn);
    const n = items.length;
    const pt = (i, ratio) => {
      const ang = -Math.PI / 2 + (i * Math.PI * 2) / n;
      return [cx + Math.cos(ang) * R * ratio, cy + Math.sin(ang) * R * ratio];
    };

    ctx.save();
    [0.33, 0.66, 1].forEach(r => {
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const [x, y] = pt(i, r);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.strokeStyle = r === 1 ? '#CEBFA4' : '#E3D8C3';
      ctx.lineWidth = r === 1 ? 2 : 1.5;
      ctx.stroke();
    });

    for (let i = 0; i < n; i++) {
      const [x, y] = pt(i, 1);
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(x, y);
      ctx.strokeStyle = '#E5DAC6';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    ctx.beginPath();
    items.forEach((it, i) => {
      const ratio = Math.max(0.16, Math.min(1, it.pct / maxV));
      const [x, y] = pt(i, ratio);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.closePath();
    ctx.fillStyle = 'rgba(179, 64, 42, 0.18)';
    ctx.fill();
    ctx.strokeStyle = '#B3402A';
    ctx.lineWidth = 3;
    ctx.stroke();

    items.forEach((it, i) => {
      if (!it.label) return;
      const ratio = Math.max(0.16, Math.min(1, it.pct / maxV));
      const [dx, dy] = pt(i, ratio);
      ctx.beginPath();
      ctx.arc(dx, dy, i === 0 ? 6 : 4.5, 0, Math.PI * 2);
      ctx.fillStyle = '#B3402A';
      ctx.fill();

      const [lx, ly] = pt(i, 1.24);
      ctx.fillStyle = i === 0 ? '#B3402A' : '#5C5244';
      ctx.font = `${i === 0 ? 'bold ' : ''}21px "PingFang SC", sans-serif`;
      ctx.textAlign = Math.abs(lx - cx) < 16 ? 'center' : (lx > cx ? 'left' : 'right');
      const shortLbl = it.label.length > 4 ? it.label.slice(0, 4) : it.label;
      ctx.fillText(shortLbl, lx, ly + 7);
    });
    ctx.restore();
  }

  // ================= 收藏与记录 =================
  function isFav(id) { return COL.favs.includes(id); }

  function toggleFav(id, ev) {
    if (ev) ev.stopPropagation();
    const adding = !isFav(id);
    COL.favs = adding ? [...COL.favs, id] : COL.favs.filter(x => x !== id);
    saveCol();
    renderHome();
    if (lastResult && lastResult.testId === id) renderResultActions(id, lastResult.resultKey, lastResult.noFav);
    showToast(adding ? '已加入收藏夹' : '已取消收藏', 1600);
  }

  function recordResult(testId, key, name) {
    if (testId === 'shanhai') {
      unlockedBeasts.add(key);
      saveUnlockedBeasts();
    } else {
      COL.unlocked[testId] = [...new Set([...(COL.unlocked[testId] || []), key])];
    }
    COL.records = [
      { testId, resultKey: key, resultName: name, at: Date.now() },
      ...COL.records.filter(r => !(r.testId === testId && r.resultKey === key))
    ].slice(0, 40);
    saveCol();
  }

  // ================= 视图切换 & 3-Tab App 导航 =================
  function showView(name) {
    $('home').hidden = name !== 'home';
    $('quiz').hidden = name !== 'quiz';
    $('result').hidden = name !== 'result';
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  function switchTab(tab, skipHash) {
    activeTab = ['explore', 'atlas', 'compare'].includes(tab) ? tab : 'explore';
    ['explore', 'atlas', 'compare'].forEach(t => {
      const panel = $(`tab-${t}`);
      if (panel) panel.hidden = t !== activeTab;
    });
    document.querySelectorAll('.app-tab').forEach(btn => {
      btn.classList.toggle('on', btn.dataset.tab === activeTab);
    });
    if ($('home').hidden) {
      clearAllTimers();
      quizState = null;
      showView('home');
    }
    window.scrollTo({ top: 0, behavior: 'instant' });
    if (!skipHash) setHash(activeTab === 'explore' ? '#/' : `#/${activeTab}`);
  }

  function setHash(h) {
    if (location.hash !== h) history.pushState(null, '', h);
  }

  function goHome(skipHash) {
    clearAllTimers();
    quizState = null;
    closeModal();
    closePay();
    closePriv();
    $('savebox').hidden = true;
    showView('home');
    renderHome();
    if (!skipHash) setHash(activeTab === 'explore' ? '#/' : `#/${activeTab}`);
  }

  // ================= 弹窗管理 =================
  function closeModal() { $('modal').hidden = true; syncModalBodyClass(); }
  function closePriv() { $('privmodal').hidden = true; syncModalBodyClass(); }

  function askGender(cb, required = false) {
    genderCb = cb || null;
    genderRequired = required;
    $('privbox').innerHTML = `
      ${required ? '' : '<button type="button" class="modal-x" id="privCloseX" aria-label="关闭窗口">×</button>'}
      <div class="eyebrow">个性化措辞</div>
      <h3 class="pay-title">选择题目中的人称措辞</h3>
      <p class="pay-desc">仅用于让题目和解析里的称呼更贴合你，完全不影响测试算法与结果，随时可在顶部修改。</p>
      <div class="privbtns">
        <button type="button" class="btn ${COL.gender === 'f' ? 'primary' : 'ghost'}" data-g="f">女生措辞</button>
        <button type="button" class="btn ${COL.gender === 'm' ? 'primary' : 'ghost'}" data-g="m">男生措辞</button>
        <button type="button" class="btn ${COL.gender === 'n' ? 'primary' : 'ghost'}" data-g="n">中性 / 不透露</button>
      </div>
    `;
    const xBtn = $('privCloseX');
    if (xBtn) xBtn.addEventListener('click', closePriv);
    $('privbox').querySelectorAll('[data-g]').forEach(btn => {
      btn.addEventListener('click', () => {
        COL.gender = btn.dataset.g;
        saveCol();
        closePriv();
        renderHeader();
        if (genderCb) { const fn = genderCb; genderCb = null; fn(); }
      });
    });
    $('privmodal').hidden = false;
    syncModalBodyClass();
  }

  function askSaveChoice(testId, win, name) {
    pendingSave = { testId, win, name };
    $('privbox').innerHTML = `
      <div class="eyebrow">隐私保护</div>
      <h3 class="pay-title">这个私密结果要保存吗？</h3>
      <p class="pay-desc">保存后会点亮图鉴并记入你的「已测记录」；若选择不保存，本次结果仅当前可见，退出后不留任何记录。</p>
      <div class="privbtns two">
        <button type="button" class="btn ghost" id="privNo">暂不保存</button>
        <button type="button" class="btn primary" id="privYes">保存结果</button>
      </div>
    `;
    $('privNo').addEventListener('click', () => {
      closePriv();
      if (!pendingSave) return;
      const p = pendingSave; pendingSave = null;
      if (lastResult) lastResult.noFav = true;
      renderResultActions(p.testId, p.win, true);
      showToast('已按不留痕模式展示本次结果');
    });
    $('privYes').addEventListener('click', () => {
      closePriv();
      if (!pendingSave) return;
      const p = pendingSave; pendingSave = null;
      recordResult(p.testId, p.win, p.name);
      if (lastResult) lastResult.noFav = false;
      renderResultActions(p.testId, p.win, false);
      showToast('已保存到已测记录与图鉴');
    });
    $('privmodal').hidden = false;
    syncModalBodyClass();
  }

  // ================= 首页 & 三栏渲染 =================
  function resultItems(testId) { return (ATLAS && ATLAS[testId]) || []; }

  function testProgress(t) {
    const items = resultItems(t.id);
    const total = items.length;
    const got = t.id === 'shanhai' ? unlockedBeasts.size : new Set(COL.unlocked[t.id] || []).size;
    return { got: Math.min(got, total), total };
  }

  function totalProgress() {
    if (!CATALOG) return { got: 0, total: 384, pct: 0 };
    let got = 0; let total = 0;
    CATALOG.tests.forEach(t => { const p = testProgress(t); got += p.got; total += p.total; });
    return { got, total, pct: total ? Math.round((got / total) * 100) : 0 };
  }

  function renderHeader() {
    const gMap = { f: '女', m: '男', n: '中性' };
    $('genderBtn').textContent = `措辞：${gMap[COL.gender] || '未设置'}`;
    const accountBtn = $('headerAccountBtn');
    if (accountBtn) {
      accountBtn.hidden = !ACCOUNT.loggedIn;
      accountBtn.textContent = '账户';
      accountBtn.title = ACCOUNT.loggedIn ? ACCOUNT.username : '账户';
    }
    const strip = $('accountStrip');
    if (strip) {
      strip.hidden = !ACCOUNT.loggedIn;
      $('accountStripName').textContent = ACCOUNT.loggedIn ? ACCOUNT.username : '账户';
    }
    const payBtn = $('headerPayBtn');
    if (COL.paid) {
      payBtn.textContent = '已解锁全部 ✓';
      payBtn.className = 'pill-btn paid';
    } else {
      payBtn.innerHTML = `<span class="yen">¥</span>${esc(CFG.price)} 解锁全部`;
      payBtn.className = 'pill-btn accent';
    }
    const tp = totalProgress();
    if ($('tabAtlasCnt')) $('tabAtlasCnt').textContent = String(tp.got);
    if ($('tabAtlasCntMob')) $('tabAtlasCntMob').textContent = String(tp.got);
  }

  function searchMatch(t, q) {
    if (!q) return '';
    const lq = q.toLowerCase();
    if (`${t.title} ${t.desc} ${t.cat}`.toLowerCase().includes(lq)) return '';
    const hit = resultItems(t.id).find(r => r.n.toLowerCase().includes(lq));
    return hit ? hit.n : null;
  }

  function dailyTest() {
    const pool = CATALOG.tests;
    const d = new Date();
    const seed = `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
    let h = 0;
    for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    return pool[h % pool.length];
  }

  function randomTest() {
    const unlockedPool = CATALOG.tests.filter(t => !isLocked(t.id));
    const doneIds = new Set(COL.records.map(r => r.testId));
    const fresh = unlockedPool.filter(t => !doneIds.has(t.id));
    if (fresh.length) { startTest(fresh[Math.floor(Math.random() * fresh.length)].id); return; }
    if (!COL.paid && unlockedPool.length <= 1) {
      showToast(`你的免费试测已完成，解锁全站即可随机畅测全部 ${CATALOG.tests.length} 套测试！`, 3000);
      renderPayModal(null);
      return;
    }
    if (unlockedPool.length) startTest(unlockedPool[Math.floor(Math.random() * unlockedPool.length)].id);
  }

  function renderHome() {
    if (!CATALOG) return;
    renderHeader();

    const tp = totalProgress();
    const hintEl = $('payhint');
    if (COL.paid) {
      hintEl.className = 'hero-status is-paid';
      hintEl.textContent = `✓ 已解锁全站 ${CATALOG.tests.length} 套测试与 ${tp.total} 幅完整图鉴，无限次畅测`;
    } else if (COL.freeId) {
      const ft = testMeta(COL.freeId);
      hintEl.className = 'hero-status';
      hintEl.textContent = `已体验免费测试「${ft ? ft.title : ''}」（可无限重测），其余测试 ¥${CFG.price} 买断解锁`;
    } else {
      hintEl.className = 'hero-status';
      hintEl.textContent = `新访客任选 1 套免费完整试测，满意后 ¥${CFG.price} 买断解锁全站 ${CATALOG.tests.length} 套`;
    }

    $('searchClear').hidden = !curSearch;

    // 每日一测
    const daily = dailyTest();
    const dailyDone = COL.records.some(r => r.testId === daily.id);
    const dailyLocked = isLocked(daily.id);
    const dailyCta = dailyLocked ? '预览测试 →' : (dailyDone ? '查看结果 →' : '立即开始 →');
    $('dailyBox').innerHTML = `
      <div class="daily" role="button" tabindex="0" id="dailyCard">
        <img class="daily-thumb" src="${encodeImgPath(daily.cover)}" alt="${esc(daily.title)}封面" loading="eager" decoding="async">
        <div class="daily-info">
          <small>今日推荐 · 每日一测</small>
          <b>${esc(daily.title)}</b>
          <span>${esc(daily.desc)}</span>
        </div>
        <div class="daily-cta">${dailyCta}</div>
      </div>
    `;
    const dc = $('dailyCard');
    const triggerDaily = () => (dailyDone && !dailyLocked ? openDone(daily.id) : (dailyLocked ? openPreview(daily.id) : startTest(daily.id)));
    dc.addEventListener('click', triggerDaily);
    dc.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); triggerDaily(); } });

    // 分类胶囊
    const catCounts = { '全部': CATALOG.tests.length };
    CATALOG.tests.forEach(t => { catCounts[t.cat] = (catCounts[t.cat] || 0) + 1; });
    $('cats').innerHTML = CATALOG.cats.map(c => `
      <button type="button" class="catbtn ${c === curCat ? 'on' : ''}" data-cat="${esc(c)}">
        <span>${esc(c)}</span><span class="cat-cnt">${catCounts[c] || 0}</span>
      </button>
    `).join('');
    $('cats').querySelectorAll('.catbtn').forEach(btn => {
      btn.addEventListener('click', () => { curCat = btn.dataset.cat; renderHome(); });
    });

    // 测试目录网格
    const shown = CATALOG.tests.filter(t => (curCat === '全部' || t.cat === curCat) && searchMatch(t, curSearch) !== null);
    const groups = curCat === '全部'
      ? CATALOG.cats.slice(1).filter(c => shown.some(t => t.cat === c)).map(c => [c, shown.filter(t => t.cat === c)])
      : [[curCat, shown]];

    let tileIdx = 0;
    const tileHTML = t => {
      const eager = tileIdx++ < 8;
      const done = COL.records.some(r => r.testId === t.id);
      const locked = isLocked(t.id);
      const match = searchMatch(t, curSearch);
      const favOn = isFav(t.id);
      let badgeHTML = '<span class="badge-tag free">免费试测</span>';
      if (done) badgeHTML = '<span class="badge-tag done">已测 ✓ · 看结果</span>';
      else if (locked) badgeHTML = `<span class="badge-tag locked">🔒 预览 · ¥${esc(CFG.price)} 解锁</span>`;
      else if (!COL.paid && COL.freeId === t.id) badgeHTML = '<span class="badge-tag free">免费测 · 可重测</span>';
      else if (COL.paid) badgeHTML = '<span class="badge-tag free">点击开始 →</span>';

      return `
        <article class="tile ${locked ? 'locked' : ''}" data-id="${esc(t.id)}">
          ${t.visual ? '<span class="visual-pill">纯图选</span>' : ''}
          <button type="button" class="fav ${favOn ? 'on' : ''}" data-fav="${esc(t.id)}" aria-label="${favOn ? '取消收藏' : '收藏'}${esc(t.title)}" aria-pressed="${favOn}">${favOn ? '★' : '☆'}</button>
          <div class="tile-main" role="button" tabindex="0" data-open="${esc(t.id)}" data-done="${done ? '1' : '0'}" data-locked="${locked ? '1' : '0'}">
            <div class="tile-cover-wrap">
              <img class="coverimg" src="${encodeImgPath(t.cover)}" alt="${esc(t.title)}封面插画" ${eager ? 'loading="eager" fetchpriority="high"' : 'loading="lazy"'} decoding="async">
            </div>
            <div class="tile-body">
              <h3>${esc(t.title)}</h3>
              <p>${esc(t.desc)}</p>
              ${match ? `<div class="match">含结果「${esc(match)}」</div>` : ''}
            </div>
          </div>
          <div class="tile-foot">
            ${badgeHTML}
            ${done ? `<button type="button" class="again-btn" data-again="${esc(t.id)}">再测一次</button>` : ''}
          </div>
        </article>
      `;
    };

    const gridEl = $('testGrid');
    gridEl.innerHTML = shown.length
      ? groups.map(([c, ts]) => `<div class="grouptitle">${esc(c)}</div>${ts.map(tileHTML).join('')}`).join('')
      : '<div class="gridempty">没有找到匹配的测试或结果，试试换个关键词，或点击清空搜索。</div>';

    gridEl.querySelectorAll('[data-fav]').forEach(btn => btn.addEventListener('click', e => toggleFav(btn.dataset.fav, e)));
    gridEl.querySelectorAll('[data-again]').forEach(btn => btn.addEventListener('click', e => { e.stopPropagation(); startTest(btn.dataset.again); }));
    gridEl.querySelectorAll('[data-open]').forEach(el => {
      const act = () => {
        if (el.dataset.done === '1') openDone(el.dataset.open);
        else if (el.dataset.locked === '1') openPreview(el.dataset.open);
        else startTest(el.dataset.open);
      };
      const warm = () => prefetchTest(el.dataset.open);
      el.addEventListener('pointerenter', warm, { once: true });
      el.addEventListener('touchstart', warm, { passive: true, once: true });
      el.addEventListener('click', act);
      el.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); act(); } });
    });

    renderProgress();
    renderBadges();
    renderFavs();
    renderRecords();
    renderCompare();
    renderAllWalls();
  }

  function renderProgress() {
    const tp = totalProgress();
    $('progressBox').innerHTML = `
      <div class="ptotal">
        <div class="ptotal-head">
          <b>已点亮图鉴 ${tp.got} / ${tp.total}</b>
          <span>${tp.pct}%</span>
        </div>
        <div class="pbar"><i style="width:${tp.pct}%"></i></div>
        <details>
          <summary>查看 ${CATALOG.tests.length} 套测试分项进度</summary>
          ${CATALOG.tests.map(t => {
            const p = testProgress(t);
            const pct = p.total ? Math.round((p.got / p.total) * 100) : 0;
            return `<div class="prow"><span class="pname">${esc(t.title)}</span><div class="pbar"><i style="width:${pct}%"></i></div><span class="pnum">${p.got}/${p.total}</span></div>`;
          }).join('')}
        </details>
      </div>
    `;
  }

  function renderBadges() {
    const done = new Set(COL.records.map(r => r.testId));
    const n = done.size;
    const tp = totalProgress();
    const list = [
      { icon: '初', name: '初见本我', desc: '完成任意 1 套测试', got: n >= 1 },
      { icon: '涉', name: '小有涉猎', desc: '完成 3 套不同测试', got: n >= 3 },
      { icon: '达', name: '测试达人', desc: '完成 5 套不同测试', got: n >= 5 },
      { icon: '宗', name: '图鉴宗师', desc: '完成 10 套不同测试', got: n >= 10 },
      { icon: '兽', name: '异兽收藏家', desc: '山海异兽集齐 6 只', got: unlockedBeasts.size >= 6 },
      { icon: '成', name: '图鉴大成', desc: '总图鉴点亮过半', got: tp.pct >= 50 }
    ];
    CATALOG.cats.slice(1).forEach(cat => {
      const ts = CATALOG.tests.filter(t => t.cat === cat);
      const cnt = ts.filter(t => done.has(t.id)).length;
      list.push({ icon: cat[0], name: `${cat}全测`, desc: `完成${cat}类（${cnt}/${ts.length}）`, got: ts.length > 0 && cnt === ts.length });
    });

    $('badgeBox').innerHTML = `<div class="badges">${list.map(b => `
      <div class="badge ${b.got ? 'got' : ''}">
        <span class="bic">${esc(b.icon)}</span>
        <div><b>${esc(b.name)}${b.got ? ' ✓' : ''}</b><small>${esc(b.desc)}</small></div>
      </div>
    `).join('')}</div>`;
  }

  function renderFavs() {
    const favs = COL.favs.map(testMeta).filter(Boolean);
    const box = $('favBox');
    if (!favs.length) {
      box.innerHTML = '<div class="surface-card"><p class="hint">还没有收藏任何测试，点击测试封面右上角的星标即可收进这里。</p></div>';
      return;
    }
    box.innerHTML = CATALOG.cats.slice(1)
      .filter(c => favs.some(t => t.cat === c))
      .map(c => `<div class="favcat">${esc(c)}类</div>` + favs.filter(t => t.cat === c).map(t => {
        const done = COL.records.some(r => r.testId === t.id);
        return `
          <div class="rec">
            <div class="rec-main" role="button" tabindex="0" data-fav-open="${esc(t.id)}" data-done="${done ? '1' : '0'}">
              <b>${esc(t.title)}</b>
              <small>${esc(t.desc)}</small>
            </div>
            <div class="rec-actions">
              ${done ? `<button type="button" class="again-btn" data-again="${esc(t.id)}">再测</button>` : ''}
              <button type="button" class="star-btn" data-unfav="${esc(t.id)}" aria-label="取消收藏${esc(t.title)}">★</button>
            </div>
          </div>
        `;
      }).join('')).join('');

    box.querySelectorAll('[data-fav-open]').forEach(el => {
      const act = () => (el.dataset.done === '1' ? openDone(el.dataset.favOpen) : (isLocked(el.dataset.favOpen) ? openPreview(el.dataset.favOpen) : startTest(el.dataset.favOpen)));
      el.addEventListener('click', act);
      el.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); act(); } });
    });
    box.querySelectorAll('[data-again]').forEach(btn => btn.addEventListener('click', () => startTest(btn.dataset.again)));
    box.querySelectorAll('[data-unfav]').forEach(btn => btn.addEventListener('click', e => toggleFav(btn.dataset.unfav, e)));
  }

  function renderRecords() {
    const box = $('myBox');
    if (!COL.records.length) {
      box.innerHTML = '<div class="surface-card"><p class="hint">还没有已测记录，回到「探索测试」挑一套测测看吧。</p></div>';
      return;
    }
    box.innerHTML = COL.records.slice(0, 12).map(r => {
      const t = testMeta(r.testId);
      const dateStr = new Date(r.at).toLocaleDateString('zh-CN');
      return `
        <div class="rec">
          <div class="rec-main" role="button" tabindex="0" data-rec-test="${esc(r.testId)}" data-rec-key="${esc(r.resultKey)}">
            <b>${esc(t ? t.title : r.testId)} · ${esc(r.resultName)}</b>
            <small>测于 ${dateStr} · 点击查看完整解析</small>
          </div>
          <div class="rec-actions">
            <button type="button" class="again-btn" data-again="${esc(r.testId)}">再测</button>
          </div>
        </div>
      `;
    }).join('');

    box.querySelectorAll('[data-rec-test]').forEach(el => {
      const act = () => openRecord(el.dataset.recTest, el.dataset.recKey);
      el.addEventListener('click', act);
      el.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); act(); } });
    });
    box.querySelectorAll('[data-again]').forEach(btn => btn.addEventListener('click', () => startTest(btn.dataset.again)));
  }

  function renderAllWalls() {
    const box = $('allWalls');
    box.innerHTML = CATALOG.tests.map((t, idx) => {
      const items = resultItems(t.id);
      const unlockedSet = t.id === 'shanhai' ? unlockedBeasts : new Set(COL.unlocked[t.id] || []);
      const showAll = isPaid();
      const gotCnt = unlockedSet.size;
      const openAttr = idx === 0 ? 'open' : '';

      return `
        <details class="wallbox" ${openAttr}>
          <summary>
            <span>${esc(t.title)}图鉴</span>
            <span class="wall-sum-right">${showAll ? `全部 ${items.length} 幅已开放` : `已点亮 ${gotCnt} / ${items.length}`}</span>
          </summary>
          <div class="wall">
            ${items.map(r => {
              const un = showAll || unlockedSet.has(r.k);
              if (un) {
                return `
                  <div class="beast" role="button" tabindex="0" data-wall-test="${esc(t.id)}" data-wall-key="${esc(r.k)}">
                    <div class="ph"><img src="${encodeImgPath(r.img)}" alt="${esc(r.n)}" loading="lazy" decoding="async"></div>
                    <b>${esc(r.n)}</b>
                    ${r.tierName ? `<small>${esc(CATALOG.series[r.series]?.name || '')} · ${esc(r.tierName)}</small>` : ''}
                  </div>
                `;
              }
              return `
                <div class="beast lock" aria-disabled="true">
                  <div class="ph">？</div>
                  <b>？？？</b>
                  ${r.tierName ? `<small>${esc(CATALOG.series[r.series]?.name || '')} · ${esc(r.tierName)}</small>` : ''}
                </div>
              `;
            }).join('')}
          </div>
          <button type="button" class="wallclose">收起图鉴 ↑</button>
        </details>
      `;
    }).join('');

    box.querySelectorAll('[data-wall-test]').forEach(el => {
      const act = () => openRecord(el.dataset.wallTest, el.dataset.wallKey);
      el.addEventListener('click', act);
      el.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); act(); } });
    });
    box.querySelectorAll('details.wallbox').forEach(det => {
      det.addEventListener('toggle', () => {
        if (det.open) det.querySelectorAll('img[loading="lazy"]').forEach(img => { img.loading = 'eager'; });
      });
    });
    box.querySelectorAll('.wallclose').forEach(btn => {
      btn.addEventListener('click', () => {
        const d = btn.closest('details');
        if (d) { d.open = false; d.scrollIntoView({ block: 'nearest' }); }
      });
    });
  }

  // ================= 答题引擎（支持情景文本 + 通用纯图选） =================
  function buildVisualDeck(data) {
    const templates = [[0, 1, 2, 3], [4, 5, 6, 7], [0, 2, 4, 6], [1, 3, 5, 7]];
    const resolveImg = (scKey, styleKey) => {
      if (data.sceneImgMap && data.sceneImgMap[scKey]) {
        return data.sceneImgMap[scKey].replace('{style}', styleKey);
      }
      return `aesthetic-opt/${styleKey}_${scKey}.webp`;
    };
    const perScene = data.scenes.map(sc => {
      const st = shuffleArr(data.styles);
      return shuffleArr(templates).map(tpl => [
        sc.q,
        shuffleArr(tpl.map(i => st[i])).map(sk => {
          const cap = (data.sceneCaptions && data.sceneCaptions[sk] && data.sceneCaptions[sk][sc.k]) || '';
          const weight = (data.styleWeights && data.styleWeights[sk]) || 2;
          return [cap, { [sk]: weight }, resolveImg(sc.k, sk)];
        })
      ]);
    });
    const deck = [];
    for (let r = 0; r < 4; r++) {
      shuffleArr(perScene.map((_, i) => i)).forEach(i => deck.push(perScene[i][r]));
    }
    const target = data.draw || deck.length;
    if (deck.length < target) {
      // 追加一轮均衡混合抽题（确保每风格均等）
      const extraSt = shuffleArr(data.styles);
      const extraTpl = [[0, 1, 2, 3], [4, 5, 6, 7], [0, 2, 4, 6], [1, 3, 5, 7]];
      extraTpl.forEach((tpl, idx) => {
        if (deck.length >= target) return;
        const sc = data.scenes[idx % data.scenes.length];
        deck.push([
          sc.q,
          shuffleArr(tpl.map(i => extraSt[i])).map(sk => [
            (data.sceneCaptions && data.sceneCaptions[sk] && data.sceneCaptions[sk][sc.k]) || '',
            { [sk]: (data.styleWeights && data.styleWeights[sk]) || 2 },
            resolveImg(sc.k, sk)
          ])
        ]);
      });
    }
    return deck.slice(0, target);
  }

  async function startTest(id) {
    const t = testMeta(id);
    if (!t) return;
    if (isLocked(id)) {
      openPreview(id);
      return;
    }
    if (!COL.gender) {
      askGender(() => startTest(id), true);
      return;
    }

    clearAllTimers();
    const loadingHint = setTimeout(() => showToast('正在加载题目…', 2000), 250);
    let data;
    try {
      data = await loadTest(id);
    } catch {
      clearTimeout(loadingHint);
      showToast('题库加载失败，请稍后重试');
      return;
    }
    clearTimeout(loadingHint);
    if ($('toast') && $('toast').textContent === '正在加载题目…') $('toast').hidden = true;

    const isVisual = data.engine === 'aesthetic' || data.engine === 'visual';
    const deck = isVisual
      ? buildVisualDeck(data)
      : shuffleArr(data.q).slice(0, Math.min(data.draw || 20, data.q.length));

    quizState = { testId: id, data, deck, idx: 0, ans: [], pickLock: false, cover: t.cover, isVisual };
    closeModal();
    closePay();
    showView('quiz');
    setHash(`#/quiz/${encodeURIComponent(id)}`);
    renderQuestion();
  }

  function renderQuestion() {
    if (!quizState) return;
    quizState.pickLock = false;
    const { data, deck, idx, ans, cover, isVisual } = quizState;
    const total = deck.length;
    const pct = Math.round(((idx + 1) / total) * 100);

    $('qtitle').textContent = data.title;
    $('qno').textContent = `第 ${idx + 1} / ${total} 题 · ${pct}%`;
    $('barfill').style.width = `${pct}%`;
    $('qbar').setAttribute('aria-valuenow', String(pct));
    $('prevbtn').disabled = idx === 0;

    const item = deck[idx];
    const rawQ = (COL.gender === 'm' && item[2]) || (COL.gender === 'n' && item[3]) || item[0];
    const qText = data.engine === 'shanhai' ? shTxt(rawQ, 1) : rawQ;
    const opts = item[1];

    if (isVisual) {
      preloadUpcomingVisuals(deck, idx, 4);
      $('qbox').innerHTML = `
        <div class="q-card">
          <p class="q">${esc(qText)}</p>
          <div class="imggrid">
            ${opts.map(([cap, , imgRel], i) => `
              <button type="button" class="imgopt ${ans[idx] === i ? 'sel' : ''}" data-opt="${i}">
                <span class="ph2"><img src="${encodeImgPath(imgRel)}" alt="${esc(cap || `选项${'ABCD'[i]}`)}" loading="eager" fetchpriority="high" decoding="async"></span>
                <span class="cap">${'ABCD'[i]}${cap ? `. ${esc(cap)}` : ''}</span>
              </button>
            `).join('')}
          </div>
        </div>
      `;
    } else {
      $('qbox').innerHTML = `
        <div class="q-card">
          <div class="quiz-banner">
            <img src="${encodeImgPath(cover)}" alt="" aria-hidden="true">
            <div class="quiz-banner-inner">
              <small>观己图鉴 · 凭第一直觉作答</small>
              <strong>${esc(data.title)}</strong>
            </div>
          </div>
          <p class="q">${esc(qText)}</p>
          ${opts.map((o, i) => {
            const rawOpt = (COL.gender === 'm' && o[2]) || (COL.gender === 'n' && o[3]) || o[0];
            const optText = data.engine === 'shanhai' ? shTxt(rawOpt, 1) : rawOpt;
            return `<button type="button" class="opt ${ans[idx] === i ? 'sel' : ''}" data-opt="${i}">${'ABCD'[i]}. ${esc(optText)}</button>`;
          }).join('')}
        </div>
      `;
    }

    $('qbox').querySelectorAll('[data-opt]').forEach(btn => {
      btn.addEventListener('click', () => pickOption(btn, Number(btn.dataset.opt)));
    });
  }

  function pickOption(btn, optIndex) {
    if (!quizState || quizState.pickLock) return;
    quizState.pickLock = true;
    btn.classList.add('pick');
    quizState.ans[quizState.idx] = optIndex;

    later(() => {
      if (!quizState) return;
      quizState.idx++;
      if (quizState.idx < quizState.deck.length) renderQuestion();
      else finishQuiz();
    }, 150);
  }

  function quizPrev() {
    if (!quizState || quizState.idx <= 0) return;
    clearAllTimers();
    quizState.idx--;
    renderQuestion();
  }

  // ================= 结果渲染 + 雷达图 + 小红书一键配文 =================
  function genericSectionsHTML(copy, openFirst = true) {
    const order = ['性格', '隐藏面', '人际', '恋爱', '工作', '雷区', '适合搭子', '幸运物', '忠告'];
    const labels = { '性格': '性格底色', '人际': '人际关系', '恋爱': '恋爱模式', '工作': '工作学习', '雷区': '雷区提醒', '忠告': '一句话忠告' };
    const items = order.filter(k => copy && copy[k]);
    return {
      count: items.length,
      html: items.map((k, i) => `
        <details ${openFirst && i === 0 ? 'open' : ''}>
          <summary>${esc(labels[k] || k)}</summary>
          <div class="body"><p>${esc(shTxt(copy[k]))}</p></div>
        </details>
      `).join('')
    };
  }

  function beastSectionsHTML(b, bloodHTML, radarHTML) {
    const a = b.analysis || {};
    const stats = Object.entries(b.stats).map(([k, v]) => vrow(k, v)).join('');
    const map = [
      ['hidden', '隐藏面'], ['social', '人际关系'], ['love', '恋爱模式'],
      ['work', '工作学习'], ['landmine', '雷区提醒'], ['advice', '一句话忠告']
    ].filter(([k]) => a[k]);

    const parts = [];
    if (bloodHTML) {
      parts.push(`<details open><summary>血脉构成与六维雷达图</summary><div class="body"><div class="radar-layout">${radarHTML || ''}<div>${bloodHTML}<p>主系血脉决定你的本命异兽，副系是藏在性格里的另一面。</p></div></div></div></details>`);
    }
    parts.push(`<details open><summary>四维图谱</summary><div class="body">${stats}</div></details>`);
    parts.push(`<details open><summary>性格底色</summary><div class="body"><p><b>${esc(shTxt(b.trait))}</b></p><p>${esc(shTxt(a.personality || b.desc))}</p><div class="traits">${b.tags.map(t => `<span>${esc(shTxt(t))}</span>`).join('')}</div></div></details>`);
    map.forEach(([k, label]) => {
      parts.push(`<details><summary>${esc(label)}</summary><div class="body"><p>${esc(shTxt(a[k]))}</p></div></details>`);
    });
    parts.push(`<details><summary>适合搭子与幸运物</summary><div class="body"><p>${esc(shTxt(a.partnerNote) || `异兽搭子：${b.partner}`)}</p><p>${esc(shTxt(a.luckyNote) || `今日幸运物：${shTxt(b.lucky)}`)}</p></div></details>`);
    parts.push(`<details><summary>山海经原文出处</summary><div class="body"><p class="src">${esc(b.source)}</p></div></details>`);
    return { count: parts.length, html: parts.join('') };
  }

  function finishQuiz() {
    const { testId, data, deck, ans } = quizState;
    quizState = null;

    if (data.engine === 'shanhai') {
      const score = {};
      Object.keys(data.series).forEach(k => { score[k] = 0; });
      ans.forEach((a, i) => {
        if (a != null) Object.entries(deck[i][1][a][1]).forEach(([k, v]) => { score[k] = (score[k] || 0) + v; });
      });
      const sorted = Object.entries(score).sort((a, b) => b[1] - a[1]);
      const total = sorted.reduce((s, [, v]) => s + v, 0) || 1;
      const [mainKey, mainScore] = sorted[0];
      const [subKey] = sorted[1];
      const share = mainScore / total;
      const th = data.thresholds;
      const tier = share < th[0] ? 1 : share < th[1] ? 2 : share < th[2] ? 3 : 4;
      const b = data.beasts.find(x => x.series === mainKey && x.tier === tier) || data.beasts[0];
      const ps = pct100(sorted.map(([, v]) => v));

      consumeFree('shanhai');
      recordResult('shanhai', b.id, b.name);

      lastResult = {
        kind: 'beast',
        testId: 'shanhai',
        resultKey: b.id,
        title: data.title,
        b,
        sorted,
        total,
        mainKey,
        subKey,
        imgPath: b.img,
        noFav: false
      };

      $('rcard').innerHTML = `
        <div class="rcard-media"><img src="${encodeImgPath(b.img)}" alt="${esc(b.name)}"></div>
        <div class="rcard-info">
          <div class="rcard-tag">${esc(data.series[mainKey].name)} · ${esc(b.tierName)}档</div>
          <h3>${esc(b.name)}</h3>
          <div class="rcard-sub">${esc(b.pinyin)} · ${esc(shTxt(b.title))} · 第 ${tier} 档</div>
          <div class="quote">「${esc(shTxt(b.quote))}」</div>
          <p class="rcard-desc">${esc(shTxt(b.desc))}</p>
          <div class="traits">${b.tags.map(t => `<span>${esc(shTxt(t))}</span>`).join('')}</div>
          <div class="rcard-meta-box">
            主系血脉 <b>${esc(data.series[mainKey].name)} ${ps[0]}%</b> · 副系血脉 <b>${esc(data.series[subKey].name)} ${ps[1]}%</b><br>
            异兽搭子 <b>${esc(b.partner)}</b> · 今日幸运物 <b>${esc(shTxt(b.lucky))}</b>
          </div>
        </div>
      `;

      const nameFn = (k, i) => data.series[k].name + (i === 0 ? ' · 主' : i === 1 ? ' · 副' : '');
      const bloodHTML = vrows(sorted, nameFn).join('');
      const radarHTML = renderRadarSVG(sorted, k => data.series[k].name);
      const secs = beastSectionsHTML(b, bloodHTML, radarHTML);
      $('analysis').innerHTML = `<h2>完整深度解析</h2><p class="hint">你的血脉雷达图与「${esc(b.name)}」的 ${secs.count} 项性格图谱，点开细看。</p>${secs.html}`;
      renderResultActions('shanhai', b.id, false);
    } else if (data.engine === 'bxian') {
      const scores = data.dims.map(() => 0);
      ans.forEach((a, i) => { if (a != null) { const o = deck[i][1][a]; scores[o[1]] += 2; scores[o[2]] += 1; } });
      let catIdx = 0; for (let i = 1; i < scores.length; i++) if (scores[i] > scores[catIdx]) catIdx = i;
      const cat = data.dims[catIdx];
      const norm = Math.sqrt(scores.reduce((x, v) => x + v * v, 0)) || 1;
      const cand = Object.entries(data.results).filter(([, r]) => r.cat === cat)
        .map(([k, r]) => ({ k, r, cos: r.vec.reduce((x, v, i) => x + v * scores[i], 0) / (norm * Math.sqrt(r.vec.reduce((x, v) => x + v * v, 0))) }))
        .sort((a, b) => b.cos - a.cos || a.k.localeCompare(b.k));
      let winC = cand[0];
      if (winC.r.rare) { const bestReg = cand.find(c => !c.r.rare); if (bestReg && winC.cos - bestReg.cos < 0.004) winC = bestReg; }
      const win = winC.k, b = data.results[win];
      const sorted = data.dims.map((d, i) => [d, scores[i]]).sort((a, b2) => b2[1] - a[1]);
      const total = scores.reduce((x, v) => x + v, 0) || 1;
      const names = {}; data.dims.forEach(d => { names[d] = d; });
      const ps = pct100(sorted.map(([, v]) => v));
      consumeFree(testId); recordResult(testId, win, b.n);
      lastResult = { kind: 'standard', testId, resultKey: win, title: data.title, b, sorted, total, names, imgPath: b.img, noFav: false };
      renderResultActions(testId, win, false);
      $('rcard').innerHTML = `
        <div class="rcard-media"><img src="${encodeImgPath(b.img)}" alt="${esc(b.n)}"></div>
        <div class="rcard-info">
          <div class="rcard-tag">${esc(data.title)} · ${esc(cat)}类 · 专属图鉴${b.rare ? ' · 稀有' : ''}</div>
          <h3>${esc(b.n)}</h3>
          ${b.quote ? `<div class="quote">「${esc(shTxt(b.quote))}」</div>` : ''}
          <p class="rcard-desc">${esc(shTxt(b.d))}</p>
          <div class="rcard-meta-box">主导维度 <b>${esc(sorted[0][0])} ${ps[0]}%</b> · 次高维度 <b>${esc(sorted[1][0])} ${ps[1]}%</b></div>
        </div>`;
      const bars = vrows(sorted, k => names[k]).join('');
      const radarHTML = renderRadarSVG(sorted, k => names[k]);
      const copySecs = Object.entries(b.copy || {}).filter(([k]) => k !== '金句')
        .map(([k, v], i) => `<details ${i === 0 ? 'open' : ''}><summary>${esc(k)}</summary><div class="body"><p>${esc(shTxt(v))}</p></div></details>`).join('');
      $('analysis').innerHTML = `
        <h2>完整深度解析</h2>
        <p class="hint">你的「${esc(data.title)}」六维分布与「${esc(b.n)}」的完整图谱，点开细看。</p>
        <details open><summary>六维雷达图与分布构成</summary><div class="body"><div class="radar-layout">${radarHTML}<div>${bars}</div></div></div></details>
        ${copySecs}`;
    } else {
      const score = {};
      Object.keys(data.results).forEach(k => { score[k] = 0; });
      ans.forEach((a, i) => {
        if (a != null) Object.entries(deck[i][1][a][1]).forEach(([k, v]) => { score[k] = (score[k] || 0) + v; });
      });
      const sorted = shuffleArr(Object.entries(score)).sort((a, b) => b[1] - a[1]);
      const total = sorted.reduce((s, [, v]) => s + v, 0) || 1;
      const win = sorted[0][0];
      const secondKey = sorted[1][0];
      const b = data.results[win];
      const names = {};
      Object.entries(data.results).forEach(([k, r]) => { names[k] = r.n; });
      const ps = pct100(sorted.map(([, v]) => v));
      const isRare = !!(b.rare || (data.rare && data.rare.includes(win)));

      consumeFree(testId);
      lastResult = {
        kind: 'standard',
        testId,
        resultKey: win,
        title: data.title,
        b,
        sorted,
        total,
        names,
        imgPath: b.img,
        noFav: !!data.private
      };

      if (!data.private) {
        recordResult(testId, win, b.n);
        renderResultActions(testId, win, false);
      } else {
        $('resultActions').innerHTML = '';
      }

      const tagsHTML = [
        isRare ? '<span class="rare-tag">稀有结果</span>' : '',
        ...(b.t || []).map(t => `<span>${esc(shTxt(t))}</span>`),
        `<span>主导倾向 · ${esc(b.n)}</span>`,
        `<span>次高倾向 · ${esc(names[secondKey])}</span>`
      ].filter(Boolean).join('');

      $('rcard').innerHTML = `
        <div class="rcard-media"><img src="${encodeImgPath(b.img)}" alt="${esc(b.n)}"></div>
        <div class="rcard-info">
          <div class="rcard-tag">${esc(data.title)} · 专属图鉴${isRare ? ' · 稀有' : ''}</div>
          <h3>${esc(b.n)}</h3>
          ${b.quote ? `<div class="quote">「${esc(shTxt(b.quote))}」</div>` : ''}
          <p class="rcard-desc">${esc(shTxt(b.d))}</p>
          <div class="traits">${tagsHTML}</div>
          <div class="rcard-meta-box">
            最高维度 <b>${esc(b.n)} ${ps[0]}%</b> · 次高维度 <b>${esc(names[secondKey])} ${ps[1]}%</b>
            ${b.copy && b.copy['适合搭子'] ? `<br>适合搭子 <b>${esc(shTxt(b.copy['适合搭子']))}</b>` : ''}
          </div>
        </div>
      `;

      const bars = vrows(sorted, k => names[k]).join('');
      const radarHTML = renderRadarSVG(sorted, k => names[k]);
      const secs = genericSectionsHTML(b.copy || {}, false);
      const totalSecs = secs.count + 1;
      $('analysis').innerHTML = `
        <h2>完整深度解析</h2>
        <p class="hint">你的「${esc(data.title)}」维度雷达图与「${esc(b.n)}」的 ${totalSecs} 项性格图谱，点开细看。</p>
        <details open>
          <summary>维度雷达图与分布构成</summary>
          <div class="body">
            <div class="radar-layout">
              ${radarHTML}
              <div>${bars}<p>最高维度决定了你的核心图鉴，次高维度（${esc(names[secondKey])} ${ps[1]}%）则是藏在你日常里的另一面。</p></div>
            </div>
          </div>
        </details>
        ${secs.html}
      `;

      if (data.private) askSaveChoice(testId, win, b.n);
    }

    $('savebox').hidden = true;
    $('savestatus').textContent = '';
    showView('result');
    setHash(`#/result/${encodeURIComponent(testId)}/${encodeURIComponent(lastResult.resultKey)}`);
  }

  function copyXiaohongshuText() {
    if (!lastResult) return;
    const r = lastResult;
    const name = r.kind === 'beast' ? r.b.name : r.b.n;
    const quote = shTxt(r.b.quote || '');
    const text = [
      `在「观己图鉴」测完了【${r.title}】，我的专属图鉴是：${name} ✨`,
      quote ? `「${quote}」` : '',
      `本来只是随手测测，结果九维解析和雷达图准到有点起鸡皮疙瘩！工笔插画海报也好好看，直接存下来当壁纸了～`,
      `你们测出来是什么？来评论区晒图比一比 👇`,
      `#观己图鉴 #${r.title} #东方美学 #性格测试 #心理测试 #工笔插画`
    ].filter(Boolean).join('\n');

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => {
        showToast('✓ 已复制小红书晒图配文，可直接去发笔记粘贴！', 3000);
      }).catch(() => fallbackCopy(text));
    } else {
      fallbackCopy(text);
    }
  }

  function fallbackCopy(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
      showToast('✓ 已复制小红书晒图配文，可直接粘贴！', 3000);
    } catch {
      showToast('复制失败，请手动长按复制结果文案');
    }
    ta.remove();
  }

  // ================= 推荐下一个 =================
  function nextTest(curId) {
    const cur = testMeta(curId) || { id: curId, cat: '' };
    const done = new Set(COL.records.map(r => r.testId));
    const rel = CATALOG.related || {};
    return CATALOG.tests
      .filter(t => t.id !== curId)
      .map((t, i) => {
        let sc = 0;
        if (!done.has(t.id)) sc += 100;
        if (t.visual) sc += 18;
        if ((rel[cur.id] || []).includes(t.id)) sc += 40;
        else if ((rel[t.id] || []).includes(cur.id)) sc += 25;
        if (t.cat === cur.cat) sc += 20;
        if (isLocked(t.id)) sc -= 15;
        return { t, i, sc };
      })
      .sort((a, b) => b.sc - a.sc || a.i - b.i)[0]?.t;
  }

  function renderResultActions(testId, key, noFav) {
    const nx = nextTest(testId);
    const doneNx = nx && COL.records.some(r => r.testId === nx.id);
    const lockNx = nx && isLocked(nx.id);
    $('resultActions').innerHTML = `
      ${noFav ? '' : `<button type="button" class="favbtn" id="resFavBtn">${isFav(testId) ? '★ 已收藏这个测试' : '☆ 收藏这个测试'}</button>`}
      ${nx ? `
        <div class="nextcard" role="button" tabindex="0" id="nextTestCard">
          <small>测完推荐下一个${nx.visual ? ' · 纯图选' : ''}${doneNx ? '' : ' · 还没测过'}${lockNx ? ` · 预览 / ¥${CFG.price} 解锁` : ''}</small>
          <b>${esc(nx.title)}</b>
          <p>${esc(nx.desc)} →</p>
        </div>
      ` : ''}
    `;
    const fb = $('resFavBtn');
    if (fb) fb.addEventListener('click', e => toggleFav(testId, e));
    const nc = $('nextTestCard');
    if (nc) {
      const go = () => (lockNx ? openPreview(nx.id) : startTest(nx.id));
      nc.addEventListener('click', go);
      nc.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
    }
  }

  // ================= 详情弹窗 =================
  function openDone(testId) {
    const r = COL.records.find(x => x.testId === testId);
    if (r) openRecord(r.testId, r.resultKey);
    else startTest(testId);
  }

  async function openRecord(testId, key) {
    let data;
    try { data = await loadTest(testId); } catch { showToast('详情加载失败，请重试'); return; }

    if (testId === 'shanhai') {
      const b = data.beasts.find(x => x.id === key);
      if (!b) return;
      const secs = beastSectionsHTML(b, '', '');
      $('mbox').innerHTML = `
        <button type="button" class="modal-x" id="modalCloseX" aria-label="关闭详情">×</button>
        <div class="eyebrow">${esc(data.series[b.series].name)} · ${esc(b.tierName)}档</div>
        <div class="modal-media"><img src="${encodeImgPath(b.img)}" alt="${esc(b.name)}"></div>
        <h3 style="font-family:var(--font-serif);font-size:32px;margin:0">${esc(b.name)}</h3>
        <div class="rcard-sub">${esc(b.pinyin)} · ${esc(shTxt(b.title))}</div>
        <div class="quote">「${esc(shTxt(b.quote))}」</div>
        <p class="rcard-desc">${esc(shTxt(b.desc))}</p>
        <div class="traits">${b.tags.map(t => `<span>${esc(shTxt(t))}</span>`).join('')}</div>
        <div class="analysis">
          <h2>完整解析</h2>
          <p class="hint">「${esc(b.name)}」的 ${secs.count} 项性格图谱，点开细看。</p>
          ${secs.html}
        </div>
        <div class="modal-actions">
          <button type="button" class="btn ghost" id="modalRetry">再测一次</button>
          <button type="button" class="btn primary" id="modalCloseBtn">关闭返回</button>
        </div>
      `;
    } else {
      const r = data.results[key];
      if (!r) return;
      const isRare = !!(r.rare || (data.rare && data.rare.includes(key)));
      const secs = genericSectionsHTML(r.copy || {}, true);
      $('mbox').innerHTML = `
        <button type="button" class="modal-x" id="modalCloseX" aria-label="关闭详情">×</button>
        <div class="eyebrow">${esc(data.title)}${isRare ? ' · 稀有图鉴' : ''}</div>
        <div class="modal-media"><img src="${encodeImgPath(r.img)}" alt="${esc(r.n)}"></div>
        <h3 style="font-family:var(--font-serif);font-size:32px;margin:0">${esc(r.n)}</h3>
        ${r.quote ? `<div class="quote">「${esc(shTxt(r.quote))}」</div>` : ''}
        <p class="rcard-desc">${esc(shTxt(r.d))}</p>
        <div class="traits">
          ${isRare ? '<span class="rare-tag">稀有结果</span>' : ''}
          ${(r.t || []).map(t => `<span>${esc(shTxt(t))}</span>`).join('')}
          <span>${esc(data.title)}</span>
        </div>
        <div class="analysis">
          <h2>完整解析</h2>
          <p class="hint">「${esc(r.n)}」的 ${secs.count} 项性格图谱，点开细看。</p>
          ${secs.html}
        </div>
        <div class="modal-actions">
          <button type="button" class="btn ghost" id="modalRetry">再测一次</button>
          <button type="button" class="btn primary" id="modalCloseBtn">关闭返回</button>
        </div>
      `;
    }

    $('modalCloseX').addEventListener('click', closeModal);
    $('modalCloseBtn').addEventListener('click', closeModal);
    $('modalRetry').addEventListener('click', () => { closeModal(); startTest(testId); });
    $('modal').hidden = false;
    syncModalBodyClass();
  }

  // ================= 海报绘图（结果卡带六维雷达图 + 双人对比卡） =================
  function loadImg(src) {
    return new Promise((res, rej) => {
      const im = new Image();
      im.crossOrigin = 'anonymous';
      im.onload = () => res(im);
      im.onerror = rej;
      im.src = src;
    });
  }

  function wrapText(ctx, text, x, y, maxW, lh, maxLines = 6) {
    let line = ''; let yy = y; let lines = 0;
    for (const ch of String(text || '')) {
      if (ctx.measureText(line + ch).width > maxW && line) {
        lines++;
        if (lines >= maxLines) { ctx.fillText(line.slice(0, -1) + '…', x, yy); return yy + lh; }
        ctx.fillText(line, x, yy); yy += lh; line = ch;
      } else line += ch;
    }
    if (line) { ctx.fillText(line, x, yy); yy += lh; }
    return yy;
  }

  function drawPosterFooter(ctx, W, H) {
    const footY = H - 208;
    ctx.save();
    ctx.strokeStyle = '#D8C9AE'; ctx.lineWidth = 2; ctx.setLineDash([8, 8]);
    ctx.beginPath(); ctx.moveTo(72, footY - 18); ctx.lineTo(W - 72, footY - 18); ctx.stroke();
    ctx.restore();

    const qrSize = 132;
    if (typeof window.drawQRCode === 'function') {
      try {
        window.drawQRCode(ctx, CFG.siteUrl || 'https://test.tynriclab.cv/', 72, footY + 6, qrSize, '#1E1A15', '#FFFDF9');
        ctx.strokeStyle = '#CEBFA4'; ctx.lineWidth = 2; ctx.strokeRect(72, footY + 6, qrSize, qrSize);
      } catch {}
    }

    ctx.save();
    ctx.textAlign = 'left';
    ctx.fillStyle = '#B3402A';
    ctx.font = 'bold 34px "Songti SC", "Noto Serif CJK SC", serif';
    ctx.fillText('观己图鉴 · 观山海，亦观己', 228, footY + 58);
    ctx.fillStyle = '#6D6252';
    ctx.font = '25px "PingFang SC", "Noto Sans CJK SC", sans-serif';
    ctx.fillText('扫码测出你的专属图鉴 · 结果仅供娱乐', 228, footY + 104);
    ctx.fillStyle = '#9A8F7D';
    ctx.font = '22px "PingFang SC", sans-serif';
    ctx.fillText('test.tynriclab.cv', 228, footY + 140);
    ctx.restore();

    ctx.save();
    ctx.translate(W - 140, footY + 74);
    ctx.rotate(-0.08);
    ctx.strokeStyle = '#B3402A'; ctx.lineWidth = 5; ctx.strokeRect(-56, -56, 112, 112);
    ctx.fillStyle = '#B3402A'; ctx.font = 'bold 36px "Songti SC", "Noto Serif CJK SC", serif'; ctx.textAlign = 'center';
    ctx.fillText('观己', 0, -6); ctx.fillText('图鉴', 0, 38);
    ctx.restore();
  }

  async function makeCardBlob() {
    if (!lastResult) throw new Error('暂无结果');
    const r = lastResult;
    const W = 1080; const H = 1560;
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const x = c.getContext('2d');

    x.fillStyle = '#FAF6EE'; x.fillRect(0, 0, W, H);
    x.strokeStyle = '#1E1A15'; x.lineWidth = 5; x.strokeRect(32, 32, W - 64, H - 64);
    x.strokeStyle = '#D8C9AE'; x.lineWidth = 2; x.strokeRect(44, 44, W - 88, H - 88);

    x.fillStyle = '#B3402A'; x.fillRect(72, 72, 180, 56);
    x.fillStyle = '#FFFDF9'; x.font = 'bold 30px "Songti SC", "Noto Serif CJK SC", serif'; x.textAlign = 'center';
    x.fillText('观己图鉴', 162, 111);

    x.textAlign = 'right'; x.fillStyle = '#766A59'; x.font = '26px "PingFang SC", sans-serif';
    const subTag = r.kind === 'beast' ? `${CATALOG.series[r.mainKey].name} · ${r.b.tierName}档` : `${r.title} · 专属图鉴`;
    x.fillText(subTag, W - 72, 110);

    // 顶部大图
    const box = { x: 72, y: 154, w: W - 144, h: 500 };
    x.fillStyle = '#F2E9D8'; x.fillRect(box.x, box.y, box.w, box.h);
    try {
      const im = await loadImg(encodeImgPath(r.imgPath));
      const sc = Math.min(box.w / im.width, box.h / im.height);
      const iw = im.width * sc; const ih = im.height * sc;
      x.drawImage(im, box.x + (box.w - iw) / 2, box.y + (box.h - ih) / 2, iw, ih);
    } catch {}
    x.strokeStyle = '#E3D8C3'; x.lineWidth = 2; x.strokeRect(box.x, box.y, box.w, box.h);

    // 标题 + 金句 + 简介
    let y = box.y + box.h + 74;
    x.textAlign = 'left';
    const nameStr = r.kind === 'beast' ? r.b.name : r.b.n;
    x.fillStyle = '#1E1A15'; x.font = 'bold 70px "Songti SC", "Noto Serif CJK SC", serif';
    x.fillText(nameStr, 72, y);
    y += 52;

    if (r.b.quote) {
      x.fillStyle = '#B3402A'; x.font = 'bold 34px "Songti SC", "Noto Serif CJK SC", serif';
      y = wrapText(x, `「${shTxt(r.b.quote)}」`, 72, y, W - 144, 48, 2) + 12;
    }

    x.fillStyle = '#5C5244'; x.font = '28px "PingFang SC", sans-serif';
    const descStr = r.kind === 'beast' ? shTxt(r.b.desc) : shTxt(r.b.d);
    y = wrapText(x, descStr, 72, y, W - 144, 42, 3) + 26;

    // 底部左：六维雷达图；右：Top 4 维度条
    const nameFn = r.kind === 'beast' ? k => CATALOG.series[k].name : k => r.names[k] || k;
    const radarCenterY = Math.min(y + 135, H - 375);
    drawCanvasRadar(x, 260, radarCenterY, 108, r.sorted, nameFn);

    const ps = pct100(r.sorted.map(([, v]) => v));
    const rows = r.sorted.map((item, i) => [item[0], ps[i]]).filter(([, p]) => p > 0).slice(0, 4);
    let ry = radarCenterY - 78;
    x.textAlign = 'left';
    x.font = 'bold 26px "Songti SC", serif';
    x.fillStyle = '#1E1A15';
    x.fillText('核心维度分布', 486, ry - 26);
    x.font = '25px "PingFang SC", sans-serif';
    rows.forEach(([k, pct], i) => {
      const lbl = nameFn(k);
      x.fillStyle = '#1E1A15';
      x.fillText(lbl.length > 5 ? lbl.slice(0, 5) : lbl, 486, ry + 18);
      x.fillStyle = '#EFE4CD';
      x.fillRect(628, ry - 2, 290, 20);
      x.fillStyle = i === 0 ? '#B3402A' : i === 1 ? '#8B9B6E' : '#A67C2E';
      x.fillRect(628, ry - 2, (290 * pct) / 100, 20);
      x.fillStyle = '#1E1A15';
      x.fillText(`${pct}%`, 934, ry + 18);
      ry += 48;
    });

    drawPosterFooter(x, W, H);
    return new Promise((res, rej) => c.toBlob(b => (b ? res(b) : rej(new Error('生成失败'))), 'image/png'));
  }

  function safeExportFilename(prefix, testId, key) {
    const cleanKey = String(key || 'card').replace(/[^a-zA-Z0-9_-]/g, '');
    return `${prefix}-${testId}${cleanKey ? '-' + cleanKey : ''}.png`;
  }

  async function saveCard() {
    const btn = $('savebtn'); const status = $('savestatus'); const box = $('savebox');
    btn.disabled = true; const oldText = btn.textContent; btn.textContent = '正在绘制高清海报…';
    status.textContent = ''; status.className = 'status-msg';

    try {
      const blob = await makeCardBlob();
      if (saveCardURL) URL.revokeObjectURL(saveCardURL);
      saveCardURL = URL.createObjectURL(blob);
      const filename = safeExportFilename('guanji', lastResult.testId, lastResult.resultKey);
      $('saveimg').src = saveCardURL;

      if (/MicroMessenger/i.test(navigator.userAgent)) {
        box.hidden = false;
        $('savehint').textContent = '微信内长按上方图片即可保存到相册';
        status.textContent = '海报已生成，长按下方图片保存';
      } else {
        const a = document.createElement('a'); a.href = saveCardURL; a.download = filename;
        document.body.appendChild(a); a.click(); a.remove();
        box.hidden = false;
        $('savehint').textContent = '已触发自动下载；搭配右侧「复制小红书晒图配文」可直接发笔记';
        status.textContent = `已生成海报（${filename}）`;
      }
      status.className = 'status-msg ok';
      box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } catch (e) {
      status.textContent = `生成失败，请重试（${e.message || e}）`;
      status.className = 'status-msg err';
      box.hidden = true;
    } finally {
      btn.disabled = false; btn.textContent = oldText;
    }
  }

  // ================= 双人对比 =================
  function renderCompare() {
    const box = $('compareBox');
    if (COL.records.length < 2) {
      box.innerHTML = `
        <p class="hint" style="margin-bottom:14px">完成并保存至少 2 套测试结果后，即可在这里任选两条生成双人契合对比海报。</p>
        <button type="button" class="btn primary sm" id="cmpGoExplore" style="width:auto">去「探索测试」再测一套 →</button>
      `;
      $('cmpGoExplore').addEventListener('click', () => switchTab('explore'));
      return;
    }
    compareSelA = Math.min(compareSelA, COL.records.length - 1);
    compareSelB = Math.min(compareSelB, COL.records.length - 1);
    if (compareSelB === compareSelA) compareSelB = (compareSelA + 1) % COL.records.length;

    const opts = sel => COL.records.map((r, i) => {
      const t = testMeta(r.testId);
      return `<option value="${i}" ${i === sel ? 'selected' : ''}>${esc(t ? t.title : r.testId)} · ${esc(r.resultName)}</option>`;
    }).join('');

    box.innerHTML = `
      <div class="cmp-grid">
        <select class="cmpselect" id="cmpA" aria-label="选择结果一">${opts(compareSelA)}</select>
        <select class="cmpselect" id="cmpB" aria-label="选择结果二">${opts(compareSelB)}</select>
      </div>
      <button type="button" class="btn primary mt-md" id="cmpBtn">生成双人对比海报</button>
      <p id="cmpstatus" class="status-msg" role="status"></p>
      <img id="compareImg" alt="双人对比海报预览" hidden>
    `;

    $('cmpA').addEventListener('change', e => { compareSelA = Number(e.target.value); });
    $('cmpB').addEventListener('change', e => { compareSelB = Number(e.target.value); });
    $('cmpBtn').addEventListener('click', saveCompare);
  }

  async function saveCompare() {
    const btn = $('cmpBtn'); const status = $('cmpstatus');
    btn.disabled = true; const old = btn.textContent; btn.textContent = '正在绘制对比海报…'; status.textContent = '';

    try {
      const ra = COL.records[compareSelA]; const rb = COL.records[compareSelB];
      const [da, db] = await Promise.all([loadTest(ra.testId), loadTest(rb.testId)]);

      const infoOf = (r, data) => {
        if (r.testId === 'shanhai') {
          const b = data.beasts.find(x => x.id === r.resultKey);
          return { title: data.title, name: b ? b.name : r.resultName, quote: b ? shTxt(b.quote) : '', desc: b ? shTxt(b.desc) : '', img: b ? b.img : '' };
        }
        const x = data.results[r.resultKey];
        return { title: data.title, name: x ? x.n : r.resultName, quote: x ? shTxt(x.quote || '') : '', desc: x ? shTxt(x.d) : '', img: x ? x.img : '' };
      };

      const A = infoOf(ra, da); const B = infoOf(rb, db);
      const W = 1080; const H = 1400;
      const c = document.createElement('canvas'); c.width = W; c.height = H;
      const x = c.getContext('2d');

      x.fillStyle = '#FAF6EE'; x.fillRect(0, 0, W, H);
      x.strokeStyle = '#1E1A15'; x.lineWidth = 5; x.strokeRect(32, 32, W - 64, H - 64);

      x.fillStyle = '#B3402A'; x.fillRect(72, 68, 180, 56);
      x.fillStyle = '#FFFDF9'; x.font = 'bold 30px "Songti SC", "Noto Serif CJK SC", serif'; x.textAlign = 'center';
      x.fillText('观己图鉴', 162, 107);
      x.fillStyle = '#1E1A15'; x.font = 'bold 46px "Songti SC", "Noto Serif CJK SC", serif';
      x.fillText('双人契合对比', W / 2 + 80, 112);

      const drawCol = async (info, cx) => {
        const w = 420; let y = 196;
        x.fillStyle = '#B3402A'; x.font = 'bold 28px "PingFang SC", sans-serif'; x.textAlign = 'center';
        x.fillText(info.title, cx, y); y += 24;

        const box = { x: cx - w / 2, y, w, h: 480 };
        x.fillStyle = '#F2E9D8'; x.fillRect(box.x, box.y, box.w, box.h);
        if (info.img) {
          try {
            const im = await loadImg(encodeImgPath(info.img));
            const sc = Math.min(box.w / im.width, box.h / im.height);
            const iw = im.width * sc; const ih = im.height * sc;
            x.drawImage(im, box.x + (box.w - iw) / 2, box.y + (box.h - ih) / 2, iw, ih);
          } catch {}
        }
        x.strokeStyle = '#E3D8C3'; x.lineWidth = 2; x.strokeRect(box.x, box.y, box.w, box.h);

        y = box.y + box.h + 64;
        x.fillStyle = '#1E1A15'; x.font = 'bold 50px "Songti SC", "Noto Serif CJK SC", serif';
        x.fillText(info.name, cx, y); y += 48;

        x.textAlign = 'left';
        if (info.quote) {
          x.fillStyle = '#B3402A'; x.font = 'bold 28px "Songti SC", "Noto Serif CJK SC", serif';
          y = wrapText(x, `「${info.quote}」`, cx - w / 2, y, w, 40, 2) + 8;
        }
        x.fillStyle = '#5C5244'; x.font = '26px "PingFang SC", sans-serif';
        wrapText(x, info.desc, cx - w / 2, y, w, 38, 3);
      };

      await drawCol(A, 300); await drawCol(B, 780);

      x.fillStyle = '#B3402A'; x.beginPath(); x.arc(W / 2, 460, 50, 0, Math.PI * 2); x.fill();
      x.fillStyle = '#FFFDF9'; x.font = 'bold 38px "Songti SC", serif'; x.textAlign = 'center'; x.fillText('VS', W / 2, 474);

      let h = 0; const seed = `${ra.testId}:${ra.resultKey}|${rb.testId}:${rb.resultKey}`;
      for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
      const same = ra.testId === rb.testId; const ta = testMeta(ra.testId); const tb = testMeta(rb.testId);
      const tag = same ? '同测对比' : (ta && tb && ta.cat === tb.cat ? '同分类对比' : '跨界组合');
      x.fillStyle = '#1E1A15'; x.font = 'bold 34px "Songti SC", "Noto Serif CJK SC", serif';
      x.fillText(`${tag} · 趣味契合指数 ${68 + (h % 31)}%`, W / 2, H - 246);

      drawPosterFooter(x, W, H);

      const blob = await new Promise((res, rej) => c.toBlob(b => (b ? res(b) : rej(new Error('toBlob failed'))), 'image/png'));
      if (compareURL) URL.revokeObjectURL(compareURL);
      compareURL = URL.createObjectURL(blob);
      const img = $('compareImg'); img.src = compareURL; img.hidden = false;

      const a = document.createElement('a'); a.href = compareURL; a.download = 'guanji-compare-card.png';
      document.body.appendChild(a); a.click(); a.remove();
      status.textContent = '对比海报已生成并开始下载，长按图片也可保存';
      status.className = 'status-msg ok';
    } catch (e) {
      status.textContent = `生成失败，请重试（${e.message || e}）`;
      status.className = 'status-msg err';
    } finally {
      btn.disabled = false; btn.textContent = old;
    }
  }

  // ================= 路由与事件 =================
  function handleHashChange() {
    const h = location.hash || '#/';
    if (h === '#/' || h === '#' || h === '') { switchTab('explore', true); return; }
    if (h === '#/atlas') { switchTab('atlas', true); return; }
    if (h === '#/compare') { switchTab('compare', true); return; }
    const qm = h.match(/^#\/quiz\/([^/?]+)/);
    if (qm) {
      const tid = decodeURIComponent(qm[1]);
      if (!quizState || quizState.testId !== tid) startTest(tid);
      return;
    }
    const rm = h.match(/^#\/result\/([^/?]+)\/([^/?]+)/);
    if (rm) {
      const tid = decodeURIComponent(rm[1]); const rk = decodeURIComponent(rm[2]);
      if (!lastResult || lastResult.testId !== tid || lastResult.resultKey !== rk) {
        goHome(true); openRecord(tid, rk);
      }
    }
  }

  function bindEvents() {
    $('brandLink').addEventListener('click', e => { e.preventDefault(); switchTab('explore'); });
    document.querySelectorAll('.app-tab').forEach(btn => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    $('heroVisualBtn').addEventListener('click', () => {
      const id = testMeta('oriental_realm') ? 'oriental_realm' : 'aesthetic';
      if (isLocked(id)) openPreview(id); else startTest(id);
    });
    $('heroAtlasBtn').addEventListener('click', () => switchTab('atlas'));

    $('genderBtn').addEventListener('click', () => {
      askGender(() => {
        renderHome();
        if (quizState && !$('quiz').hidden) renderQuestion();
      }, false);
    });
    $('headerPayBtn').addEventListener('click', () => {
      if (COL.paid) showToast(`您已解锁全部 ${CATALOG.tests.length} 套测试与全部工笔图鉴！`);
      else renderPayModal(null);
    });
    $('headerAccountBtn').addEventListener('click', () => renderPayModal(null));
    $('accountStripName').addEventListener('click', () => renderPayModal(null));
    $('accountStripPass').addEventListener('click', () => {
      renderPayModal(null);
      setAccountMode('password');
    });
    $('accountStripOut').addEventListener('click', logoutAccount);

    const si = $('searchInput');
    si.addEventListener('input', () => { curSearch = si.value.trim(); renderHome(); });
    $('searchClear').addEventListener('click', () => { si.value = ''; curSearch = ''; renderHome(); si.focus(); });
    $('randomBtn').addEventListener('click', randomTest);

    $('prevbtn').addEventListener('click', quizPrev);
    $('quizExitBtn').addEventListener('click', () => goHome());
    $('resHomeBtn').addEventListener('click', () => goHome());
    $('resRetryBtn').addEventListener('click', () => {
      if (lastResult && lastResult.testId) startTest(lastResult.testId);
      else goHome();
    });

    $('savebtn').addEventListener('click', saveCard);
    $('xhsCopyBtn').addEventListener('click', copyXiaohongshuText);
    $('saveCloseBtn').addEventListener('click', () => { $('savebox').hidden = true; });

    $('payCloseX').addEventListener('click', closePay);
    $('submitCodeBtn').addEventListener('click', () => handleSubmitCode());
    $('unlockcode').addEventListener('keydown', e => { if (e.key === 'Enter') handleSubmitCode(); });
    $('tabLogin').addEventListener('click', () => setAccountMode('login'));
    $('tabRegister').addEventListener('click', () => setAccountMode('register'));
    $('loginBtn').addEventListener('click', () => submitAccount('login'));
    $('registerBtn').addEventListener('click', () => submitAccount('register'));
    $('logoutBtn').addEventListener('click', logoutAccount);
    $('changePassOpenBtn').addEventListener('click', () => setAccountMode('password'));
    $('changePassBackBtn').addEventListener('click', () => setAccountMode('login'));
    $('changePassBtn').addEventListener('click', submitPasswordChange);
    $('payAliBtn').addEventListener('click', () => startPay('alipay'));
    $('payWxBtn').addEventListener('click', () => startPay('wechat'));
    $('copyPayCodeBtn').addEventListener('click', copyPayCode);
    $('payXhsBtn').addEventListener('click', showXhsNotice);
    $('accountPass').addEventListener('keydown', e => {
      if (e.key === 'Enter') submitAccount(accountMode === 'register' ? 'register' : 'login');
    });
    document.querySelectorAll('.pass-toggle').forEach(btn => {
      btn.addEventListener('click', () => {
        const input = $(btn.dataset.target);
        if (!input) return;
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        btn.textContent = show ? '隐藏' : '显示';
      });
    });

    $('modal').addEventListener('click', e => { if (e.target === $('modal')) closeModal(); });
    $('paymodal').addEventListener('click', e => { if (e.target === $('paymodal')) closePay(); });
    $('privmodal').addEventListener('click', e => {
      if (e.target === $('privmodal') && !genderRequired && !pendingSave) closePriv();
    });

    document.addEventListener('keydown', e => {
      if (e.key !== 'Escape') return;
      if (!$('modal').hidden) closeModal();
      else if (!$('paymodal').hidden) closePay();
      else if (!$('privmodal').hidden && !genderRequired && !pendingSave) closePriv();
      else if (!$('savebox').hidden) $('savebox').hidden = true;
    });

    window.addEventListener('hashchange', handleHashChange);
  }

  async function submitAccount(mode) {
    const statusEl = $('paystatus');
    const username = $('accountUser').value.trim();
    const password = $('accountPass').value;
    statusEl.textContent = mode === 'register' ? '注册中…' : '登录中…';
    statusEl.className = 'status-msg';
    try {
      const { res, data } = await api(mode === 'register' ? '/api/register' : '/api/login', {
        method: 'POST',
        body: JSON.stringify({ username, password })
      });
      if (!res.ok || !data || !data.ok) {
        statusEl.textContent = (data && data.message) || '暂时无法连接，请稍后再试';
        statusEl.className = 'status-msg err';
        return;
      }
      $('accountPass').value = '';
      await refreshAccount();
      if (!ACCOUNT.loggedIn) {
        statusEl.textContent = '暂时无法连接，请稍后再试';
        statusEl.className = 'status-msg err';
        return;
      }
      renderHome();
      statusEl.textContent = '';
      if (ACCOUNT.unlocked) {
        closePay();
        showToast('已解锁');
      }
    } catch {
      statusEl.textContent = '暂时无法连接，请稍后再试';
      statusEl.className = 'status-msg err';
    }
  }

  async function submitPasswordChange() {
    const statusEl = $('paystatus');
    statusEl.textContent = '保存中…';
    statusEl.className = 'status-msg';
    try {
      const { res, data } = await api('/api/password', {
        method: 'POST',
        body: JSON.stringify({
          currentPassword: $('currentPass').value,
          newPassword: $('newPass').value
        })
      });
      if (!res.ok || !data || !data.ok) {
        statusEl.textContent = (data && data.message) || '暂时无法连接，请稍后再试';
        statusEl.className = 'status-msg err';
        return;
      }
      $('currentPass').value = '';
      $('newPass').value = '';
      await refreshAccount();
      setAccountMode('login');
      statusEl.textContent = '已保存';
    } catch {
      statusEl.textContent = '暂时无法连接，请稍后再试';
      statusEl.className = 'status-msg err';
    }
  }

  async function logoutAccount() {
    try { await api('/api/logout', { method: 'POST', body: '{}' }); } catch {}
    ACCOUNT = { loggedIn: false, username: '', unlocked: false, payConfigured: ACCOUNT.payConfigured, payCode: '', itemUrl: ACCOUNT.itemUrl };
    applyAccountUnlock();
    renderAccountBox();
    renderHome();
  }

  function showXhsNotice() {
    const notice = $('payChannelNotice');
    const shop = CFG.xhsShopUrl && /^https?:\/\//i.test(CFG.xhsShopUrl) ? CFG.xhsShopUrl : '';
    if (shop) location.href = shop;
    notice.textContent = '小红书购买后获得兑换码';
    notice.hidden = false;
  }

  async function copyPayCode() {
    const code = ($('payCodeValue') && $('payCodeValue').value) || ACCOUNT.payCode || '';
    const notice = $('payChannelNotice');
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      notice.hidden = false;
      notice.textContent = '已复制';
    } catch {
      $('payCodeValue').select();
      notice.hidden = false;
      notice.textContent = '请手动复制';
    }
  }

  async function startPay(payway) {
    const notice = $('payChannelNotice');
    notice.hidden = false;
    if (!ACCOUNT.loggedIn) {
      notice.textContent = '请先登录或注册';
      return;
    }
    if (!ACCOUNT.payConfigured) {
      notice.textContent = '支付暂未开放';
      return;
    }
    notice.textContent = '正在打开…';
    try {
      const { res, data } = await api('/api/orders', {
        method: 'POST',
        body: JSON.stringify({ payway })
      });
      if (data && data.alreadyUnlocked) {
        ACCOUNT.unlocked = true;
        applyAccountUnlock();
        closePay();
        renderHome();
        return;
      }
      if (!res.ok || !data || !data.ok) {
        notice.textContent = (data && data.message) || '暂时无法付款';
        return;
      }
      if (data.payCode) {
        ACCOUNT.payCode = data.payCode;
        if ($('payCodeValue')) $('payCodeValue').value = data.payCode;
      }
      notice.textContent = '付款完成后自动解锁';
      try { sessionStorage.setItem('shanhai-pending-pay', '1'); } catch {}
      if (data.url) location.href = data.url;
    } catch {
      notice.textContent = '暂时无法付款';
    }
  }

  function pollPay() {
    let left = 40;
    const tick = async () => {
      left -= 1;
      try {
        await refreshAccount();
        if (ACCOUNT.unlocked) {
          try { sessionStorage.removeItem('shanhai-pending-pay'); } catch {}
          closePay();
          renderHome();
          showToast('已解锁');
          return;
        }
        const { data } = await api('/api/pay/status', { method: 'GET' });
        if (data && data.unlocked) {
          try { sessionStorage.removeItem('shanhai-pending-pay'); } catch {}
          await refreshAccount();
          closePay();
          renderHome();
          showToast('已解锁');
          return;
        }
      } catch {}
      if (left > 0) later(tick, 3000);
    };
    later(tick, 3000);
  }

  async function boot() {
    loadStorage();
    bindEvents();

    try {
      const [catData, atlasData] = await Promise.all([
        fetchJSON('data/catalog.json?v=20261231b'),
        fetchJSON('data/atlas.json?v=20261231b')
      ]);
      CATALOG = catData;
      ATLAS = atlasData;
    } catch (e) {
      $('testGrid').innerHTML = `<div class="gridempty">数据加载失败，请刷新页面重试（${esc(e.message)}）</div>`;
      return;
    }

    // 首屏渲染后静默预热全部 34 套题库包（约 225KB gzip），点击任意测试 0ms 秒开
    const warmAll = () => {
      preloadBundleQuietly();
      // 顺便预热首页主打「东方画境图测」首批窗景图
      ['mist_bamboo', 'peach_spring', 'snow_plum', 'lantern_market'].forEach(k => preloadImage(`oriental-opt/win_${k}.webp`));
    };
    if (window.requestIdleCallback) requestIdleCallback(warmAll, { timeout: 1200 });
    else setTimeout(warmAll, 500);

    if (COL.freeId && !CATALOG.tests.some(t => t.id === COL.freeId)) {
      COL.freeId = null;
      saveCol();
    }

    await refreshAccount();
    renderHome();

    const params = new URLSearchParams(location.search);
    const urlCode = params.get('code') || params.get('unlock');
    let pending = '';
    try { pending = sessionStorage.getItem('shanhai-pending-pay') || ''; } catch {}
    if (params.get('paid') === '1' || pending) {
      await refreshAccount();
      renderHome();
      if (ACCOUNT.unlocked) {
        try { sessionStorage.removeItem('shanhai-pending-pay'); } catch {}
        showToast('已解锁');
      }
      else if (pending) {
        renderPayModal(null);
        pollPay();
      }
      if (params.get('paid') === '1') {
        history.replaceState(null, '', location.pathname + (location.hash || '#/'));
      }
    } else if (urlCode && !COL.paid) {
      renderPayModal(null);
      $('unlockcode').value = urlCode.trim().toUpperCase();
      history.replaceState(null, '', location.pathname + (location.hash || '#/'));
    }

    handleHashChange();
  }

  boot();
})();
