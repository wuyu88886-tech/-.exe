/**
 * 外置浏览器桥接脚本生成器（兼容 Tampermonkey 油猴插件 v5.x MV3 / Chrome CDP / F12 控制台）
 * v3.5.0：
 * 1. 前端 TikTok 直播广场 (/live)：持续平滑滚动增量抓取（仅采集主播用户名）、实时跟进主播直播金币数并同步系统、自动去重、满30固定出批；
 * 2. 后端 TikTok 公会后台 (live-backstage.tiktok.com)：自动等10s → 切旧版工作台 → 进邀请 → 满30填入 → 下一步 → 精准识别「常规邀请 / 常规邀约」与「进阶 / 进阶邀请」主播并直接回传分配控制台（不自动点击关注或邀请），轮询校验是否成功进入分配控制台；
 * 3. 风控与容错：增强跨标签中继在后台休眠时的稳定性与超时保护；元素加载失败/弹窗/人机验证冻结队列停止采集；全程 0.8~1.5s 随机真人延迟；支持 window.stopAutoInvite() 随时终止。
 */

export function buildExternalBrowserBridgeScript(serverOrigin: string): string {
  const cleanOrigin = (serverOrigin || 'http://127.0.0.1:3000').replace(/\/$/, '');
  return `// ==UserScript==
// @name         金狮集团 · 迅捷采集器 TikTok 公会后台批量邀请自动化桥接脚本
// @namespace    https://golden-lion-media.local/
// @version      3.5.0
// @description  适配外置 CDP Chrome 与金狮采集桥接 (ws://127.0.0.1:19999)：直播广场持续增量抓取主播用户名并实时跟进同步直播金币，公会后台自动等10s、切旧版、进邀请、满30批量查验、精准筛选「常规邀约 / 进阶」主播直接回传并校验进入分配控制台（不自动点邀请），异常/风控冻结告警；支持 window.stopAutoInvite()
// @author       金狮集团 · 优选传媒
// @match        https://live-backstage.tiktok.com/*
// @match        https://live-backstage.tiktok.com/portal/*
// @match        https://www.tikleap.com/*
// @match        https://tikleap.com/*
// @match        https://www.tiktok.com/*
// @match        https://tiktok.com/*
// @match        https://*.run.app/*
// @match        http://localhost:*/*
// @match        http://127.0.0.1:*/*
// @grant        GM_xmlhttpRequest
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_addValueChangeListener
// @grant        GM_removeValueChangeListener
// @grant        unsafeWindow
// @connect      127.0.0.1
// @connect      localhost
// @connect      *
// @run-at       document-start
// ==/UserScript==

(function () {
  'use strict';

  const SCRIPT_VERSION = '3.5.0';
  const WS_BRIDGE_URL = 'ws://127.0.0.1:19999';
  const SERVER_ORIGIN = ${JSON.stringify(cleanOrigin)};
  const BATCH_SIZE = 30;

  const host = window.location.hostname || '';
  const isBackstage = host.includes('live-backstage.tiktok.com');
  const isTikLeap = host === 'www.tikleap.com' || host === 'tikleap.com' || host.endsWith('.tikleap.com');
  const isTikTok = (host === 'www.tiktok.com' || host === 'tiktok.com' || host.endsWith('.tiktok.com')) && !isBackstage;
  const isLiveSource = isTikLeap || isTikTok;
  const pageWin = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;

  function hasGmXhr() {
    return typeof GM_xmlhttpRequest === 'function';
  }
  function hasGmStorage() {
    return typeof GM_setValue === 'function' && typeof GM_getValue === 'function';
  }

  function smartGetJson(url, timeoutMs) {
    const ms = timeoutMs || 4500;
    if (hasGmXhr()) {
      return new Promise((resolve) => {
        try {
          GM_xmlhttpRequest({
            method: 'GET',
            url,
            timeout: ms,
            headers: { Accept: 'application/json' },
            onload: (res) => {
              try {
                if (res.status >= 200 && res.status < 300 && res.responseText) {
                  resolve(JSON.parse(res.responseText));
                  return;
                }
              } catch {}
              resolve(null);
            },
            onerror: () => resolve(null),
            ontimeout: () => resolve(null),
          });
        } catch {
          resolve(null);
        }
      });
    }
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), ms) : null;
    return fetch(url, {
      method: 'GET',
      cache: 'no-store',
      signal: ctrl ? ctrl.signal : undefined,
    })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null)
      .finally(() => {
        if (timer) clearTimeout(timer);
      });
  }

  async function probeGeoDirect() {
    const providers = [
      {
        name: 'ipwho.is',
        url: 'https://ipwho.is/',
        parse: (j) =>
          j && j.ip && (j.country_code || j.countryCode)
            ? {
                ip: String(j.ip).trim(),
                country: String(j.country_code || j.countryCode).trim().toUpperCase().slice(0, 2),
                city: String(j.city || j.region || '').trim(),
              }
            : null,
      },
      {
        name: 'api.country.is',
        url: 'https://api.country.is/',
        parse: (j) =>
          j && j.ip && j.country
            ? {
                ip: String(j.ip).trim(),
                country: String(j.country).trim().toUpperCase().slice(0, 2),
                city: '',
              }
            : null,
      },
      {
        name: 'geojs.io',
        url: 'https://get.geojs.io/v1/ip/geo.json',
        parse: (j) =>
          j && j.ip && j.country_code
            ? {
                ip: String(j.ip).trim(),
                country: String(j.country_code).trim().toUpperCase().slice(0, 2),
                city: String(j.city || j.region || '').trim(),
              }
            : null,
      },
      {
        name: 'ipinfo.io',
        url: 'https://ipinfo.io/json',
        parse: (j) =>
          j && j.ip && j.country
            ? {
                ip: String(j.ip).trim(),
                country: String(j.country).trim().toUpperCase().slice(0, 2),
                city: String(j.city || '').trim(),
              }
            : null,
      },
      {
        name: 'ipapi.co',
        url: 'https://ipapi.co/json/',
        parse: (j) =>
          j && j.ip && (j.country_code || j.country)
            ? {
                ip: String(j.ip).trim(),
                country: String(j.country_code || j.country).trim().toUpperCase().slice(0, 2),
                city: String(j.city || '').trim(),
              }
            : null,
      },
    ];

    for (const p of providers) {
      const json = await smartGetJson(p.url, 4200);
      const parsed = p.parse(json);
      if (parsed && /^[A-Z]{2}$/.test(parsed.country)) {
        return { ...parsed, provider: p.name };
      }
    }
    return null;
  }

  // ==================== 1. 控制台网页中继模式 (解决云端预览鉴权/CORS/跨域阻断) ====================
  function startConsoleRelayIfMatched() {
    const isConsole = Boolean(document.querySelector('meta[name="goldenlion-console"]'));
    if (!isConsole) return false;
    try {
      document.documentElement.setAttribute('data-gl-tm-ready', SCRIPT_VERSION);
      window.dispatchEvent(new CustomEvent('__GL_TM_CONSOLE_READY_EVENT__', { detail: { version: SCRIPT_VERSION } }));
    } catch {}
    if (pageWin.__GL_TM_CONSOLE_ACTIVE__) return true;
    pageWin.__GL_TM_CONSOLE_ACTIVE__ = true;
    pageWin.__GL_TM_CONSOLE_READY__ = true;
    pageWin.__GL_TM_VERSION__ = SCRIPT_VERSION;
    pageWin.__GL_TM_PROBE_GEO__ = probeGeoDirect;

    const handledIds = new Set();

    async function handleIncomingMsg(msg) {
      if (!msg || !msg.id || handledIds.has(msg.id)) return;
      if (Date.now() - (msg.ts || 0) > 30000) return;
      handledIds.add(msg.id);
      if (handledIds.size > 400) {
        const first = handledIds.values().next().value;
        handledIds.delete(first);
      }

      try {
        const res = await fetch(window.location.origin + msg.path, {
          method: msg.method || 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: msg.body ? JSON.stringify(msg.body) : undefined,
          credentials: 'same-origin',
        });
        let data = null;
        try {
          data = await res.json();
        } catch {}
        if (hasGmStorage()) {
          GM_setValue('gl_rx_' + msg.id, {
            id: msg.id,
            status: res.status,
            data,
            ts: Date.now(),
          });
        }
      } catch (e) {
        if (hasGmStorage()) {
          GM_setValue('gl_rx_' + msg.id, {
            id: msg.id,
            status: 0,
            data: { ok: false, error: (e && e.message) || '控制台转发异常' },
            ts: Date.now(),
          });
        }
      }
    }

    if (hasGmStorage()) {
      const pulse = () => {
        try {
          GM_setValue('gl_console_heartbeat', Date.now());
        } catch {}
      };
      pulse();
      setInterval(pulse, 3000);

      if (typeof GM_addValueChangeListener === 'function') {
        GM_addValueChangeListener('gl_tx_tiktok', (_n, _o, newVal) => handleIncomingMsg(newVal));
        GM_addValueChangeListener('gl_tx_backstage', (_n, _o, newVal) => handleIncomingMsg(newVal));
      }
      setInterval(() => {
        try {
          handleIncomingMsg(GM_getValue('gl_tx_tiktok', null));
          handleIncomingMsg(GM_getValue('gl_tx_backstage', null));
        } catch {}
      }, 650);
    }
    return true;
  }

  if (!isLiveSource && !isBackstage) {
    if (document.readyState === 'loading') {
      window.addEventListener('DOMContentLoaded', () => startConsoleRelayIfMatched());
    } else {
      startConsoleRelayIfMatched();
    }
    setTimeout(() => startConsoleRelayIfMatched(), 800);
    return;
  }

  // ==================== 2. TikTok / Live Backstage 采集与查验模式 ====================
  if (window.__GOLDEN_LION_BRIDGE_ACTIVE__) {
    return;
  }
  window.__GOLDEN_LION_BRIDGE_ACTIVE__ = true;

  const state = {
    sentLiveCoinsMap: new Map(),
    liveCount: 0,
    verifyCount: 0,
    qualifiedCount: 0,
    discardedCount: 0,
    proxyIp: '',
    proxyCountry: '',
    proxyCity: '',
    tiktokRegionHint: '',
    parityMatched: null,
    isCollecting: false,
    queueFrozen: false,
    freezeReason: '',
    lastScrollAtMs: 0,
    channelMode: '初始化中',
    wsConnected: false,
    saasBlocked: false,
    saasReason: '',
    saasLastSyncMs: 0,
    saasOfflineGraceMin: 15,
    lastStatus: '正在探测代理出口并连接金狮采集桥接...',
    lastError: '',
  };

  // ==================== TikLeap 全榜单自动遍历配置与状态机 ====================
  const TIKLEAP_CHECKPOINT_KEY = 'gl_tikleap_checkpoint_v2';
  const TIKLEAP_TRAVERSAL_CONFIG = {
    zones: [
      { zone: 'A', direction: 'forward', leagues: ['A1', 'A2', 'A3'] },
      { zone: 'B', direction: 'forward', leagues: ['B1', 'B2', 'B3', 'B4', 'B5'] },
      { zone: 'C', direction: 'reverse', leagues: ['C5', 'C4', 'C3', 'C2', 'C1'] },
      { zone: 'D', direction: 'reverse', leagues: ['D5', 'D4', 'D3', 'D2', 'D1'] },
    ],
    leagues: [
      'A1', 'A2', 'A3',
      'B1', 'B2', 'B3', 'B4', 'B5',
      'C5', 'C4', 'C3', 'C2', 'C1',
      'D5', 'D4', 'D3', 'D2', 'D1',
    ],
    tabSelectors: 'button, a, [role="tab"], [class*="league" i], [class*="rank" i] span, [class*="tab" i]',
    prevArrowSelectors: 'button[aria-label*="prev" i], button[aria-label*="left" i], button[class*="prev" i], button[class*="left" i], [role="button"]',
    nextArrowSelectors: 'button[aria-label*="next" i], button[aria-label*="right" i], button[class*="next" i], button[class*="right" i], [role="button"]',
    leagueRenderTimeoutMs: 8000,
    maxArrowClicksPerLeague: 12,
    maxRowStepsPerLeague: 120,
    maxScrollRetries: 3,
    rowDelayMinMs: 280,
    rowDelayMaxMs: 620,
    scrollWaitMinMs: 650,
    scrollWaitMaxMs: 1150,
    betweenLeagueMinMs: 700,
    betweenLeagueMaxMs: 1300,
  };

  function buildTraversalPlan() {
    const plan = [];
    for (const z of TIKLEAP_TRAVERSAL_CONFIG.zones) {
      for (const league of z.leagues) {
        plan.push({ zone: z.zone, direction: z.direction, league });
      }
    }
    return plan;
  }

  const TIKLEAP_PLAN = buildTraversalPlan();

  const tikleapState = {
    running: false,
    paused: false,
    currentZone: '',
    currentDirection: 'forward',
    currentLeague: '',
    currentIndex: 0,
    currentRowIndex: 0,
    completedLeagues: [],
    failedLeagues: [],
    leagueStats: {},
    dedupMap: new Map(),
    lastLog: '',
  };

  function readTikLeapCheckpoint() {
    try {
      const raw = hasGmStorage()
        ? String(GM_getValue(TIKLEAP_CHECKPOINT_KEY, '') || '')
        : String(window.localStorage ? window.localStorage.getItem(TIKLEAP_CHECKPOINT_KEY) || '' : '');
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return null;
      return parsed;
    } catch {
      return null;
    }
  }

  function saveTikLeapCheckpoint(patch) {
    try {
      const payload = JSON.stringify({
        currentIndex: patch.currentIndex ?? tikleapState.currentIndex,
        currentZone: patch.currentZone ?? tikleapState.currentZone,
        currentLeague: patch.currentLeague ?? tikleapState.currentLeague,
        currentDirection: patch.currentDirection ?? tikleapState.currentDirection,
        currentRowIndex: patch.currentRowIndex ?? tikleapState.currentRowIndex,
        completedLeagues: Array.isArray(patch.completedLeagues) ? patch.completedLeagues : tikleapState.completedLeagues,
        failedLeagues: Array.isArray(patch.failedLeagues) ? patch.failedLeagues : tikleapState.failedLeagues,
        collectedCount: tikleapState.dedupMap.size,
        updatedAt: Date.now(),
      });
      if (hasGmStorage()) GM_setValue(TIKLEAP_CHECKPOINT_KEY, payload);
      else if (window.localStorage) window.localStorage.setItem(TIKLEAP_CHECKPOINT_KEY, payload);
    } catch {}
  }

  function clearTikLeapCheckpoint() {
    try {
      if (hasGmStorage()) GM_setValue(TIKLEAP_CHECKPOINT_KEY, '');
      else if (window.localStorage) window.localStorage.removeItem(TIKLEAP_CHECKPOINT_KEY);
    } catch {}
  }

  function randomBetween(minMs, maxMs) {
    const lo = Math.max(50, Math.floor(minMs));
    const hi = Math.max(lo, Math.floor(maxMs));
    return lo + Math.floor(Math.random() * (hi - lo + 1));
  }

  function tlLog(msg, level) {
    const zoneTag = tikleapState.currentZone ? '[' + tikleapState.currentZone + '区/' + tikleapState.currentDirection + '] ' : '';
    const fullMsg = zoneTag + msg;
    tikleapState.lastLog = fullMsg;
    const prefix = '[金狮TikLeap全榜遍历] ';
    if (level === 'warn') console.warn(prefix + fullMsg);
    else if (level === 'error') console.error(prefix + fullMsg);
    else console.log(prefix + fullMsg);
    state.lastStatus = fullMsg;
  }

  function tlSleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  function findLeagueElement(code) {
    const targetUpper = String(code || '').toUpperCase();
    const candidates = Array.from(document.querySelectorAll(TIKLEAP_TRAVERSAL_CONFIG.tabSelectors));
    for (const el of candidates) {
      if (el.closest && el.closest('#gl-external-bridge-badge')) continue;
      const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
      if (!rect || rect.width === 0 || rect.height === 0) continue;
      const txt = (el.textContent || '').replace(/\\s+/g, ' ').trim().toUpperCase();
      if (txt === targetUpper || new RegExp('(?:^|[^A-Z0-9])' + targetUpper + '(?:$|[^A-Z0-9])').test(txt)) {
        if (txt.length <= 16) return el;
      }
    }
    return null;
  }

  function clickCarouselArrow(dir) {
    const isNext = dir === 'next';
    const glyphRegex = isNext ? /^[›>→»]$/ : /^[‹<←«]$/;
    const selector = isNext ? TIKLEAP_TRAVERSAL_CONFIG.nextArrowSelectors : TIKLEAP_TRAVERSAL_CONFIG.prevArrowSelectors;
    const els = Array.from(document.querySelectorAll(selector));
    for (const el of els) {
      if (el.closest && el.closest('#gl-external-bridge-badge')) continue;
      const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
      if (!rect || rect.width === 0 || rect.height === 0) continue;
      if (el.disabled || el.getAttribute('aria-disabled') === 'true') continue;
      const txt = (el.textContent || '').trim();
      const aria = (el.getAttribute('aria-label') || el.getAttribute('title') || '').toLowerCase();
      const cls = String(el.className || '').toLowerCase();
      if (
        glyphRegex.test(txt) ||
        (isNext && (aria.includes('next') || aria.includes('right') || cls.includes('next'))) ||
        (!isNext && (aria.includes('prev') || aria.includes('left') || cls.includes('prev')))
      ) {
        try {
          el.click();
          return true;
        } catch {}
      }
    }
    return false;
  }

  async function revealAndSelectLeague(code) {
    let el = findLeagueElement(code);
    if (!el) {
      for (let i = 0; i < TIKLEAP_TRAVERSAL_CONFIG.maxArrowClicksPerLeague; i++) {
        if (!tikleapState.running) return false;
        const clicked = clickCarouselArrow('next');
        if (!clicked) break;
        await tlSleep(380);
        el = findLeagueElement(code);
        if (el) break;
      }
    }
    if (!el) {
      for (let i = 0; i < TIKLEAP_TRAVERSAL_CONFIG.maxArrowClicksPerLeague; i++) {
        if (!tikleapState.running) return false;
        const clicked = clickCarouselArrow('prev');
        if (!clicked) break;
        await tlSleep(380);
        el = findLeagueElement(code);
        if (el) break;
      }
    }
    if (!el) return false;
    try {
      el.scrollIntoView({ behavior: 'auto', inline: 'center', block: 'nearest' });
    } catch {}
    await tlSleep(180);
    el.click();
    return true;
  }

  function sanitizeMetric(val) {
    const n = Number(val);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.min(1e12, n);
  }

  function mergeTikLeapDedup(items, leagueCode) {
    let newlyAdded = 0;
    const tag = leagueCode ? 'TikLeap · ' + leagueCode : 'TikLeap 今日榜';
    for (const item of items) {
      if (!item || !item.displayId || !validHandle(item.displayId)) continue;
      const key = item.displayId.toLowerCase();
      const diamonds = sanitizeMetric(item.todayDiamonds || item.coins || 0);
      const earnings = sanitizeMetric(item.todayEarnings || 0);
      const revenue = sanitizeMetric(item.todayRevenue || 0);
      const prev = tikleapState.dedupMap.get(key);
      if (!prev) {
        tikleapState.dedupMap.set(key, {
          ...item,
          coins: diamonds,
          todayDiamonds: diamonds,
          todayEarnings: earnings,
          todayRevenue: revenue,
          source: item.source || tag,
        });
        newlyAdded++;
      } else {
        const bestDiamonds = Math.max(prev.todayDiamonds || 0, diamonds);
        prev.todayDiamonds = bestDiamonds;
        prev.coins = Math.max(prev.coins || 0, bestDiamonds);
        prev.todayEarnings = Math.max(prev.todayEarnings || 0, earnings);
        prev.todayRevenue = Math.max(prev.todayRevenue || 0, revenue);
        if (!prev.source && item.source) prev.source = item.source;
      }
    }
    return newlyAdded;
  }

  function getTikLeapRowElements() {
    const trRows = Array.from(document.querySelectorAll('table tbody tr')).filter((el) => {
      if (el.closest && el.closest('#gl-external-bridge-badge')) return false;
      const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
      return Boolean(rect && rect.height >= 24 && rect.width > 120);
    });
    if (trRows.length > 0) return trRows;
    return Array.from(document.querySelectorAll('[role="row"], [class*="row" i], [class*="rank" i]')).filter((el) => {
      if (el.closest && (el.closest('#gl-external-bridge-badge') || el.closest('header, nav'))) return false;
      const txt = (el.textContent || '').trim();
      if (!txt || txt.length > 260) return false;
      if (!/@[a-zA-Z0-9._]{2,40}/.test(txt)) return false;
      const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
      return Boolean(rect && rect.height >= 24 && rect.width > 120);
    });
  }

  function isRowFullyVisible(el) {
    if (!el || !el.getBoundingClientRect) return false;
    const rect = el.getBoundingClientRect();
    const vh = window.innerHeight || document.documentElement.clientHeight || 800;
    return rect.height > 0 && rect.top >= 0 && rect.bottom <= vh;
  }

  function estimateRowStepHeight(rows) {
    if (rows && rows.length > 0) {
      const sample = rows.slice(0, 6).map((el) => (el.getBoundingClientRect ? el.getBoundingClientRect().height : 0)).filter((h) => h >= 24 && h <= 220);
      if (sample.length > 0) {
        const avg = sample.reduce((a, b) => a + b, 0) / sample.length;
        return Math.max(44, Math.min(180, Math.round(avg)));
      }
    }
    return 72;
  }

  function extractVisibleTikLeapRows(found) {
    const temp = new Map();
    extractTikLeapRows(temp);
    // 严格核验：只有完全处于视口内（不被顶部/底部遮挡）的主播行才记入当前步提取结果
    const rowEls = getTikLeapRowElements();
    if (rowEls.length === 0) {
      for (const [k, v] of temp.entries()) {
        if (!found.has(k)) found.set(k, v);
      }
      return;
    }
    const visibleHandles = new Set();
    for (const el of rowEls) {
      if (!isRowFullyVisible(el)) continue;
      const links = el.querySelectorAll('a[href*="/@"], a[href*="/profile/"], a[href*="tiktok.com/@"]');
      links.forEach((a) => {
        const href = a.getAttribute('href') || '';
        const hm = href.match(/\\/@([a-zA-Z0-9._]{2,40})/) || href.match(/\\/profile\\/([a-zA-Z0-9._]{2,40})/);
        if (hm && hm[1]) visibleHandles.add(hm[1].toLowerCase());
      });
      const txt = (el.textContent || '');
      const matches = txt.match(/@([a-zA-Z0-9._]{2,40})/g) || [];
      matches.forEach((m) => visibleHandles.add(m.slice(1).toLowerCase()));
    }
    for (const [k, v] of temp.entries()) {
      if (visibleHandles.size === 0 || visibleHandles.has(k)) {
        const prev = found.get(k);
        if (!prev) {
          found.set(k, v);
        } else {
          found.set(k, {
            ...prev,
            ...v,
            coins: Math.max(prev.coins || 0, v.coins || 0),
            todayDiamonds: Math.max(prev.todayDiamonds || 0, v.todayDiamonds || 0),
            todayEarnings: Math.max(prev.todayEarnings || 0, v.todayEarnings || 0),
            todayRevenue: Math.max(prev.todayRevenue || 0, v.todayRevenue || 0),
          });
        }
      }
    }
  }

  function getMaxScrollTop() {
    const docEl = document.documentElement || document.body;
    const scrollHeight = Math.max(docEl ? docEl.scrollHeight : 0, document.body ? document.body.scrollHeight : 0);
    const vh = window.innerHeight || (docEl ? docEl.clientHeight : 800);
    return Math.max(0, scrollHeight - vh);
  }

  async function waitForTikLeapRender(leagueCode) {
    const start = Date.now();
    while (Date.now() - start < TIKLEAP_TRAVERSAL_CONFIG.leagueRenderTimeoutMs) {
      if (!tikleapState.running) return false;
      const probe = new Map();
      extractTikLeapRows(probe);
      if (probe.size > 0) return true;
      await tlSleep(400);
    }
    tlLog('榜单 ' + leagueCode + ' 等待渲染超时，将尝试直接提取当前 DOM', 'warn');
    return true;
  }

  async function waitWhileTikLeapPaused() {
    while (tikleapState.running && tikleapState.paused) {
      await tlSleep(350);
    }
  }

  async function collectSingleLeagueRowByRow(league, direction) {
    const leagueFound = new Map();
    const isReverse = direction === 'reverse';
    const maxYInit = getMaxScrollTop();

    // 显式方向切换定位：正向(A/B区)从顶部开始，反向(C/D区)先定位到底部再向上逐行滑动
    try {
      window.scrollTo({ top: isReverse ? maxYInit : 0, behavior: 'auto' });
    } catch {
      try { window.scrollTo(0, isReverse ? maxYInit : 0); } catch {}
    }
    await tlSleep(randomBetween(450, 750));

    let retryCount = 0;
    let lastCount = 0;
    let lastScrollY = window.scrollY || 0;

    for (let step = 0; step < TIKLEAP_TRAVERSAL_CONFIG.maxRowStepsPerLeague; step++) {
      if (!tikleapState.running || state.queueFrozen) break;
      await waitWhileTikLeapPaused();
      if (!tikleapState.running) break;

      tikleapState.currentRowIndex = step + 1;
      const rows = getTikLeapRowElements();
      const stepPx = estimateRowStepHeight(rows);

      // 仅提取完全可见行
      extractVisibleTikLeapRows(leagueFound);
      saveTikLeapCheckpoint({ currentRowIndex: tikleapState.currentRowIndex });

      const currCount = leagueFound.size;
      const maxY = getMaxScrollTop();
      const currY = window.scrollY || 0;
      const atBoundary = isReverse ? currY <= 2 : currY >= Math.max(0, maxY - 2);

      if (atBoundary) {
        // 到达分区起/终点后停止继续滑动，避免无效越界滚动
        tlLog('榜单 ' + league + ' 已到达' + (isReverse ? '顶部终点' : '底部终点') + '（行步数 ' + (step + 1) + '，提取 ' + currCount + ' 条）');
        break;
      }

      const delta = isReverse ? -stepPx : stepPx;
      try {
        window.scrollBy({ top: delta, behavior: 'auto' });
      } catch {
        try { window.scrollBy(0, delta); } catch {}
      }
      await tlSleep(randomBetween(TIKLEAP_TRAVERSAL_CONFIG.scrollWaitMinMs, TIKLEAP_TRAVERSAL_CONFIG.scrollWaitMaxMs));

      const afterY = window.scrollY || 0;
      extractVisibleTikLeapRows(leagueFound);
      const afterCount = leagueFound.size;
      const moved = Math.abs(afterY - lastScrollY) > 4;

      if (afterCount > lastCount || moved) {
        retryCount = 0;
        lastCount = afterCount;
        lastScrollY = afterY;
      } else {
        retryCount += 1;
        if (retryCount >= TIKLEAP_TRAVERSAL_CONFIG.maxScrollRetries) {
          tlLog(
            '榜单 ' + league + ' 第 ' + (step + 1) + ' 行连续 ' + retryCount + ' 次滑动无新数据，记录日志并切换下一榜单',
            'warn'
          );
          break;
        }
        await tlSleep(randomBetween(TIKLEAP_TRAVERSAL_CONFIG.rowDelayMinMs, TIKLEAP_TRAVERSAL_CONFIG.rowDelayMaxMs));
      }

      await tlSleep(randomBetween(TIKLEAP_TRAVERSAL_CONFIG.rowDelayMinMs, TIKLEAP_TRAVERSAL_CONFIG.rowDelayMaxMs));
    }

    return leagueFound;
  }

  async function startTikLeapAllLeagues(opts) {
    if (!isTikLeap) return;
    const mode = opts && opts.mode ? opts.mode : 'auto';
    if (tikleapState.running) {
      tikleapState.paused = false;
      tlLog('已恢复遍历榜单 ' + (tikleapState.currentLeague || ''));
      renderBadge();
      return;
    }

    let startIdx = 0;
    let prevCompleted = [];
    let prevFailed = [];
    if (mode === 'restart') {
      clearTikLeapCheckpoint();
      tikleapState.dedupMap.clear();
    } else if (mode === 'resume') {
      const ck = readTikLeapCheckpoint();
      if (ck && Number.isInteger(ck.currentIndex) && ck.currentIndex >= 0 && ck.currentIndex < TIKLEAP_PLAN.length) {
        startIdx = ck.currentIndex;
        prevCompleted = Array.isArray(ck.completedLeagues) ? ck.completedLeagues : [];
        prevFailed = Array.isArray(ck.failedLeagues) ? ck.failedLeagues : [];
      }
    }

    tikleapState.running = true;
    tikleapState.paused = false;
    tikleapState.currentIndex = startIdx;
    tikleapState.currentRowIndex = 0;
    tikleapState.completedLeagues = prevCompleted;
    tikleapState.failedLeagues = prevFailed;
    tikleapState.leagueStats = {};

    tlLog(
      (startIdx > 0 ? '从断点 ' + TIKLEAP_PLAN[startIdx].league + ' 续跑' : '从 A1 启动全榜遍历') +
        '（顺序：A1→A3 正向 · B1→B5 正向 · C5→C1 反向 · D5→D1 反向）'
    );
    renderBadge();

    try {
      let prevZone = startIdx > 0 ? TIKLEAP_PLAN[startIdx - 1].zone : '';
      let prevDirection = startIdx > 0 ? TIKLEAP_PLAN[startIdx - 1].direction : 'forward';

      for (let idx = startIdx; idx < TIKLEAP_PLAN.length; idx++) {
        if (!tikleapState.running || state.queueFrozen) break;
        await waitWhileTikLeapPaused();
        if (!tikleapState.running) break;

        const step = TIKLEAP_PLAN[idx];
        const { zone, direction, league } = step;

        if (prevZone && prevZone !== zone && prevDirection !== direction) {
          tlLog('分区切换 ' + prevZone + '→' + zone + '：滑动方向切换为 ' + (direction === 'reverse' ? '反向（底部→顶部）' : '正向（顶部→底部）'));
        }
        prevZone = zone;
        prevDirection = direction;

        tikleapState.currentIndex = idx;
        tikleapState.currentZone = zone;
        tikleapState.currentDirection = direction;
        tikleapState.currentLeague = league;
        tikleapState.currentRowIndex = 0;
        saveTikLeapCheckpoint({ currentIndex: idx, currentZone: zone, currentLeague: league, currentDirection: direction, currentRowIndex: 0 });
        tlLog('[' + (idx + 1) + '/' + TIKLEAP_PLAN.length + '] 正在切换榜单 ' + league + ' ...');
        renderBadge();

        try {
          const selected = await revealAndSelectLeague(league);
          if (!selected) {
            if (!tikleapState.failedLeagues.includes(league)) tikleapState.failedLeagues.push(league);
            tlLog('未找到榜单按钮 ' + league + '，已跳过并继续下一榜单', 'warn');
            saveTikLeapCheckpoint({ currentIndex: idx + 1 });
            renderBadge();
            continue;
          }

          await tlSleep(randomBetween(550, 850));
          await waitForTikLeapRender(league);

          const leagueFound = await collectSingleLeagueRowByRow(league, direction);
          // 统一按规范化用户名去重并带上榜单来源标签
          const rows = Array.from(leagueFound.values()).map((r) => ({
            ...r,
            source: 'TikLeap · ' + league,
          }));
          const newlyAdded = mergeTikLeapDedup(rows, league);
          tikleapState.leagueStats[league] = { total: rows.length, newlyAdded };
          if (!tikleapState.completedLeagues.includes(league)) tikleapState.completedLeagues.push(league);
          if (rows.length > 0) {
            flushLiveItems(rows);
          }
          saveTikLeapCheckpoint({ currentIndex: idx + 1, currentRowIndex: 0 });
          tlLog('完成榜单 ' + league + '：提取 ' + rows.length + ' 条（新增去重 ' + newlyAdded + '，累计 ' + tikleapState.dedupMap.size + '）');
          renderBadge();
        } catch (err) {
          if (!tikleapState.failedLeagues.includes(league)) tikleapState.failedLeagues.push(league);
          tlLog('榜单 ' + league + ' 抓取异常，已跳过：' + (err && err.message ? err.message : String(err)), 'error');
          saveTikLeapCheckpoint({ currentIndex: idx + 1 });
          renderBadge();
        }

        await tlSleep(randomBetween(TIKLEAP_TRAVERSAL_CONFIG.betweenLeagueMinMs, TIKLEAP_TRAVERSAL_CONFIG.betweenLeagueMaxMs));
      }

      if (tikleapState.running) {
        clearTikLeapCheckpoint();
        tlLog(
          '全榜遍历完成（已到达 D1 终点）：成功 ' +
            tikleapState.completedLeagues.length +
            '/' +
            TIKLEAP_PLAN.length +
            '，跳过 ' +
            tikleapState.failedLeagues.length +
            '，去重累计 ' +
            tikleapState.dedupMap.size +
            ' 人'
        );
      }
    } finally {
      tikleapState.running = false;
      tikleapState.paused = false;
      tikleapState.currentLeague = '';
      renderBadge();
    }
  }

  function toggleTikLeapPause() {
    if (!tikleapState.running) return;
    tikleapState.paused = !tikleapState.paused;
    saveTikLeapCheckpoint({ currentIndex: tikleapState.currentIndex, currentRowIndex: tikleapState.currentRowIndex });
    tlLog(tikleapState.paused ? '已暂停遍历（当前榜单 ' + tikleapState.currentLeague + '，断点已保存）' : '已继续遍历榜单 ' + tikleapState.currentLeague);
    renderBadge();
  }

  pageWin.startTikLeapAllLeagues = startTikLeapAllLeagues;
  pageWin.resumeTikLeapFromCheckpoint = () => startTikLeapAllLeagues({ mode: 'resume' });
  pageWin.restartTikLeapFromA1 = () => startTikLeapAllLeagues({ mode: 'restart' });
  pageWin.pauseTikLeapAllLeagues = () => {
    tikleapState.paused = true;
    saveTikLeapCheckpoint({ currentIndex: tikleapState.currentIndex, currentRowIndex: tikleapState.currentRowIndex });
    renderBadge();
  };
  pageWin.stopTikLeapAllLeagues = () => {
    tikleapState.running = false;
    tikleapState.paused = false;
    saveTikLeapCheckpoint({ currentIndex: tikleapState.currentIndex, currentRowIndex: tikleapState.currentRowIndex });
    tlLog('已手动停止全榜遍历（断点已保留，可继续续跑）');
    renderBadge();
  };

  // -------------------- 子后台付费授权校验（配置 gl_tenant_agent_token 时强制启用） --------------------
  function getTenantAgentToken() {
    try {
      if (window.__GL_AGENT_TOKEN__) return String(window.__GL_AGENT_TOKEN__).trim();
      if (hasGmStorage()) return String(GM_getValue('gl_tenant_agent_token', '') || '').trim();
    } catch {}
    return '';
  }

  function getTenantDeviceId() {
    try {
      if (hasGmStorage()) {
        let id = String(GM_getValue('gl_tenant_device_id', '') || '').trim();
        if (!id) {
          id = 'tm_' + Math.random().toString(36).slice(2, 10) + '_' + Date.now().toString(36);
          GM_setValue('gl_tenant_device_id', id);
        }
        return id;
      }
    } catch {}
    return 'tm_browser';
  }

  async function checkTenantSaasLicense() {
    const token = getTenantAgentToken();
    if (!token) {
      state.saasBlocked = false;
      state.saasReason = '';
      return true;
    }
    try {
      const res = await fetch(SERVER_ORIGIN + '/api/agent/policy?deviceId=' + encodeURIComponent(getTenantDeviceId()), {
        headers: { 'X-Agent-Token': token, 'X-Device-Id': getTenantDeviceId() },
      });
      const data = await res.json();
      state.saasLastSyncMs = Date.now();
      if (data && data.authorization) {
        state.saasOfflineGraceMin = Number(data.authorization.offlineGraceMinutes || 15);
      }
      if (!res.ok || !data || data.ok === false) {
        state.saasBlocked = true;
        state.saasReason = (data && (data.authorization?.message || data.error)) || '订阅已到期或授权失效';
        state.lastError = state.saasReason;
        state.lastStatus = '授权已停止：' + state.saasReason;
        if (isBackstage) {
          autoState.stopped = true;
          autoState.phase = '授权失效·已停止自动化';
        }
        renderBadge();
        return false;
      }
      state.saasBlocked = false;
      state.saasReason = '';
      return true;
    } catch {
      const elapsed = state.saasLastSyncMs > 0 ? Date.now() - state.saasLastSyncMs : Infinity;
      if (elapsed > Math.max(1, state.saasOfflineGraceMin) * 60 * 1000) {
        state.saasBlocked = true;
        state.saasReason = '网络中断超过宽限期，已停止自动化';
        state.lastStatus = '授权已停止：' + state.saasReason;
        if (isBackstage) autoState.stopped = true;
        renderBadge();
        return false;
      }
      return !state.saasBlocked;
    }
  }

  try {
    window.setGlTenantToken = function (token) {
      if (hasGmStorage()) GM_setValue('gl_tenant_agent_token', String(token || '').trim());
      window.__GL_AGENT_TOKEN__ = String(token || '').trim();
      void checkTenantSaasLicense();
    };
    setInterval(() => {
      if (getTenantAgentToken()) void checkTenantSaasLicense();
    }, 45000);
    setTimeout(() => {
      if (getTenantAgentToken()) void checkTenantSaasLicense();
    }, 1500);
  } catch {}

  function applyServerRuntimeFlags(d) {
    if (!d || typeof d !== 'object') return;
    if (typeof d.isCollecting === 'boolean') state.isCollecting = d.isCollecting;
    if (typeof d.queueFrozen === 'boolean') {
      state.queueFrozen = d.queueFrozen;
      state.freezeReason = d.freezeReason || '';
      if (d.queueFrozen) {
        state.lastError = state.freezeReason || '队列已冻结，等待人工处理';
        state.lastStatus = '🚨 队列已冻结：' + state.lastError;
        if (isBackstage) {
          autoState.frozen = true;
          autoState.stopped = true;
          autoState.phase = '异常告警·队列已冻结';
        }
      } else if (isBackstage && autoState.frozen && d.isCollecting) {
        autoState.frozen = false;
      }
    }
  }

  function isValidBridgeJson(data) {
    return Boolean(data && typeof data === 'object' && (typeof data.ok === 'boolean' || Array.isArray(data.handles)));
  }

  // -------------------- 金狮采集桥接 WebSocket 客户端 (ws://127.0.0.1:19999) --------------------
  const wsBridge = {
    socket: null,
    pendingRpc: new Map(),
    pushedQueueBuffer: [],
    connecting: false,
  };

  function connectWsBridge() {
    if (!isBackstage || wsBridge.connecting) return;
    if (wsBridge.socket && (wsBridge.socket.readyState === WebSocket.OPEN || wsBridge.socket.readyState === WebSocket.CONNECTING)) {
      return;
    }
    wsBridge.connecting = true;
    try {
      const ws = new WebSocket(WS_BRIDGE_URL);
      wsBridge.socket = ws;

      ws.onopen = () => {
        wsBridge.connecting = false;
        state.wsConnected = true;
        state.channelMode = 'WS 127.0.0.1:19999';
        try {
          ws.send(JSON.stringify({
            type: 'hello',
            role: 'backstage_auto_invite',
            version: SCRIPT_VERSION,
            ...buildGeoFields(),
          }));
        } catch {}
        renderBadge();
      };

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data || '{}'));
          // 1. 响应按 reqId 匹配的 RPC 请求
          if (msg.reqId && wsBridge.pendingRpc.has(msg.reqId)) {
            const resolver = wsBridge.pendingRpc.get(msg.reqId);
            wsBridge.pendingRpc.delete(msg.reqId);
            resolver(msg);
          }
          // 2. 兼容服务端主动推送的主播用户名队列 (batch_queue / queue_push / handles)
          const pushedHandles = Array.isArray(msg.handles)
            ? msg.handles
            : (Array.isArray(msg.usernames) ? msg.usernames : []);
          if (pushedHandles.length > 0 && !msg.reqId) {
            for (const h of pushedHandles) {
              const clean = String(h || '').trim().replace(/^@/, '');
              if (validHandle(clean) && !wsBridge.pushedQueueBuffer.includes(clean)) {
                wsBridge.pushedQueueBuffer.push(clean);
              }
            }
          }
        } catch {}
      };

      ws.onerror = () => {
        wsBridge.connecting = false;
      };

      ws.onclose = () => {
        wsBridge.connecting = false;
        state.wsConnected = false;
        for (const resolver of wsBridge.pendingRpc.values()) {
          try { resolver(null); } catch {}
        }
        wsBridge.pendingRpc.clear();
        renderBadge();
      };
    } catch {
      wsBridge.connecting = false;
      state.wsConnected = false;
    }
  }

  function sendViaWsBridge(payload, timeoutMs) {
    if (!isBackstage || !wsBridge.socket || wsBridge.socket.readyState !== WebSocket.OPEN) {
      return Promise.resolve(null);
    }
    const reqId = 'ws_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
    return new Promise((resolve) => {
      let doneFlag = false;
      const finish = (val) => {
        if (doneFlag) return;
        doneFlag = true;
        clearTimeout(timer);
        wsBridge.pendingRpc.delete(reqId);
        resolve(val);
      };
      const timer = setTimeout(() => finish(null), timeoutMs || 3200);
      wsBridge.pendingRpc.set(reqId, (msg) => {
        if (msg && typeof msg === 'object') {
          finish({ status: msg.ok === false ? 409 : 200, data: msg, via: 'WS 127.0.0.1:19999' });
        } else {
          finish(null);
        }
      });
      try {
        wsBridge.socket.send(JSON.stringify({ ...payload, reqId }));
      } catch {
        finish(null);
      }
    });
  }

  // -------------------- 控制台跨标签中继 + HTTP 回退通道 --------------------
  function sendViaConsoleRelay(path, method, body) {
    if (!hasGmStorage()) return Promise.resolve(null);
    const lastHeartbeat = Number(GM_getValue('gl_console_heartbeat', 0) || 0);
    const consoleAlive = Date.now() - lastHeartbeat < 15000;
    const msgId = (isBackstage ? 'bs_' : 'tt_') + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
    const txKey = isBackstage ? 'gl_tx_backstage' : 'gl_tx_tiktok';
    const rxKey = 'gl_rx_' + msgId;

    return new Promise((resolve) => {
      let settled = false;
      let listenerId = null;
      const done = (val) => {
        if (settled) return;
        settled = true;
        clearInterval(pollTimer);
        clearTimeout(timeoutTimer);
        if (listenerId !== null && typeof GM_removeValueChangeListener === 'function') {
          try { GM_removeValueChangeListener(listenerId); } catch {}
        }
        resolve(val);
      };

      if (typeof GM_addValueChangeListener === 'function') {
        try {
          listenerId = GM_addValueChangeListener(rxKey, (_n, _o, val) => {
            if (val && isValidBridgeJson(val.data)) {
              done({ status: val.status, data: val.data, via: '控制台跨标签中继' });
            }
          });
        } catch {}
      }

      const pollTimer = setInterval(() => {
        try {
          const val = GM_getValue(rxKey, null);
          if (val && isValidBridgeJson(val.data)) {
            done({ status: val.status, data: val.data, via: '控制台跨标签中继' });
          }
        } catch {}
      }, 120);

      const timeoutTimer = setTimeout(() => done(null), consoleAlive ? 8000 : 4500);

      try {
        GM_setValue(txKey, { id: msgId, path, method, body, ts: Date.now() });
      } catch {
        done(null);
      }
    });
  }

  function sendViaDirectHttp(path, method, body) {
    const url = SERVER_ORIGIN + path;
    const payloadStr = body ? JSON.stringify(body) : undefined;
    if (hasGmXhr()) {
      return new Promise((resolve) => {
        try {
          GM_xmlhttpRequest({
            method,
            url,
            data: payloadStr,
            timeout: 8500,
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            onload: (res) => {
              try {
                const parsed = res.responseText ? JSON.parse(res.responseText) : null;
                if (isValidBridgeJson(parsed)) {
                  resolve({ status: res.status, data: parsed, via: '直连 HTTP' });
                  return;
                }
              } catch {}
              resolve({ status: res.status, data: null, via: '直连被拦截' });
            },
            onerror: () => resolve({ status: 0, data: null, via: '直连失败' }),
            ontimeout: () => resolve({ status: 0, data: null, via: '直连超时' }),
          });
        } catch {
          resolve({ status: 0, data: null, via: '直连异常' });
        }
      });
    }
    return fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: payloadStr,
      mode: 'cors',
    })
      .then(async (r) => {
        let data = null;
        try { data = await r.json(); } catch {}
        return {
          status: r.status,
          data: isValidBridgeJson(data) ? data : null,
          via: isValidBridgeJson(data) ? '直连 Fetch' : '直连受阻',
        };
      })
      .catch(() => ({ status: 0, data: null, via: '网络阻断' }));
  }

  async function bridgeRequest(path, method, body) {
    const relayRes = await sendViaConsoleRelay(path, method, body);
    if (relayRes && isValidBridgeJson(relayRes.data)) {
      if (!state.wsConnected) state.channelMode = relayRes.via;
      return relayRes;
    }
    const directRes = await sendViaDirectHttp(path, method, body);
    if (directRes && isValidBridgeJson(directRes.data)) {
      if (!state.wsConnected) state.channelMode = directRes.via;
      return directRes;
    }
    if (!state.wsConnected) state.channelMode = '未连接控制台';
    return {
      status: 0,
      data: {
        ok: false,
        error: '未能连接控制台：请启动 ws://127.0.0.1:19999 或保持【金狮控制台】标签页打开',
      },
    };
  }

  // Backstage 专用：优先走 ws://127.0.0.1:19999，异常时无缝回退跨标签中继 / HTTP
  async function pullBackstageBatch30() {
    if (wsBridge.pushedQueueBuffer.length >= BATCH_SIZE) {
      const slice30 = wsBridge.pushedQueueBuffer.splice(0, BATCH_SIZE);
      state.channelMode = 'WS 127.0.0.1:19999';
      return {
        ok: true,
        isCollecting: true,
        queueFrozen: false,
        batchReady: true,
        totalPendingCount: slice30.length + wsBridge.pushedQueueBuffer.length,
        minCoins: 0,
        handles: slice30,
      };
    }

    const wsRes = await sendViaWsBridge(
      { type: 'pull_batch', limit: BATCH_SIZE, ...buildGeoFields() },
      2800
    );
    if (wsRes && wsRes.data && typeof wsRes.data.ok === 'boolean') {
      state.channelMode = wsRes.via;
      applyServerRuntimeFlags(wsRes.data);
      return wsRes.data;
    }

    const httpRes = await bridgeRequest('/api/external-bridge/pending-batch?limit=30', 'GET', null);
    const out = (httpRes && httpRes.data) || { ok: false, error: '队列读取失败' };
    applyServerRuntimeFlags(out);
    return out;
  }

  async function pushBackstageResults(qualifiedItems, discardHandles) {
    const wsRes = await sendViaWsBridge(
      {
        type: 'backstage_result',
        items: qualifiedItems,
        discardHandles,
        ...buildGeoFields(),
      },
      3800
    );
    if (wsRes && wsRes.data && typeof wsRes.data.ok === 'boolean') {
      state.channelMode = wsRes.via;
      applyServerRuntimeFlags(wsRes.data);
      return wsRes.data;
    }

    const httpRes = await bridgeRequest('/api/external-bridge/ingest-backstage', 'POST', {
      items: qualifiedItems,
      discardHandles,
      ...buildGeoFields(),
    });
    const out = (httpRes && httpRes.data) || { ok: false, error: '回传分配中心失败' };
    applyServerRuntimeFlags(out);
    return out;
  }

  async function verifyDispatchConsoleEntry(handles, ingestAlreadyVerified) {
    const targetHandles = Array.isArray(handles) ? handles.filter(Boolean) : [];
    if (targetHandles.length === 0) {
      return { ok: true, allEntered: true, missingHandles: [] };
    }

    let lastMissing = targetHandles;
    let sawServerResponse = false;
    for (let attempt = 1; attempt <= 5; attempt++) {
      if (autoState.stopped) return { ok: false, allEntered: false, missingHandles: lastMissing };

      let resData = null;
      const wsRes = await sendViaWsBridge(
        { type: 'verify_dispatch_entry', handles: targetHandles },
        3500
      );
      if (wsRes && wsRes.data && typeof wsRes.data.ok === 'boolean') {
        resData = wsRes.data;
      } else {
        const httpRes = await bridgeRequest('/api/external-bridge/verify-dispatch-entry', 'POST', {
          handles: targetHandles,
        });
        resData = httpRes && httpRes.data;
      }

      if (resData && resData.ok) {
        sawServerResponse = true;
        if (resData.allEntered) {
          return { ok: true, allEntered: true, missingHandles: [] };
        }
        if (Array.isArray(resData.missingHandles)) {
          lastMissing = resData.missingHandles;
        }
      }
      if (attempt < 5) {
        if (!(await humanDelay(850, 1300))) {
          return { ok: false, allEntered: false, missingHandles: lastMissing };
        }
      }
    }
    if (!sawServerResponse && ingestAlreadyVerified) {
      bsLog('控制台跨标签中继轮询受后台节流超时，但回传接口已确认写入分配控制台 (dispatchVerified=true)', 'warn');
      return { ok: true, allEntered: true, missingHandles: [] };
    }
    return { ok: false, allEntered: false, missingHandles: lastMissing };
  }

  async function sendFreezeAlertToServer(category, message) {
    const wsRes = await sendViaWsBridge({ type: 'freeze_alert', category, message }, 2500);
    if (wsRes && wsRes.data && wsRes.data.ok) return wsRes.data;
    const httpRes = await bridgeRequest('/api/external-bridge/freeze-alert', 'POST', {
      category,
      message,
    });
    return httpRes && httpRes.data;
  }

  function detectTikTokPageRegionHint() {
    try {
      const ssr = document.getElementById('__UNIVERSAL_DATA_FOR_REHYDRATION__');
      if (ssr && ssr.textContent) {
        const m = ssr.textContent.match(/"region"\\s*:\\s*"([A-Z]{2})"/);
        if (m && m[1]) return m[1].toUpperCase();
      }
      const sigi = document.getElementById('SIGI_STATE');
      if (sigi && sigi.textContent) {
        const m = sigi.textContent.match(/"region"\\s*:\\s*"([A-Z]{2})"/);
        if (m && m[1]) return m[1].toUpperCase();
      }
    } catch {}
    return '';
  }

  async function probeChromeProxyLocation(sendHeartbeat) {
    const hint = detectTikTokPageRegionHint();
    if (hint) state.tiktokRegionHint = hint;

    const geo = await probeGeoDirect();
    if (geo) {
      state.proxyIp = geo.ip;
      state.proxyCountry = geo.country;
      state.proxyCity = geo.city;
    }

    if (sendHeartbeat !== false) {
      await pushProxyHeartbeat();
    } else {
      renderBadge();
    }
  }

  async function pushProxyHeartbeat() {
    if (isBackstage && wsBridge.socket && wsBridge.socket.readyState === WebSocket.OPEN) {
      const wsPong = await sendViaWsBridge({ type: 'heartbeat', ...buildGeoFields() }, 2200);
      if (wsPong && wsPong.data && typeof wsPong.data.ok === 'boolean') {
        state.parityMatched = Boolean(wsPong.data.parityMatched);
        state.channelMode = 'WS 127.0.0.1:19999';
        applyServerRuntimeFlags(wsPong.data);
        renderBadge();
        return;
      }
    }

    const res = await bridgeRequest('/api/external-bridge/proxy-heartbeat', 'POST', {
      proxyIp: state.proxyIp,
      proxyCountry: state.proxyCountry,
      proxyCity: state.proxyCity,
      tiktokRegionHint: state.tiktokRegionHint,
      pageUrl: window.location.href,
    });
    const d = res && res.data;
    if (d && typeof d.ok === 'boolean') {
      state.parityMatched = Boolean(d.parityMatched);
      applyServerRuntimeFlags(d);
      if (!isBackstage && !state.queueFrozen) {
        if (d.parityMatched) {
          state.lastError = '';
          state.lastStatus = d.isCollecting
            ? '双端一致 · 直播广场持续增量采集中'
            : '已连接控制台（请在控制台点击启动采集查验）';
        } else {
          state.lastError = d.reason || d.error || '代理定位尚未校准或与控制台不一致';
          state.lastStatus = state.lastError;
        }
      }
    } else if (!isBackstage) {
      state.lastError = (d && d.error) || '请在同一 Chrome 保持控制台标签页打开';
      state.lastStatus = state.lastError;
    }
    renderBadge();
  }

  function buildGeoFields() {
    if (!state.tiktokRegionHint) {
      const hint = detectTikTokPageRegionHint();
      if (hint) state.tiktokRegionHint = hint;
    }
    return {
      proxyIp: state.proxyIp,
      proxyCountry: state.proxyCountry,
      proxyCity: state.proxyCity,
      tiktokRegionHint: state.tiktokRegionHint,
      pageUrl: window.location.href,
    };
  }

  function validHandle(val) {
    if (!val || typeof val !== 'string') return false;
    const h = val.trim().replace(/^@/, '');
    if (h.length < 2 || h.length > 42) return false;
    if (/^(live|foryou|following|explore|upload|messages|search|login|signup|portal|business|about|legal|creators|settings|coin|studio|tiktok|backstage|invitable|advanced|eligible|ineligible|status|action|creator|anchor|user|host)$/i.test(h)) {
      return false;
    }
    return /^[a-zA-Z0-9._]+$/.test(h);
  }

  // ==================== 2A. 前端 TikTok 直播广场采集逻辑（仅采集用户名 + 实时跟进同步直播金币） ====================
  function parseCompactCount(rawVal) {
    if (typeof rawVal === 'number') {
      return Number.isFinite(rawVal) && rawVal > 0 ? Math.round(rawVal) : 0;
    }
    if (!rawVal) return 0;
    const str = String(rawVal).replace(/,/g, '').trim();
    const m = str.match(/(\\d+(?:\\.\\d+)?)\\s*([kmbw万亿])?/i);
    if (!m) return 0;
    const num = parseFloat(m[1]);
    if (!Number.isFinite(num)) return 0;
    const unit = (m[2] || '').toLowerCase();
    if (unit === 'k') return Math.round(num * 1000);
    if (unit === 'm') return Math.round(num * 1000000);
    if (unit === 'b') return Math.round(num * 1000000000);
    if (unit === 'w' || unit === '万') return Math.round(num * 10000);
    if (unit === '亿') return Math.round(num * 100000000);
    return Math.round(num);
  }

  function extractLiveFromJson(root, sourceUrl) {
    const map = new Map();
    const visit = (node, depth) => {
      if (!node || typeof node !== 'object' || depth > 11) return;
      if (Array.isArray(node)) {
        for (const item of node) visit(item, depth + 1);
        return;
      }
      const userObj = node.user || node.owner || node.author;
      const statsObj = node.stats || node.authorStats || node.liveRoomStats;
      const roomObj = node.liveRoom || node.roomInfo || node.room || node.data;
      const rawHandle = String(
        node.uniqueId || node.display_id || node.unique_id ||
        (userObj && (userObj.uniqueId || userObj.display_id || userObj.unique_id)) || ''
      ).trim();

      if (validHandle(rawHandle)) {
        const nickname = String(node.nickname || (userObj && userObj.nickname) || rawHandle).trim();
        const followers = parseCompactCount(
          (statsObj && (statsObj.followerCount || statsObj.follower_count)) ||
          (userObj && userObj.follow_info && userObj.follow_info.follower_count) ||
          node.followerCount || node.follower_count || 0
        );
        const viewers = parseCompactCount(
          (roomObj && roomObj.liveRoomStats && roomObj.liveRoomStats.userCount) ||
          (statsObj && (statsObj.userCount || statsObj.user_count)) ||
          node.user_count || node.userCount || node.viewer_count || 0
        );
        const coins = Math.max(
          parseCompactCount(node.coins),
          parseCompactCount(node.coin_count),
          parseCompactCount(node.coinCount),
          parseCompactCount(node.total_coins),
          parseCompactCount(node.fan_ticket),
          parseCompactCount(node.fan_ticket_count),
          parseCompactCount(node.fanTicket),
          parseCompactCount(node.fanTicketCount),
          parseCompactCount(node.diamond_count),
          parseCompactCount(node.diamondCount),
          parseCompactCount(node.diamonds),
          parseCompactCount(statsObj && (statsObj.fan_ticket || statsObj.fanTicket || statsObj.diamond_count || statsObj.diamondCount || statsObj.coins)),
          parseCompactCount(roomObj && (roomObj.fan_ticket || roomObj.fan_ticket_count || roomObj.fanTicket || roomObj.diamond_count || roomObj.coins)),
          parseCompactCount(roomObj && roomObj.liveRoomStats && (roomObj.liveRoomStats.fanTicket || roomObj.liveRoomStats.diamondCount || roomObj.liveRoomStats.coins)),
          parseCompactCount(userObj && (userObj.fan_ticket || userObj.diamond_count))
        );
        const country = String(node.region || (userObj && userObj.region) || '').toUpperCase().slice(0, 4);
        if (!state.tiktokRegionHint && /^[A-Z]{2}$/.test(country)) {
          state.tiktokRegionHint = country;
        }
        const prev = map.get(rawHandle.toLowerCase());
        map.set(rawHandle.toLowerCase(), {
          displayId: rawHandle,
          nickname: nickname || (prev && prev.nickname) || rawHandle,
          followers: Math.max(followers || 0, (prev && prev.followers) || 0),
          viewers: Math.max(viewers || 0, (prev && prev.viewers) || 0),
          coins: Math.max(coins || 0, (prev && prev.coins) || 0),
          country: country || (prev && prev.country) || '',
          source: isTikLeap ? 'TikLeap 采集页' : sourceUrl && sourceUrl.includes('rank') ? '外置榜单' : '外置直播广场',
        });
      }
      for (const v of Object.values(node)) {
        if (v && typeof v === 'object') visit(v, depth + 1);
      }
    };
    visit(root, 0);
    return Array.from(map.values());
  }

  async function flushLiveItems(items) {
    if (!items || items.length === 0) return;
    if (state.queueFrozen) {
      state.lastError = state.freezeReason || '队列已冻结，已停止采集';
      state.lastStatus = '🚨 冻结停止采集中：' + state.lastError;
      renderBadge();
      return;
    }
    if (!state.proxyCountry) {
      await probeChromeProxyLocation(false);
    }
    const fresh = items.filter((i) => {
      const low = i.displayId.toLowerCase();
      const nextScore =
        (Number(i.todayDiamonds ?? i.coins) || 0) * 100000 +
        (Number(i.todayEarnings) || 0) * 100 +
        (Number(i.todayRevenue) || 0);
      if (!state.sentLiveCoinsMap.has(low)) return true;
      return nextScore > (state.sentLiveCoinsMap.get(low) ?? -1);
    });
    if (fresh.length === 0) return;

    const payloadItems = fresh;
    const res = await bridgeRequest('/api/external-bridge/ingest-live', 'POST', {
      items: payloadItems,
      ...buildGeoFields(),
    });
    const d = res && res.data;
    if (d && d.ok) {
      applyServerRuntimeFlags(d);
      payloadItems.forEach((i) => {
        const low = i.displayId.toLowerCase();
        const nextScore =
          (Number(i.todayDiamonds ?? i.coins) || 0) * 100000 +
          (Number(i.todayEarnings) || 0) * 100 +
          (Number(i.todayRevenue) || 0);
        const prevScore = state.sentLiveCoinsMap.get(low) ?? 0;
        state.sentLiveCoinsMap.set(low, Math.max(prevScore, nextScore));
      });
      state.liveCount += d.created ? d.created : 0;
      state.parityMatched = true;
      state.lastError = '';
      state.lastStatus =
        '已同步 ' +
        payloadItems.length +
        ' 位主播今日数据' +
        (d.filteredOutByCoins > 0 ? '（最低钻石过滤 ' + d.filteredOutByCoins + '）' : '');
    } else if (d && (d.blockedReason || d.error)) {
      applyServerRuntimeFlags(d);
      state.parityMatched = d.parityMatched !== undefined ? Boolean(d.parityMatched) : state.parityMatched;
      state.lastError = d.blockedReason || d.error;
      state.lastStatus = state.lastError;
    }
    renderBadge();
  }

  function scrollTikTokLiveSquare() {
    if (!isLiveSource || !state.isCollecting || state.queueFrozen || state.saasBlocked || state.parityMatched === false) return;
    const now = Date.now();
    if (now - state.lastScrollAtMs < 5500) return;
    state.lastScrollAtMs = now;
    try {
      const docEl = document.scrollingElement || document.documentElement;
      const maxScroll = Math.max(0, (docEl ? docEl.scrollHeight : 0) - window.innerHeight);
      if (maxScroll > 200 && window.scrollY >= maxScroll - 180) {
        window.scrollTo({ top: Math.max(0, Math.round(maxScroll * 0.25)), behavior: 'smooth' });
      } else {
        const delta = Math.round(480 + Math.random() * 420);
        window.scrollBy({ top: delta, behavior: 'smooth' });
      }
    } catch {}
  }

  function extractDomCoinsFromContainer(rootEl) {
    if (!rootEl) return 0;
    let best = 0;
    const coinNodes = rootEl.querySelectorAll(
      '[data-e2e*="coin"], [data-e2e*="diamond"], [data-e2e*="ticket"], [class*="coin" i], [class*="diamond" i], [class*="ticket" i]'
    );
    for (const node of coinNodes) {
      const val = parseCompactCount(node.textContent || '');
      if (val > best) best = val;
    }
    if (best > 0) return best;
    const txt = (rootEl.textContent || '').replace(/\\s+/g, ' ');
    const explicitMatch = txt.match(/(?:coins?|diamonds?|金币|钻石|音浪)[:：\\s]*([\\d.,]+\\s*[kmbw万亿]?)|([\\d.,]+\\s*[kmbw万亿]?)\\s*(?:coins?|diamonds?|金币|钻石|音浪)/i);
    if (explicitMatch) {
      const parsed = parseCompactCount(explicitMatch[1] || explicitMatch[2]);
      if (parsed > best) best = parsed;
    }
    return best;
  }

  function parseDollarAmount(rawVal) {
    if (!rawVal) return 0;
    const m = String(rawVal).replace(/,/g, '').match(/\\$\\s*(\\d+(?:\\.\\d+)?)\\s*([kmb])?/i);
    if (!m) return 0;
    const num = parseFloat(m[1]);
    if (!Number.isFinite(num)) return 0;
    const unit = (m[2] || '').toLowerCase();
    if (unit === 'k') return Math.round(num * 1000 * 100) / 100;
    if (unit === 'm') return Math.round(num * 1000000 * 100) / 100;
    if (unit === 'b') return Math.round(num * 1000000000 * 100) / 100;
    return Math.round(num * 100) / 100;
  }

  function parseDiamondCellValue(rawVal) {
    if (!rawVal) return 0;
    const clean = String(rawVal).replace(/,/g, '').trim();
    if (!clean || clean.includes('$')) return 0;
    const m = clean.match(/^(\\d+(?:\\.\\d+)?)\\s*([kmbw万亿])?$/i);
    if (!m) {
      const loose = clean.match(/(\\d+(?:\\.\\d+)?\\s*[kmbw万亿])/i);
      if (loose) return parseCompactCount(loose[1]);
      return 0;
    }
    return parseCompactCount(m[0]);
  }

  function extractTikLeapRows(found) {
    const tables = Array.from(document.querySelectorAll('table'));
    tables.forEach((table) => {
      const headers = Array.from(table.querySelectorAll('thead th, thead td, tr:first-child th'))
        .map((th) => (th.textContent || '').trim().toUpperCase());
      const diamondIdx = headers.findIndex((h) => /DIAMOND|COINS?|钻石|金币/.test(h));
      const earningsIdx = headers.findIndex((h) => /EARNING|收益/.test(h));
      const revenueIdx = headers.findIndex((h) => /REVENUE|营收|流水/.test(h));
      const userIdx = headers.findIndex((h) => /USER|CREATOR|HOST|主播/.test(h));

      const rows = Array.from(table.querySelectorAll('tbody tr, tr'));
      rows.forEach((tr) => {
        if (tr.closest('thead')) return;
        const cells = Array.from(tr.querySelectorAll('td'));
        if (cells.length < 3) return;

        const userCell = userIdx >= 0 && cells[userIdx] ? cells[userIdx] : cells[1] || tr;
        let handle = '';
        let nickname = '';

        const linkEl = userCell.querySelector('a[href*="/@"], a[href*="/profile/"], a[href*="tiktok.com/@"]');
        if (linkEl) {
          const href = linkEl.getAttribute('href') || '';
          const hm = href.match(/\\/@([a-zA-Z0-9._]{2,40})/) || href.match(/\\/profile\\/([a-zA-Z0-9._]{2,40})/);
          if (hm && hm[1] && validHandle(hm[1])) handle = hm[1];
        }
        const userText = (userCell.textContent || '').replace(/\\s+/g, ' ').trim();
        if (!handle) {
          const atMatch = userText.match(/@([a-zA-Z0-9._]{2,40})/);
          if (atMatch && atMatch[1] && validHandle(atMatch[1])) handle = atMatch[1];
        }
        if (!handle) return;

        nickname = userText.replace(new RegExp('@?' + handle.replace(/\\./g, '\\\\.'), 'i'), '').trim().slice(0, 40) || handle;

        let todayDiamonds = 0;
        let todayEarnings = 0;
        let todayRevenue = 0;

        if (diamondIdx >= 0 && cells[diamondIdx]) {
          todayDiamonds = parseDiamondCellValue(cells[diamondIdx].textContent || '');
        }
        if (earningsIdx >= 0 && cells[earningsIdx]) {
          todayEarnings = parseDollarAmount(cells[earningsIdx].textContent || '');
        }
        if (revenueIdx >= 0 && cells[revenueIdx]) {
          todayRevenue = parseDollarAmount(cells[revenueIdx].textContent || '');
        }

        if (todayDiamonds === 0 || todayEarnings === 0 || todayRevenue === 0) {
          const dollars = [];
          cells.forEach((c, idx) => {
            if (idx === 0 || idx === userIdx) return;
            const txt = (c.textContent || '').trim();
            if (!txt) return;
            if (txt.includes('$')) {
              const dVal = parseDollarAmount(txt);
              if (dVal > 0) dollars.push(dVal);
            } else if (todayDiamonds === 0) {
              const dia = parseDiamondCellValue(txt);
              if (dia > 0) todayDiamonds = dia;
            }
          });
          if (todayEarnings === 0 && dollars.length >= 1) todayEarnings = dollars[0];
          if (todayRevenue === 0 && dollars.length >= 2) todayRevenue = dollars[1];
        }

        const key = handle.toLowerCase();
        const prev = found.get(key);
        found.set(key, {
          displayId: handle,
          nickname: nickname || (prev && prev.nickname) || handle,
          followers: (prev && prev.followers) || 0,
          viewers: (prev && prev.viewers) || 0,
          coins: Math.max(todayDiamonds, (prev && prev.coins) || 0),
          todayDiamonds: Math.max(todayDiamonds, (prev && prev.todayDiamonds) || 0),
          todayEarnings: Math.max(todayEarnings, (prev && prev.todayEarnings) || 0),
          todayRevenue: Math.max(todayRevenue, (prev && prev.todayRevenue) || 0),
          country: (prev && prev.country) || '',
          source: tikleapState.currentLeague
            ? 'TikLeap · ' + tikleapState.currentLeague
            : 'TikLeap 今日榜',
        });
      });
    });

    // Div/Flex row fallback (when TikLeap renders grid rows without <table>)
    const candidateRows = Array.from(document.querySelectorAll('[role="row"], [class*="row" i], [class*="rank" i]'));
    candidateRows.forEach((row) => {
      const txt = (row.textContent || '').replace(/\\s+/g, ' ').trim();
      if (!txt || txt.length > 260) return;
      if (/\\bsent\\b.+\\bto\\b\\s*@/i.test(txt)) return; // skip top gift ticker
      if (row.closest('header, nav')) return;
      const atMatches = txt.match(/@([a-zA-Z0-9._]{2,40})/g);
      if (!atMatches || atMatches.length === 0) return;
      const rawHandle = atMatches[0].slice(1);
      if (!validHandle(rawHandle)) return;
      const key = rawHandle.toLowerCase();
      if (found.has(key) && found.get(key).todayDiamonds > 0) return;

      const dollarMatches = txt.match(/\\$\\s*\\d+(?:,\\d{3})*(?:\\.\\d+)?\\s*[kmb]?/gi) || [];
      const parsedDollars = dollarMatches.map(parseDollarAmount).filter((v) => v > 0);
      const tokens = txt.split(/\\s+/);
      let todayDiamonds = 0;
      for (const tk of tokens) {
        if (tk.includes('$') || tk.includes('@')) continue;
        if (/^\\d+(?:\\.\\d+)?[kmb]$/i.test(tk)) {
          const val = parseCompactCount(tk);
          if (val > todayDiamonds) todayDiamonds = val;
        }
      }
      if (todayDiamonds <= 0 && parsedDollars.length === 0) return;
      const prev = found.get(key);
      found.set(key, {
        displayId: rawHandle,
        nickname: (prev && prev.nickname) || rawHandle,
        followers: (prev && prev.followers) || 0,
        viewers: (prev && prev.viewers) || 0,
        coins: Math.max(todayDiamonds, (prev && prev.coins) || 0),
        todayDiamonds: Math.max(todayDiamonds, (prev && prev.todayDiamonds) || 0),
        todayEarnings: Math.max(parsedDollars[0] || 0, (prev && prev.todayEarnings) || 0),
        todayRevenue: Math.max(parsedDollars[1] || 0, (prev && prev.todayRevenue) || 0),
        country: (prev && prev.country) || '',
        source: tikleapState.currentLeague
          ? 'TikLeap · ' + tikleapState.currentLeague
          : 'TikLeap 今日榜',
      });
    });
  }

  function scanTikTokDom() {
    if (!isLiveSource) return;
    if (state.queueFrozen) {
      state.lastStatus = '🚨 队列已冻结，采集已暂停：' + (state.freezeReason || '等待人工处理');
      renderBadge();
      return;
    }
    const found = new Map();

    if (isTikLeap) {
      extractTikLeapRows(found);
    }

    try {
      ['__UNIVERSAL_DATA_FOR_REHYDRATION__', 'SIGI_STATE'].forEach((id) => {
        const el = document.getElementById(id);
        if (el && el.textContent && el.textContent.length < 3500000) {
          const parsed = JSON.parse(el.textContent);
          for (const item of extractLiveFromJson(parsed, window.location.href)) {
            const key = item.displayId.toLowerCase();
            if (!found.has(key)) found.set(key, item);
          }
        }
      });
    } catch {}

    const roomPathMatch = window.location.pathname.match(/\\/@([a-zA-Z0-9._]{2,40})\\/live/i);
    if (roomPathMatch && validHandle(roomPathMatch[1])) {
      const roomHost = roomPathMatch[1];
      const roomKey = roomHost.toLowerCase();
      const roomCoins = extractDomCoinsFromContainer(document.body);
      const prev = found.get(roomKey);
      found.set(roomKey, {
        displayId: (prev && prev.displayId) || roomHost,
        nickname: (prev && prev.nickname) || roomHost,
        followers: (prev && prev.followers) || 0,
        viewers: (prev && prev.viewers) || 0,
        coins: Math.max(roomCoins, (prev && prev.coins) || 0),
        todayDiamonds: Math.max(roomCoins, (prev && prev.todayDiamonds) || 0),
        todayEarnings: (prev && prev.todayEarnings) || 0,
        todayRevenue: (prev && prev.todayRevenue) || 0,
        country: (prev && prev.country) || '',
        source: '外置直播间实时',
      });
    }

    document.querySelectorAll('a[href*="/@"], a[href*="/profile/"], a[href*="tiktok.com/@"]').forEach((a) => {
      if (a.closest('[data-e2e="nav-profile"], header')) return;
      const href = a.getAttribute('href') || '';
      const m = href.match(/\\/@([a-zA-Z0-9._]{2,40})/) || href.match(/\\/profile\\/([a-zA-Z0-9._]{2,40})/);
      if (m && m[1] && validHandle(m[1])) {
        const key = m[1].toLowerCase();
        const card = a.closest('tr, [class*="card"], [class*="item"], [class*="live"], [class*="room"], [class*="creator"], li, article') || a.parentElement;
        const domCoins = isTikLeap ? 0 : extractDomCoinsFromContainer(card);
        const prev = found.get(key);
        if (!prev) {
          found.set(key, {
            displayId: m[1],
            nickname: (a.textContent || '').trim().slice(0, 32) || m[1],
            coins: domCoins,
            todayDiamonds: domCoins,
            todayEarnings: 0,
            todayRevenue: 0,
            source: isTikLeap
              ? 'TikLeap 今日榜'
              : window.location.pathname.includes('/live')
              ? '外置直播广场'
              : '外置推荐流',
          });
        } else if (domCoins > (prev.coins || 0)) {
          prev.coins = domCoins;
          prev.todayDiamonds = Math.max(prev.todayDiamonds || 0, domCoins);
        }
      }
    });

    if (found.size > 0) {
      flushLiveItems(Array.from(found.values()));
    }
    scrollTikTokLiveSquare();
  }

  // ==================== 2B. Live Backstage 公会后台全自动批量邀请状态机 ====================
  const autoState = {
    started: false,
    stopped: false,
    frozen: false,
    pausedForCaptcha: false,
    phase: '进页强制等待 (10s)',
    loopCount: 0,
    batchCapturedJsonMap: new Map(),
    lastLogMsg: '',
  };

  function bsLog(msg, level) {
    autoState.lastLogMsg = msg;
    const prefix = '[金狮自动邀请] ';
    if (level === 'warn') console.warn(prefix + msg);
    else if (level === 'error') console.error(prefix + msg);
    else console.log(prefix + msg);
  }

  function triggerFreezeAndStop(category, message) {
    autoState.stopped = true;
    autoState.frozen = true;
    autoState.phase = '风控/异常冻结';
    state.queueFrozen = true;
    state.freezeReason = message;
    state.lastError = message;
    state.lastStatus = '🚨 已冻结队列并告警：' + message;
    bsLog('🚨 [' + category + '] ' + message, 'error');
    void sendFreezeAlertToServer(category, message);
    renderBadge();
  }

  // 开关控制：调用 window.stopAutoInvite() 可随时终止全量自动化流程
  function stopAutoInvite() {
    if (!isBackstage) return false;
    autoState.stopped = true;
    autoState.pausedForCaptcha = false;
    autoState.phase = '已终止 (stopAutoInvite)';
    state.lastStatus = '已执行 window.stopAutoInvite() 终止自动化流程';
    state.lastError = '';
    bsLog('🛑 已收到终止指令，自动化流程立即停止（可调用 window.resumeAutoInvite() 或刷新重启）', 'warn');
    renderBadge();
    return true;
  }

  async function resumeAutoInvite() {
    if (!isBackstage) return false;
    const wasStopped = autoState.stopped;
    autoState.stopped = false;
    autoState.frozen = false;
    autoState.pausedForCaptcha = false;
    state.queueFrozen = false;
    state.freezeReason = '';
    autoState.phase = '恢复执行中';
    state.lastError = '';
    state.lastStatus = '已解除冻结并恢复自动邀请流程';
    bsLog('▶ 已解除冻结并恢复自动化流程');
    await bridgeRequest('/api/external-bridge/unfreeze', 'POST', { resume: true });
    renderBadge();
    if (wasStopped) {
      void runBackstageAutomation(true);
    }
    return true;
  }

  if (isBackstage) {
    try { pageWin.stopAutoInvite = stopAutoInvite; } catch {}
    try { window.stopAutoInvite = stopAutoInvite; } catch {}
    try { pageWin.resumeAutoInvite = resumeAutoInvite; } catch {}
    try { window.resumeAutoInvite = resumeAutoInvite; } catch {}
  }

  function isElementVisible(el) {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (!style || style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  // 容错检测：页面弹出异常弹窗或人机验证时立即停止自动操作，等待人工处理
  function checkPopupOrCaptcha() {
    if (!isBackstage) return '';
    const captchaSelectors = [
      '#captcha-verify-image',
      '.captcha_verify_container',
      '[id*="captcha-verify"]',
      '[class*="captcha_verify"]',
      '[class*="captcha-container"]',
      '[class*="secsdk-captcha"]',
      'iframe[src*="captcha"]',
      'iframe[src*="secsdk"]',
    ];
    for (const sel of captchaSelectors) {
      const el = document.querySelector(sel);
      if (el && isElementVisible(el)) {
        return '检测到人机验证/滑块组件 (' + sel + ')';
      }
    }

    const dialogs = Array.from(
      document.querySelectorAll('[role="dialog"], [role="alertdialog"], .semi-modal, .arco-modal, [class*="modal-content"], [class*="dialog"]')
    ).filter(isElementVisible);

    for (const dlg of dialogs) {
      if (dlg.id === 'gl-external-bridge-badge' || dlg.contains(document.querySelector('textarea'))) continue;
      const txt = (dlg.textContent || '').replace(/\\s+/g, ' ').trim();
      if (!txt) continue;
      if (/滑块|人机验证|安全验证|拖动下方|完成拼图|操作过于频繁|异常访问|风险提示|账号异常|verify you are human|security check|captcha|too many requests|try again later/i.test(txt)) {
        return '检测到安全验证或异常弹窗：' + txt.slice(0, 48);
      }
    }
    return '';
  }

  async function interruptibleSleep(ms) {
    const step = 150;
    let elapsed = 0;
    while (elapsed < ms) {
      if (autoState.stopped) return false;
      await new Promise((r) => setTimeout(r, Math.min(step, ms - elapsed)));
      elapsed += step;
    }
    return !autoState.stopped;
  }

  // 随机小延迟 0.8 ~ 1.5s，模拟真人操作规避平台风控
  async function humanDelay(minMs, maxMs) {
    const lo = minMs || 800;
    const hi = maxMs || 1500;
    const waitMs = Math.round(lo + Math.random() * (hi - lo));
    return await interruptibleSleep(waitMs);
  }

  async function waitIfCaptchaPaused() {
    const reason = checkPopupOrCaptcha();
    if (reason && !autoState.pausedForCaptcha) {
      autoState.pausedForCaptcha = true;
      autoState.frozen = true;
      autoState.phase = '风控冻结：等待人工处理弹窗/人机验证';
      state.queueFrozen = true;
      state.freezeReason = reason;
      state.lastError = reason;
      state.lastStatus = '🚨 发现弹窗或人机验证，已冻结队列并停止采集，等待人工处理';
      bsLog('🚨 ' + reason + ' —— 已冻结队列并通知控制台停止采集，处理后点击【人工已处理·继续】或调用 window.resumeAutoInvite()', 'error');
      void sendFreezeAlertToServer('captcha_or_modal', reason);
      renderBadge();
    }
    while (autoState.pausedForCaptcha && !autoState.stopped) {
      const stillBlocked = checkPopupOrCaptcha();
      if (!stillBlocked) {
        const ok = await interruptibleSleep(1200);
        if (!ok) return false;
        if (!checkPopupOrCaptcha()) {
          autoState.pausedForCaptcha = false;
          autoState.frozen = false;
          state.queueFrozen = false;
          state.freezeReason = '';
          state.lastError = '';
          await bridgeRequest('/api/external-bridge/unfreeze', 'POST', { resume: true });
          bsLog('弹窗/人机验证已解除，已解冻队列并恢复自动流程');
          renderBadge();
          break;
        }
      }
      const ok = await interruptibleSleep(800);
      if (!ok) return false;
    }
    return !autoState.stopped;
  }

  // 元素查找容错：找不到时自动重试 3 次，每次间隔 2 秒，失败打印日志不卡死
  async function findWithRetry(finderFn, label, maxRetries, intervalMs) {
    const retries = maxRetries || 3;
    const gap = intervalMs || 2000;
    for (let attempt = 1; attempt <= retries; attempt++) {
      if (autoState.stopped) return null;
      if (!(await waitIfCaptchaPaused())) return null;

      try {
        const el = finderFn();
        if (el && isElementVisible(el)) {
          return el;
        }
      } catch {}

      bsLog('未找到【' + label + '】，第 ' + attempt + '/' + retries + ' 次重试（间隔 ' + (gap / 1000) + 's）...', 'warn');
      if (attempt < retries) {
        const ok = await interruptibleSleep(gap);
        if (!ok) return null;
      }
    }
    bsLog('重试 ' + retries + ' 次仍未找到【' + label + '】，跳过当前动作不卡死循环', 'warn');
    return null;
  }

  async function safeHumanClick(el, label) {
    if (!el || autoState.stopped) return false;
    if (!(await waitIfCaptchaPaused())) return false;
    if (!(await humanDelay(800, 1500))) return false;
    try {
      el.scrollIntoView({ behavior: 'instant', block: 'center' });
    } catch {}
    try {
      el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      el.click();
      bsLog('已点击【' + label + '】');
      return true;
    } catch (e) {
      bsLog('点击【' + label + '】异常: ' + ((e && e.message) || e), 'warn');
      return false;
    }
  }

  function findSwitchLegacyButton() {
    const candidates = Array.from(
      document.querySelectorAll('button, a, [role="button"], span, div')
    ).filter((el) => isElementVisible(el) && (!el.closest || !el.closest('#gl-external-bridge-badge')));
    for (const el of candidates) {
      const txt = (el.textContent || '').replace(/\\s+/g, ' ').trim();
      if (!txt || txt.length > 36) continue;
      if (/^(切换旧版工作台|切换至旧版工作台|切换旧版|返回旧版工作台|旧版工作台|Switch to old version|Old version)$/i.test(txt) ||
          (/切换旧版工作台|旧版工作台|switch to old/i.test(txt) && txt.length <= 24)) {
        const clickable = el.closest('button, a, [role="button"]') || el;
        if (isElementVisible(clickable)) return clickable;
      }
    }
    return null;
  }

  function findInviteMenuButton() {
    const sidebarRoots = Array.from(
      document.querySelectorAll('aside, nav, [class*="sidebar"], [class*="menu"], [role="menu"], [role="navigation"]')
    );
    const searchRoots = sidebarRoots.length > 0 ? sidebarRoots : [document.body];
    for (const root of searchRoots) {
      const items = Array.from(root.querySelectorAll('a, button, li, [role="menuitem"], [role="button"], span, div'));
      for (const el of items) {
        if (!isElementVisible(el) || (el.closest && el.closest('#gl-external-bridge-badge'))) continue;
        const txt = (el.textContent || '').replace(/\\s+/g, ' ').trim();
        if (!txt || txt.length > 18) continue;
        if (/^(邀请|邀请主播|主播邀请|Invite|Invite creators?)$/i.test(txt)) {
          return el.closest('a, button, li, [role="menuitem"]') || el;
        }
      }
    }
    return null;
  }

  function findAddStreamerInput() {
    const selectors = [
      '[role="dialog"] textarea',
      '[class*="modal"] textarea',
      '[class*="invite"] textarea',
      'main textarea',
      'textarea',
      'input[placeholder*="用户名"]',
      'input[placeholder*="主播"]',
      'input[placeholder*="TikTok"]',
      'input[placeholder*="username" i]',
      'input[placeholder*="handle" i]',
      'input[placeholder*="ID" i]',
      '[contenteditable="true"]',
    ];
    for (const sel of selectors) {
      const list = Array.from(document.querySelectorAll(sel));
      for (const el of list) {
        if (!isElementVisible(el)) continue;
        if (el.closest && el.closest('#gl-external-bridge-badge')) continue;
        if (el.readOnly || el.disabled) continue;
        return el;
      }
    }
    return null;
  }

  function findButtonByText(regex) {
    const buttons = Array.from(
      document.querySelectorAll('button, [role="button"], a[role="button"], input[type="button"], input[type="submit"]')
    ).filter((el) => isElementVisible(el) && (!el.closest || !el.closest('#gl-external-bridge-badge')));
    for (const btn of buttons) {
      const txt = (btn.textContent || btn.value || '').replace(/\\s+/g, ' ').trim();
      if (regex.test(txt) && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true') {
        return btn;
      }
    }
    return null;
  }

  function findNextStepBtn() {
    return findButtonByText(/^(下一步|Next(\\s*step)?)$/i);
  }

  function findBackBtn() {
    return findButtonByText(/^(返回|上一步|Back|Previous)$/i);
  }

  function setNativeInputValue(el, val) {
    const proto =
      el.tagName === 'TEXTAREA'
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && desc.set) {
      desc.set.call(el, val);
    } else {
      el.value = val;
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  // 清空输入框及残留标签
  async function clearInviteInput(inputEl) {
    const tagRoot = (inputEl && inputEl.closest('[class*="input"], [class*="select"], [class*="tag"], form, main')) || document.body;
    const clearButtons = Array.from(
      tagRoot.querySelectorAll('[class*="tag"] [class*="close"], [class*="chip"] [class*="close"], [aria-label="clear"], [aria-label="Close"], .semi-tag-close, .arco-tag-close-btn')
    ).filter((el) => isElementVisible(el) && (!el.closest || !el.closest('#gl-external-bridge-badge')));
    for (const btn of clearButtons.slice(0, 60)) {
      try { btn.click(); } catch {}
    }

    const target = inputEl || findAddStreamerInput();
    if (!target) return;
    try {
      target.focus();
      if (target.isContentEditable) {
        target.textContent = '';
        target.dispatchEvent(new Event('input', { bubbles: true }));
      } else {
        setNativeInputValue(target, '');
      }
    } catch {}
  }

  // 将 30 个主播用户名依次/批量填入添加主播输入框
  async function fillBatchHandlesInput(inputEl, handles) {
    if (!inputEl || !handles || handles.length === 0) return false;
    if (!(await humanDelay(800, 1500))) return false;
    try {
      inputEl.focus();
    } catch {}

    if (inputEl.tagName === 'TEXTAREA') {
      let acc = '';
      for (let i = 0; i < handles.length; i++) {
        if (autoState.stopped) return false;
        acc += (i === 0 ? '' : '\\n') + handles[i];
        setNativeInputValue(inputEl, acc);
        await new Promise((r) => setTimeout(r, 35));
      }
      inputEl.dispatchEvent(new Event('blur', { bubbles: true }));
      return true;
    }

    if (inputEl.isContentEditable) {
      inputEl.textContent = handles.join('\\n');
      inputEl.dispatchEvent(new Event('input', { bubbles: true }));
      inputEl.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }

    for (const handle of handles) {
      if (autoState.stopped) return false;
      setNativeInputValue(inputEl, handle);
      inputEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
      inputEl.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
      await new Promise((r) => setTimeout(r, 45));
    }
    return true;
  }

  function extractBackstageFromJson(root) {
    const out = new Map();
    const visit = (node, depth, bucketHint) => {
      if (!node || typeof node !== 'object' || depth > 11) return;
      if (Array.isArray(node)) {
        for (const item of node) visit(item, depth + 1, bucketHint);
        return;
      }
      const keys = Object.keys(node);
      for (const k of keys) {
        const lk = k.toLowerCase();
        let nextHint = bucketHint;
        if (/advanced.*list|advanced.*anchor|golden.*list|进阶/.test(lk)) nextHint = 'advanced';
        else if (/valid_anchor|invitable_list|can_invite_list|eligible_list/.test(lk)) nextHint = 'valid';
        else if (/invalid_anchor|ineligible|unqualified|cannot_invite/.test(lk)) nextHint = 'invalid';

        if (node[k] && typeof node[k] === 'object') {
          visit(node[k], depth + 1, nextHint);
        }
      }

      const creatorObj = node.creator || node.anchor || node.user || node.host || {};
      const handle = String(
        node.unique_id || node.display_id || node.uniqueId || node.user_name ||
        creatorObj.unique_id || creatorObj.display_id || creatorObj.uniqueId || ''
      ).trim().replace(/^@/, '');

      const hasInviteSignal =
        'can_invite' in node || 'is_invitable' in node || 'canInvite' in node ||
        'is_advanced_invite' in node || 'can_advanced_invite' in node ||
        'invite_type' in node || 'invite_type_name' in node || 'invite_mode' in node || 'invite_status' in node ||
        'benefit_type' in node || 'tier' in node || 'tag_text' in node ||
        'is_eligible' in node || 'eligible' in node ||
        'ineligible_reason' in node || 'fail_reason' in node || bucketHint !== '';

      if (validHandle(handle) && hasInviteSignal) {
        out.set(handle.toLowerCase(), {
          displayId: handle,
          nickname: String(node.nickname || creatorObj.nickname || handle),
          bucketHint,
          raw: node,
        });
      }
    };
    visit(root, 0, '');
    return Array.from(out.values());
  }

  function extractHandleFromRow(row, text, batchLookup) {
    const atMatch = text.match(/@([a-zA-Z0-9._]{2,36})/);
    if (atMatch && validHandle(atMatch[1])) {
      if (!batchLookup || batchLookup.size === 0 || batchLookup.has(atMatch[1].toLowerCase())) {
        return atMatch[1];
      }
    }

    const link = row.querySelector('a[href*="/@"]');
    if (link) {
      const m = (link.getAttribute('href') || '').match(/\\/@([a-zA-Z0-9._]{2,36})/);
      if (m && validHandle(m[1])) {
        if (!batchLookup || batchLookup.size === 0 || batchLookup.has(m[1].toLowerCase())) {
          return m[1];
        }
      }
    }

    const candidates = row.querySelectorAll('td:first-child div, td:first-child p, td:first-child span, td:first-child strong, td:first-child a, [class*="id"], [class*="name"], [class*="handle"], [class*="username"], span');
    let firstValid = '';
    for (const el of candidates) {
      const raw = (el.textContent || '').trim().replace(/^@/, '');
      if (raw.length >= 2 && raw.length <= 36 && /^[a-zA-Z0-9._]+$/.test(raw) && /[a-zA-Z0-9]/.test(raw) && validHandle(raw)) {
        if (batchLookup && batchLookup.size > 0 && batchLookup.has(raw.toLowerCase())) {
          return raw;
        }
        if (!firstValid && /[a-zA-Z]/.test(raw) && raw.length >= 3) {
          firstValid = raw;
        }
      }
    }
    return firstValid;
  }

  function inspectRowActionState(row) {
    const btns = Array.from(row.querySelectorAll('button, [role="button"], a')).filter(
      (el) => isElementVisible(el) && (!el.closest || !el.closest('#gl-external-bridge-badge'))
    );
    let hasEnabledInviteBtn = false;
    let hasDisabledInviteBtn = false;
    let hasFollowBtn = false;
    for (const btn of btns) {
      const txt = (btn.textContent || '').replace(/\\s+/g, ' ').trim();
      const isDisabled =
        Boolean(btn.disabled) ||
        btn.getAttribute('aria-disabled') === 'true' ||
        /disabled/i.test(String(btn.className || ''));
      if (/^(关注|Follow)$/i.test(txt)) {
        hasFollowBtn = true;
      } else if (/^(邀请|邀约|Invite)$/i.test(txt)) {
        if (isDisabled) hasDisabledInviteBtn = true;
        else hasEnabledInviteBtn = true;
      }
    }
    return { hasEnabledInviteBtn, hasDisabledInviteBtn, hasFollowBtn };
  }

  function scanStep2DomResults(batchHandles) {
    const domMap = new Map();
    const batchLookup = new Set((batchHandles || []).map((h) => h.toLowerCase()));
    const sortedBatchHandles = Array.from(batchLookup).sort((a, b) => b.length - a.length);

    const rows = Array.from(
      document.querySelectorAll(
        'table tbody tr, [class*="result"] [class*="item"], [class*="result"] [class*="row"], ' +
        '[class*="list"] [class*="item"], [class*="card"], [role="dialog"] tr, [role="dialog"] [class*="row"]'
      )
    ).filter((el) => isElementVisible(el) && (!el.closest || !el.closest('#gl-external-bridge-badge')));

    for (const row of rows) {
      const text = (row.textContent || '').replace(/\\s+/g, ' ').trim();
      if (!text || text.length < 3 || text.length > 560) continue;

      let handle = extractHandleFromRow(row, text, batchLookup);
      if (handle && batchLookup.size > 0 && !batchLookup.has(handle.toLowerCase())) {
        handle = '';
      }
      if (!handle && sortedBatchHandles.length > 0) {
        const lowerText = text.toLowerCase();
        for (const h of sortedBatchHandles) {
          if (lowerText.includes(h)) {
            handle = h;
            break;
          }
        }
      }
      if (!handle) continue;

      const actions = inspectRowActionState(row);
      let hasAdvancedCell = false;
      let hasInvitableCell = false;
      let hasHardIneligibleCell = false;
      const cellNodes = row.querySelectorAll('td, [role="cell"], [class*="cell"], [class*="col"], span, div');
      for (const cell of cellNodes) {
        const cellTxt = (cell.textContent || '').replace(/\\s+/g, ' ').trim();
        if (!cellTxt || cellTxt.length > 28) continue;
        if (/^(不可邀请|无法邀请|不能邀请|不可邀约|已加入|其他公会|已在公会|已签约|不符合|不满足|ineligible|cannot\\s*invite|other\\s*agency)$/i.test(cellTxt)) {
          hasHardIneligibleCell = true;
        } else if (/^(进阶|进阶邀请|进阶邀约|高阶邀请|高级邀请|金票邀请|advanced(\\s*invite)?|golden(\\s*invite)?)$/i.test(cellTxt)) {
          hasAdvancedCell = true;
        } else if (/^(可邀请|可以邀请|可邀约|常规邀请|常规邀约|普通邀请|普通邀约|invitable|eligible)$/i.test(cellTxt)) {
          hasInvitableCell = true;
        }
      }

      const isHardIneligible =
        hasHardIneligibleCell ||
        /不可邀请|无法邀请|不能邀请|不可邀约|已加入|其他公会|已在公会|已签约|不符合|不满足|受限|无效|不存在|独家|合约|地区不符|区域不匹配|ineligible|cannot\\s*invite|unable\\s*to\\s*invite|other\\s*agency|already\\s*in|not\\s*eligible/i.test(text);
      const hasAdvancedType =
        hasAdvancedCell ||
        /进阶邀请|进阶邀约|高阶邀请|高级邀请|金票邀请|可邀请进阶|进阶关注|advanced\\s*invit|golden\\s*invit|premium\\s*invit|(?:^|[\\s|·,:：/])进阶(?=$|[\\s|·,:：/])/i.test(text);
      const hasInvitableBadge =
        hasInvitableCell ||
        /可邀请|可以邀请|可邀约|常规邀请|常规邀约|普通邀请|普通邀约|\\binvitable\\b|\\beligible\\b/i.test(text);

      let verifyStatus = '';
      let bucketHint = '';
      if (isHardIneligible) {
        verifyStatus = 'unqualified';
        bucketHint = 'invalid';
      } else if (hasAdvancedType) {
        verifyStatus = 'advanced_invitable';
        bucketHint = 'advanced';
      } else if (hasInvitableBadge || actions.hasEnabledInviteBtn) {
        verifyStatus = 'invitable';
        bucketHint = 'valid';
      } else if (actions.hasDisabledInviteBtn) {
        verifyStatus = 'unqualified';
        bucketHint = 'invalid';
      }

      if (!verifyStatus) continue;
      domMap.set(handle.toLowerCase(), {
        displayId: handle,
        nickname: handle,
        verifyStatus,
        bucketHint,
        hasActionPair: actions.hasFollowBtn && actions.hasEnabledInviteBtn,
        rowText: text,
      });
    }
    return domMap;
  }

  function handleInterceptedJson(json, url) {
    try {
      if (isLiveSource) {
        const liveItems = extractLiveFromJson(json, url || '');
        if (liveItems.length > 0) flushLiveItems(liveItems);
      } else if (isBackstage) {
        const verifyItems = extractBackstageFromJson(json);
        for (const item of verifyItems) {
          autoState.batchCapturedJsonMap.set(item.displayId.toLowerCase(), item);
        }
      }
    } catch {}
  }

  // 主世界注入与 unsafeWindow 兜底拦截网络回包（兼容 MV3 Tampermonkey）
  window.addEventListener('__GL_MAIN_JSON__', (ev) => {
    const detail = ev && ev.detail;
    if (detail && detail.json) {
      handleInterceptedJson(detail.json, detail.url || '');
    }
  });

  try {
    const injectCode = \`(function(){
      if(window.__GL_MAIN_HOOKED__) return;
      window.__GL_MAIN_HOOKED__ = true;
      var origFetch = window.fetch;
      window.fetch = function(){
        var args = arguments;
        var url = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || '';
        return origFetch.apply(this, args).then(function(resp){
          try {
            var ct = (resp.headers && resp.headers.get && resp.headers.get('content-type')) || '';
            if(ct.indexOf('json') !== -1 || /webcast|api-live|check_host|union_invite|invite|creator|anchor/i.test(url)){
              resp.clone().text().then(function(txt){
                if(!txt || (txt[0] !== '{' && txt[0] !== '[')) return;
                window.dispatchEvent(new CustomEvent('__GL_MAIN_JSON__', { detail: { url: url, json: JSON.parse(txt) } }));
              }).catch(function(){});
            }
          } catch(e) {}
          return resp;
        });
      };
      var origOpen = XMLHttpRequest.prototype.open;
      XMLHttpRequest.prototype.open = function(m, u){ this.__glUrl = String(u || ''); return origOpen.apply(this, arguments); };
      var origSend = XMLHttpRequest.prototype.send;
      XMLHttpRequest.prototype.send = function(){
        this.addEventListener('load', function(){
          try {
            var txt = this.responseText || '';
            if(!txt || (txt[0] !== '{' && txt[0] !== '[')) return;
            window.dispatchEvent(new CustomEvent('__GL_MAIN_JSON__', { detail: { url: this.__glUrl || '', json: JSON.parse(txt) } }));
          } catch(e) {}
        });
        return origSend.apply(this, arguments);
      };
    })();\`;
    const s = document.createElement('script');
    s.textContent = injectCode;
    (document.head || document.documentElement).appendChild(s);
    s.remove();
  } catch {}

  try {
    const origFetch = pageWin.fetch;
    if (origFetch) {
      pageWin.fetch = async function () {
        const resp = await origFetch.apply(this, arguments);
        try {
          const url = typeof arguments[0] === 'string' ? arguments[0] : (arguments[0] && arguments[0].url) || '';
          const ct = resp.headers && resp.headers.get ? (resp.headers.get('content-type') || '') : '';
          if (ct.includes('json') || /webcast|api-live|check_host|union_invite|invite|creator|anchor/i.test(url)) {
            resp.clone().text().then((txt) => {
              if (!txt || (txt[0] !== '{' && txt[0] !== '[')) return;
              handleInterceptedJson(JSON.parse(txt), url);
            }).catch(() => {});
          }
        } catch {}
        return resp;
      };
    }
  } catch {}

  // 严格类型过滤：保留「可邀请 (invitable)」与「进阶邀请 (advanced_invitable)」，其余全部丢弃
  function classifyLocallyAsTargetOrDiscard(item) {
    if (!item) return null;
    if (item.verifyStatus === 'unqualified') {
      return null;
    }
    if (item.verifyStatus === 'invitable' || item.verifyStatus === 'advanced_invitable') {
      return item;
    }
    if (item.bucketHint === 'advanced') {
      return { ...item, verifyStatus: 'advanced_invitable' };
    }
    if (item.bucketHint === 'valid') {
      return { ...item, verifyStatus: 'invitable' };
    }
    if (item.bucketHint === 'invalid') {
      return null;
    }
    const raw = item.raw || {};
    const hardReasonText = String(raw.ineligible_reason || raw.fail_reason || raw.unavailable_reason || raw.reason || '');
    const isHardReject =
      raw.is_eligible === false ||
      raw.eligible === false ||
      /不可邀请|无法邀请|不能邀请|已加入|其他公会|已在公会|已签约|不符合|不满足|地区|区域|other_guild|other_union|already_joined|region/i.test(
        hardReasonText + ' ' + String(raw.error_key || '')
      );
    if (isHardReject) {
      return null;
    }

    const txt = JSON.stringify(raw).toLowerCase();
    const advFieldText = [
      raw.invite_type_name,
      raw.invite_type_text,
      raw.tag_text,
      raw.benefit_type,
      raw.tier,
      raw.invite_label,
      raw.invite_tag,
    ]
      .filter(Boolean)
      .join(' ')
      .trim();
    const isAdvSignal =
      raw.is_advanced_invite === true ||
      raw.can_advanced_invite === true ||
      raw.advanced_invitable === true ||
      raw.is_golden_invite === true ||
      Number(raw.invite_type) === 2 ||
      Number(raw.invite_mode) === 2 ||
      /进阶邀请|进阶邀约|高阶邀请|advanced_invit|is_advanced.*true|can_advanced.*true|golden_invit|invite_type.*[:=]2/.test(txt) ||
      /(?:^|[\\s"':：,，])进阶(?:邀请|邀约)?(?:$|[\\s"',，])/i.test(advFieldText) ||
      /"(?:invite_type[^"]*|tag_text|benefit_type|tier)"\\s*:\\s*"[^"]*进阶/i.test(txt);
    if (isAdvSignal) {
      return { ...item, verifyStatus: 'advanced_invitable' };
    }

    if (
      raw.can_invite === false ||
      raw.is_invitable === false ||
      raw.canInvite === false ||
      Boolean(raw.ineligible_reason) ||
      Boolean(raw.fail_reason)
    ) {
      return null;
    }
    if (
      raw.can_invite === true ||
      raw.is_invitable === true ||
      raw.canInvite === true ||
      raw.is_eligible === true ||
      raw.eligible === true ||
      raw.is_valid === true ||
      raw.available === true ||
      Number(raw.invite_type) === 1 ||
      /常规邀请|常规邀约|普通邀请|普通邀约/i.test(advFieldText)
    ) {
      return { ...item, verifyStatus: 'invitable' };
    }
    return null;
  }

  async function runBackstageAutomation(skipInitial10s) {
    if (!isBackstage || autoState.stopped) return;
    if (autoState.started && !skipInitial10s) return;
    autoState.started = true;

    connectWsBridge();

    // 步骤 1：进入 TikTok 公会后台工作台页面，强制停顿等待 10 秒初始化
    if (!skipInitial10s) {
      bsLog('进入 TikTok 公会后台工作台，强制等待 10 秒等待页面资源与接口初始化...');
      for (let sec = 10; sec >= 1; sec--) {
        if (autoState.stopped) return;
        autoState.phase = '进页强制等待 ' + sec + 's';
        state.lastStatus = '进页强制停顿等待初始化 (' + sec + 's)...';
        renderBadge();
        if (!(await interruptibleSleep(1000))) return;
      }
    }

    if (!state.proxyCountry) {
      await probeChromeProxyLocation(true);
    }

    // 步骤 2：自动定位【切换旧版工作台】按钮并点击，等待旧版工作台渲染加载完成
    autoState.phase = '定位【切换旧版工作台】';
    state.lastStatus = '正在定位【切换旧版工作台】按钮...';
    renderBadge();
    const legacyBtn = await findWithRetry(findSwitchLegacyButton, '切换旧版工作台', 3, 2000);
    if (autoState.stopped) return;
    if (legacyBtn) {
      await safeHumanClick(legacyBtn, '切换旧版工作台');
      state.lastStatus = '已点击切换旧版工作台，等待渲染完成...';
      renderBadge();
      if (!(await interruptibleSleep(3800))) return;
    } else {
      bsLog('未检测到【切换旧版工作台】按钮（可能已处于旧版工作台），继续进入【邀请】');
    }

    // 步骤 3：定位左侧菜单栏【邀请】选项并点击，进入添加主播界面
    autoState.phase = '定位左侧菜单【邀请】';
    state.lastStatus = '正在定位左侧菜单【邀请】选项...';
    renderBadge();
    if (!findAddStreamerInput()) {
      const inviteMenu = await findWithRetry(findInviteMenuButton, '左侧菜单【邀请】', 3, 2000);
      if (autoState.stopped) return;
      if (inviteMenu) {
        await safeHumanClick(inviteMenu, '左侧菜单【邀请】');
        if (!(await interruptibleSleep(2200))) return;
      } else {
        triggerFreezeAndStop('dom_load_failed', '未能定位左侧菜单【邀请】，页面结构异常或未登录，已冻结队列');
        return;
      }
    }

    // 步骤 4 ~ 8：持续监听 30 人待查验队列并全自动循环执行
    while (!autoState.stopped) {
      if (!(await waitIfCaptchaPaused())) return;

      let inputEl = findAddStreamerInput();
      if (!inputEl) {
        const maybeBack = findBackBtn();
        if (maybeBack) {
          await safeHumanClick(maybeBack, '返回');
          await interruptibleSleep(1800);
        } else {
          const inviteMenuRetry = await findWithRetry(findInviteMenuButton, '左侧菜单【邀请】', 3, 2000);
          if (inviteMenuRetry) {
            await safeHumanClick(inviteMenuRetry, '左侧菜单【邀请】');
            await interruptibleSleep(2000);
          }
        }
        inputEl = await findWithRetry(findAddStreamerInput, '添加主播输入框', 3, 2000);
        if (!inputEl) {
          triggerFreezeAndStop('dom_load_failed', '页面元素【添加主播输入框】连续3次加载失败，已冻结队列并停止采集');
          return;
        }
      }

      // 步骤 4：读取采集桥接区域队列（每次批量读取 30 条主播用户名）
      autoState.phase = '监听30人待查验队列';
      const qData = await pullBackstageBatch30();
      if (autoState.stopped) return;

      if (!qData || !qData.ok) {
        state.lastStatus = (qData && qData.error) || '连接金狮桥接服务中...';
        renderBadge();
        if (!(await interruptibleSleep(2600))) return;
        continue;
      }

      if (qData.queueFrozen) {
        autoState.stopped = true;
        autoState.frozen = true;
        autoState.phase = '风控/异常冻结';
        renderBadge();
        return;
      }

      if (!qData.isCollecting) {
        autoState.phase = '等待控制台开启采集开关';
        state.lastStatus = '控制台【启动采集查验】未开启（队列 ' + (qData.totalPendingCount || 0) + ' 人）';
        renderBadge();
        if (!(await interruptibleSleep(2600))) return;
        continue;
      }

      const handles = Array.isArray(qData.handles) ? qData.handles : [];
      if (!qData.batchReady || handles.length < BATCH_SIZE) {
        autoState.phase = '凑批等待 (' + (qData.totalPendingCount || 0) + '/30)';
        state.lastStatus =
          '等待队列凑满 30 人: ' + (qData.totalPendingCount || 0) + '/30 · 最低金币 ≥' + (qData.minCoins || 0);
        renderBadge();
        if (!(await interruptibleSleep(2800))) return;
        continue;
      }

      const batchHandles = handles.slice(0, BATCH_SIZE);
      autoState.loopCount += 1;
      autoState.phase = '第 ' + autoState.loopCount + ' 批填入 30 人';
      state.lastStatus = '清空残留并填入 30 位主播用户名...';
      renderBadge();

      // 步骤 5：清空残留并依次填入 30 个用户名，随后点击【下一步】
      await clearInviteInput(inputEl);
      if (!(await humanDelay(800, 1500))) return;
      const filledOk = await fillBatchHandlesInput(inputEl, batchHandles);
      if (!filledOk || autoState.stopped) return;

      autoState.batchCapturedJsonMap.clear();
      const nextBtn = await findWithRetry(findNextStepBtn, '【下一步】按钮', 3, 2000);
      if (autoState.stopped) return;
      if (!nextBtn) {
        triggerFreezeAndStop('dom_load_failed', '未能定位【下一步】按钮（连续重试3次失败），已冻结队列并停止采集');
        return;
      }

      autoState.phase = '点击【下一步】加载邀请类型';
      state.lastStatus = '已点击【下一步】，等待邀请类型选项加载...';
      renderBadge();
      await safeHumanClick(nextBtn, '下一步');

      // 步骤 6：等待邀请类型选项加载完成并读取选中/返回的邀请类型
      let mergedDomMap = new Map();
      for (let w = 0; w < 26; w++) {
        if (autoState.stopped) return;
        if (!(await waitIfCaptchaPaused())) return;
        if (!(await interruptibleSleep(550))) return;

        mergedDomMap = scanStep2DomResults(batchHandles);
        const backReady = Boolean(findBackBtn());
        const jsonHits = autoState.batchCapturedJsonMap.size;
        if ((backReady && (mergedDomMap.size > 0 || jsonHits > 0) && w >= 3) ||
            jsonHits >= batchHandles.length ||
            mergedDomMap.size >= batchHandles.length) {
          break;
        }
      }

      // 步骤 7：仅筛选「可邀请」(常规邀请) 与「进阶邀请」主播并直接回传分配控制台（不点击页面关注/邀请），其余全部过滤丢弃
      const qualifiedItems = [];
      const discardHandles = [];
      for (const handle of batchHandles) {
        const lower = handle.toLowerCase();
        const jsonEntry = autoState.batchCapturedJsonMap.get(lower);
        const domEntry = mergedDomMap.get(lower);
        const jsonTarget = classifyLocallyAsTargetOrDiscard(jsonEntry);
        const domTarget = classifyLocallyAsTargetOrDiscard(domEntry);
        if (!jsonTarget && domEntry && domEntry.verifyStatus === 'unqualified') {
          discardHandles.push(handle);
          continue;
        }
        let targetItem = null;
        if (jsonTarget && jsonTarget.verifyStatus === 'advanced_invitable') {
          targetItem = jsonTarget;
        } else if (domTarget && domTarget.verifyStatus === 'advanced_invitable') {
          targetItem = domTarget;
        } else {
          targetItem = domTarget || jsonTarget;
        }
        if (targetItem) {
          qualifiedItems.push(targetItem);
        } else {
          discardHandles.push(handle);
        }
      }

      autoState.phase = '回传可邀请主播并校验入池';
      state.lastStatus =
        qualifiedItems.length > 0
          ? '筛选出 ' + qualifiedItems.length + ' 位可邀请主播，正分配入控制台...'
          : '本批 30 人无可邀请主播，正在清理队列...';
      renderBadge();

      const ingestData = await pushBackstageResults(qualifiedItems, discardHandles);
      if (!ingestData || !ingestData.ok) {
        const errMsg = (ingestData && (ingestData.blockedReason || ingestData.error)) || '回传分配控制台失败（未消耗队列）';
        triggerFreezeAndStop('submission_verify_failed', errMsg);
        return;
      }

      if (qualifiedItems.length > 0) {
        autoState.phase = '轮询校验分配控制台入池结果';
        state.lastStatus = '正在校验 ' + qualifiedItems.length + ' 位可邀请主播是否已进入分配控制台...';
        renderBadge();
        const verifyRes = await verifyDispatchConsoleEntry(
          qualifiedItems.map((q) => q.displayId),
          Boolean(ingestData.dispatchVerified)
        );
        if (!verifyRes.allEntered) {
          const missStr = (verifyRes.missingHandles || []).join(', ');
          triggerFreezeAndStop(
            'submission_verify_failed',
            '入池校验失败：可邀请主播未成功进入分配控制台 [' + missStr + ']，已暂停流程并保留待查验队列'
          );
          return;
        }
      }

      state.verifyCount += batchHandles.length;
      state.qualifiedCount += ingestData.qualifiedCount || qualifiedItems.length;
      state.discardedCount += ingestData.discardedCount || discardHandles.length;
      state.parityMatched = true;
      state.lastError = '';
      const okMsg =
        '第 ' + autoState.loopCount + ' 批筛选入池成功: 可邀请 ' + (ingestData.standardCount || 0) +
        ' / 进阶 ' + (ingestData.advancedCount || 0) +
        ' · 过滤非可邀请 ' + (ingestData.discardedCount || discardHandles.length);
      state.lastStatus = okMsg;
      bsLog(okMsg);
      renderBadge();

      // 步骤 8：点击【返回】回到添加主播界面，自动清空输入框内所有残留用户名，等待下一批 30 人
      autoState.phase = '点击【返回】并清空残留用户名';
      const backBtn = await findWithRetry(findBackBtn, '【返回】按钮', 3, 2000);
      if (autoState.stopped) return;
      if (backBtn) {
        await safeHumanClick(backBtn, '返回');
        await interruptibleSleep(1800);
      } else {
        triggerFreezeAndStop('dom_load_failed', '未能定位【返回】按钮（连续重试3次失败），已冻结队列等待人工处理');
        return;
      }
      const nextInput = await findWithRetry(findAddStreamerInput, '添加主播输入框', 3, 2000);
      if (!nextInput) {
        triggerFreezeAndStop('dom_load_failed', '返回后未能重新加载【添加主播输入框】，已冻结队列等待人工处理');
        return;
      }
      await clearInviteInput(nextInput);
      if (!(await humanDelay(800, 1500))) return;
    }
  }

  let badgeEl = null;
  function renderBadge() {
    if (!document.body) return;
    if (!badgeEl) {
      badgeEl = document.createElement('div');
      badgeEl.id = 'gl-external-bridge-badge';
      badgeEl.style.cssText = 'position:fixed;right:14px;bottom:14px;z-index:2147483647;background:#0f1219;color:#f6e090;border:1px solid #d4af37;padding:10px 12px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace,sans-serif;font-size:12px;box-shadow:0 8px 24px rgba(0,0,0,.45);display:flex;flex-direction:column;gap:6px;min-width:290px;max-width:370px;';
      document.body.appendChild(badgeEl);
    }
    const modeLabel = isBackstage
      ? 'Live Backstage 全自动查验'
      : isTikLeap
      ? 'TikLeap 采集 (tikleap.com)'
      : 'TikTok 直播广场采集';
    const geoText = state.proxyCountry
      ? state.proxyCountry + (state.proxyIp ? ' · ' + state.proxyIp : '')
      : (state.tiktokRegionHint ? '页面地区 ' + state.tiktokRegionHint : '待探测代理出口');
    const parityText =
      state.parityMatched === true
        ? '校验一致'
        : state.parityMatched === false
        ? '未校准/不一致'
        : '连接中';
    const parityColor =
      state.parityMatched === true
        ? '#34d399'
        : state.parityMatched === false
        ? '#f87171'
        : '#fbbf24';

    const escBadgeHtml = (s) =>
      String(s || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');

    const controlButtons = isBackstage
      ? (autoState.stopped || autoState.pausedForCaptcha
          ? '<button id="gl-btn-resume" style="flex:1;background:#059669;color:#fff;border:0;padding:4px 8px;font-size:11px;font-weight:700;cursor:pointer;">' +
            (autoState.pausedForCaptcha ? '人工已处理·继续' : '恢复自动邀请') +
            '</button>'
          : '<button id="gl-btn-stop" style="flex:1;background:#dc2626;color:#fff;border:0;padding:4px 8px;font-size:11px;font-weight:700;cursor:pointer;">终止 (stopAutoInvite)</button>')
      : isTikLeap
      ? (() => {
          const ck = readTikLeapCheckpoint();
          if (tikleapState.running) {
            return (
              '<button id="gl-btn-tl-pause" style="flex:1;background:#0284c7;color:#fff;border:0;padding:4px 8px;font-size:11px;font-weight:700;cursor:pointer;">' +
              (tikleapState.paused ? '继续遍历' : '暂停遍历') +
              '</button><button id="gl-btn-tl-stop" style="background:#dc2626;color:#fff;border:0;padding:4px 8px;font-size:11px;font-weight:700;cursor:pointer;">停止</button>'
            );
          }
          if (ck && ck.currentLeague && ck.currentIndex > 0 && ck.currentIndex < TIKLEAP_PLAN.length) {
            return (
              '<button id="gl-btn-tl-resume" style="flex:1;background:#10b981;color:#fff;border:0;padding:4px 8px;font-size:11px;font-weight:700;cursor:pointer;">续跑(' +
              escBadgeHtml(ck.currentLeague) +
              ')</button><button id="gl-btn-tl-restart" style="background:#d4af37;color:#0f172a;border:0;padding:4px 8px;font-size:11px;font-weight:700;cursor:pointer;">从A1重来</button>'
            );
          }
          return '<button id="gl-btn-tl-all" style="flex:1;background:#d4af37;color:#0f172a;border:0;padding:4px 8px;font-size:11px;font-weight:700;cursor:pointer;">全榜遍历(18)</button><button id="gl-btn-sync" style="background:#334155;color:#f8fafc;border:0;padding:4px 8px;font-size:11px;cursor:pointer;">抓当前页</button>';
        })()
      : '<button id="gl-btn-sync" style="flex:1;background:#d4af37;color:#0f172a;border:0;padding:4px 8px;font-size:11px;font-weight:700;cursor:pointer;">抓取当前页面</button>';

    badgeEl.innerHTML =
      '<div style="display:flex;justify-content:space-between;align-items:center;font-weight:700;">' +
      '<span>🦁 金狮采集桥接 v' + escBadgeHtml(SCRIPT_VERSION) + '</span>' +
      '<span style="font-size:11px;color:' + parityColor + ';">' + escBadgeHtml(parityText) + '</span>' +
      '</div>' +
      '<div style="font-size:11px;color:#cbd5e1;">' + escBadgeHtml(modeLabel) + ' · ' + escBadgeHtml(state.channelMode) + '</div>' +
      (isBackstage
        ? '<div style="font-size:11px;color:#f6e090;">阶段: ' + escBadgeHtml(autoState.phase) + ' · 批次 ' + autoState.loopCount + '</div>'
        : isTikLeap
        ? '<div style="font-size:11px;color:#f6e090;">' +
          (tikleapState.currentZone ? escBadgeHtml(tikleapState.currentZone + '区(' + (tikleapState.currentDirection === 'reverse' ? '反向' : '正向') + ') ') : '') +
          '榜单: ' +
          escBadgeHtml(tikleapState.currentLeague || '待启动') +
          (tikleapState.currentRowIndex > 0 ? ' · 行#' + tikleapState.currentRowIndex : '') +
          ' · 完成 ' +
          tikleapState.completedLeagues.length +
          '/18 · 去重 ' +
          tikleapState.dedupMap.size +
          '</div>'
        : '') +
      '<div style="font-size:11px;color:#94a3b8;">出口: ' + escBadgeHtml(geoText) + '</div>' +
      '<div style="font-size:11px;color:' + (state.lastError ? '#fca5a5' : '#e2e8f0') + ';line-height:1.35;">' + escBadgeHtml(state.lastStatus) + '</div>' +
      '<div style="display:flex;gap:6px;margin-top:2px;">' +
      '<button id="gl-btn-geo" style="background:#1e293b;color:#f6e090;border:1px solid #475569;padding:4px 8px;font-size:11px;cursor:pointer;">校准同步</button>' +
      controlButtons +
      '</div>';

    const geoBtn = badgeEl.querySelector('#gl-btn-geo');
    if (geoBtn) {
      geoBtn.onclick = () => probeChromeProxyLocation(true);
    }
    const syncBtn = badgeEl.querySelector('#gl-btn-sync');
    if (syncBtn) {
      syncBtn.onclick = () => scanTikTokDom();
    }
    const tlAllBtn = badgeEl.querySelector('#gl-btn-tl-all');
    if (tlAllBtn) {
      tlAllBtn.onclick = () => { void startTikLeapAllLeagues({ mode: 'restart' }); };
    }
    const tlResumeBtn = badgeEl.querySelector('#gl-btn-tl-resume');
    if (tlResumeBtn) {
      tlResumeBtn.onclick = () => { void startTikLeapAllLeagues({ mode: 'resume' }); };
    }
    const tlRestartBtn = badgeEl.querySelector('#gl-btn-tl-restart');
    if (tlRestartBtn) {
      tlRestartBtn.onclick = () => { void startTikLeapAllLeagues({ mode: 'restart' }); };
    }
    const tlPauseBtn = badgeEl.querySelector('#gl-btn-tl-pause');
    if (tlPauseBtn) {
      tlPauseBtn.onclick = () => toggleTikLeapPause();
    }
    const tlStopBtn = badgeEl.querySelector('#gl-btn-tl-stop');
    if (tlStopBtn) {
      tlStopBtn.onclick = () => pageWin.stopTikLeapAllLeagues();
    }
    const stopBtn = badgeEl.querySelector('#gl-btn-stop');
    if (stopBtn) {
      stopBtn.onclick = () => stopAutoInvite();
    }
    const resumeBtn = badgeEl.querySelector('#gl-btn-resume');
    if (resumeBtn) {
      resumeBtn.onclick = () => { void resumeAutoInvite(); };
    }
  }

  function bootstrapBridge() {
    renderBadge();
    probeChromeProxyLocation(true);
    if (isLiveSource) {
      setTimeout(() => scanTikTokDom(), 2000);
    } else if (isBackstage) {
      connectWsBridge();
      void runBackstageAutomation(false);
    }
  }

  if (document.readyState === 'loading') {
    window.addEventListener('DOMContentLoaded', bootstrapBridge);
  } else {
    bootstrapBridge();
  }

  if (isLiveSource) {
    setInterval(() => {
      scanTikTokDom();
    }, 3500);
  } else if (isBackstage) {
    setInterval(() => {
      if (!autoState.stopped) connectWsBridge();
    }, 5000);
  }

  setInterval(() => {
    probeChromeProxyLocation(true);
  }, 25000);
})();
`;
}
