/**
 * 观己图鉴（GUANJI ATLAS）· 核心前端引擎 v2.0
 * - 外部 JSON 按需懒加载（告别 30MB 单文件卡顿）
 * - 完整 URL Hash 路由（支持浏览器前进/后退）
 * - 正规内购渠道引导（支持小红书店铺 + 微信支付渠道并行）+ SHA-256 签名解锁码白名单 + 一键链接兑换 (?code=...)
 * - 博物馆级高清分享海报与双人契合对比卡（内置真二维码）
 */
(function () {
  'use strict';

  const CFG = window.SHANHAI_CONFIG || {
    brandName: '观己图鉴',
    brandSubtitle: '观山海，亦观己',
    siteUrl: 'https://test.tynriclab.cv/',
    price: '0.99',
    originalPrice: '9.90',
    currency: '¥',
    codeSalt: 'shanhai-atlas-v2-2026',
    legacyCodeHash: 509333456,
    verifyEndpoint: '',
    channels: [],
    supportContact: ''
  };

  // ================= 全局状态 =================
  let CATALOG = null; // { cats, tests, related, series }
  let ATLAS = null;   // { [testId]: [{ k, n, img, py?, series?, tierName?, rare? }] }
  let CODE_HASHES = null; // Set<string>
  const TEST_CACHE = new Map();

  let curCat = '全部';
  let curSearch = '';
  let unlockedBeasts = new Set();
  let COL = { favs: [], records: [], unlocked: {}, freeId: null, paid: false, gender: null, unlockMeta: null };

  // 答题态
  let quizState = null; // { testId, data, deck, idx, ans, pickLock }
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

  // ================= 本地存储（兼容旧版数据结构） =================
  function loadStorage() {
    try {
      const savedCol = JSON.parse(localStorage.getItem('shanhai-collection-v1') || '{}');
      COL = Object.assign(COL, savedCol);
    } catch {}
    try {
      const savedBeasts = JSON.parse(localStorage.getItem('shanhai-unlocked') || '[]');
      if (Array.isArray(savedBeasts)) unlockedBeasts = new Set(savedBeasts);
    } catch {}
  }

  function saveCol() {
    try {
      localStorage.setItem('shanhai-collection-v1', JSON.stringify(COL));
    } catch {}
  }

  function saveUnlockedBeasts() {
    try {
      localStorage.setItem('shanhai-unlocked', JSON.stringify([...unlockedBeasts]));
    } catch {}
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
      x = swap
        ? x.split('她').join('\uE000').split('他').join('她').split('\uE000').join('他')
        : x.split('她').join('他');
    } else {
      x = x.split('她').join('对方').split('他').join('对方');
    }
    return x;
  }

  // ================= 数据加载 =================
  async function fetchJSON(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`加载失败 (${res.status}): ${url}`);
    return res.json();
  }

  async function loadTest(id) {
    if (TEST_CACHE.has(id)) return TEST_CACHE.get(id);
    const data = await fetchJSON(`data/tests/${encodeURIComponent(id)}.json?v=20261224`);
    TEST_CACHE.set(id, data);
    return data;
  }

  async function loadCodeHashes() {
    if (CODE_HASHES) return CODE_HASHES;
    try {
      const db = await fetchJSON('data/code_hashes.json?v=20261224');
      CODE_HASHES = new Set(db.hashes || []);
    } catch {
      CODE_HASHES = new Set();
    }
    return CODE_HASHES;
  }

  // ================= 付费墙 & 签名解锁码校验 =================
  function isPaid() {
    return !!COL.paid;
  }

  function testMeta(id) {
    return CATALOG ? CATALOG.tests.find(t => t.id === id) : null;
  }

  function isLocked(id) {
    return !COL.paid && !!COL.freeId && COL.freeId !== id;
  }

  function consumeFree(id) {
    if (!COL.paid && !COL.freeId) {
      COL.freeId = id;
      saveCol();
    }
  }

  function normalizeCode(raw) {
    return String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  }

  function legacyHash(str) {
    let h = 5381;
    for (const c of str) h = (((h << 5) + h) + c.charCodeAt(0)) >>> 0;
    return h;
  }

  async function sha256Hex16(text) {
    if (window.crypto && window.crypto.subtle) {
      const buf = new TextEncoder().encode(text);
      const digest = await window.crypto.subtle.digest('SHA-256', buf);
      return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
    }
    return '';
  }

  async function verifyUnlockCode(rawInput) {
    const trimmed = String(rawInput || '').trim().toUpperCase();
    if (!trimmed) {
      return { ok: false, reason: '请先输入您的解锁码。' };
    }
    const norm = normalizeCode(trimmed);
    if (norm.length < 6) {
      return { ok: false, reason: '解锁码长度不正确，请检查是否完整（示例：SH26-XXXX-XXXX）。' };
    }

    // 1. 兼容旧版单码哈希
    if (CFG.legacyCodeHash && (legacyHash(trimmed) === CFG.legacyCodeHash || legacyHash(norm) === CFG.legacyCodeHash)) {
      return { ok: true, mode: 'legacy' };
    }

    // 2. 如已配置服务端在线核销接口，优先走服务端
    if (CFG.verifyEndpoint) {
      try {
        const res = await fetch(CFG.verifyEndpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: trimmed, normalized: norm })
        });
        const data = await res.json();
        if (data && data.valid) return { ok: true, mode: 'remote' };
        return { ok: false, reason: (data && data.message) || '未查询到该解锁码，请核对后重试。' };
      } catch {
        // 网络失败时降级到本地白名单校验
      }
    }

    // 3. 本地 SHA-256 哈希白名单校验（无法从公开仓库反推明文）
    const hashes = await loadCodeHashes();
    const h = await sha256Hex16(`${CFG.codeSalt}:${norm}`);
    if (h && hashes.has(h)) {
      return { ok: true, mode: 'hash' };
    }

    return { ok: false, reason: '解锁码无效或输入有误，请核对字母与数字（注意区分 2/Z、8/B 等）后重试。' };
  }

  function renderPayModal(targetId) {
    payTarget = targetId || null;
    const t = targetId ? testMeta(targetId) : null;
    $('paytitle').textContent = t ? `解锁「${t.title}」及全部测试` : `解锁全部 ${CATALOG.tests.length} 套测试`;
    $('payDesc').textContent = COL.freeId
      ? `你已使用过免费试测，已测项目可永久免费重测。买断解锁后立即可畅测全部 ${CATALOG.tests.length} 套测试并点亮 280 幅完整图鉴。`
      : `任意挑选 1 套即可免费完整体验；若想一次畅玩全部 ${CATALOG.tests.length} 套测试并点亮全部 280 幅高清图鉴，可随时买断解锁。`;

    $('payPriceNum').textContent = CFG.price || '0.99';
    $('payOrigPrice').textContent = CFG.originalPrice ? `${CFG.currency || '¥'}${CFG.originalPrice}` : '';
    $('paySupport').textContent = CFG.supportContact ? ` ${CFG.supportContact}` : '';
    $('paystatus').textContent = '';
    $('paystatus').className = 'status-msg';
    $('payChannelNotice').hidden = true;
    $('unlockcode').value = '';

    const chBox = $('payChannels');
    const channels = Array.isArray(CFG.channels) ? CFG.channels : [];
    chBox.innerHTML = channels.map(ch => `
      <button type="button" class="channel-btn ${ch.primary ? 'primary' : ''}" data-ch="${esc(ch.id)}">
        <span class="channel-btn-text">
          <strong>${esc(ch.name)}${ch.badge ? `<span class="channel-badge">${esc(ch.badge)}</span>` : ''}</strong>
          <small>${esc(ch.desc || '')}</small>
        </span>
        <span class="channel-arrow" aria-hidden="true">→</span>
      </button>
    `).join('');

    chBox.querySelectorAll('.channel-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const ch = channels.find(c => c.id === btn.dataset.ch);
        if (!ch) return;
        const notice = $('payChannelNotice');
        if (ch.url && /^https?:\/\//i.test(ch.url)) {
          window.open(ch.url, '_blank', 'noopener,noreferrer');
          notice.textContent = `已为您打开「${ch.name}」购买页。付款 ¥${CFG.price} 获取解锁码后，直接粘贴到下方输入框点击「验证解锁」即可永久开通。`;
          notice.hidden = false;
        } else {
          notice.textContent = `「${ch.name}」收款链接尚未绑定：请站长在 site/js/config.js 中填入爱发电/面包多/发卡商品链接并导入卡密即可自动收款发货；已有解锁码可直接在此下方验证解锁。`;
          notice.hidden = false;
        }
      });
    });

    $('paymodal').hidden = false;
    syncModalBodyClass();
    // 预加载哈希库
    loadCodeHashes();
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
    statusEl.textContent = '正在验证解锁码…';
    statusEl.className = 'status-msg';

    const res = await verifyUnlockCode(code);
    btn.disabled = false;

    if (res.ok) {
      const norm = normalizeCode(code);
      COL.paid = true;
      COL.unlockMeta = {
        at: Date.now(),
        masked: norm.length >= 8 ? `${norm.slice(0, 4)}-****-${norm.slice(-4)}` : '****'
      };
      saveCol();
      closePay();
      renderHome();
      showToast('🎉 已成功解锁全部 33 套测试与 280 幅图鉴！', 3400);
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

  // ================= 数学 / 百分比 =================
  function pct100(vals) {
    const tot = vals.reduce((a, v) => a + v, 0);
    if (!tot) return vals.map(() => 0);
    const raw = vals.map(v => (v / tot) * 100);
    const base = raw.map(Math.floor);
    let left = 100 - base.reduce((a, v) => a + v, 0);
    raw.map((r, i) => [r - base[i], i])
      .sort((a, b) => b[0] - a[0])
      .forEach(([, i]) => {
        if (left > 0) { base[i]++; left--; }
      });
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

  // ================= 收藏与记录 =================
  function isFav(id) {
    return COL.favs.includes(id);
  }

  function toggleFav(id, ev) {
    if (ev) ev.stopPropagation();
    const adding = !isFav(id);
    COL.favs = adding ? [...COL.favs, id] : COL.favs.filter(x => x !== id);
    saveCol();
    renderHome();
    if (lastResult && lastResult.testId === id) {
      renderResultActions(id, lastResult.resultKey, lastResult.noFav);
    }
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

  // ================= 视图切换 & Hash 路由 =================
  function showView(name) {
    $('home').hidden = name !== 'home';
    $('quiz').hidden = name !== 'quiz';
    $('result').hidden = name !== 'result';
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  function setHash(h) {
    if (location.hash !== h) {
      history.pushState(null, '', h);
    }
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
    if (!skipHash) setHash('#/');
  }

  // ================= 弹窗管理 =================
  function closeModal() {
    $('modal').hidden = true;
    syncModalBodyClass();
  }

  function closePriv() {
    $('privmodal').hidden = true;
    syncModalBodyClass();
  }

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
        if (genderCb) {
          const fn = genderCb;
          genderCb = null;
          fn();
        }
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
      const p = pendingSave;
      pendingSave = null;
      if (lastResult) lastResult.noFav = true;
      renderResultActions(p.testId, p.win, true);
      showToast('已按不留痕模式展示本次结果');
    });
    $('privYes').addEventListener('click', () => {
      closePriv();
      if (!pendingSave) return;
      const p = pendingSave;
      pendingSave = null;
      recordResult(p.testId, p.win, p.name);
      if (lastResult) lastResult.noFav = false;
      renderResultActions(p.testId, p.win, false);
      showToast('已保存到已测记录与图鉴');
    });
    $('privmodal').hidden = false;
    syncModalBodyClass();
  }

  // ================= 首页渲染 =================
  function renderHeader() {
    const gMap = { f: '女', m: '男', n: '中性' };
    $('genderBtn').textContent = `措辞：${gMap[COL.gender] || '未设置'}`;
    const payBtn = $('headerPayBtn');
    if (COL.paid) {
      payBtn.textContent = '已解锁全部 ✓';
      payBtn.className = 'pill-btn paid';
    } else {
      payBtn.innerHTML = `<span class="yen">¥</span>${esc(CFG.price)} 解锁全部`;
      payBtn.className = 'pill-btn accent';
    }
  }

  function resultItems(testId) {
    return (ATLAS && ATLAS[testId]) || [];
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
    if (fresh.length) {
      startTest(fresh[Math.floor(Math.random() * fresh.length)].id);
      return;
    }
    if (!COL.paid && unlockedPool.length <= 1) {
      showToast('你的免费试测已完成，解锁全站即可随机畅测全部 33 套测试！', 3000);
      renderPayModal(null);
      return;
    }
    if (unlockedPool.length) {
      startTest(unlockedPool[Math.floor(Math.random() * unlockedPool.length)].id);
    }
  }

  function testProgress(t) {
    const items = resultItems(t.id);
    const total = items.length;
    const got = t.id === 'shanhai'
      ? unlockedBeasts.size
      : new Set(COL.unlocked[t.id] || []).size;
    return { got: Math.min(got, total), total };
  }

  function totalProgress() {
    let got = 0;
    let total = 0;
    CATALOG.tests.forEach(t => {
      const p = testProgress(t);
      got += p.got;
      total += p.total;
    });
    return { got, total, pct: total ? Math.round((got / total) * 100) : 0 };
  }

  function renderHome() {
    if (!CATALOG) return;
    renderHeader();

    // 顶部状态提示
    const hintEl = $('payhint');
    if (COL.paid) {
      hintEl.className = 'hero-status is-paid';
      hintEl.textContent = `✓ 已解锁全站 ${CATALOG.tests.length} 套测试与 280 幅完整图鉴，无限次畅测`;
    } else if (COL.freeId) {
      const ft = testMeta(COL.freeId);
      hintEl.className = 'hero-status';
      hintEl.textContent = `已体验免费测试「${ft ? ft.title : ''}」（可无限重测），其余测试 ¥${CFG.price} 一次买断解锁`;
    } else {
      hintEl.className = 'hero-status';
      hintEl.textContent = `新访客可任选 1 套完整免费试测，满意后 ¥${CFG.price} 买断解锁全站 33 套`;
    }

    // 搜索清空按钮状态
    $('searchClear').hidden = !curSearch;

    // 每日一测
    const daily = dailyTest();
    const dailyDone = COL.records.some(r => r.testId === daily.id);
    const dailyLocked = isLocked(daily.id);
    const dailyCta = dailyLocked ? `¥${CFG.price} 解锁 →` : (dailyDone ? '查看结果 →' : '立即开始 →');
    $('dailyBox').innerHTML = `
      <div class="daily" role="button" tabindex="0" id="dailyCard">
        <img class="daily-thumb" src="${encodeImgPath(daily.cover)}" alt="${esc(daily.title)}封面" loading="lazy" decoding="async">
        <div class="daily-info">
          <small>今日推荐 · 每日一测</small>
          <b>${esc(daily.title)}</b>
          <span>${esc(daily.desc)}</span>
        </div>
        <div class="daily-cta">${dailyCta}</div>
      </div>
    `;
    const dc = $('dailyCard');
    const triggerDaily = () => (dailyDone && !dailyLocked ? openDone(daily.id) : startTest(daily.id));
    dc.addEventListener('click', triggerDaily);
    dc.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); triggerDaily(); } });

    // 分类胶囊（带数量统计，flex-wrap 绝不截断）
    const catCounts = { '全部': CATALOG.tests.length };
    CATALOG.tests.forEach(t => { catCounts[t.cat] = (catCounts[t.cat] || 0) + 1; });
    $('cats').innerHTML = CATALOG.cats.map(c => `
      <button type="button" class="catbtn ${c === curCat ? 'on' : ''}" data-cat="${esc(c)}">
        <span>${esc(c)}</span><span class="cat-cnt">${catCounts[c] || 0}</span>
      </button>
    `).join('');
    $('cats').querySelectorAll('.catbtn').forEach(btn => {
      btn.addEventListener('click', () => {
        curCat = btn.dataset.cat;
        renderHome();
      });
    });

    // 测试卡片网格（无嵌套 button，语义完全规范）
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
      if (done) {
        badgeHTML = '<span class="badge-tag done">已测 ✓ · 看结果</span>';
      } else if (locked) {
        badgeHTML = `<span class="badge-tag locked">🔒 ¥${esc(CFG.price)} 解锁</span>`;
      } else if (!COL.paid && COL.freeId === t.id) {
        badgeHTML = '<span class="badge-tag free">免费测 · 可重测</span>';
      } else if (COL.paid) {
        badgeHTML = '<span class="badge-tag free">点击开始 →</span>';
      }

      return `
        <article class="tile ${locked ? 'locked' : ''}" data-id="${esc(t.id)}">
          <button type="button" class="fav ${favOn ? 'on' : ''}" data-fav="${esc(t.id)}" aria-label="${favOn ? '取消收藏' : '收藏'}${esc(t.title)}" aria-pressed="${favOn}">${favOn ? '★' : '☆'}</button>
          <div class="tile-main" role="button" tabindex="0" data-open="${esc(t.id)}" data-done="${done ? '1' : '0'}">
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
      : '<div class="gridempty">没有找到匹配的测试或结果，试试换个关键词，或点击右上角清空搜索。</div>';

    // 绑定卡片事件（彻底消除嵌套按钮冲突）
    gridEl.querySelectorAll('[data-fav]').forEach(btn => {
      btn.addEventListener('click', e => toggleFav(btn.dataset.fav, e));
    });
    gridEl.querySelectorAll('[data-again]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        startTest(btn.dataset.again);
      });
    });
    gridEl.querySelectorAll('[data-open]').forEach(el => {
      const act = () => (el.dataset.done === '1' ? openDone(el.dataset.open) : startTest(el.dataset.open));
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
          <summary>查看 33 套测试分项进度</summary>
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
      list.push({
        icon: cat[0],
        name: `${cat}全测`,
        desc: `完成${cat}类（${cnt}/${ts.length}）`,
        got: ts.length > 0 && cnt === ts.length
      });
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
      box.innerHTML = '<div class="surface-card"><p class="hint">还没有收藏任何测试，点击测试封面的星标即可收进这里。</p></div>';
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
      const act = () => (el.dataset.done === '1' ? openDone(el.dataset.favOpen) : startTest(el.dataset.favOpen));
      el.addEventListener('click', act);
      el.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); act(); } });
    });
    box.querySelectorAll('[data-again]').forEach(btn => btn.addEventListener('click', () => startTest(btn.dataset.again)));
    box.querySelectorAll('[data-unfav]').forEach(btn => btn.addEventListener('click', e => toggleFav(btn.dataset.unfav, e)));
  }

  function renderRecords() {
    const box = $('myBox');
    if (!COL.records.length) {
      box.innerHTML = '<div class="surface-card"><p class="hint">还没有已测记录，先挑一个感兴趣的测试测测看吧。</p></div>';
      return;
    }
    box.innerHTML = COL.records.slice(0, 10).map(r => {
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
      const unlockedSet = t.id === 'shanhai'
        ? unlockedBeasts
        : new Set(COL.unlocked[t.id] || []);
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
        if (det.open) {
          det.querySelectorAll('img[loading="lazy"]').forEach(img => { img.loading = 'eager'; });
        }
      });
    });
    box.querySelectorAll('.wallclose').forEach(btn => {
      btn.addEventListener('click', () => {
        const d = btn.closest('details');
        if (d) { d.open = false; d.scrollIntoView({ block: 'nearest' }); }
      });
    });
  }

  // ================= 答题引擎 =================
  function buildAestheticDeck(data) {
    // 6 大场景 × 4 轮平衡抽样 = 24 题，确保 8 种审美风格出现次数完全均等且文案与图片严格对应！
    const templates = [[0, 1, 2, 3], [4, 5, 6, 7], [0, 2, 4, 6], [1, 3, 5, 7]];
    const perScene = data.scenes.map(sc => {
      const st = shuffleArr(data.styles);
      return shuffleArr(templates).map(tpl => [
        sc.q,
        shuffleArr(tpl.map(i => st[i])).map(sk => {
          const cap = (data.sceneCaptions && data.sceneCaptions[sk] && data.sceneCaptions[sk][sc.k]) || '';
          const weight = (data.styleWeights && data.styleWeights[sk]) || 2;
          return [cap, { [sk]: weight }, `${sk}_${sc.k}`];
        })
      ]);
    });
    const deck = [];
    for (let r = 0; r < 4; r++) {
      shuffleArr(perScene.map((_, i) => i)).forEach(i => deck.push(perScene[i][r]));
    }
    return deck;
  }

  async function startTest(id) {
    const t = testMeta(id);
    if (!t) return;
    if (isLocked(id)) {
      renderPayModal(id);
      return;
    }
    if (!COL.gender) {
      askGender(() => startTest(id), true);
      return;
    }

    clearAllTimers();
    let loadingHint = setTimeout(() => showToast('正在加载题目…', 2000), 250);
    let data;
    try {
      data = await loadTest(id);
    } catch (e) {
      clearTimeout(loadingHint);
      showToast('题库加载失败，请稍后重试');
      return;
    }
    clearTimeout(loadingHint);
    if ($('toast') && $('toast').textContent === '正在加载题目…') $('toast').hidden = true;

    let deck;
    if (data.engine === 'aesthetic') {
      deck = buildAestheticDeck(data);
    } else {
      const count = Math.min(data.draw || 20, data.q.length);
      deck = shuffleArr(data.q).slice(0, count);
    }

    quizState = { testId: id, data, deck, idx: 0, ans: [], pickLock: false };
    closeModal();
    closePay();
    showView('quiz');
    setHash(`#/quiz/${encodeURIComponent(id)}`);
    renderQuestion();
  }

  function renderQuestion() {
    if (!quizState) return;
    quizState.pickLock = false;
    const { data, deck, idx, ans } = quizState;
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

    if (data.engine === 'aesthetic') {
      $('qbox').innerHTML = `
        <div class="q-card">
          <p class="q">${esc(qText)}</p>
          <div class="imggrid">
            ${opts.map(([cap, , imgKey], i) => `
              <button type="button" class="imgopt ${ans[idx] === i ? 'sel' : ''}" data-opt="${i}">
                <span class="ph2"><img src="${encodeImgPath(`aesthetic-opt/${imgKey}.webp`)}" alt="${esc(cap || `选项${'ABCD'[i]}`)}" decoding="async"></span>
                <span class="cap">${'ABCD'[i]}${cap ? `. ${esc(cap)}` : ''}</span>
              </button>
            `).join('')}
          </div>
        </div>
      `;
    } else {
      $('qbox').innerHTML = `
        <div class="q-card">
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
      if (quizState.idx < quizState.deck.length) {
        renderQuestion();
      } else {
        finishQuiz();
      }
    }, 260);
  }

  function quizPrev() {
    if (!quizState || quizState.idx <= 0) return;
    clearAllTimers();
    quizState.idx--;
    renderQuestion();
  }

  // ================= 计分与结果渲染 =================
  function genericSectionsHTML(copy, openFirst = true) {
    const order = ['性格', '隐藏面', '人际', '恋爱', '工作', '雷区', '适合搭子', '幸运物', '忠告'];
    const labels = {
      '性格': '性格底色',
      '人际': '人际关系',
      '恋爱': '恋爱模式',
      '工作': '工作学习',
      '雷区': '雷区提醒',
      '忠告': '一句话忠告'
    };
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

  function beastSectionsHTML(b, bloodHTML) {
    const a = b.analysis || {};
    const stats = Object.entries(b.stats).map(([k, v]) => vrow(k, v)).join('');
    const map = [
      ['hidden', '隐藏面'], ['social', '人际关系'], ['love', '恋爱模式'],
      ['work', '工作学习'], ['landmine', '雷区提醒'], ['advice', '一句话忠告']
    ].filter(([k]) => a[k]);

    const parts = [];
    if (bloodHTML) {
      parts.push(`<details open><summary>血脉构成</summary><div class="body">${bloodHTML}<p>主系血脉决定你的本命异兽，副系是藏在性格里的另一面。</p></div></details>`);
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

      const bloodHTML = vrows(sorted, (k, i) => data.series[k].name + (i === 0 ? ' · 主' : i === 1 ? ' · 副' : '')).join('');
      const secs = beastSectionsHTML(b, bloodHTML);
      $('analysis').innerHTML = `<h2>完整深度解析</h2><p class="hint">你的血脉构成与「${esc(b.name)}」的 ${secs.count} 项性格图谱，点开细看。</p>${secs.html}`;
      renderResultActions('shanhai', b.id, false);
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
            ${b.copy && (b.copy['适合搭子'] || b.copy['幸运物']) ? `<br>适合搭子 <b>${esc(shTxt(b.copy['适合搭子'] || ''))}</b>` : ''}
          </div>
        </div>
      `;

      const bars = vrows(sorted, k => names[k]).join('');
      const secs = genericSectionsHTML(b.copy || {}, false);
      const totalSecs = secs.count + 1;
      $('analysis').innerHTML = `
        <h2>完整深度解析</h2>
        <p class="hint">你的「${esc(data.title)}」维度分布与「${esc(b.n)}」的 ${totalSecs} 项性格图谱，点开慢慢看。</p>
        <details open>
          <summary>维度分布构成</summary>
          <div class="body">${bars}<p>最高维度决定了你的核心结果，次高维度（${esc(names[secondKey])} ${ps[1]}%）则是藏在你日常里的另一面。</p></div>
        </details>
        ${secs.html}
      `;

      if (data.private) {
        askSaveChoice(testId, win, b.n);
      }
    }

    $('savebox').hidden = true;
    $('savestatus').textContent = '';
    showView('result');
    setHash(`#/result/${encodeURIComponent(testId)}/${encodeURIComponent(lastResult.resultKey)}`);
  }

  // ================= 推荐下一个测试 =================
  function nextTest(curId) {
    const cur = testMeta(curId) || { id: curId, cat: '' };
    const done = new Set(COL.records.map(r => r.testId));
    const rel = CATALOG.related || {};
    return CATALOG.tests
      .filter(t => t.id !== curId)
      .map((t, i) => {
        let sc = 0;
        if (!done.has(t.id)) sc += 100;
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
          <small>测完推荐下一个${nx.cat === (testMeta(testId)?.cat) ? ` · 同为${nx.cat}类` : ''}${doneNx ? '' : ' · 还没测过'}${lockNx ? ` · ¥${CFG.price} 解锁` : ''}</small>
          <b>${esc(nx.title)}</b>
          <p>${esc(nx.desc)} →</p>
        </div>
      ` : ''}
    `;
    const fb = $('resFavBtn');
    if (fb) fb.addEventListener('click', e => toggleFav(testId, e));
    const nc = $('nextTestCard');
    if (nc) {
      const go = () => startTest(nx.id);
      nc.addEventListener('click', go);
      nc.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
    }
  }

  // ================= 详情弹窗（已测记录 / 图鉴墙） =================
  function openDone(testId) {
    const r = COL.records.find(x => x.testId === testId);
    if (r) openRecord(r.testId, r.resultKey);
    else startTest(testId);
  }

  async function openRecord(testId, key) {
    let data;
    try {
      data = await loadTest(testId);
    } catch {
      showToast('详情加载失败，请重试');
      return;
    }

    if (testId === 'shanhai') {
      const b = data.beasts.find(x => x.id === key);
      if (!b) return;
      const secs = beastSectionsHTML(b, '');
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
    $('modalRetry').addEventListener('click', () => {
      closeModal();
      startTest(testId);
    });
    $('modal').hidden = false;
    syncModalBodyClass();
  }

  // ================= 海报绘图工具（结果卡 + 双人对比卡） =================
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
    let line = '';
    let yy = y;
    let lines = 0;
    for (const ch of String(text || '')) {
      if (ctx.measureText(line + ch).width > maxW && line) {
        lines++;
        if (lines >= maxLines) {
          ctx.fillText(line.slice(0, -1) + '…', x, yy);
          return yy + lh;
        }
        ctx.fillText(line, x, yy);
        yy += lh;
        line = ch;
      } else {
        line += ch;
      }
    }
    if (line) {
      ctx.fillText(line, x, yy);
      yy += lh;
    }
    return yy;
  }

  function drawPosterFooter(ctx, W, H) {
    const footY = H - 208;
    // 分隔虚线
    ctx.save();
    ctx.strokeStyle = '#D8C9AE';
    ctx.lineWidth = 2;
    ctx.setLineDash([8, 8]);
    ctx.beginPath();
    ctx.moveTo(72, footY - 18);
    ctx.lineTo(W - 72, footY - 18);
    ctx.stroke();
    ctx.restore();

    // 左下真二维码
    const qrSize = 132;
    if (typeof window.drawQRCode === 'function') {
      try {
        window.drawQRCode(ctx, CFG.siteUrl || 'https://test.tynriclab.cv/', 72, footY + 6, qrSize, '#1E1A15', '#FFFDF9');
        ctx.strokeStyle = '#CEBFA4';
        ctx.lineWidth = 2;
        ctx.strokeRect(72, footY + 6, qrSize, qrSize);
      } catch {}
    }

    // 中间品牌说明（绝无重叠）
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

    // 右下朱砂印章
    ctx.save();
    ctx.translate(W - 140, footY + 74);
    ctx.rotate(-0.08);
    ctx.strokeStyle = '#B3402A';
    ctx.lineWidth = 5;
    ctx.strokeRect(-56, -56, 112, 112);
    ctx.fillStyle = '#B3402A';
    ctx.font = 'bold 36px "Songti SC", "Noto Serif CJK SC", serif';
    ctx.textAlign = 'center';
    ctx.fillText('观己', 0, -6);
    ctx.fillText('图鉴', 0, 38);
    ctx.restore();
  }

  async function makeCardBlob() {
    if (!lastResult) throw new Error('暂无结果');
    const r = lastResult;
    const W = 1080;
    const H = 1520;
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const x = c.getContext('2d');

    // 纸张底色与双线框
    x.fillStyle = '#FAF6EE';
    x.fillRect(0, 0, W, H);
    x.strokeStyle = '#1E1A15';
    x.lineWidth = 5;
    x.strokeRect(32, 32, W - 64, H - 64);
    x.strokeStyle = '#D8C9AE';
    x.lineWidth = 2;
    x.strokeRect(44, 44, W - 88, H - 88);

    // 顶部朱砂签
    x.fillStyle = '#B3402A';
    x.fillRect(72, 72, 180, 56);
    x.fillStyle = '#FFFDF9';
    x.font = 'bold 30px "Songti SC", "Noto Serif CJK SC", serif';
    x.textAlign = 'center';
    x.fillText('观己图鉴', 162, 111);

    x.textAlign = 'right';
    x.fillStyle = '#766A59';
    x.font = '26px "PingFang SC", sans-serif';
    const subTag = r.kind === 'beast'
      ? `${CATALOG.series[r.mainKey].name} · ${r.b.tierName}档`
      : `${r.title} · 专属结果`;
    x.fillText(subTag, W - 72, 110);

    // 插画框（居中无变形）
    const box = { x: 72, y: 156, w: W - 144, h: 520 };
    x.fillStyle = '#F2E9D8';
    x.fillRect(box.x, box.y, box.w, box.h);
    try {
      const im = await loadImg(encodeImgPath(r.imgPath));
      const sc = Math.min(box.w / im.width, box.h / im.height);
      const iw = im.width * sc;
      const ih = im.height * sc;
      x.drawImage(im, box.x + (box.w - iw) / 2, box.y + (box.h - ih) / 2, iw, ih);
    } catch {}
    x.strokeStyle = '#E3D8C3';
    x.lineWidth = 2;
    x.strokeRect(box.x, box.y, box.w, box.h);

    let y = box.y + box.h + 76;
    x.textAlign = 'left';

    if (r.kind === 'beast') {
      const b = r.b;
      x.fillStyle = '#1E1A15';
      x.font = 'bold 74px "Songti SC", "Noto Serif CJK SC", serif';
      x.fillText(b.name, 72, y);
      x.fillStyle = '#A67C2E';
      x.font = '32px "PingFang SC", sans-serif';
      x.fillText(`${b.pinyin} · ${shTxt(b.title)}`, 72, y + 48);
      y += 108;

      x.fillStyle = '#B3402A';
      x.font = 'bold 36px "Songti SC", "Noto Serif CJK SC", serif';
      y = wrapText(x, `「${shTxt(b.quote)}」`, 72, y, W - 144, 50, 2) + 18;

      const ps = pct100(r.sorted.map(([, v]) => v));
      x.fillStyle = '#1E1A15';
      x.font = '32px "PingFang SC", sans-serif';
      x.fillText(`主系血脉：${CATALOG.series[r.mainKey].name} ${ps[0]}%   副系血脉：${CATALOG.series[r.subKey].name} ${ps[1]}%`, 72, y);
      y += 54;
      x.fillStyle = '#5C5244';
      x.font = '29px "PingFang SC", sans-serif';
      x.fillText(Object.entries(b.stats).map(([k, v]) => `${k} ${v}`).join(' · '), 72, y);
      y += 52;
      x.fillText(`异兽搭子：${b.partner}   ·   幸运物：${shTxt(b.lucky)}`, 72, y);
    } else {
      const b = r.b;
      x.fillStyle = '#1E1A15';
      x.font = 'bold 70px "Songti SC", "Noto Serif CJK SC", serif';
      x.fillText(b.n, 72, y);
      y += 58;

      if (b.quote) {
        x.fillStyle = '#B3402A';
        x.font = 'bold 35px "Songti SC", "Noto Serif CJK SC", serif';
        y = wrapText(x, `「${shTxt(b.quote)}」`, 72, y, W - 144, 48, 2) + 14;
      }

      x.fillStyle = '#5C5244';
      x.font = '30px "PingFang SC", sans-serif';
      y = wrapText(x, shTxt(b.d), 72, y, W - 144, 46, 3) + 18;

      // Top 4 维度条
      const ps = pct100(r.sorted.map(([, v]) => v));
      const rows = r.sorted.map((item, i) => [item[0], ps[i]]).filter(([, p]) => p > 0).slice(0, 4);
      x.font = '28px "PingFang SC", sans-serif';
      rows.forEach(([k, pct], i) => {
        x.fillStyle = '#1E1A15';
        x.fillText(r.names[k] || k, 72, y);
        x.fillStyle = '#EFE4CD';
        x.fillRect(300, y - 24, 540, 22);
        x.fillStyle = i === 0 ? '#B3402A' : i === 1 ? '#8B9B6E' : '#A67C2E';
        x.fillRect(300, y - 24, (540 * pct) / 100, 22);
        x.fillStyle = '#1E1A15';
        x.fillText(`${pct}%`, 864, y);
        y += 46;
      });
    }

    drawPosterFooter(x, W, H);
    return new Promise((res, rej) => c.toBlob(b => (b ? res(b) : rej(new Error('生成失败'))), 'image/png'));
  }

  function safeExportFilename(prefix, testId, key) {
    const cleanKey = String(key || 'card').replace(/[^a-zA-Z0-9_-]/g, '');
    const suffix = cleanKey ? `${testId}-${cleanKey}` : testId;
    return `${prefix}-${suffix}.png`;
  }

  async function saveCard() {
    const btn = $('savebtn');
    const status = $('savestatus');
    const box = $('savebox');
    btn.disabled = true;
    const oldText = btn.textContent;
    btn.textContent = '正在绘制高清结果卡…';
    status.textContent = '';
    status.className = 'status-msg';

    try {
      const blob = await makeCardBlob();
      if (saveCardURL) URL.revokeObjectURL(saveCardURL);
      saveCardURL = URL.createObjectURL(blob);
      const filename = safeExportFilename('guanji', lastResult.testId, lastResult.resultKey);
      $('saveimg').src = saveCardURL;

      if (/MicroMessenger/i.test(navigator.userAgent)) {
        box.hidden = false;
        $('savehint').textContent = '微信内长按上方图片，即可保存到相册';
        status.textContent = '结果卡已生成，长按下方图片保存';
        status.className = 'status-msg ok';
      } else {
        const a = document.createElement('a');
        a.href = saveCardURL;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        box.hidden = false;
        $('savehint').textContent = '已触发自动下载；若未弹出，也可长按或右键保存上方图片';
        status.textContent = `已生成结果卡（${filename}）`;
        status.className = 'status-msg ok';
      }
      box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } catch (e) {
      status.textContent = `生成失败，请重试（${e.message || e}）`;
      status.className = 'status-msg err';
      box.hidden = true;
    } finally {
      btn.disabled = false;
      btn.textContent = oldText;
    }
  }

  // ================= 双人对比 =================
  function renderCompare() {
    const box = $('compareBox');
    if (COL.records.length < 2) {
      box.innerHTML = '<p class="hint">完成并保存至少 2 套测试结果后，即可在这里任选两条生成双人契合对比海报。</p>';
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
    const btn = $('cmpBtn');
    const status = $('cmpstatus');
    btn.disabled = true;
    const old = btn.textContent;
    btn.textContent = '正在绘制对比海报…';
    status.textContent = '';

    try {
      const ra = COL.records[compareSelA];
      const rb = COL.records[compareSelB];
      const [da, db] = await Promise.all([loadTest(ra.testId), loadTest(rb.testId)]);

      const infoOf = (r, data) => {
        if (r.testId === 'shanhai') {
          const b = data.beasts.find(x => x.id === r.resultKey);
          return { title: data.title, name: b ? b.name : r.resultName, quote: b ? shTxt(b.quote) : '', desc: b ? shTxt(b.desc) : '', img: b ? b.img : '' };
        }
        const x = data.results[r.resultKey];
        return { title: data.title, name: x ? x.n : r.resultName, quote: x ? shTxt(x.quote || '') : '', desc: x ? shTxt(x.d) : '', img: x ? x.img : '' };
      };

      const A = infoOf(ra, da);
      const B = infoOf(rb, db);
      const W = 1080;
      const H = 1400;
      const c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      const x = c.getContext('2d');

      x.fillStyle = '#FAF6EE';
      x.fillRect(0, 0, W, H);
      x.strokeStyle = '#1E1A15';
      x.lineWidth = 5;
      x.strokeRect(32, 32, W - 64, H - 64);

      x.fillStyle = '#B3402A';
      x.fillRect(72, 68, 180, 56);
      x.fillStyle = '#FFFDF9';
      x.font = 'bold 30px "Songti SC", "Noto Serif CJK SC", serif';
      x.textAlign = 'center';
      x.fillText('观己图鉴', 162, 107);
      x.fillStyle = '#1E1A15';
      x.font = 'bold 46px "Songti SC", "Noto Serif CJK SC", serif';
      x.fillText('双人契合对比', W / 2 + 80, 112);

      const drawCol = async (info, cx) => {
        const w = 420;
        let y = 196;
        x.fillStyle = '#B3402A';
        x.font = 'bold 28px "PingFang SC", sans-serif';
        x.textAlign = 'center';
        x.fillText(info.title, cx, y);
        y += 24;

        const box = { x: cx - w / 2, y, w, h: 480 };
        x.fillStyle = '#F2E9D8';
        x.fillRect(box.x, box.y, box.w, box.h);
        if (info.img) {
          try {
            const im = await loadImg(encodeImgPath(info.img));
            const sc = Math.min(box.w / im.width, box.h / im.height);
            const iw = im.width * sc;
            const ih = im.height * sc;
            x.drawImage(im, box.x + (box.w - iw) / 2, box.y + (box.h - ih) / 2, iw, ih);
          } catch {}
        }
        x.strokeStyle = '#E3D8C3';
        x.lineWidth = 2;
        x.strokeRect(box.x, box.y, box.w, box.h);

        y = box.y + box.h + 64;
        x.fillStyle = '#1E1A15';
        x.font = 'bold 50px "Songti SC", "Noto Serif CJK SC", serif';
        x.fillText(info.name, cx, y);
        y += 48;

        x.textAlign = 'left';
        if (info.quote) {
          x.fillStyle = '#B3402A';
          x.font = 'bold 28px "Songti SC", "Noto Serif CJK SC", serif';
          y = wrapText(x, `「${info.quote}」`, cx - w / 2, y, w, 40, 2) + 8;
        }
        x.fillStyle = '#5C5244';
        x.font = '26px "PingFang SC", sans-serif';
        wrapText(x, info.desc, cx - w / 2, y, w, 38, 3);
      };

      await drawCol(A, 300);
      await drawCol(B, 780);

      // 中间 VS 徽章
      x.fillStyle = '#B3402A';
      x.beginPath();
      x.arc(W / 2, 460, 50, 0, Math.PI * 2);
      x.fill();
      x.fillStyle = '#FFFDF9';
      x.font = 'bold 38px "Songti SC", serif';
      x.textAlign = 'center';
      x.fillText('VS', W / 2, 474);

      // 趣味契合度
      let h = 0;
      const seed = `${ra.testId}:${ra.resultKey}|${rb.testId}:${rb.resultKey}`;
      for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
      const same = ra.testId === rb.testId;
      const ta = testMeta(ra.testId);
      const tb = testMeta(rb.testId);
      const tag = same ? '同测对比' : (ta && tb && ta.cat === tb.cat ? '同分类对比' : '跨界组合');
      x.fillStyle = '#1E1A15';
      x.font = 'bold 34px "Songti SC", "Noto Serif CJK SC", serif';
      x.fillText(`${tag} · 趣味契合指数 ${68 + (h % 31)}%`, W / 2, H - 246);

      drawPosterFooter(x, W, H);

      const blob = await new Promise((res, rej) => c.toBlob(b => (b ? res(b) : rej(new Error('toBlob failed'))), 'image/png'));
      if (compareURL) URL.revokeObjectURL(compareURL);
      compareURL = URL.createObjectURL(blob);
      const img = $('compareImg');
      img.src = compareURL;
      img.hidden = false;

      const a = document.createElement('a');
      a.href = compareURL;
      a.download = 'guanji-compare-card.png';
      document.body.appendChild(a);
      a.click();
      a.remove();
      status.textContent = '对比海报已生成并开始下载，长按图片也可保存';
      status.className = 'status-msg ok';
    } catch (e) {
      status.textContent = `生成失败，请重试（${e.message || e}）`;
      status.className = 'status-msg err';
    } finally {
      btn.disabled = false;
      btn.textContent = old;
    }
  }

  // ================= 路由响应与事件绑定 =================
  function handleHashChange() {
    const h = location.hash || '#/';
    if (h === '#/' || h === '#' || h === '') {
      if ($('home').hidden) goHome(true);
      return;
    }
    const qm = h.match(/^#\/quiz\/([^/?]+)/);
    if (qm) {
      const tid = decodeURIComponent(qm[1]);
      if (!quizState || quizState.testId !== tid) startTest(tid);
      return;
    }
    const rm = h.match(/^#\/result\/([^/?]+)\/([^/?]+)/);
    if (rm) {
      const tid = decodeURIComponent(rm[1]);
      const rk = decodeURIComponent(rm[2]);
      if (!lastResult || lastResult.testId !== tid || lastResult.resultKey !== rk) {
        goHome(true);
        openRecord(tid, rk);
      }
    }
  }

  function bindEvents() {
    $('brandLink').addEventListener('click', e => {
      e.preventDefault();
      goHome();
    });
    $('genderBtn').addEventListener('click', () => {
      askGender(() => {
        renderHome();
        if (quizState && !$('quiz').hidden) renderQuestion();
      }, false);
    });
    $('headerPayBtn').addEventListener('click', () => {
      if (COL.paid) {
        showToast('您已解锁全部 33 套测试与 280 幅图鉴！');
      } else {
        renderPayModal(null);
      }
    });

    const si = $('searchInput');
    si.addEventListener('input', () => {
      curSearch = si.value.trim();
      renderHome();
    });
    $('searchClear').addEventListener('click', () => {
      si.value = '';
      curSearch = '';
      renderHome();
      si.focus();
    });
    $('randomBtn').addEventListener('click', randomTest);

    $('prevbtn').addEventListener('click', quizPrev);
    $('quizExitBtn').addEventListener('click', () => goHome());
    $('resHomeBtn').addEventListener('click', () => goHome());
    $('resRetryBtn').addEventListener('click', () => {
      if (lastResult && lastResult.testId) startTest(lastResult.testId);
      else goHome();
    });

    $('savebtn').addEventListener('click', saveCard);
    $('saveCloseBtn').addEventListener('click', () => { $('savebox').hidden = true; });

    $('payCloseX').addEventListener('click', closePay);
    $('payLaterBtn').addEventListener('click', closePay);
    $('submitCodeBtn').addEventListener('click', () => handleSubmitCode());
    $('unlockcode').addEventListener('keydown', e => {
      if (e.key === 'Enter') handleSubmitCode();
    });

    // 点击遮罩关闭弹窗
    $('modal').addEventListener('click', e => { if (e.target === $('modal')) closeModal(); });
    $('paymodal').addEventListener('click', e => { if (e.target === $('paymodal')) closePay(); });
    $('privmodal').addEventListener('click', e => {
      if (e.target === $('privmodal') && !genderRequired && !pendingSave) closePriv();
    });

    // Escape 键关闭弹窗
    document.addEventListener('keydown', e => {
      if (e.key !== 'Escape') return;
      if (!$('modal').hidden) closeModal();
      else if (!$('paymodal').hidden) closePay();
      else if (!$('privmodal').hidden && !genderRequired && !pendingSave) closePriv();
      else if (!$('savebox').hidden) $('savebox').hidden = true;
    });

    window.addEventListener('hashchange', handleHashChange);
  }

  // ================= 启动入口 =================
  async function boot() {
    loadStorage();
    bindEvents();

    try {
      const [catData, atlasData] = await Promise.all([
        fetchJSON('data/catalog.json?v=20261224'),
        fetchJSON('data/atlas.json?v=20261224')
      ]);
      CATALOG = catData;
      ATLAS = atlasData;
    } catch (e) {
      $('testGrid').innerHTML = `<div class="gridempty">数据加载失败，请刷新页面重试（${esc(e.message)}）</div>`;
      return;
    }

    // 清理旧数据中已下线测试的 freeId
    if (COL.freeId && !CATALOG.tests.some(t => t.id === COL.freeId)) {
      COL.freeId = null;
      saveCol();
    }

    renderHome();

    // 支持 URL 一键解锁参数 ?code=SH26-XXXX-XXXX
    const params = new URLSearchParams(location.search);
    const urlCode = params.get('code') || params.get('unlock');
    if (urlCode && !COL.paid) {
      renderPayModal(null);
      $('unlockcode').value = urlCode.trim().toUpperCase();
      await handleSubmitCode(urlCode);
      // 清除地址栏里的解锁码参数避免误分享
      const cleanUrl = location.pathname + (location.hash || '#/');
      history.replaceState(null, '', cleanUrl);
    }

    handleHashChange();
  }

  boot();
})();
