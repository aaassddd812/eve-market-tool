import { skCards, skRows, skToolbar, skTitle, skPage, skPilot } from './skeleton.js?v=v18';
import * as CS from './cloud-sync.js?v=3';
import * as TF from './trade-fees.js?v=v7';
import { initHubCompare, renderHubCompare, refreshHubCompare, loadVolumes, loadHubs } from './hub-compare.js?v=v16';
import { initHubRank, showHubRank, refreshHubRank, prefetchHubRank } from './hub-rank.js?v=v49';
import * as SM from './struct-markets.js?v=v9';
import { initAlertCenter, openAlertCenter, setTabState } from './alert-center.js?v=v24';
import * as AH from './alert-host.js?v=v9';
import * as AP from './alert-push.js?v=v16';
import * as BN from './back-nav.js?v=v1';
import { initMobileNav, syncMobileNav } from './mobile-nav.js?v=v10';
import { initMobileProfile, profileEntered } from './mobile-profile.js?v=v1';
import * as ST from './standings.js?v=v6';
import * as FF from './float-feed.js?v=v12';
import { SERVER, SERVER_LIST, IS_TQ, HUB_NAME, setServer, serverKey, esiUrl, eveImage, kbSiteLink } from './server.js?v=s4';
import { serverExtra, cnTypeImage } from './server-extra.js?v=3';
import { initItemPop, openItemPop } from './item-pop.js?v=6';
import * as SR from './side-resize.js?v=v1';
import * as SND from './alert-sound.js?v=v2';
import { ECHOES, ECHOES_SERVER, ECHOES_SERVERS, ECHOES_VIEWS, isEchoesId, switchGame } from './game.js?v=1';

// ===== 配置与常量 =====
const IMAGE_BASE = 'https://images.evetech.net/types';
// 国服独有物品的图标：images.evetech.net 没有时换成网易图片服务器（最先注册，抢在各处「破图隐藏」之前）
document.addEventListener('error', (e) => {
  const img = e.target;
  if (img.tagName !== 'IMG' || img.dataset.cnImg) return;
  const alt = cnTypeImage(img.src);
  if (!alt) return;
  img.dataset.cnImg = '1';
  e.stopImmediatePropagation();
  img.src = alt;
}, true);

// 主要交易中心（按服务器，定义在 server.js）：REGIONS[0] 是全站默认价格基准
const REGIONS = SERVER.regions;

// 「当前位置」得到的星域保存在这里：{ id, name, system }
const LOC_REGION_KEY = 'eve-loc-region';
// 市场范围：'all' 全宇宙（默认）/ 'loc' 当前位置 / 星域 ID
const MARKET_REGION_KEY = 'eve-market-region';

// 空状态里的常用物品：PLEX、基础矿物、技能注入器
const QUICK_PICK_IDS = [44992, 34, 35, 36, 37, 38, 39, 40, 40520, 40519];
const ORDER_ROW_LIMIT = 100;
const RECENT_LIMIT = 30;
const MOBILE_QUERY = window.matchMedia('(max-width: 768px)');

// ===== 本地存储（隐私模式下可能抛错，统一兜底）=====
// 手游模式下另存的本机键（收藏、最近浏览等，物品 ID 和端游不同）：eve-xxx → eve-echoes-xxx
const GK = (k) => (ECHOES ? k.replace(/^eve-/, 'eve-echoes-') : k);
const store = {
  get(key, fallback = null) {
    try { const v = localStorage.getItem(key); return v === null ? fallback : v; } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(key, value); } catch { /* 忽略 */ }
  },
  remove(key) {
    try { localStorage.removeItem(key); } catch { /* 忽略 */ }
  },
  getJSON(key, fallback) {
    try { return JSON.parse(this.get(key)) ?? fallback; } catch { return fallback; }
  },
  setJSON(key, value) {
    this.set(key, JSON.stringify(value));
  }
};

// ===== 应用状态 =====
const state = {
  theme: document.documentElement.getAttribute('data-theme') || 'dark',
  currentView: 'market',
  selectedItem: null,
  // 市场范围：regionId 0 = 全宇宙；locMode = 角色当前所在星域（含可读的玩家建筑订单）
  locMode: store.get(MARKET_REGION_KEY) === 'loc' && Boolean(locRegion()),
  regionId: store.get(MARKET_REGION_KEY) === 'loc' && locRegion() ? locRegion().id : Number(store.get(MARKET_REGION_KEY)) || 0,
  marketRegions: [],        // 全部星域 { id, name }（map-data.json）
  catalog: null,
  categories: new Map(),
  childGroups: new Map(),   // parentId -> 子分类数组（已排序）
  typeIndex: new Map(),     // typeId -> { type, groupId }
  searchQuery: '',
  orders: [],
  history: [],
  priceData: null,
  locationCache: new Map(),
  esiToken: null,
  characterData: null,
  marketPriceMap: null,
  marketPricePromise: null,
  catalogReady: null,
  favorites: store.getJSON(GK('eve-favorites'), []),
  favDirs: normFavDirs(store.getJSON(GK('eve-fav-folders'), null)),   // 收藏文件夹：{ folders: [{ id, name, open }], of: { typeId: 文件夹 id } }
  recent: store.getJSON(GK('eve-recent'), []),
  orderSort: {
    sell: { key: 'price', dir: 'asc' },
    buy: { key: 'price', dir: 'desc' }
  },
  hubOnly: store.get('eve-hub-only-v2') === '1',
  chartDays: Number(store.get('eve-chart-days')) || 30,
  contentTab: store.get('eve-content-tab') || 'orders',
  loadSeq: 0,
  loadController: null
};

// ===== 工具函数 =====
const $ = (id) => document.getElementById(id);
const $$ = (selector) => document.querySelectorAll(selector);

function esc(text) {
  return String(text == null ? '' : text).replace(/[&<>"']/g, (s) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[s]));
}

// 玩家写的游戏内文字（头衔、舰船名）：ESI 有时把舰船名返回成 Python 字面量（u'\u51c0\u5316…'），先还原；
// 文字里的游戏标记照游戏里的样子显示：<color=0xAARRGGBB> / <color=#RRGGBB> 改文字颜色、<b> 加粗，其余标记去掉
// 舰船名太长时 ESI 连字面量一起截断，结尾的引号可能没有（u'CS \u6e38\u51fb…），也照样还原
function pyText(text) {
  const t = String(text == null ? '' : text);
  const lit = t.match(/^u(['"])([\s\S]*?)\1?$/);
  return lit ? lit[2].replace(/\\u([0-9a-fA-F]{4})|\\x([0-9a-fA-F]{2})|\\(['"\\])/g, (_, u, x, c) => (u || x ? String.fromCharCode(parseInt(u || x, 16)) : c)) : t;
}
// /characters/{id}/ship/ 的结果：舰船名先还原（装配页、倒卖规划、AI 助手、资产位置等都直接用 ship_name）
const fixShip = (path, d) => (d && /\/ship\/(\?|$)/.test(path) && d.ship_name ? { ...d, ship_name: pyText(d.ship_name) } : d);
function gameHtml(text) {
  let t = pyText(text);
  let out = '', open = 0, bold = false;
  for (const part of t.split(/(<[^<>]*>)/)) {
    const tag = part.match(/^<\s*(\/?)\s*(\w+)\s*(?:=\s*["']?([^"'>\s]+))?[^>]*>$/);
    if (!tag) { out += esc(part); continue; }
    const [, close, name, val] = tag, n = name.toLowerCase();
    if (n === 'color' && !close) {
      const hex = (val || '').replace(/^0x|^#/i, '');
      const rgb = hex.length === 8 ? hex.slice(2) : hex.length === 6 ? hex : '';
      if (/^[0-9a-f]{6}$/i.test(rgb)) { out += `<span style="color:#${rgb}">`; open++; }
    } else if (n === 'color' && open) { out += '</span>'; open--; }
    else if (n === 'b' && !close && !bold) { out += '<b>'; bold = true; }
    else if (n === 'b' && close && bold) { out += '</b>'; bold = false; }
  }
  return out + '</span>'.repeat(open) + (bold ? '</b>' : '');
}

// 个性化设置「价格缩写」（eve-prefs.iskShort，默认开）：关掉后全站价格显示完整数字（240M → 240,000,000）；
// short = true 时总是缩写（图表坐标轴刻度，完整数字太宽）
let iskFull = null;
const isIskFull = () => iskFull ?? (iskFull = store.getJSON('eve-prefs', {})?.iskShort === 'off');
function formatISK(value, short = false) {
  if (value === null || value === undefined || isNaN(value)) return '—';
  const num = parseFloat(value);
  const abs = Math.abs(num);
  if (!short && isIskFull()) return num.toLocaleString('zh-CN', { maximumFractionDigits: abs >= 1e6 ? 0 : 2 });   // 百万以上的分没有意义
  if (abs >= 1e12) return `${(num / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `${(num / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(num / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${(num / 1e3).toFixed(2)}K`;
  return num.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
}

// 订单簿里的价格需要精确到分，交易时要直接粘贴进游戏
function formatPrice(value) {
  if (value === null || value === undefined || isNaN(value)) return '—';
  return Number(value).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// 统计卡片：百万以下保留两位小数便于比价，更大的数缩写
function formatStatPrice(value) {
  return Math.abs(value) < 1e6 ? formatPrice(value) : formatISK(value);
}

function formatNumber(value, decimals = 0) {
  if (value === null || value === undefined || isNaN(value)) return '—';
  return Number(value).toLocaleString('zh-CN', { maximumFractionDigits: decimals });
}

function formatDate(dateStr) {
  if (!dateStr) return '—';
  return new Date(dateStr).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' });
}

function formatFullDate(dateStr) {
  if (!dateStr) return '—';
  return new Date(dateStr).toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' });
}

function formatTime(dateStr) {
  if (!dateStr) return '—';
  const diff = Date.now() - new Date(dateStr).getTime();
  if (diff < 60000) return '刚刚';
  if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟前`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)} 小时前`;
  if (diff < 86400000 * 30) return `${Math.floor(diff / 86400000)} 天前`;
  return formatDate(dateStr);
}

function debounce(fn, wait) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
}

function isTypingTarget(el) {
  return el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
}

function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

const ICONS = {
  success: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>',
  error: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>',
  info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>',
  star: '<svg viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>',
  close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
  folder: '<svg class="fav-folder-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2.5h8.5A1.5 1.5 0 0 1 21 9v9.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z"/></svg>',
  edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/></svg>',
  copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
  cart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="20" r="1.5"/><circle cx="18" cy="20" r="1.5"/><path d="M2 3h3l2.7 12.2a2 2 0 0 0 2 1.6h7.8a2 2 0 0 0 2-1.5L21 8H6"/><path d="M13 8v5M10.5 10.5h5"/></svg>',
  chevron: '<svg class="category-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 18 15 12 9 6"/></svg>'
};

// 第二个参数兼容旧调用 showToast(msg, 4000)
// 报错提示带「提交工单」按钮（停留更久），点开「定制」弹窗并预填报错内容；detail 只附在工单里（比如原生引擎的日志），提示上不显示
function showToast(message, kindOrDuration = 'info', duration = 2600, detail = '') {
  let kind = kindOrDuration;
  if (typeof kindOrDuration === 'number') { duration = kindOrDuration; kind = 'info'; }
  const stack = $('toastStack');
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  el.innerHTML = (ICONS[kind] || ICONS.info) + '<span></span>';
  el.querySelector('span').textContent = message;
  if (kind === 'error') {
    el.insertAdjacentHTML('beforeend', '<button type="button" class="toast-act">提交工单</button>');
    el.querySelector('.toast-act').addEventListener('click', () => { el.remove(); openTicket('bug', (window.I18N?.lang === 'en' ? 'Error: ' : '报错：') + message + (detail ? '\n\n' + detail : '')); });
    duration = Math.max(duration, 7000);
  }
  stack.appendChild(el);
  while (stack.querySelectorAll('.toast:not(.persist)').length > 3) stack.querySelector('.toast:not(.persist)').remove();
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 250);
  }, duration);
}

// ---------- 复制 ----------
// 安卓应用和不少手机 App 的内置浏览器（系统 WebView）不给网页写剪贴板的权限，navigator.clipboard.writeText 直接被拒。
// 启动时给 writeText 包一层：被拒或没有这个接口时退回旧的 execCommand('copy')（点击后几秒内仍算用户操作，WebView 里能用），
// 各页面直接调 navigator.clipboard.writeText 的地方都跟着生效
function legacyCopy(text) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.readOnly = true;
  ta.setAttribute('aria-hidden', 'true');
  ta.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;padding:0;border:0;opacity:0;font-size:16px;';
  const active = document.activeElement;
  document.body.append(ta);
  ta.select();
  ta.setSelectionRange(0, text.length);
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  ta.remove();
  if (active && active !== document.body && typeof active.focus === 'function') active.focus({ preventScroll: true });
  return ok;
}
(function patchClipboard() {
  const fallback = (text) => (legacyCopy(String(text)) ? Promise.resolve() : Promise.reject(new DOMException('copy blocked', 'NotAllowedError')));
  try {
    const cb = navigator.clipboard;
    if (!cb) { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: fallback } }); return; }
    const native = typeof cb.writeText === 'function' ? cb.writeText.bind(cb) : null;
    cb.writeText = native ? (text) => native(text).catch(() => fallback(text)) : fallback;
  } catch { /* 改不了就保持原样 */ }
})();

async function copyText(text, label = '已复制') {
  try {
    await navigator.clipboard.writeText(String(text));
    showToast(label + '：' + text, 'success', 1800);
  } catch {
    manualCopy(String(text));
  }
}
// 两种方式都复制不了：弹框把内容选中，让用户自己长按复制（电脑上 Ctrl+C）
function manualCopy(text) {
  let modal = $('copyModal');
  if (!modal) {
    modal = document.createElement('div');
    modal.className = 'modal';
    modal.id = 'copyModal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.innerHTML = `<div class="modal-backdrop" data-copy-close></div><div class="modal-content copy-modal">
      <div class="modal-header"><h3>手动复制</h3><button class="modal-close" data-copy-close aria-label="关闭"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button></div>
      <div class="modal-body"><p class="copy-modal-tip">浏览器不允许网页直接复制，请长按下面的内容选择「复制」（电脑上按 Ctrl+C）</p>
      <textarea id="copyModalText" class="cr-input" rows="4" readonly spellcheck="false"></textarea></div></div>`;
    document.body.appendChild(modal);
    modal.addEventListener('click', (e) => { if (e.target.closest('[data-copy-close]')) modal.hidden = true; });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !modal.hidden) { e.stopImmediatePropagation(); modal.hidden = true; } }, true);
    // 复制完（Ctrl+C / 长按菜单）自动关掉
    modal.addEventListener('copy', () => setTimeout(() => { modal.hidden = true; showToast('已复制', 'success', 1500); }, 0));
  }
  const ta = $('copyModalText');
  ta.value = text;
  modal.hidden = false;
  requestAnimationFrame(() => { ta.focus({ preventScroll: true }); ta.select(); });
}

// ESI 偶尔返回 502 / 503 / 504（官方服务器一时超时或繁忙），隔一会儿重试两次；仍失败给出可读的说明
const ESI_RETRY = new Set([502, 503, 504]);
async function esiFetch(url, options = {}) {
  for (let i = 0; ; i++) {
    const response = await fetch(url, options);
    if (response.ok || !ESI_RETRY.has(response.status) || i >= 2) return response;
    await new Promise((r) => setTimeout(r, 800 * (i + 1) + Math.random() * 400));
  }
}
const esiError = (status) => Object.assign(new Error(ESI_RETRY.has(status) ? `官方 ESI 暂时无响应（${status}），已自动重试，请稍后再试` : `ESI ${status}`), { status });

// ===== 本站行情 =====
// 交易中心所在星域的订单由本站服务器约每 5 分钟整星域读一次：先问本站（/api/v1/market/orders，结果和 ESI 原样相同），本站给不了（还没读好、连不上）再直连 ESI。
// 其余（其他星域的订单、所有星域的历史、全服均价）由用户自己直连 ESI（backup）：连不上走 esi-relay.js 的中转，ESI 出错再问本站（withBackup）。
// 本站连不上或没有这些接口（旧版服务器、纯静态部署）时 10 分钟内不再问
const MIRROR_RE = /^\/markets\/(\d+)\/(orders|history)\/\?([^#]*)$/;
const MIRROR_OFF = 10 * 60e3;
let mirrorOff = 0;
function mirrorOf(endpoint, options) {
  if (Date.now() < mirrorOff || endpoint.startsWith('http') || options.method || options.body || options.headers?.Authorization) return null;
  const sv = 'server=' + SERVER.id;
  if (endpoint === '/markets/prices/') return { url: `/api/v1/market/prices?${sv}`, backup: true };
  const m = MIRROR_RE.exec(endpoint);
  if (!m) return null;
  const q = new URLSearchParams(m[3]);
  const type = q.get('type_id') || '', side = q.get('order_type') || 'all';
  if (!/^\d+$/.test(type) || [...q.keys()].some((k) => k !== 'type_id' && k !== 'order_type')) return null;
  const backup = !REGIONS.some((r) => r.id === Number(m[1]));   // 交易中心以外的星域：先自己直连 ESI
  if (m[2] === 'history') return q.has('order_type') ? null : { url: `/api/v1/market/history?${sv}&region=${m[1]}&type=${type}`, backup: true };
  return ['all', 'buy', 'sell'].includes(side) ? { url: `/api/v1/market/orders?${sv}&region=${m[1]}&type=${type}`, side, backup } : null;
}
// 返回 ESI 原样的结果；本站转来的是 ESI 自己的错误（物品不存在、没有历史）照 ESI 报错；本站给不了返回 undefined（调用方直连 ESI）
async function fromMirror(mr, signal) {
  let res, data;
  try {
    res = await fetch(mr.url, { signal });
    if (res.ok) data = await res.json();
  } catch (e) {
    if (e?.name === 'AbortError') throw e;
    mirrorOff = Date.now() + MIRROR_OFF;
    return undefined;
  }
  if (!res.ok) {
    if (res.headers.get('X-Esi-Status')) throw esiError(res.status);
    if (res.status === 404) mirrorOff = Date.now() + MIRROR_OFF;   // 旧版服务器没有这些接口
    return undefined;
  }
  if (!Array.isArray(data)) { mirrorOff = Date.now() + MIRROR_OFF; return undefined; }
  const out = mr.side && mr.side !== 'all' ? data.filter((o) => o.is_buy_order === (mr.side === 'buy')) : data;
  const exp = Date.parse(res.headers.get('Expires') || '');
  if (exp) Object.defineProperty(out, 'expires', { value: exp });
  return out;
}

// 直连 ESI 为主、本站兜底：连不上 / 卡住不回由 esi-relay.js 改走本站中转（6 秒没回应就同时发中转）；
// ESI 明确出错（5xx 重试后仍失败、错误额度用完、限流）时问本站的共享缓存（本站代查后也缓存给别人）。ESI 明确的答复（400 / 404 等）照常报错
const backupWorthy = (e) => e?.name !== 'AbortError' && (!e?.status || e.status >= 500 || e.status === 420 || e.status === 429);
async function withBackup(mr, direct, signal) {
  try {
    return await direct();
  } catch (e) {
    if (!backupWorthy(e) || Date.now() < mirrorOff) throw e;
    const hit = await fromMirror(mr, signal);
    if (hit !== undefined) return hit;
    throw e;
  }
}

async function fetchESI(endpoint, options = {}) {
  const mr = mirrorOf(endpoint, options);
  if (mr && !mr.backup) { const hit = await fromMirror(mr, options.signal); if (hit !== undefined) return hit; }
  const direct = async () => {
    const url = endpoint.startsWith('http') ? endpoint : esiUrl(endpoint);
    const response = await esiFetch(url, {
      ...options,
      headers: { 'Accept-Language': 'zh', ...options.headers }
    });
    if (!response.ok) throw esiError(response.status);
    return response.json();
  };
  return mr?.backup ? withBackup(mr, direct, options.signal) : direct();
}

// 市场订单接口分页（X-Pages），热门物品在大星域可能超过一页
async function fetchESIPaged(endpoint, options = {}) {
  const mr = mirrorOf(endpoint, options);
  if (mr && !mr.backup) { const hit = await fromMirror(mr, options.signal); if (hit !== undefined) return hit; }
  return mr?.backup ? withBackup(mr, () => fetchESIPagedDirect(endpoint, options), options.signal) : fetchESIPagedDirect(endpoint, options);
}
async function fetchESIPagedDirect(endpoint, options) {
  const sep = endpoint.includes('?') ? '&' : '?';
  const first = await esiFetch(esiUrl(`${endpoint}${sep}page=1`), options);
  if (!first.ok) throw esiError(first.status);
  const pages = Math.min(Number(first.headers.get('X-Pages')) || 1, 20);
  const results = [await first.json()];
  if (pages > 1) {
    const rest = await Promise.all(Array.from({ length: pages - 1 }, (_, i) =>
      fetchESI(`${endpoint}${sep}page=${i + 2}`, options)));
    results.push(...rest);
  }
  // ESI 的 Expires：这份数据下次更新的时间（市场订单约 5 分钟一次），挂在结果上给要跟着刷新的页面用（倒卖排行）
  const out = results.flat(), exp = Date.parse(first.headers.get('Expires') || '');
  if (exp) Object.defineProperty(out, 'expires', { value: exp });
  return out;
}

// ===== 服务器状态 =====
async function loadServerStatus() {
  const el = $('serverStatus');
  try {
    const data = await fetchESI('/status/');
    el.classList.remove('offline');
    $('serverStatusText').textContent = formatNumber(data.players) + ' 在线';
    el.title = SERVER.full + '在线 · ' + formatNumber(data.players) + ' 人 · 开服时间 ' + new Date(data.start_time).toLocaleString('zh-CN', { hour12: false }) + ' · 点击切换服务器';
  } catch {
    el.classList.add('offline');
    $('serverStatusText').textContent = '无法连接';
    el.title = SERVER.full + ' ESI 状态接口暂不可用 · 点击切换服务器';
  }
}

// ===== 主题切换 =====
function applyTheme(theme) {
  state.theme = theme;
  document.documentElement.setAttribute('data-theme', theme);
  // 手机浏览器地址栏颜色跟随主题
  syncThemeColor();
  if (priceChartInstance) renderChart();
}

function syncThemeColor() {
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', state.theme === 'light' ? '#f5f7fa' : '#0b0f17');
}

function initTheme() {
  syncThemeColor();   // 页面加载时主题已由 <head> 内联脚本设置，这里只同步地址栏颜色
  $('themeToggle').addEventListener('click', () => {
    const next = state.theme === 'dark' ? 'light' : 'dark';
    store.set('eve-theme', next);
    applyTheme(next);
  });
}

// ===== 中文输入法 =====
// 拼音组字时浏览器也会发 input 事件；各页面的筛选框收到后会重画列表、替换掉输入框，组到一半的拼音就被当成英文提交。
// 组字中的 input 事件在捕获阶段拦下，选字结束（compositionend）后再补发一次，页面只看到最终文字。
window.__imeComposing = false;
document.addEventListener('compositionstart', () => { window.__imeComposing = true; }, true);
document.addEventListener('compositionend', (e) => {
  window.__imeComposing = false;
  e.target.dispatchEvent(new Event('input', { bubbles: true }));
}, true);
document.addEventListener('input', (e) => { if (e.isComposing || window.__imeComposing) e.stopImmediatePropagation(); }, true);

// ===== 视图切换 =====
const IS_DESKTOP = document.documentElement.classList.contains('is-desktop');
// 桌面版菜单栏在左侧竖排（index-v2.html 头部脚本加 desk-rail）；个性化设置「桌面版菜单栏放在顶部」时不加，和网页版一样
const DESK_RAIL = document.documentElement.classList.contains('desk-rail');
let fitNav = () => {};   // initNavigation 里赋值：重新计算顶栏哪些入口只留图标
function syncNavActive() {
  const arb = state.currentView === 'market' && !$('arbView').hidden;
  $$('.nav-btn').forEach((btn) => {
    const active = btn.dataset.view === state.currentView && btn.hasAttribute('data-arb') === arb;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  fitNav();   // 当前页的入口优先保留文字
  syncMobileNav();
}
function initNavigation() {
  // 下载按钮：手机访问写「下载 App」，电脑写「下载客户端」，点开都是同一个下载框（手机「全部」面板跟着用这个文字）
  const dl = document.querySelector('#desktopDlBtn .dl-label');
  if (dl && MOBILE_UA) dl.textContent = '下载 App';
  $$('.nav-btn').forEach((btn) => btn.addEventListener('click', () => {
    if (btn.hasAttribute('data-arb')) { openArb(); return; }
    if (btn.dataset.view === 'market' && state.currentView === 'market' && !$('arbView').hidden) { closeArbToCatalog(); return; }
    switchView(btn.dataset.view);
  }));
  // 倒卖排行是市场中心里的一页：顶栏「倒卖排行」与「市场中心」按它是否显示切换高亮
  // 倒卖排行打开时，市场侧栏的物品目录换成排行的分类列表（#arbSide，hub-rank.js 渲染）
  const syncArb = () => {
    syncNavActive();
    const arb = !$('arbView').hidden;
    $('sidebar').classList.toggle('arb-mode', arb);
    $('arbSide').hidden = !arb;
    $('sidebar').setAttribute('aria-label', arb ? '倒卖排行分类' : '物品目录');
  };
  new MutationObserver(syncArb).observe($('arbView'), { attributes: true, attributeFilter: ['hidden'] });
  // 导航文字放不下（如英文界面）时只留图标，保证右侧的服务器、语言、主题等按钮不被挤出屏幕
  const header = document.querySelector('.app-header');
  const nav = document.querySelector('.header-nav');
  if (!header || !nav) return;
  if (DESK_RAIL) { fitNav = initRail(header, nav); fitNav(); initNavMore(header, null); return; }   // 桌面版：菜单在左侧分组竖排，不用收图标
  initNavMore(header, nav);
  if (IS_DESKTOP) initUpdateBtn(header);   // 桌面版菜单栏放在顶部时，「检查更新」是右侧一个图标按钮
  const over = () => nav.scrollWidth > nav.clientWidth + 1;
  const fit = () => {
    const btns = [...nav.querySelectorAll(':scope > .nav-btn')];   // 「更多工具」里的不占顶栏宽度
    header.classList.remove('nav-nobrand', 'nav-tight', 'nav-more-ico');
    btns.forEach((b) => b.classList.remove('nav-ico'));
    if (!over()) return;
    header.classList.add('nav-nobrand');   // 先收起品牌名
    if (!over()) return;
    header.classList.add('nav-tight');   // 再收起在线人数、收紧间距
    // 还放不下就从右往左逐个只留图标（悬停显示名称），当前页的入口最后才收，空间够多少就留多少文字
    const order = [...btns.filter((b) => !b.classList.contains('active')).reverse(), ...btns.filter((b) => b.classList.contains('active'))];
    for (const b of order) {
      if (!over()) break;
      b.classList.add('nav-ico');
    }
    if (over()) header.classList.add('nav-more-ico');
  };
  let raf = 0;
  const schedule = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(fit); };
  // 右侧按钮（在线人数、翻译后的文字）变宽变窄时顶栏总宽不变，也要重新排
  if (window.ResizeObserver) { const ro = new ResizeObserver(schedule); ro.observe(header); const act = header.querySelector('.header-actions'); if (act) ro.observe(act); }
  else window.addEventListener('resize', schedule);
  // 翻译会改变导航文字长度
  new MutationObserver(schedule).observe(nav, { childList: true, subtree: true, characterData: true });
  document.fonts?.ready.then(schedule);
  schedule();
  fitNav = schedule;
}

// 顶栏菜单布局。网页版：常用入口留在顶栏，其余按分组收进「更多工具」；右侧留服务器、购物车、预警、定制、下载，其余收进「⋯」。
// 桌面版（左侧菜单）只整理底部的小按钮：常用的留着，其余收进「⋯」（向上弹出）。
// 哪些留在外面、什么顺序可在「个性化设置 → 菜单布局」里拖动调整，记在本机（MENU_KEY）。
// 下拉悬停即展开（离开稍等再收），点按钮也能开关，Esc / 点外面关闭。面板用 fixed 定位，不被导航栏的横向滚动裁掉。
// 按钮是原来的元素搬进去的，点击、高亮逻辑不变；手机底栏仍从 .header-nav 里读按钮。
const NAV_MAIN = ['market', 'arb', 'map', 'kb', 'fit', 'appraisal', 'plaza', 'ai', 'profile'];
const NAV_MORE = [['交易', ['arb', 'appraisal', 'contracts', 'courier', 'lp', 'abyss', 'bazaar']], ['生产', ['industry', 'pi', 'sov']], ['宇宙与战斗', ['sim', 'pilot', 'war', 'wh']], ['其他', ['plaza', 'news', 'guide']]];
// 可调整的小按钮：id → 名称（菜单里显示）；api 是 .api-link
const ACT_ITEMS = [['cartBtn', '购物车'], ['killAlertBtn', '预警'], ['contactBtn', '联系'], ['desktopDlBtn', '下载'], ['langToggle', '语言'], ['themeToggle', '切换主题'], ['prefsBtn', '个性化设置'], ['shortcutHelpBtn', '快捷键'], ['api', '开放 API 文档']];
const ACT_TOP = ['cartBtn', 'killAlertBtn', 'contactBtn', 'desktopDlBtn'];
const MENU_KEY = 'eve-menu-layout';
const MOBILE_UA = /Android|iPhone|iPad|iPod|Mobile|HarmonyOS/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));
const LANG_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>';
const CARET = '<svg class="hm-caret" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
const DOTS = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>';
function hoverMenu(wrap, trigger, panel, align = 'left') {
  let timer = 0;
  const up = align === 'up';
  const place = () => {
    const r = trigger.getBoundingClientRect();
    const w = panel.offsetWidth;
    panel.style.top = `${up ? r.top - panel.offsetHeight : r.bottom}px`;
    const left = align === 'right' ? r.right - w : r.left;
    panel.style.left = `${Math.max(8, Math.min(left, innerWidth - w - 8))}px`;
  };
  if (up) panel.classList.add('up');
  const open = () => { clearTimeout(timer); if (wrap.classList.contains('open')) return; wrap.classList.add('open'); trigger.setAttribute('aria-expanded', 'true'); place(); };
  const close = () => { clearTimeout(timer); wrap.classList.remove('open'); trigger.setAttribute('aria-expanded', 'false'); };
  const later = () => { clearTimeout(timer); timer = setTimeout(close, 180); };
  for (const el of [trigger, panel]) {
    el.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') open(); });
    el.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') later(); });
  }
  trigger.addEventListener('click', () => (wrap.classList.contains('open') ? close() : open()));
  panel.addEventListener('click', (e) => { if (e.target.closest('button, a')) close(); });
  document.addEventListener('pointerdown', (e) => { if (wrap.classList.contains('open') && !wrap.contains(e.target)) close(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && wrap.classList.contains('open')) { close(); trigger.focus(); } });
  addEventListener('resize', close);
}

const MENU = { nav: null, navWrap: null, groups: [], actions: null, more: null, box: null, acts: new Map(), langRow: null };
const navKey = (b) => (b.hasAttribute('data-arb') ? 'arb' : b.dataset.view);
const menuLayout = () => store.getJSON(MENU_KEY, {}) || {};
// 当前布局：nav = 留在顶栏的入口（按顺序），act = 留在外面的小按钮（按顺序）；没调整过用默认
function menuState() {
  const l = menuLayout();
  const navAll = MENU.nav ? [...MENU.nav.querySelectorAll('.nav-btn')].map(navKey) : [];
  const actAll = [...MENU.acts.keys()];
  const pick = (saved, dflt, all) => (Array.isArray(saved) ? saved : dflt).filter((k, n, a) => all.includes(k) && a.indexOf(k) === n);
  return { nav: pick(l.nav, NAV_MAIN, navAll), navAll, act: pick(l.act, ACT_TOP, actAll), actAll };
}
function applyMenuLayout() {
  const st = menuState();
  if (MENU.nav) {
    const btns = new Map([...MENU.nav.querySelectorAll('.nav-btn')].map((b) => [navKey(b), b]));
    MENU.nav.appendChild(MENU.navWrap);
    for (const k of st.nav) MENU.nav.insertBefore(btns.get(k), MENU.navWrap);
    // 个人中心排在最后时，「更多工具」放在它前面（默认布局就是这样）
    if (st.nav[st.nav.length - 1] === 'profile') MENU.nav.insertBefore(MENU.navWrap, btns.get('profile'));
    MENU.groups.forEach((g) => { g.items.innerHTML = ''; });
    for (const [k, b] of btns) {
      if (st.nav.includes(k)) continue;
      const g = MENU.groups.find((x) => x.list.includes(k)) || MENU.groups[MENU.groups.length - 1];
      g.items.appendChild(b);
    }
    MENU.groups.forEach((g) => { g.el.hidden = !g.items.children.length; });
    MENU.navWrap.hidden = st.nav.length === st.navAll.length;
    fitNav();
  }
  // 小按钮：留在外面的按顺序放在服务器切换（和角色切换）后面，其余进「⋯」
  let at = MENU.actions.querySelector('.char-switch') || MENU.actions.querySelector('.server-switch');
  for (const id of st.act) {
    const el = MENU.acts.get(id);
    el.classList.remove('hm-row');
    if (id === 'langToggle') { el.hidden = false; MENU.langRow.hidden = true; }
    at.after(el); at = el;
  }
  for (const id of st.actAll) {
    if (st.act.includes(id)) continue;
    const el = MENU.acts.get(id);
    if (id === 'langToggle') { el.hidden = true; MENU.langRow.hidden = false; MENU.box.appendChild(MENU.langRow); continue; }
    el.classList.add('hm-row');
    MENU.box.appendChild(el);
  }
  MENU.more.hidden = !MENU.box.querySelector(':scope > :not([hidden])');
}
function initNavMore(header, nav) {
  if (nav) {
    MENU.nav = nav;
    const wrap = document.createElement('div');
    wrap.className = 'hm nav-more';
    wrap.innerHTML = `<button type="button" class="nav-btn-more" aria-haspopup="true" aria-expanded="false"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg><span>更多工具</span>${CARET}</button>
      <div class="hm-panel nav-more-panel" role="menu"><div class="hm-box">${NAV_MORE.map(([name]) => `<div class="hm-group"><h5>${name}</h5><div class="hm-items"></div></div>`).join('')}</div></div>`;
    MENU.groups = [...wrap.querySelectorAll('.hm-group')].map((el, n) => ({ el, items: el.lastElementChild, list: NAV_MORE[n][1] }));
    nav.appendChild(wrap);
    MENU.navWrap = wrap;
    hoverMenu(wrap, wrap.firstElementChild, wrap.querySelector('.hm-panel'));
  }

  // 小按钮
  const actions = header.querySelector('.header-actions');
  if (!actions) return;
  MENU.actions = actions;
  const more = document.createElement('div');
  more.className = 'hm act-more';
  more.innerHTML = `<button type="button" class="icon-btn hm-dots" title="更多" aria-label="更多" aria-haspopup="true" aria-expanded="false">${DOTS}</button>
    <div class="hm-panel act-more-panel" role="menu"><div class="hm-box"></div></div>`;
  MENU.more = more;
  MENU.box = more.querySelector('.hm-box');
  for (const [id, label] of ACT_ITEMS) {
    const el = id === 'api' ? actions.querySelector('.api-link') : document.getElementById(id);
    if (!el || (IS_DESKTOP && id === 'desktopDlBtn') || (ECHOES && el.hidden)) continue;
    if (id !== 'langToggle') el.insertAdjacentHTML('beforeend', `<span class="hm-label">${label}</span>`);
    MENU.acts.set(id, el);
  }
  // 语言：#langToggle 的文字由 i18n.js 维护（EN / 中文），收进菜单时另放一行转发点击，原按钮隐藏
  const lang = MENU.acts.get('langToggle');
  if (lang) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'hm-row hm-lang';
    row.innerHTML = `${LANG_ICON}<span class="hm-label">语言</span><b class="notranslate" translate="no">${lang.textContent.trim()}</b>`;
    row.addEventListener('click', () => lang.click());
    new MutationObserver(() => { row.lastElementChild.textContent = lang.textContent.trim(); }).observe(lang, { childList: true, characterData: true, subtree: true });
    MENU.langRow = row;
  }
  // 「⋯」放在留在外面的按钮后面（桌面版的收起菜单、更新按钮之前）
  const last = [...actions.children].filter((c) => [...MENU.acts.values()].includes(c) || c.classList.contains('server-switch') || c.classList.contains('char-switch')).pop();
  last.after(more);
  hoverMenu(more, more.firstElementChild, more.querySelector('.hm-panel'), DESK_RAIL ? 'up' : 'right');
  // 驾驶模拟改成默认收在「更多工具」里：调过布局的（存的顶栏列表里还有它）也挪进去一次，之后再拖出来就按自己的
  const l = menuLayout();
  if (Array.isArray(l.nav) && !l.pilotIn) store.setJSON(MENU_KEY, { ...l, nav: l.nav.filter((k) => k !== 'pilot'), pilotIn: 1 });
  applyMenuLayout();
}

// 个性化设置里的「菜单布局」：两栏（外面 / 收起来），拖动或点一下在两栏间移动，拖动可排序
function menuLayoutHtml() {
  if (!MENU.actions || MOBILE_QUERY.matches) return '';
  const st = menuState();
  const navLabel = (k) => { const b = [...MENU.nav.querySelectorAll('.nav-btn')].find((x) => navKey(x) === k); return [b.querySelector('svg')?.outerHTML || '', b.querySelector('span')?.textContent.trim() || k]; };
  const actLabel = (k) => { const el = MENU.acts.get(k); return [k === 'langToggle' ? LANG_ICON : el.querySelector('svg')?.outerHTML || '', ACT_ITEMS.find(([id]) => id === k)[1]]; };
  const chip = (kind, k, [icon, label]) => `<button type="button" class="ml-chip" draggable="true" data-ml="${kind}" data-ml-key="${k}">${icon}<span>${esc(label)}</span></button>`;
  const zone = (kind, side, title, keys, lab) => `<div class="ml-zone" data-ml-zone="${kind}:${side}"><h5>${title}</h5><div class="ml-list">${keys.map((k) => chip(kind, k, lab(k))).join('')}</div></div>`;
  const board = (kind, title, outTitle, inTitle, out, all, lab) => `<div class="ml-board"><div class="ml-board-head"><b>${title}</b></div>
      <div class="ml-zones">${zone(kind, 'out', outTitle, out, lab)}${zone(kind, 'in', inTitle, all.filter((k) => !out.includes(k)), lab)}</div></div>`;
  return `<section class="ml-section"><div class="ml-head"><b class="prefs-title">菜单布局</b><span class="toolbar-spacer"></span><button type="button" class="btn btn-ghost btn-sm" data-ml-reset>恢复默认</button></div>
    <p class="ml-tip">拖动排序，或点一下在两栏之间移动</p>
    ${MENU.nav ? board('nav', '功能入口', '顶栏', '更多工具', st.nav, st.navAll, navLabel) : ''}
    ${board('act', '小按钮', DESK_RAIL ? '菜单底部' : '顶栏右侧', '⋯ 菜单', st.act, st.actAll, actLabel)}</section>`;
}
function saveMenuZone(kind) {
  const keys = [...$('prefsBody').querySelectorAll(`[data-ml-zone="${kind}:out"] .ml-chip`)].map((c) => c.dataset.mlKey);
  store.setJSON(MENU_KEY, { ...menuLayout(), [kind]: keys });
  applyMenuLayout();
}
function initMenuLayoutEditor() {
  const body = $('prefsBody');
  let drag = null;
  body.addEventListener('click', (e) => {
    if (e.target.closest('[data-ml-reset]')) { store.setJSON(MENU_KEY, {}); applyMenuLayout(); renderPrefs(); return; }
    const c = e.target.closest('.ml-chip');
    if (!c) return;
    const zone = c.closest('.ml-zone');
    const [kind, side] = zone.dataset.mlZone.split(':');
    body.querySelector(`[data-ml-zone="${kind}:${side === 'out' ? 'in' : 'out'}"] .ml-list`).appendChild(c);
    saveMenuZone(kind);
  });
  body.addEventListener('dragstart', (e) => {
    const c = e.target.closest?.('.ml-chip');
    if (!c) return;
    drag = c;
    c.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', c.dataset.mlKey);
  });
  body.addEventListener('dragend', () => { drag?.classList.remove('dragging'); drag = null; body.querySelectorAll('.ml-zone.over').forEach((z) => z.classList.remove('over')); });
  body.addEventListener('dragover', (e) => {
    const zone = e.target.closest?.('.ml-zone');
    if (!drag || !zone || zone.dataset.mlZone.split(':')[0] !== drag.dataset.ml) return;
    e.preventDefault();
    body.querySelectorAll('.ml-zone.over').forEach((z) => z !== zone && z.classList.remove('over'));
    zone.classList.add('over');
    // 插到指针所在位置：找第一个中心在指针右边（同一行）或下方的按钮
    const list = zone.querySelector('.ml-list');
    const next = [...list.querySelectorAll('.ml-chip:not(.dragging)')].find((x) => {
      const r = x.getBoundingClientRect();
      return e.clientY < r.top || (e.clientY <= r.bottom && e.clientX < r.left + r.width / 2);
    });
    if (next) list.insertBefore(drag, next); else list.appendChild(drag);
  });
  body.addEventListener('drop', (e) => {
    if (!drag) return;
    e.preventDefault();
    saveMenuZone(drag.dataset.ml);
  });
}

// 各视图在地址栏里的 hash 前缀（市场中心为空或 #type=）
const VIEW_HASH = { map: '#map', kb: '#kb', sim: '#sim', pilot: '#fly', fit: '#fit', pi: '#pi', industry: '#ind', lp: '#lp', appraisal: '#appr', courier: '#courier', contracts: '#contracts', war: '#war', sov: '#sov', abyss: '#abyss', bazaar: '#bazaar', wh: '#wh', plaza: '#plaza', news: '#news', guide: '#guide', ai: '#ai' };
const VIEW_IDS = { market: 'marketView', profile: 'profileView', map: 'mapView', kb: 'kbView', sim: 'simView', pilot: 'pilotView', fit: 'fitView', pi: 'piView', industry: 'industryView', lp: 'lpView', appraisal: 'appraisalView', courier: 'courierView', contracts: 'contractsView', war: 'warView', sov: 'sovView', abyss: 'abyssView', bazaar: 'bazaarView', wh: 'whView', plaza: 'plazaView', news: 'newsView', guide: 'guideView', ai: 'aiView' };
// 离开视图时记住地址栏 hash 与滚动位置，切回来时恢复，页面保持离开前的样子
const viewHashes = {};
const viewScroll = {};

function ownsHash(view, hash) {
  if (view === 'market') return !hash || hash.startsWith('#type=') || hash.startsWith('#arb') || hash.startsWith('#watch');
  return Boolean(VIEW_HASH[view]) && hash.startsWith(VIEW_HASH[view]);
}

// 隐藏（display: none）会丢失滚动位置，记下视图内所有滚动过的元素
function saveScroll(view) {
  const root = $(VIEW_IDS[view]);
  if (!root) return [];
  return [...root.querySelectorAll('*')].filter((el) => el.scrollTop || el.scrollLeft).map((el) => [el, el.scrollTop, el.scrollLeft]);
}

function restoreScroll(list) {
  for (const [el, top, left] of list || []) {
    if (!el.isConnected) continue;
    if (!el.scrollTop) el.scrollTop = top;
    if (!el.scrollLeft) el.scrollLeft = left;
  }
}

// ===== 改东西后不弹回顶部（全站统一）=====
// 很多页面改一个设置就整块重画：先换成「读取中…」/ 骨架占位，页面一下变矮，浏览器把滚动位置压到顶，读完画回来人已经在顶上了。
// 统一处理：在页面主滚动区里点按钮、改输入后，这块区域里一有改动，先在内容末尾临时垫一块空白（::after，高度 = 改之前的
// 可滚动高度，见 modern-style.css「改东西后不弹回顶部」；不用 padding：会把弹性布局里的滚动区本身撑高）再量高度，
// 滚动位置就不会被压；内容画回来够高了马上撤掉（同一帧里撤，看不出来）。内容确实变短了（筛选后结果少了）、
// 0.3 秒内没有占位在读取，也撤掉，按正常回到能到的位置。换了页面（# 后的路径变了）或这块区域被隐藏时立刻撤掉；最长 8 秒。
// 只垫高度、不设滚动位置，页面代码主动滚到哪（翻页滚到表格顶等）照常生效。
const KEEP_SCROLLERS = '.kb-scroll, .main-content, .fit-scroll, .profile-scroll';
const KEEP_LOADING = '.pi-loading, .sk, .spinner, .loading-block, .kb-br-loading, [aria-busy="true"]';
const KEEP_CLICKABLE = 'button, a, input, select, textarea, label, summary, [role="button"], [role="tab"], [tabindex]';
let keepG = null;
const hashPath = () => location.hash.split('?')[0];
function keepRelease() {
  const g = keepG;
  if (!g) return;
  keepG = null;
  g.mo.disconnect();
  clearTimeout(g.idle);
  clearTimeout(g.max);
  if (g.padOn) g.sc.style.removeProperty('--keep-pad');
}
// 0.3 秒没动静：还在读取（有占位）就接着等，否则撤掉
function keepIdle(g) {
  clearTimeout(g.idle);
  g.idle = setTimeout(() => { if (keepG === g) { if (g.sc.querySelector(KEEP_LOADING)) keepIdle(g); else keepRelease(); } }, 300);
}
function keepOnMutate() {
  const g = keepG;
  if (!g) return;
  if (!g.sc.isConnected || hashPath() !== g.hash) { keepRelease(); return; }
  // 先垫再量：量布局会触发重排，没垫就会在这一下被压到顶
  if (!g.padOn) { g.sc.style.setProperty('--keep-pad', `${g.floor}px`); g.padOn = true; }
  if (!g.sc.getClientRects().length) { keepRelease(); return; }
  if (g.sc.scrollHeight - g.floor >= g.top + g.sc.clientHeight) { g.sc.style.removeProperty('--keep-pad'); g.padOn = false; }
  keepIdle(g);
}
function keepStart(e) {
  const t = e.target;
  if (!(t instanceof Element)) return;
  const sc = t.closest(KEEP_SCROLLERS);
  if (!sc || sc.scrollTop < 40) return;
  // 点的是按钮、链接、输入框或带 data-* 的可点元素才算「改东西」
  if (e.type === 'click' && !t.closest(KEEP_CLICKABLE)) {
    let el = t;
    while (el && el !== sc && !Object.keys(el.dataset || {}).length) el = el.parentElement;
    if (!el || el === sc) return;
  }
  keepRelease();
  const g = { sc, top: sc.scrollTop, floor: sc.scrollHeight, hash: hashPath(), padOn: false };
  g.mo = new MutationObserver(keepOnMutate);
  g.mo.observe(sc, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'class'] });
  g.max = setTimeout(keepRelease, 8000);
  keepG = g;
  keepIdle(g);
}
document.addEventListener('click', keepStart, true);
document.addEventListener('change', keepStart, true);

// 页面内部改地址（选中星系、切换标签等）时随时记下当前视图的 hash；后退 / 前进到别的视图时也不会丢
function noteViewHash() {
  if (ownsHash(state.currentView, location.hash)) viewHashes[state.currentView] = location.hash;
}
function initViewHashTracking() {
  for (const fn of ['pushState', 'replaceState']) {
    const orig = history[fn].bind(history);
    history[fn] = (...args) => { orig(...args); noteViewHash(); };
  }
  window.addEventListener('popstate', noteViewHash);
  noteViewHash();
}

function switchView(view) {
  if (ECHOES && !ECHOES_VIEWS.has(view)) view = 'market';
  const documentRoot = document.documentElement;
  if (documentRoot.dataset.nativePilot) documentRoot.classList.toggle('native-pilot-window', view === 'pilot');
  const prev = state.currentView;
  if (prev !== view) viewScroll[prev] = saveScroll(prev);
  // restored：回到离开时的状态，各页面据此不再重新渲染
  let restored = prev === view;
  const hashMatches = ownsHash(view, location.hash);
  if (hashMatches && prev !== view && viewHashes[view] === location.hash) restored = true;
  state.currentView = view;
  if (prev !== view) recordVisit(view);
  if (!hashMatches) {
    restored = view in viewHashes || (!VIEW_HASH[view] && view !== 'market');
    // 手机 / App 上切页面记一条历史，返回键能回到上一页（back-nav.js）；后退途中切视图只改地址
    const url = location.pathname + location.search + (viewHashes[view] || '');
    // 历史里记下视图：市场、个人中心等没有自己的 hash，后退时靠它切回去
    if (prev !== view && BN.enabled() && !BN.isPopping()) history.pushState({ view }, '', url); else history.replaceState({ view }, '', url);
  }
  syncNavActive();
  for (const [v, id] of Object.entries(VIEW_IDS)) $(id).hidden = v !== view;
  $('menuToggle').hidden = !SIDEBARS[view];   // 击杀记录页没有侧栏
  $('menuToggle').title = { market: '物品目录', profile: '个人中心导航', map: '星图控制', fit: '装配浏览器', industry: '制造导航', lp: 'LP 商店导航', courier: '快递筛选', guide: '教程分类', sov: '主权规划导航', abyss: '深渊装备类型', bazaar: '角色交易筛选', pi: '行星工业导航' }[view] || '';
  closeDrawer();
  if (prev !== view) {
    restoreScroll(viewScroll[view]);
    requestAnimationFrame(() => restoreScroll(viewScroll[view]));
  }
  if (view === 'profile') {
    if (!(restored && state.characterData && (state.esiToken || readEsiToken()))) loadProfile();
  }
  showPageSkeleton(view);
  if (view === 'map') openStarMap();
  else starMapModule?.hideStarMap();
  if (view === 'kb') openKbPage(restored);
  if (view === 'sim') openSimPage(restored);
  if (view === 'pilot') openPilotPage();
  if (view === 'fit') openFitting(restored);
  if (view === 'pi') openPi();
  if (view === 'industry') openIndustry(restored);
  if (view === 'lp') openLp();
  if (view === 'appraisal') openAppraisal();
  if (view === 'courier') openCourier();
  if (view === 'contracts') openContracts();
  if (view === 'war') openWar();
  if (view === 'sov') openSov();
  if (view === 'abyss') openAbyss();
  if (view === 'bazaar') openBazaar();
  if (view === 'wh') openWormhole();
  if (view === 'plaza') openPlaza();
  if (view === 'news') openNews();
  if (view === 'guide') openGuides();
  if (view === 'ai') openAi();
}

// 按需加载的页面：模块还没下载完时先按页面布局画骨架（模块第一次显示时整块替换）
const PAGE_SKELETON = {
  pi: ['piMain', { cards: 4, rows: 6 }], industry: ['industryMain', { tabs: 6, cards: 4, rows: 8 }], lp: ['lpMain', { tabs: 3, rows: 10 }],
  courier: ['courierMain', { tabs: 2, rows: 10 }], war: ['warMain', { tabs: 2, cards: 4, rows: 8 }], sov: ['sovMain', { cards: 4, rows: 6 }],
  abyss: ['abyssMain', { tabs: 3, grid: 6 }], bazaar: ['bazaarMain', { rows: 10 }], wh: ['whMain', { tabs: 6, cards: 4, rows: 6 }], plaza: ['plazaMain', { tabs: 5, cards: 2, rows: 6 }], news: ['newsMain', { tabs: 6, cards: 3, rows: 4 }], guide: ['guideMain', { tabs: 3, rows: 8 }],
  appraisal: ['apMain', { cards: 3, rows: 4 }], contracts: ['ctMain', { tabs: 2, rows: 10 }]
};
function showPageSkeleton(view) {
  const [id, opts] = PAGE_SKELETON[view] || [];
  const el = id && $(id);
  if (el && !el.dataset.ready && !el.children.length) el.innerHTML = `<section class="pi-page">${skPage(opts)}</section>`;
}

// 主权规划：首次进入时加载
let sovLoading = null;
function loadSovModule() {
  if (!sovLoading) sovLoading = import('./sov.js?v=v11').then((m) => {
    m.initSov({
      esc, formatNumber, formatISK, showToast, store, fetchESI, resolveNames, openMapSystem,
      getEsiToken: ensureEsiToken, hasEsiToken: () => Boolean((state.esiToken || readEsiToken())?.access_token),
      tokenInfo: () => state.esiToken || readEsiToken(), hasScopeGroup, scopeNeededHtml, getHubPrices: getJitaPrices,
      closeDrawer: () => { if (MOBILE_QUERY.matches) closeDrawer(); }
    });
    return m;
  }).catch((error) => { sovLoading = null; throw error; });
  return sovLoading;
}
async function openSov() {
  try {
    const m = await loadSovModule();
    await m.showSov(location.hash);
  } catch (error) {
    showToast('主权规划页加载失败：' + error.message, 'error', 4000);
  }
}

// 虫洞：首次进入时加载
let whLoading = null;
function loadWormholeModule() {
  if (!whLoading) whLoading = import('./wormhole.js?v=v8').then((m) => {
    m.initWormhole({
      esc, formatISK, formatNumber, showToast, store, loadKillboard, resolveTypeNames, accountToken,
      accounts: () => readEsiAccounts().map((a) => ({ id: a.character_id, name: a.character_name, scopes: Array.isArray(a.scopes) ? a.scopes : String(a.scopes || '').split(/\s+/) })),
      openEsiBind: () => { switchView('profile'); openEsiModal(); },
      sosWatchOn: () => Boolean(store.getJSON(SOS_WATCH_KEY, {})?.on),
      openSosAlert: () => openAlertCenter('sos'),
      planPi: (id) => loadPiModule().then((pi) => { pi.useWormhole(id); switchView('pi'); })
    });
    return m;
  }).catch((error) => { whLoading = null; throw error; });
  return whLoading;
}
async function openWormhole() {
  try {
    const m = await loadWormholeModule();
    await m.showWormhole(location.hash.startsWith('#wh') ? location.hash : '#wh');
  } catch (error) {
    showToast('虫洞页加载失败：' + error.message, 'error', 4000);
  }
}

// 广场（招新 / 组队 / 集市 / 其他）：首次进入时加载
let plazaLoading = null;
function loadPlazaModule() {
  if (!plazaLoading) plazaLoading = import('./plaza.js?v=v5').then((m) => {
    m.initPlaza({
      esc, formatISK, formatNumber, showToast, copyText, store, resolveTypeNames, accountToken, valuation, openTicket, game: gameActions,
      accounts: () => readEsiAccounts().map((a) => ({ id: a.character_id, name: a.character_name, scopes: Array.isArray(a.scopes) ? a.scopes : String(a.scopes || '').split(/\s+/) })),
      openEsiBind: () => { switchView('profile'); openEsiModal('fleet'); },
      // 「装配」分类：读装配页当前装配、在装配页打开帖子里的装配
      currentFit: async () => (await loadFittingModule()).currentFit(),
      openFit: async (c) => {
        try { (await loadFittingModule()).queueCompactFit(c); } catch (error) { showToast('模拟装配加载失败：' + error.message, 'error', 4000); return; }
        history.pushState(null, '', location.pathname + '#fit');
        switchView('fit');
      },
      gotoFit: () => { history.pushState(null, '', location.pathname + '#fit'); switchView('fit'); }
    });
    return m;
  }).catch((error) => { plazaLoading = null; throw error; });
  return plazaLoading;
}
async function openPlaza() {
  try {
    const m = await loadPlazaModule();
    await m.showPlaza(location.hash.startsWith('#plaza') ? location.hash : '#plaza');
  } catch (error) {
    showToast('广场加载失败：' + error.message, 'error', 4000);
  }
}

// 官网动态（宁静服）：官网 RSS 的公告、活动、优惠，优惠文章按 PLEX 市价算；首次进入时加载
let newsLoading = null;
function loadNewsModule() {
  if (!newsLoading) newsLoading = import('./ccp-news.js?v=2').then((m) => {
    m.initNews({ esc, formatISK, formatNumber, showToast, store, getHubPrices: getJitaPrices, server: SERVER.id });
    return m;
  }).catch((error) => { newsLoading = null; throw error; });
  return newsLoading;
}
async function openNews() {
  try {
    const m = await loadNewsModule();
    await m.showNews(location.hash.startsWith('#news') ? location.hash : '#news');
  } catch (error) {
    showToast('官网动态加载失败：' + error.message, 'error', 4000);
  }
}

// AI 助手：首次进入时加载；工具在浏览器里执行（装配引擎、击杀记录接口、ESI）
let aiLoading = null;
function loadAiModule() {
  if (!aiLoading) aiLoading = import('./ai.js?v=v28').then((m) => {
    m.initAi({
      esc, formatISK, formatNumber, showToast, copyText, store, server: SERVER, fetchESI, esiAuthFetch, esiAuthFetchPaged, resolveTypeNames, resolveNames,
      hasEsiToken: () => Boolean((state.esiToken || readEsiToken())?.access_token),
      tokenInfo: () => state.esiToken || readEsiToken(),
      // 浏览器里绑定的全部角色（当前角色排第一）；按角色读 ESI
      accounts: () => allChars.list(),
      accountFetch: (id, path) => (id === myCharacterId() ? esiAuthFetch(path) : allChars.fetch(id, path).then((d) => fixShip(path, d))),
      accountPaged: (id, path, max) => esiAuthFetchPaged(path, max, id === myCharacterId() ? null : id),
      // 市场目录里的全部物品（装配数据里没有的物品按中文名搜索）
      catalogTypes: () => {
        if (!state.aiTypeList && state.catalog) state.aiTypeList = [...state.typeIndex.values()].map(({ type }) => ({ id: type.id, name: type.name }));
        return state.aiTypeList || [];
      },
      hubPrices: (ids) => getJitaPrices(ids),
      globalRegion: (id) => (GLOBAL_MARKET_TYPES.has(Number(id)) ? GLOBAL_MARKET_REGION : null),   // 伊甸币等全服统一市场
      avgPrices: getMarketPriceMap,
      fitting: loadFittingModule,
      sov: loadSovModule,
      openFit: async (c) => {
        try { (await loadFittingModule()).queueCompactFit(c); } catch (error) { showToast('模拟装配加载失败：' + error.message, 'error', 4000); return; }
        history.pushState(null, '', location.pathname + '#fit');
        switchView('fit');
      }
    });
    return m;
  }).catch((error) => { aiLoading = null; throw error; });
  return aiLoading;
}
async function openAi() {
  try {
    (await loadAiModule()).showAi();
  } catch (error) {
    showToast('AI 助手加载失败：' + error.message, 'error', 4000);
  }
}

// 深渊市场（MutaMarket 数据）：首次进入时加载
let abyssLoading = null;
function loadAbyssModule() {
  if (!abyssLoading) abyssLoading = import('./abyss.js?v=v8').then((m) => {
    m.initAbyss({
      esc, formatISK, formatNumber, showToast, copyText, store, resolveTypeNames, getHubPrices: getJitaPrices, fetchESI,
      game: gameActions, openDynamicItem, loadAbyssal, dogmaNames, fmtAttr,
      closeDrawer: () => { if (MOBILE_QUERY.matches) closeDrawer(); }
    });
    return m;
  }).catch((error) => { abyssLoading = null; throw error; });
  return abyssLoading;
}
// 角色交易（宁静服：官方论坛 Character Bazaar）：首次进入时加载
let bazaarLoading = null;
function loadBazaarModule() {
  if (!bazaarLoading) bazaarLoading = import('./bazaar.js?v=v26').then((m) => {
    m.initBazaar({ esc, formatNumber, formatISK, iskFull: isIskFull, showToast, fetchESI, store, getLivePrices: getLiveHubPrices, fitData: () => loadFittingModule().then((f) => f.fitData()), closeDrawer: () => { if (MOBILE_QUERY.matches) closeDrawer(); },
      // 曙光服角色挂售：已绑定的角色与各自的令牌
      copyText, accountToken, openEsiBind: () => { switchView('profile'); openEsiModal(); },
      esiAccounts: () => readEsiAccounts().map((a) => ({ id: a.character_id, name: a.character_name || String(a.character_id) })),
      // 资产分析：默认交易中心（宁静 / 晨曦为吉他）的最低卖价、最高收价，和全站估值共用缓存；声望：NPC 势力 / 军团名称
      hubPrices: async (ids) => { const r = REGIONS[0]; await fetchHubPrices(r, ids); return { hub: r.hub.name, get: (id) => hubPrice(r, id) || null }; },
      npcNames: npcNamer });
    return m;
  }).catch((error) => { bazaarLoading = null; throw error; });
  return bazaarLoading;
}
async function openBazaar() {
  try {
    const m = await loadBazaarModule();
    await m.showBazaar(location.hash.startsWith('#bazaar') ? location.hash : '#bazaar');
  } catch (error) {
    showToast('角色交易加载失败：' + error.message, 'error', 4000);
  }
}
async function openAbyss() {
  try {
    const m = await loadAbyssModule();
    await m.showAbyss(location.hash.startsWith('#abyss') ? location.hash : '#abyss');
  } catch (error) {
    showToast('深渊市场加载失败：' + error.message, 'error', 4000);
  }
}

// 教程：首次进入时加载
let guidesLoading = null;
function loadGuidesModule() {
  if (!guidesLoading) guidesLoading = import('./guides.js?v=v13').then((m) => {
    m.initGuides({ esc, debounce, closeDrawer: () => { if (MOBILE_QUERY.matches) closeDrawer(); } });
    return m;
  }).catch((error) => { guidesLoading = null; throw error; });
  return guidesLoading;
}
async function openGuides() {
  try {
    const m = await loadGuidesModule();
    if (!location.hash.startsWith('#guide')) history.replaceState(null, '', location.pathname + '#guide');
    m.showGuides(location.hash);
  } catch (error) {
    showToast('教程页加载失败：' + error.message, 'error', 4000);
  }
}

// 战争（势力战争 + 军团战争）：首次进入时加载
let warLoading = null;
function loadWarModule() {
  if (!warLoading) warLoading = import('./war.js?v=v17').then((m) => {
    m.initWar({ esc, formatISK, formatNumber, fetchESI, resolveNames, officialName, eveImage, valuationCard, loadKillboard, killmailWithValue, getMarketPriceMap, openMapSystem });
    return m;
  }).catch((error) => { warLoading = null; throw error; });
  return warLoading;
}
async function openWar() {
  try {
    const m = await loadWarModule();
    await m.showWar(location.hash);
  } catch (error) {
    showToast('战争页加载失败：' + error.message, 'error', 4000);
  }
}

// 默认交易中心（吉他；曙光服为索巴色基）最低卖价 / 最高收购价：Map(id -> { sell, buy })
// maxAge：只用这么新的缓存（资产估值沿用 12 小时缓存；制造等算利润的页面要求 1 小时内）
// region：改用其它交易中心（星域 ID，须在 REGIONS 里），行星规划用
async function getJitaPrices(ids, onProgress, { maxAge, region } = {}) {
  const jita = REGIONS.find((r) => r.id === region) || REGIONS[0];
  await fetchHubPrices(jita, ids, onProgress, maxAge);
  return new Map(ids.map((id) => [id, hubPrice(jita, id)]).filter(([, v]) => v && !v.failed));
}

// 实时行情：和市场中心同一份订单（ESI，5 分钟缓存），取默认交易中心空间站的最低卖 / 最高收；同时更新交易中心价格缓存。
// 另带 sp / bp：卖单 / 收单前 1% / 5% / 10% / 25% 均价（DEPTH_PCTS，LP 商店的「均价比例」用；不存进价格缓存）。
// 先向本站成批要交易中心订单（prefetchHubOrders），本站给不了的再逐个物品读（制造计算器、利润排行精算、LP 商店按均价比例估价）
const DEPTH_PCTS = [0.01, 0.05, 0.1, 0.25];
async function getLiveHubPrices(ids, onProgress) {
  const hub = REGIONS[0];
  const out = new Map();
  let done = 0, cursor = 0;
  onProgress?.(0, ids.length);
  await prefetchHubOrders(hub.id, ids);
  const worker = async () => {
    while (cursor < ids.length) {
      const id = ids[cursor++];
      const global = GLOBAL_MARKET_TYPES.has(Number(id));   // 伊甸币：全服统一市场
      try {
        const orders = await regionOrders(id, global ? GLOBAL_MARKET_REGION : hub.id);
        const e = { sell: null, buy: null, at: Date.now() };
        const sells = [], buys = [];
        for (const o of orders) {
          if (!global && o.location_id !== hub.hub.id) continue;
          if (o.is_buy_order) { e.buy = e.buy === null ? o.price : Math.max(e.buy, o.price); buys.push(o); }
          else { e.sell = e.sell === null ? o.price : Math.min(e.sell, o.price); sells.push(o); }
        }
        state.hubPriceCache.set(hub.id + ':' + id, { ...e, med: hubPrice(hub, id)?.med || null });
        out.set(id, { ...e, sp: DEPTH_PCTS.map((p) => topPercentAvg(sells, true, p)), bp: DEPTH_PCTS.map((p) => topPercentAvg(buys, false, p)) });
      } catch { /* 读不到的物品不给价格 */ }
      onProgress?.(++done, ids.length);
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  saveHubPriceCache();
  return out;
}

// 交易中心的卖单（制造页化矿按实际挂单量选矿石）：Map 物品 -> [[价格, 数量]…]；读不到的物品为 null
async function getHubSellOrders(ids) {
  const hub = REGIONS[0];
  const out = new Map();
  let cursor = 0;
  await prefetchHubOrders(hub.id, ids);
  const worker = async () => {
    while (cursor < ids.length) {
      const id = ids[cursor++];
      try {
        const orders = await regionOrders(id, hub.id);
        out.set(id, orders.filter((o) => !o.is_buy_order && o.location_id === hub.hub.id).map((o) => [o.price, o.volume_remain]));
      } catch { out.set(id, null); }
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  return out;
}

// 制造：首次进入时加载
let industryLoading = null;
function loadIndustryModule() {
  if (!industryLoading) industryLoading = import('./industry.js?v=v92').then((m) => {
    m.initIndustry({ addToCart, allChars,
      esc, formatISK, formatNumber, formatPrice, showToast, copyText, store, fetchESI,
      getHubPrices: getJitaPrices, getLiveHubPrices, getHubSellOrders, getCharacterSkills, getCharacterImplants, esiAuthFetch, esiAuthFetchPaged, ensureEsiToken,
      esiAccountFetch, esiAccountList, resolveTypeNames, hasScope, structureNameMap, saveStructureNames,
      // 角色资产：ESI 404 时用资产页粘贴导入的
      readAssets: (id) => readAssetsOr404(id, () => esiAuthFetchPaged('/characters/' + id + '/assets/', 20, id)), pastedAssets,
      readToken: () => state.esiToken || readEsiToken(),
      hasEsiToken: () => Boolean((state.esiToken || readEsiToken())?.access_token),
      openEsiBind: (group) => { switchView('profile'); openEsiModal(group); },
      closeDrawer: () => { if (MOBILE_QUERY.matches) closeDrawer(); }
    });
    return m;
  }).catch((error) => { industryLoading = null; throw error; });
  return industryLoading;
}

async function openIndustry(restored = false) {
  try {
    const m = await loadIndustryModule();
    await m.showIndustry(location.hash.startsWith('#ind') ? location.hash : '#ind', restored);
  } catch (error) {
    console.error('制造页加载失败:', error);
    showToast('制造页加载失败：' + error.message, 'error', 4000);
  }
}

// LP 商店：首次进入时加载
let lpLoading = null;
function loadLpModule() {
  if (!lpLoading) lpLoading = import('./lp-store.js?v=v26').then((m) => {
    m.initLp({ addToCart, industry: loadIndustryModule,
      esc, formatISK, formatNumber, showToast, copyText, store, fetchESI, getMarketPriceMap, esiAuthFetch, ensureEsiToken,
      getHubPrices: getJitaPrices, getLiveHubPrices,
      hasEsiToken: () => Boolean((state.esiToken || readEsiToken())?.access_token),
      closeDrawer: () => { if (MOBILE_QUERY.matches) closeDrawer(); }
    });
    return m;
  }).catch((error) => { lpLoading = null; throw error; });
  return lpLoading;
}

async function openLp() {
  try {
    const m = await loadLpModule();
    await m.showLp(location.hash.startsWith('#lp') ? location.hash : '#lp');
  } catch (error) {
    console.error('LP 商店加载失败:', error);
    showToast('LP 商店加载失败：' + error.message, 'error', 4000);
  }
}

// 快递推荐用船「去装配页查看」：切到装配页并载入 EFT 装配；后退回到快递页
async function openEftFit(text) {
  try {
    (await loadFittingModule()).queueEftFit(text);
  } catch (error) {
    showToast('模拟装配加载失败：' + error.message, 'error', 4000);
    return false;
  }
  history.pushState(null, '', location.pathname + '#fit');
  switchView('fit');
  return true;
}

// 快递合同：首次进入时加载
let courierLoading = null;
function loadCourierModule() {
  if (!courierLoading) courierLoading = import('./courier.js?v=v16').then((m) => {
    m.initCourier({
      esc, formatISK, formatNumber, showToast, copyText, store, esiAuthFetch, officialName, loadNpcNames, resolveNames, openMapSystem, openEftFit, game: gameActions,
      // 公开拍卖（快递页的「拍卖」模式，auctions.js 首次切换时加载）
      renderAuctions: async (box) => {
        const a = await import('./auctions.js?v=v4');
        if (!box.dataset.init) {
          box.dataset.init = '1';
          loadMarketRegions().catch(() => {});
          a.initAuctions({
            esc, formatISK, formatPrice, formatNumber, fetchESI, resolveTypeNames, officialName, valuation, valuationCard, locationName, store, game: gameActions,
            esiBase: ESI_BASE, datasource: SERVER.datasource, regions: REGIONS, marketRegions: () => state.marketRegions,
            resolveStructures: (ids) => resolveStructureNames(ids)
          });
        }
        a.renderAuctions(box);
      },
      hasEsiToken: () => Boolean((state.esiToken || readEsiToken())?.access_token),
      tokenInfo: () => state.esiToken || readEsiToken(),
      hasScope: (scope) => hasScope(state.esiToken || readEsiToken(), scope),
      // 玩家建筑名称与所在星系（本地缓存 → 共享缓存 → 已绑定角色可见的建筑）
      resolveStructures: async (ids) => {
        await resolveStructureNames(ids);
        const map = structureNameMap();
        return new Map(ids.map((id) => [id, map.get(id)]).filter(([, v]) => v?.n).map(([id, v]) => [id, { name: v.n, system: v.s }]));
      },
      openEsiBind: () => { switchView('profile'); openEsiModal(); }
    });
    return m;
  }).catch((error) => { courierLoading = null; throw error; });
  return courierLoading;
}
async function openCourier() {
  try {
    await (await loadCourierModule()).showCourier();
  } catch (error) {
    console.error('快递页加载失败:', error);
    showToast('快递页加载失败：' + error.message, 'error', 4000);
  }
}

// 合同（公开合同存档 + 我的个人 / 军团 / 联盟合同）：首次进入时加载
// 公开合同存档：宁静服用 EVE Ref 快照，晨曦 / 曙光由击杀记录服务自己读网易 ESI（kb_service EsiContractArchive）
const PC_ARCHIVE = Boolean(SERVER.kb) || SERVER.id === 'serenity' || SERVER.id === 'infinity';
let contractsLoading = null;
function loadContractsModule() {
  if (!contractsLoading) contractsLoading = import('./contracts.js?v=v17').then((m) => {
    m.initContracts({
      esc, formatISK, formatPrice, formatNumber, fetchESI, resolveTypeNames, resolveNames, officialName, locationName, loadNpcNames, typeName,
      valuation, valuationCard, store, game: gameActions, regions: REGIONS, marketRegions: () => state.marketRegions, loadMarketRegions,
      getTypeIndex: async () => { if (!state.catalog && state.catalogReady) await state.catalogReady; return state.typeIndex; },
      resolveStructures: (ids) => resolveStructureNames(ids),
      archive: PC_ARCHIVE, server: SERVER.id, esiBase: ESI_BASE, datasource: SERVER.datasource, icon: (id) => `${IMAGE_BASE}/${id}/icon?size=32`,   // 蓝图没有 icon，图片加载失败时由 contracts.js 换成 /bp
      esiAuthFetch, esiAuthFetchPaged, hasScopeGroup, scopeNeededHtml,
      hasEsiToken: () => Boolean((state.esiToken || readEsiToken())?.access_token),
      tokenInfo: () => state.esiToken || readEsiToken(),
      openEsiBind: () => { switchView('profile'); openEsiModal(); }
    });
    return m;
  }).catch((error) => { contractsLoading = null; throw error; });
  return contractsLoading;
}
async function openContracts() {
  try {
    const m = await loadContractsModule();
    if (!location.hash.startsWith('#contracts')) history.replaceState(null, '', location.pathname + '#contracts');
    await m.showContracts();
  } catch (error) {
    console.error('合同页加载失败:', error);
    showToast('合同页加载失败：' + error.message, 'error', 4000);
  }
}

// 估价（市场 / 化矿）：首次进入时加载
let appraisalLoading = null;
function loadAppraisalModule() {
  if (!appraisalLoading) appraisalLoading = import('./appraisal.js?v=v33').then((m) => {
    m.initAppraisal({ addToCart, favStar: favStarHtml,
      structs: { readable: SM.readableStructs, hasScope: SM.hasStructScope, open: SM.openStructManager, market: (id) => structureMarket(id, SM.PICKED_PAGES) },
      esc, formatISK, formatNumber, showToast, copyText, store, fetchESIPaged, regionOrders, prefetchHubOrders, getMarketPriceMap,
      getTypeIndex: async () => { if (!state.catalog && state.catalogReady) await state.catalogReady; return state.typeIndex; },
      valuation, loadVolumes,
      hasEsiToken: () => Boolean((state.esiToken || readEsiToken())?.access_token),
      getCharacterSkills, getCharacterImplants,
      openEsiBind: () => { switchView('profile'); openEsiModal(); },
      loadAbyssal,
      // 化矿地点（指定建筑 / 当前位置）
      fetchESI, esiAuthFetch, esiAuthFetchPaged, structureNameMap, saveStructureNames, loadNpcNames, officialName,
      readToken: () => state.esiToken || readEsiToken(),
      hasScope: (scope) => hasScope(state.esiToken || readEsiToken(), scope)
    });
    return m;
  }).catch((error) => { appraisalLoading = null; throw error; });
  return appraisalLoading;
}
async function openAppraisal() {
  try {
    const m = await loadAppraisalModule();
    if (!location.hash.startsWith('#appr')) history.replaceState(null, '', location.pathname + '#appr');
    m.showAppraisal();
  } catch (error) {
    console.error('估价页加载失败:', error);
    showToast('估价页加载失败：' + error.message, 'error', 4000);
  }
}

// 行星工业规划：首次进入时加载
let piLoading = null;
function loadPiModule() {
  if (!piLoading) piLoading = import('./pi-planner.js?v=v72').then((m) => {
    m.initPi({ addToCart, closeDrawer: () => { if (MOBILE_QUERY.matches) closeDrawer(); },
      esc, formatISK, formatNumber, showToast, store, getMarketPriceMap, fetchESI,
      // 我的殖民地（pi-colonies.js，展开时才加载）
      renderColonies: async (box) => {
        const c = await import('./pi-colonies.js?v=v6');
        c.initColonies({
          esc, formatISK, formatNumber, esiAccountFetch, allChars, fetchESI, resolveTypeNames, officialName, gameImage, valuationCard, valuation,
          hasScopeGroup, scopeNeededHtml, openMapSystem, tokenInfo: () => state.esiToken || readEsiToken()
        });
        await c.renderColonies(box);
      },
      // 默认交易中心最低卖价 / 最高收购价
      getHubPrices: getJitaPrices
    });
    return m;
  }).catch((error) => { piLoading = null; throw error; });
  return piLoading;
}

async function openPi() {
  try {
    const m = await loadPiModule();
    if (!location.hash.startsWith('#pi')) history.replaceState(null, '', location.pathname + '#pi');
    await m.showPi();
  } catch (error) {
    console.error('行星工业加载失败:', error);
    showToast('行星工业加载失败：' + error.message, 'error', 4000);
  }
}

// 模拟装配：模块与数据（约 450 KB 压缩后）首屏后空闲时预加载，或首次进入时加载
let fittingLoading = null;
function loadFittingModule() {
  if (!fittingLoading) fittingLoading = import('./fitting.js?v=v377').then((m) => {
    m.initFitting({ addToCart, allChars,
      esc, formatNumber, formatISK, showToast, copyText, store, debounce, getMarketPriceMap, getInsurance, valuation, fetchESI,
      getCharacterSkills, getCharacterImplants, getCurrentShip, esiFetch: esiAuthFetch, getEsiToken: ensureEsiToken,
      hasEsiToken: () => Boolean((state.esiToken || readEsiToken())?.access_token),
      openDrawer: () => { if (MOBILE_QUERY.matches) openDrawer(); },
      closeDrawer: () => { if (MOBILE_QUERY.matches) closeDrawer(); },
      // 装配页与战场模拟页互相跳转（可后退）
      openSim: () => { history.pushState(null, '', location.pathname + '#sim'); switchView('sim'); },
      openPlan: () => openSkillPlan(),
      openEsiBind: () => { switchView('profile'); openEsiModal(); },
      openFit: () => { history.pushState(null, '', location.pathname + '#fit'); switchView('fit'); },
      openPlazaFit: () => { history.pushState(null, '', location.pathname + '#plaza/new/fit'); switchView('plaza'); },
      openBattles: () => { history.pushState(null, '', location.pathname + '#kb/battles'); switchView('kb'); },
      openItem: (id) => { switchView('market'); selectItem(id); }
    });
    return m;
  }).catch((error) => { fittingLoading = null; throw error; });
  return fittingLoading;
}

// 战场模拟（fit-sim.js）：与装配页共用装配模块和数据
async function openSimPage(restored = false) {
  try {
    const m = await loadFittingModule();
    if (!location.hash.startsWith('#sim')) history.replaceState(null, '', location.pathname + '#sim');
    await m.showSim($('simMain'), restored);
  } catch (error) {
    console.error('战场模拟加载失败:', error);
    showToast('战场模拟加载失败：' + error.message, 'error', 4000);
  }
}

// 驾驶模拟（pilot.js）：与装配页共用装配模块和数据
// 骨架：装配模块和数据还没到时先按设置页布局画（上次停留的页签，pilot.js 存在 eve-pilot.tab）
const pilotTab = () => { const t = store.getJSON('eve-pilot', null)?.tab; return ['match', 'tut'].includes(t) ? t : 'solo'; };
async function openPilotPage() {
  const el = $('pilotMain');
  if (el && !el.children.length) el.innerHTML = skPilot(pilotTab());
  try {
    const m = await loadFittingModule();
    if (!location.hash.startsWith('#fly')) history.replaceState(null, '', location.pathname + '#fly');
    await m.showPilot($('pilotMain'));
  } catch (error) {
    console.error('驾驶模拟加载失败:', error);
    showToast('驾驶模拟加载失败：' + error.message, 'error', 4000);
  }
}

// 技能规划（skill-plan.js）：放在个人中心 · 技能页里，与装配页共用装配模块和数据
async function openSkillPlan() {
  try { (await loadSkillsModule()).setSkillsMode('plan'); } catch { /* 下面打开技能页时会显示加载失败 */ }
  if (location.hash) history.replaceState(null, '', location.pathname);
  if (state.currentView !== 'profile') switchView('profile');
  switchProfileTab('skills');
}

async function openFitting(restored = false) {
  try {
    const m = await loadFittingModule();
    if (!location.hash.startsWith('#fit')) history.replaceState(null, '', location.pathname + '#fit');
    await m.showFitting(restored);
  } catch (error) {
    console.error('模拟装配加载失败:', error);
    showToast('模拟装配加载失败：' + error.message, 'error', 4000);
  }
}

// 击杀详情「去装配页查看」：切到装配页并载入击杀时的装配；后退回到原页面
async function openKillFit(kill) {
  try {
    if (!await (await loadFittingModule()).queueKillFit(kill)) {
      showToast('这个目标不是可装配的舰船', 'info', 3000);
      return false;
    }
  } catch (error) {
    showToast('模拟装配加载失败：' + error.message, 'error', 4000);
    return false;
  }
  history.pushState(null, '', location.pathname + '#fit');
  switchView('fit');
  return true;
}

// 击杀记录页：首屏后空闲时预加载，或首次进入时加载
let kbPageModule = null;
// ===== 会战监测：全站提醒，击杀记录页与星图订阅 =====
let battlesPromise = null;
function initBattleWatch() {
  battlesPromise = import('./battles.js?v=v20r25').then((m) => {
    m.initBattles({ store, loadKillboard, esc, formatISK, officialName, openMapSystem, openKbSystem });
    return m;
  }).catch((error) => { console.error('会战监测加载失败:', error); return null; });
}

// 打开星图并定位到星系
function openMapSystem(id) {
  history.pushState(null, '', '#map=' + id);
  switchView('map');
}

// 打开击杀记录页并按星系筛选
async function openKbSystem(id) {
  switchView('kb');
  await openKbPage();
  kbPageModule?.filterBySystem(id);
}

// ===== 手游模式：端游才有的页面入口和小按钮收起来 =====
// 页面入口挪进一个隐藏的容器（顶栏、左侧菜单、手机底栏和「全部」面板都只从 .header-nav 里取按钮，按 id 找按钮的代码照常找得到）；
// 购物车、预警、下载、开放 API 文档直接隐藏
// 收起用不上的顶栏入口：移进隐藏的 #pcOnlyNav，顶栏、「更多工具」、手机面板、桌面左栏就都没有它
function stashNav(test) {
  let stash = $('pcOnlyNav');
  if (!stash) { stash = document.createElement('div'); stash.id = 'pcOnlyNav'; stash.hidden = true; document.body.appendChild(stash); }
  document.querySelectorAll('.header-nav .nav-btn').forEach((b) => { if (test(b)) stash.appendChild(b); });
}
function hidePcOnly() {
  stashNav((b) => b.hasAttribute('data-arb') || !ECHOES_VIEWS.has(b.dataset.view));
  for (const id of ['cartBtn', 'killAlertBtn', 'desktopDlBtn']) { const el = $(id); if (el) el.hidden = true; }
  document.querySelector('.header-actions .api-link')?.setAttribute('hidden', '');
}

// ===== 服务器切换（顶栏）=====
function initServerSwitch() {
  const btn = $('serverStatus'), menu = $('serverMenu');
  const es = ECHOES ? ECHOES_SERVERS.find((x) => x.id === ECHOES_SERVER) : null;
  $('serverName').textContent = es ? es.name : SERVER.name;
  document.documentElement.dataset.server = es ? 'echoes' : SERVER.id;
  if (es) { $('serverStatusText').textContent = '手游'; btn.title = es.full + ' · 点击切换服务器'; }
  if (!SERVER.kb && !SERVER.kbSite) $$('[data-profile="combat"]').forEach((el) => { el.hidden = true; });   // 没有战斗记录数据也没有外部击杀站
  if (SERVER.tokenProxy) {
    // 网易登录服务器不允许浏览器跨域请求令牌，只能经本站转发，如实说明
    $('esiPrivacyNote').textContent = '经本站转发到网易登录（不记录），令牌只存本机';
    $('esiCallbackNote').textContent = '粘贴地址栏完整地址（几分钟内有效）';
  }
  // 每行：服务器名 + 说明，当前服务器名字高亮、右侧打勾
  const CHECK = '<svg class="sm-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
  // 手游：选了整个网站换成手游模式（js/game.js），端游的服务器记着不动
  const row = (attr, x, on) => `<button type="button" role="menuitemradio" aria-checked="${on}" ${attr}="${x.id}">` +
    `<span class="sm-text"><b>${esc(x.full)}</b><small>${esc(x.sub)}</small></span>${CHECK}</button>`;
  menu.innerHTML = '<div class="server-menu-head">端游</div>' + SERVER_LIST.map((x) => row('data-switch-server', x, !es && x.id === SERVER.id)).join('') +
    '<div class="server-menu-head">手游</div>' + ECHOES_SERVERS.map((x) => row('data-switch-echoes', x, es?.id === x.id)).join('');
  const toggle = (open) => {
    menu.hidden = !open;
    btn.setAttribute('aria-expanded', String(open));
    if (open) menu.querySelector('[aria-checked="true"]')?.focus();
  };
  btn.addEventListener('click', (e) => { e.stopPropagation(); toggle(menu.hidden); });
  document.addEventListener('click', (e) => {
    if (!menu.hidden && !e.target.closest('#serverMenu')) toggle(false);
    const pick = e.target.closest('[data-switch-server], [data-switch-echoes]');
    if (!pick) return;
    if (pick.getAttribute('aria-checked') === 'true') { toggle(false); return; }
    if (pick.dataset.switchEchoes) switchGame('echoes', pick.dataset.switchEchoes);
    else if (ECHOES) switchGame('pc', pick.dataset.switchServer);
    else setServer(pick.dataset.switchServer);
  });
  menu.addEventListener('keydown', (e) => {
    const items = [...menu.querySelectorAll('button')];
    const i = items.indexOf(document.activeElement);
    if (e.key === 'Escape') { toggle(false); btn.focus(); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
    }
  });
}

// 进行中的调用复用同一个 Promise（例如会战提醒「击杀记录」按钮需要等页面就绪后再筛选）
let kbOpening = null;
function openKbPage(restored = false) {
  if (!kbOpening) kbOpening = openKbPageImpl(restored).finally(() => { kbOpening = null; });
  return kbOpening;
}

let kbPageLoading = null;
function loadKbPageModule() {
  if (!kbPageLoading) kbPageLoading = import('./kb-page.js?v=v133').then((m) => {
    m.initKbPage({
      esiUrl, esc, formatISK, formatNumber, officialName, loadNpcNames, resolveNames, resolveTypeNames,
      fetchESI, debounce, showToast, copyText, loadKillboard, openMapSystem,
      battles: () => battlesPromise,
      openPush: () => openAlertCenter('push'),
      // 战场统计「战场模拟」：切到战场模拟页并带入双方舰船；后退回到战场统计
      openBattleSim: async (preset) => {
        try { (await loadFittingModule()).queueSim({ ...preset, back: location.hash }); } catch (error) { showToast('战场模拟加载失败：' + error.message, 'error', 4000); return; }
        history.pushState(null, '', location.pathname + '#sim');
        switchView('sim');
      },
      getNpcNames: () => state.npcNames,
      // 已绑定的角色（战场统计「添加击杀」里的「我的角色」快捷筛选）
      esiAccounts: () => readEsiAccounts().map((a) => ({ id: a.character_id, name: a.character_name || String(a.character_id) })),
      plazaRecruit: (corpId) => loadPlazaModule().then((m) => m.recruitOf(corpId)),
      // 市场分类「舰船」下的全部舰船（搜索用）
      shipTypes: () => {
        if (!state.shipTypeList && state.catalog) {
          state.shipTypeList = [...state.typeIndex.values()]
            .filter(({ groupId }) => rootGroupId(groupId) === SHIP_ROOT_GROUP)
            .map(({ type }) => ({ id: type.id, name: type.name }));
        }
        return state.shipTypeList || [];
      },
      shipClass
    });
    kbPageModule = m;
    return m;
  }).catch((error) => { kbPageLoading = null; throw error; });
  return kbPageLoading;
}

async function openKbPageImpl(restored) {
  try {
    await loadKbPageModule();
    if (!state.catalog && state.catalogReady) await state.catalogReady;
    await kbPageModule.showKbPage(restored);
  } catch (error) {
    console.error('击杀记录页加载失败:', error);
    showToast('击杀记录页加载失败：' + error.message, 'error', 4000);
  }
}

// 击杀记录模块：首次需要时加载
let killboardModule = null;
let killboardLoading = null;
function loadKillboard() {
  if (!killboardLoading) killboardLoading = import('./killboard.js?v=v66').then((m) => {
    m.initKillboard({
      esc, formatISK, formatNumber, loadNpcNames, officialName, resolveNames, resolveTypeNames, getMarketPriceMap, openKillFit, valuation, showToast, copyText,
      game: gameActions,
      killRadial: async (km) => (await loadFittingModule()).killRadial(km)
    });
    killboardModule = m;
    return m;
  }).catch((error) => { killboardLoading = null; throw error; });
  return killboardLoading;
}

// 星图模块较大：首屏后空闲时预加载，或首次进入星图时加载
let starMapModule = null;
let starMapLoading = null;
function loadStarMapModule() {
  if (!starMapLoading) starMapLoading = import('./star-map.js?v=v71').then((m) => {
    m.initStarMap({
      fetchESI, esc, formatNumber, formatISK, loadNpcNames, officialName, resolveNames, resolveTypeNames,
      showToast, copyText, store, debounce, isTypingTarget, getMarketPriceMap,
      hasEsiToken: () => Boolean((state.esiToken || readEsiToken())?.access_token),
      hasScope: (scope) => hasScope(state.esiToken || readEsiToken(), scope),
      closeDrawer: () => { if (MOBILE_QUERY.matches) closeDrawer(); },
      battles: () => battlesPromise,
      getEsiToken: ensureEsiToken,
      getCharacterSkills,
      getCharacterStandings,
      getFatigue,
      game: gameActions,
      loadKillboard,
      openKbSystem,
      // 角色当前所在星系（需要 esi-location.read_location.v1）
      getMyLocation: async () => {
        const token = await ensureEsiToken();
        const loc = await esiAuthFetch('/characters/' + token.character_id + '/location/');
        return loc.solar_system_id;
      }
    });
    starMapModule = m;
    return m;
  }).catch((error) => { starMapLoading = null; throw error; });
  return starMapLoading;
}

async function openStarMap() {
  try {
    await loadStarMapModule();
    await starMapModule.showStarMap();
  } catch (error) {
    console.error('星图加载失败:', error);
    showToast('星图加载失败：' + error.message, 'error', 4000);
  }
}

// ===== 侧边栏（桌面：可收起；移动端：抽屉）=====
function setSidebarCollapsed(sidebarId, reopenId, collapsed, storageKey) {
  $(sidebarId).classList.toggle('collapsed', collapsed);
  $(reopenId).hidden = !collapsed;
  if (storageKey) store.set(storageKey, collapsed ? '1' : '0');
}

// 两个视图的侧栏行为一致：桌面端收起/展开（记住状态），移动端为抽屉
const SIDEBARS = {
  market: { id: 'sidebar', reopen: 'sidebarReopen', key: 'eve-sidebar-collapsed' },
  profile: { id: 'profileSidebar', reopen: 'profileSidebarReopen', key: 'eve-profile-sidebar-collapsed' },
  map: { id: 'mapSidebar', reopen: 'mapSidebarReopen', key: 'eve-map-sidebar-collapsed' },
  fit: { id: 'fitSidebar', reopen: 'fitSidebarReopen', key: 'eve-fit-sidebar-collapsed' },
  industry: { id: 'indSidebar', reopen: 'indSidebarReopen', key: 'eve-ind-sidebar-collapsed' },
  lp: { id: 'lpSidebar', reopen: 'lpSidebarReopen', key: 'eve-lp-sidebar-collapsed' },
  courier: { id: 'courierSidebar', reopen: 'courierSidebarReopen', key: 'eve-courier-sidebar-collapsed' },
  guide: { id: 'guideSidebar', reopen: 'guideSidebarReopen', key: 'eve-guide-sidebar-collapsed' },
  sov: { id: 'sovSidebar', reopen: 'sovSidebarReopen', key: 'eve-sov-sidebar-collapsed' },
  abyss: { id: 'abyssSidebar', reopen: 'abyssSidebarReopen', key: 'eve-abyss-sidebar-collapsed' },
  bazaar: { id: 'bazaarSidebar', reopen: 'bazaarSidebarReopen', key: 'eve-bazaar-sidebar-collapsed' },
  pi: { id: 'piSidebar', reopen: 'piSidebarReopen', key: 'eve-pi-sidebar-collapsed' }
};

function currentSidebar() {
  return SIDEBARS[state.currentView] || SIDEBARS.market;
}

function openDrawer() {
  $(currentSidebar().id).classList.add('drawer-open');
  $('sidebarBackdrop').hidden = false;
  if (state.currentView === 'market' && $('arbView').hidden) setTimeout(() => $('itemSearch').focus(), 50);
}

function closeDrawer() {
  Object.values(SIDEBARS).forEach((s) => $(s.id).classList.remove('drawer-open'));
  $('sidebarBackdrop').hidden = true;
}

function isDrawerOpen() {
  return Object.values(SIDEBARS).some((s) => $(s.id).classList.contains('drawer-open'));
}

function toggleSidebar(view = state.currentView) {
  const sb = SIDEBARS[view];
  if (!sb) return;
  if (MOBILE_QUERY.matches) {
    if ($(sb.id).classList.contains('drawer-open')) closeDrawer(); else openDrawer();
    return;
  }
  setSidebarCollapsed(sb.id, sb.reopen, !$(sb.id).classList.contains('collapsed'), sb.key);
}

const toggleMarketSidebar = () => toggleSidebar('market');

function initSidebar() {
  if (store.get('eve-sidebar-collapsed') === '1') setSidebarCollapsed('sidebar', 'sidebarReopen', true);
  if (store.get('eve-profile-sidebar-collapsed') === '1') setSidebarCollapsed('profileSidebar', 'profileSidebarReopen', true);
  if (store.get('eve-map-sidebar-collapsed') === '1') setSidebarCollapsed('mapSidebar', 'mapSidebarReopen', true);
  if (store.get('eve-fit-sidebar-collapsed') === '1') setSidebarCollapsed('fitSidebar', 'fitSidebarReopen', true);
  if (store.get('eve-ind-sidebar-collapsed') === '1') setSidebarCollapsed('indSidebar', 'indSidebarReopen', true);
  if (store.get('eve-lp-sidebar-collapsed') === '1') setSidebarCollapsed('lpSidebar', 'lpSidebarReopen', true);
  if (store.get('eve-courier-sidebar-collapsed') === '1') setSidebarCollapsed('courierSidebar', 'courierSidebarReopen', true);
  if (store.get('eve-guide-sidebar-collapsed') === '1') setSidebarCollapsed('guideSidebar', 'guideSidebarReopen', true);
  if (store.get('eve-sov-sidebar-collapsed') === '1') setSidebarCollapsed('sovSidebar', 'sovSidebarReopen', true);
  $('sovSidebarCollapse').addEventListener('click', () => toggleSidebar('sov'));
  $('sovSidebarReopen').addEventListener('click', () => toggleSidebar('sov'));
  if (store.get('eve-abyss-sidebar-collapsed') === '1') setSidebarCollapsed('abyssSidebar', 'abyssSidebarReopen', true);
  $('abyssSidebarCollapse').addEventListener('click', () => toggleSidebar('abyss'));
  $('abyssSidebarReopen').addEventListener('click', () => toggleSidebar('abyss'));
  if (store.get('eve-bazaar-sidebar-collapsed') === '1') setSidebarCollapsed('bazaarSidebar', 'bazaarSidebarReopen', true);
  $('bazaarSidebarCollapse').addEventListener('click', () => toggleSidebar('bazaar'));
  $('bazaarSidebarReopen').addEventListener('click', () => toggleSidebar('bazaar'));
  if (store.get('eve-pi-sidebar-collapsed') === '1') setSidebarCollapsed('piSidebar', 'piSidebarReopen', true);
  $('piSidebarCollapse').addEventListener('click', () => toggleSidebar('pi'));
  $('piSidebarReopen').addEventListener('click', () => toggleSidebar('pi'));
  $('guideSidebarCollapse').addEventListener('click', () => toggleSidebar('guide'));
  $('guideSidebarReopen').addEventListener('click', () => toggleSidebar('guide'));
  $('courierSidebarCollapse').addEventListener('click', () => toggleSidebar('courier'));
  $('courierSidebarReopen').addEventListener('click', () => toggleSidebar('courier'));
  $('lpSidebarCollapse').addEventListener('click', () => toggleSidebar('lp'));
  $('lpSidebarReopen').addEventListener('click', () => toggleSidebar('lp'));
  $('indSidebarCollapse').addEventListener('click', () => toggleSidebar('industry'));
  $('indSidebarReopen').addEventListener('click', () => toggleSidebar('industry'));
  $('fitSidebarCollapse').addEventListener('click', () => toggleSidebar('fit'));
  $('fitSidebarReopen').addEventListener('click', () => toggleSidebar('fit'));
  $('mapSidebarCollapse').addEventListener('click', () => toggleSidebar('map'));
  $('mapSidebarReopen').addEventListener('click', () => toggleSidebar('map'));

  $('sidebarCollapse').addEventListener('click', toggleMarketSidebar);
  $('sidebarReopen').addEventListener('click', toggleMarketSidebar);
  $('menuToggle').addEventListener('click', () => toggleSidebar());
  $('sidebarBackdrop').addEventListener('click', closeDrawer);
  MOBILE_QUERY.addEventListener('change', closeDrawer);
  $('emptySearchBtn').addEventListener('click', openDrawer);
  // 手机端：在抽屉上向左滑动关闭
  for (const sb of Object.values(SIDEBARS)) {
    const el = $(sb.id);
    let startX = null, startY = 0;
    el.addEventListener('touchstart', (e) => {
      if (!el.classList.contains('drawer-open') || e.touches.length !== 1) { startX = null; return; }
      startX = e.touches[0].clientX; startY = e.touches[0].clientY;
    }, { passive: true });
    el.addEventListener('touchend', (e) => {
      if (startX === null) return;
      const t = e.changedTouches[0];
      const dx = t.clientX - startX, dy = t.clientY - startY;
      startX = null;
      if (dx < -60 && Math.abs(dx) > Math.abs(dy) * 1.5) closeDrawer();
    }, { passive: true });
  }
  // 桌面端：拖侧栏右边缘调宽窄，每个侧栏各自记住（side-resize.js；「个性化」里一键恢复默认）
  SR.initSideResize(Object.values(SIDEBARS).map((s) => s.id));

  $('profileSidebarCollapse').addEventListener('click', () => toggleSidebar('profile'));
  $('profileSidebarReopen').addEventListener('click', () => toggleSidebar('profile'));

  // 「空间站资产」分组可折叠，状态持久化
  const setStationGroup = (open) => {
    $('stationGroup').classList.toggle('expanded', open);
    $('stationGroupToggle').setAttribute('aria-expanded', String(open));
    store.set('eve-station-group-open', open ? '1' : '0');
  };
  setStationGroup(store.get('eve-station-group-open') !== '0');
  $('stationGroupToggle').addEventListener('click', () => setStationGroup(!$('stationGroup').classList.contains('expanded')));

  $('profileNav').addEventListener('click', (event) => {
    const station = event.target.closest('[data-station-id]');
    const link = event.target.closest('[data-profile]');
    if (!link) return;
    switchProfileTab(link.dataset.profile, station?.dataset.stationId);
    if (MOBILE_QUERY.matches) closeDrawer();
  });

  // 资产总估值表：点击空间站进入该站；空间站页的返回按钮
  const openFromData = (target) => {
    const row = target.closest('[data-open-station]');
    if (row) { switchProfileTab('assets', row.dataset.openStation); return true; }
    if (target.closest('[data-back-assets]')) { switchProfileTab('assets'); return true; }
    const contract = target.closest('[data-contract-id]');
    if (contract) { openContract(Number(contract.dataset.contractId)); return true; }
    if (target.closest('[data-back-contracts]')) { openContract(null); return true; }
    const dyn = target.closest('[data-dyn]');
    if (dyn) { const [t, i] = dyn.dataset.dyn.split(':').map(Number); openDynamicItem(t, i); return true; }
    const gc = target.closest('[data-game-contract]');
    if (gc) { gameActions.contract(Number(gc.dataset.gameContract)); return true; }
    if (target.closest('[data-esi-rebind]')) { openEsiModal(); return true; }
    const combatFilter = target.closest('[data-combat-filter]');
    if (combatFilter) { state.combatFilter = combatFilter.dataset.combatFilter; renderProfileTab('combat'); return true; }
    const ctype = target.closest('[data-ctype]');
    if (ctype) { state.contractView.type = ctype.dataset.ctype; renderProfileTab('contracts'); return true; }
    return false;
  };
  $('profileData').addEventListener('click', (event) => openFromData(event.target));
  $('profileData').addEventListener('keydown', (event) => {
    if ((event.key === 'Enter' || event.key === ' ') && event.target.matches('[data-open-station], [data-contract-id]')) {
      event.preventDefault();
      openFromData(event.target);
    }
  });

  // 搜索
  const searchInput = $('itemSearch');
  const runSearch = debounce(() => {
    state.searchQuery = searchInput.value.trim();
    if (state.searchQuery) switchSidebarTab('catalog');
    renderCatalog();
  }, 150);
  searchInput.addEventListener('input', runSearch);
  searchInput.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (searchInput.value) {
        searchInput.value = '';
        state.searchQuery = '';
        renderCatalog();
      } else {
        searchInput.blur();
        closeDrawer();
      }
      event.preventDefault();
    } else if (event.key === 'ArrowDown') {
      $('catalogTree').querySelector('.item-btn, .category-header')?.focus();
      event.preventDefault();
    } else if (event.key === 'Enter') {
      const first = $('catalogTree').querySelector('.item-btn');
      if (first && state.searchQuery) first.click();
      event.preventDefault();
    }
  });

  // 侧栏标签
  $$('#sidebar .sidebar-tabs .tab-btn').forEach((btn) => btn.addEventListener('click', () => switchSidebarTab(btn.dataset.tab)));

  $('watchBoardBtn').addEventListener('click', () => openWatch());
  $('favBoardBtn')?.addEventListener('click', () => openWatch());
  $('emptyArbBtn').addEventListener('click', () => openArb());
  if (REGIONS.length < 2) { $('emptyArbBtn').hidden = true; $('navArbBtn').hidden = true; }
  $('collapseAllBtn').addEventListener('click', () => {
    $('catalogTree').querySelectorAll('.category.expanded').forEach((el) => setCategoryExpanded(el, false));
  });

  // 目录树、收藏、最近：统一事件委托
  $('catalogTree').addEventListener('click', onListClick);
  $('favoritesList').addEventListener('click', onFavClick);
  initFavDrag();
  $('recentList').addEventListener('click', onListClick);
  $('quickPicks').addEventListener('click', onListClick);
  $('catalogTree').addEventListener('keydown', onTreeKeydown);
}

function switchSidebarTab(tab) {
  $$('#sidebar .sidebar-tabs .tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  $$('#sidebar .sidebar-content .tab-pane').forEach((pane) => pane.classList.toggle('active', pane.id === `${tab}Pane`));
  $('catalogToolbar').hidden = tab !== 'catalog';
  if (tab === 'favorites') renderFavorites();
  if (tab === 'recent') renderRecent();
}

function onListClick(event) {
  const remove = event.target.closest('[data-unfav]');
  if (remove) {
    event.stopPropagation();
    toggleFavorite(Number(remove.dataset.unfav));
    return;
  }
  const header = event.target.closest('.category-header');
  if (header) {
    const category = header.parentElement;
    setCategoryExpanded(category, !category.classList.contains('expanded'));
    return;
  }
  const item = event.target.closest('[data-type-id]');
  if (item) {
    selectItem(Number(item.dataset.typeId));
    if (MOBILE_QUERY.matches) closeDrawer();
  }
}

// 目录树键盘导航：↑↓ 在可见项间移动，→ 展开，← 收起/回到父级
function onTreeKeydown(event) {
  const current = event.target.closest('.item-btn, .category-header');
  if (!current) return;
  const visible = [...$('catalogTree').querySelectorAll('.item-btn, .category-header')].filter((el) => el.offsetParent !== null);
  const index = visible.indexOf(current);
  const isHeader = current.classList.contains('category-header');
  const category = isHeader ? current.parentElement : null;
  switch (event.key) {
    case 'ArrowDown': visible[index + 1]?.focus(); break;
    case 'ArrowUp':
      if (index === 0) $('itemSearch').focus(); else visible[index - 1]?.focus();
      break;
    case 'ArrowRight':
      if (category && !category.classList.contains('expanded')) setCategoryExpanded(category, true);
      else visible[index + 1]?.focus();
      break;
    case 'ArrowLeft':
      if (category?.classList.contains('expanded')) setCategoryExpanded(category, false);
      else current.closest('.category-items')?.parentElement.querySelector(':scope > .category-header')?.focus();
      break;
    default: return;
  }
  event.preventDefault();
}

// ===== 目录加载 =====
async function loadCatalog() {
  try {
    if (ECHOES) state.catalog = await echoesCatalog();
    else {
      const response = await fetch('./catalog.json?v=v2r7');
      if (!response.ok) throw new Error('HTTP ' + response.status);
      state.catalog = await response.json();
      mergeServerCatalog((await serverExtra())?.catalog);
    }
    buildCatalogIndex();
    renderCatalog();
    renderQuickPicks();
    renderFavorites();
    renderRecent();
    $('catalogHint').textContent = `${state.catalog.groups.length.toLocaleString()} 个分类 · ${state.typeIndex.size.toLocaleString()} 个物品`;
  } catch (error) {
    console.error('加载目录失败:', error);
    $('catalogHint').textContent = '目录加载失败';
    $('catalogTree').innerHTML = '<div class="empty-state"><p>目录加载失败：' + esc(error.message) + '</p><button class="btn" id="retryCatalog">重试</button></div>';
    $('retryCatalog').addEventListener('click', () => {
      $('catalogTree').innerHTML = '<div class="skeleton-list"><i></i><i></i><i></i><i></i></div>';
      loadCatalog();
    });
  }
}

// 手游的物品目录：游戏里的市场分组（按游戏里的顺序，不按名称排），技能没有市场分组，按技能分组另挂一个「技能」；
// 每个物品带上另外两种叫法（英文 / 国际服 / 国服），搜索三种都能搜
async function echoesCatalog() {
  const { data } = await (await loadFittingModule()).fitData();
  const groups = [];
  const alt = (t) => [...new Set([t.en, ...(t.raw?.n || [])].filter((n) => n && n !== t.name))];
  const item = (t) => ({ id: t.id, name: t.name, alt: alt(t) });
  for (const m of data.markets.values()) groups.push({ id: m.id, name: m.name, parentId: m.parent || 0, order: m.id, types: m.types.map(item) });
  const skillRoot = { id: -49, name: '技能', parentId: 0, order: 1e12, types: [] };
  const byGroup = new Map();
  for (const t of data.skills) {
    if (!byGroup.has(t.group)) byGroup.set(t.group, { id: -t.group, name: data.groups.get(t.group)?.name || String(t.group), parentId: -49, order: t.group, types: [] });
    byGroup.get(t.group).types.push(item(t));
  }
  groups.push(skillRoot, ...byGroup.values());
  return { source: 'echoes', groups };
}

// 国服独有物品：新的市场分组直接加入；已有分组（merge）只追加物品
function mergeServerCatalog(extra) {
  if (!extra) return;
  const byId = new Map(state.catalog.groups.map((g) => [g.id, g]));
  for (const g of extra.groups) {
    const have = byId.get(g.id);
    if (!have) { const { merge, ...rest } = g; state.catalog.groups.push(rest); byId.set(g.id, rest); continue; }
    const ids = new Set(have.types.map((t) => t.id));
    have.types.push(...g.types.filter((t) => !ids.has(t.id)));
  }
}

// 一次性建立父子关系与物品索引，避免渲染时对 2000+ 分类反复 filter
function buildCatalogIndex() {
  const byName = (a, b) => a.name.localeCompare(b.name, 'zh-CN');
  state.catalog.groups.forEach((group) => {
    state.categories.set(group.id, group);
    const parent = group.parentId || 0;
    if (!state.childGroups.has(parent)) state.childGroups.set(parent, []);
    state.childGroups.get(parent).push(group);
    group.types.forEach((type) => state.typeIndex.set(type.id, { type, groupId: group.id }));
  });
  state.childGroups.forEach((list) => list.sort((a, b) => (a.order != null && b.order != null ? a.order - b.order : byName(a, b))));
  // 递归统计每个分类（含子分类）下的物品总数
  const countOf = (group) => {
    if (group.total !== undefined) return group.total;
    const kids = state.childGroups.get(group.id) || [];
    group.total = group.types.length + kids.reduce((sum, child) => sum + countOf(child), 0);
    // 分类图标：没有官方分类图标接口，用分类（含子分类）里物品 ID 最小的那个物品的图标（一般是最早、最典型的那件）
    group.icon = Math.min(...group.types.map((t) => t.id).filter(treeIconUrl), ...kids.map((c) => c.icon || Infinity));
    if (!Number.isFinite(group.icon)) group.icon = 0;
    return group.total;
  };
  state.catalog.groups.forEach(countOf);
}

function renderCatalog() {
  const container = $('catalogTree');
  if (!state.catalog) return;
  if (state.searchQuery) {
    renderSearchResults(container);
    return;
  }
  const roots = state.childGroups.get(0) || [];
  container.innerHTML = roots.map((group) => renderCategoryShell(group)).join('') || '<div class="empty-state"><p>暂无分类数据</p></div>';
  if (state.selectedItem) revealInTree(state.selectedItem.id, false);
}

// 只渲染分类外壳，子节点在展开时才生成，首屏 DOM 从上万节点降到十几个
function renderCategoryShell(group) {
  if (!group.total) return '';
  return `<div class="category" data-id="${group.id}" role="treeitem" aria-expanded="false">
      <button class="category-header" type="button">
        ${ICONS.chevron}
        ${group.icon ? `<img class="tree-icon tree-cat-icon" src="${treeIconUrl(group.icon)}" alt="" loading="lazy" width="20" height="20">` : ''}
        <span class="category-name">${esc(group.name)}</span>
        <span class="category-count">${group.total}</span>
      </button>
      <div class="category-items" role="group"></div>
    </div>`;
}

function setCategoryExpanded(category, expanded) {
  const items = category.querySelector(':scope > .category-items');
  if (expanded && !items.dataset.rendered) {
    const group = state.categories.get(Number(category.dataset.id));
    const children = state.childGroups.get(group.id) || [];
    items.innerHTML = children.map(renderCategoryShell).join('') +
      [...group.types].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')).map((type) => renderItem(type)).join('');
    items.dataset.rendered = '1';
  }
  category.classList.toggle('expanded', expanded);
  category.setAttribute('aria-expanded', String(expanded));
}

function renderItem(type, extra = '') {
  const active = state.selectedItem?.id === type.id ? ' active' : '';
  return `<button class="item-btn${active}" type="button" data-type-id="${type.id}" title="${esc(type.name)} · Type ${type.id}">
      ${treeIconUrl(type.id) ? `<img class="tree-icon" src="${treeIconUrl(type.id)}" alt="" loading="lazy" width="20" height="20">` : '<span class="tree-icon"></span>'}
      <span class="item-name">${extra || esc(type.name)}</span>
    </button>`;
}

// 展开目录树中物品所在的分类路径并滚动到可见
function revealInTree(typeId, scroll = true) {
  if (state.searchQuery) return;
  const entry = state.typeIndex.get(typeId);
  if (!entry) return;
  const chain = [];
  let group = state.categories.get(entry.groupId);
  while (group) {
    chain.unshift(group.id);
    group = group.parentId ? state.categories.get(group.parentId) : null;
  }
  let scope = $('catalogTree');
  for (const id of chain) {
    const category = scope.querySelector(`:scope > .category[data-id="${id}"], :scope > .category-items > .category[data-id="${id}"]`);
    if (!category) return;
    setCategoryExpanded(category, true);
    scope = category.querySelector(':scope > .category-items');
  }
  const btn = scope.querySelector(`:scope > .item-btn[data-type-id="${typeId}"]`);
  if (btn) {
    btn.classList.add('active');
    if (scroll) btn.scrollIntoView({ block: 'nearest' });
  }
}

function highlight(text, query) {
  const lower = text.toLowerCase();
  const at = lower.indexOf(query);
  if (at < 0 || !query) return esc(text);
  return esc(text.slice(0, at)) + '<mark>' + esc(text.slice(at, at + query.length)) + '</mark>' + esc(text.slice(at + query.length));
}

// 分类的上级路径（不含自己）：「舰船 / 护卫舰 / 标准护卫舰」
function groupPath(group) {
  const names = [];
  for (let g = group.parentId ? state.categories.get(group.parentId) : null; g; g = g.parentId ? state.categories.get(g.parentId) : null) names.unshift(g.name);
  return names.join(' / ');
}

// 搜索：物品名 / 物品 ID，以及分类名 —— 名字匹配的分类单独列在最上面（可展开），分类（含任一上级分类）匹配的物品也列出
function renderSearchResults(container) {
  const query = state.searchQuery.toLowerCase();
  const idQuery = /^\d+$/.test(query) ? Number(query) : null;
  const results = [];
  // 名字匹配的分类：完全相同 > 开头相同 > 包含；同分时层级浅的、物品多的在前
  const catHits = [];
  const hitCat = new Map();   // 分类 ID → 自己或上级是否匹配
  const catMatch = (g) => {
    if (hitCat.has(g.id)) return hitCat.get(g.id);
    const own = g.name.toLowerCase().includes(query);
    const up = g.parentId && state.categories.has(g.parentId) ? catMatch(state.categories.get(g.parentId)) : false;
    hitCat.set(g.id, own || up);
    return own || up;
  };
  if (idQuery === null) state.catalog.groups.forEach((g) => {
    const n = g.name.toLowerCase();
    if (!g.total || !n.includes(query)) return;
    const path = groupPath(g);
    catHits.push({ g, score: n === query ? 0 : n.startsWith(query) ? 1 : 2, depth: path ? path.split(' / ').length : 0, path });
  });
  // 同分：层级浅的在前，再按上级路径（「舰船」排在「舰船涂装」前），最后物品多的在前
  catHits.sort((a, b) => a.score - b.score || a.depth - b.depth || a.path.localeCompare(b.path, 'zh-CN') || b.g.total - a.g.total);
  state.catalog.groups.forEach((group) => {
    const groupHit = idQuery === null && catMatch(group);
    group.types.forEach((type) => {
      const names = type.alt?.length ? [type.name, ...type.alt].map((n) => n.toLowerCase()) : [type.name.toLowerCase()];
      let score = -1;
      if (idQuery !== null && type.id === idQuery) score = 0;
      else if (names.includes(query)) score = 1;
      else if (names.some((n) => n.startsWith(query))) score = 2;
      else if (names.some((n) => n.includes(query))) score = 3;
      else if (groupHit) score = 4;
      if (score >= 0) results.push({ type, group, score });
    });
  });

  if (!results.length && !catHits.length) {
    container.innerHTML = '<div class="empty-state"><p>未找到 “' + esc(state.searchQuery) + '”</p></div>';
    return;
  }
  results.sort((a, b) => a.score - b.score || a.type.name.length - b.type.name.length || a.type.name.localeCompare(b.type.name, 'zh-CN'));
  const limit = 200, catLimit = 12;
  const cats = catHits.slice(0, catLimit).map(({ g }) => {
    const path = groupPath(g);
    return `<div class="category search-cat" data-id="${g.id}" role="treeitem" aria-expanded="false">
      <button class="category-header" type="button" title="${esc(path ? path + ' / ' + g.name : g.name)}">
        ${ICONS.chevron}
        ${g.icon ? `<img class="tree-icon tree-cat-icon" src="${treeIconUrl(g.icon)}" alt="" loading="lazy" width="20" height="20">` : ''}
        <span class="hit-text"><span class="category-name">${highlight(g.name, query)}</span>${path ? `<span class="item-sub">${esc(path)}</span>` : ''}</span>
        <span class="category-count">${g.total}</span>
      </button>
      <div class="category-items" role="group"></div>
    </div>`;
  }).join('');
  container.innerHTML = (catHits.length ? `<div class="search-summary">分类 ${catHits.length.toLocaleString()} 个${catHits.length > catLimit ? `，显示前 ${catLimit} 个` : ''}（点开查看分类里的物品）</div>${cats}` : '') +
    (results.length ? `<div class="search-summary">物品 ${results.length.toLocaleString()} 项${results.length > limit ? `，显示前 ${limit} 项` : ''}</div>` : '') +
    results.slice(0, limit).map(({ type, group }) => {
      const active = state.selectedItem?.id === type.id ? ' active' : '';
      return `<button class="item-btn search-hit${active}" type="button" data-type-id="${type.id}" title="${esc(type.name)} · Type ${type.id}">
          <img src="${typeImg(type.id)}" alt="" loading="lazy" width="24" height="24">
          <span class="hit-text">
            <span class="item-name">${highlight(type.name, query)}</span>
            <span class="item-sub">${highlight(group.name, query)}</span>
          </span>
        </button>`;
    }).join('');
}

// ===== 收藏 / 最近浏览 =====
function isFavorite(typeId) {
  return state.favorites.includes(typeId);
}

function toggleFavorite(typeId) {
  if (isFavorite(typeId)) {
    state.favorites = state.favorites.filter((id) => id !== typeId);
    if (state.favDirs.of[typeId]) { delete state.favDirs.of[typeId]; saveFavDirs(); }
    showToast('已取消收藏', 'info', 1500);
  } else {
    state.favorites = [typeId, ...state.favorites];
    showToast('已加入收藏', 'success', 1500);
  }
  store.setJSON(GK('eve-favorites'), state.favorites);
  renderFavorites();
  renderQuickPicks();
  updateFavButton();
  const on = isFavorite(typeId);
  document.querySelectorAll(`[data-fav-star="${typeId}"]`).forEach((b) => {
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
    b.title = on ? '取消收藏' : '加入收藏';
  });
}

// 物品名后面的收藏星标（估价、购物车等处用）：点击在全局捕获阶段处理，不触发所在行的其它点击
function favStarHtml(typeId) {
  const id = Number(typeId);
  if (!id) return '';
  const on = isFavorite(id);
  return `<button type="button" class="fav-star${on ? ' on' : ''}" data-fav-star="${id}" title="${on ? '取消收藏' : '加入收藏'}" aria-pressed="${on}" aria-label="收藏">${ICONS.star}</button>`;
}
document.addEventListener('click', (e) => {
  const b = e.target.closest?.('[data-fav-star]');
  if (!b) return;
  e.preventDefault();
  e.stopPropagation();
  toggleFavorite(Number(b.dataset.favStar));
}, true);

// ===== 收藏文件夹（和游戏里的收藏夹一样）：文件夹在上，未分类的物品在下；拖动物品到文件夹，或点物品上的文件夹按钮选 =====
function normFavDirs(d) {
  d = d && typeof d === 'object' ? d : {};
  const folders = Array.isArray(d.folders) ? d.folders.filter((f) => f && f.id && f.name).map((f) => ({ id: String(f.id), name: String(f.name).slice(0, 40), open: f.open !== false })) : [];
  const ids = new Set(folders.map((f) => f.id));
  const of = {};
  if (d.of && typeof d.of === 'object') for (const [k, v] of Object.entries(d.of)) if (ids.has(String(v))) of[k] = String(v);
  return { folders, of };
}
function saveFavDirs() { store.setJSON(GK('eve-fav-folders'), state.favDirs); }
function favDirOf(typeId) { return state.favDirs.of[typeId] || ''; }
function moveFav(typeId, dirId) {
  if (dirId) state.favDirs.of[typeId] = dirId; else delete state.favDirs.of[typeId];
  saveFavDirs();
  renderFavorites();
}
function newFavDir(thenMove) {
  const name = (prompt('文件夹名称', '新文件夹') || '').trim().slice(0, 40);
  if (!name) return;
  const id = 'd' + Date.now().toString(36);
  state.favDirs.folders.push({ id, name, open: true });
  if (thenMove) state.favDirs.of[thenMove] = id;
  saveFavDirs();
  renderFavorites();
}
function closeFavMenu() { $('favoritesList').querySelector('.fav-menu')?.remove(); }
function openFavMenu(btn, typeId) {
  closeFavMenu();
  const cur = favDirOf(typeId);
  const menu = document.createElement('div');
  menu.className = 'fav-menu';
  menu.innerHTML = `<div class="fav-menu-title">移到文件夹</div>
    ${[{ id: '', name: '未分类' }, ...state.favDirs.folders].map((f) => `<button data-fav-to="${esc(f.id)}" data-fav-id="${typeId}"${f.id === cur ? ' class="on"' : ''}>${esc(f.name)}</button>`).join('')}
    <button data-fav-to-new="${typeId}">＋ 新建文件夹</button>`;
  const list = $('favoritesList');
  list.appendChild(menu);
  const r = btn.getBoundingClientRect(), lr = list.getBoundingClientRect();
  menu.style.top = (r.bottom - lr.top + list.scrollTop + 4) + 'px';
  menu.style.right = Math.max(8, lr.right - r.right) + 'px';
}
document.addEventListener('click', (e) => { if (!e.target.closest?.('.fav-menu, [data-fav-move]')) closeFavMenu(); });

function onFavClick(event) {
  const t = (sel) => event.target.closest(sel);
  let el;
  if (t('[data-fav-newdir]')) { newFavDir(); return; }
  if ((el = t('[data-fav-move]'))) { event.stopPropagation(); openFavMenu(el, Number(el.dataset.favMove)); return; }
  if ((el = t('[data-fav-to]'))) { closeFavMenu(); moveFav(Number(el.dataset.favId), el.dataset.favTo); return; }
  if ((el = t('[data-fav-to-new]'))) { closeFavMenu(); newFavDir(Number(el.dataset.favToNew)); return; }
  const dir = t('[data-fav-dir]');
  const f = dir && state.favDirs.folders.find((x) => x.id === dir.dataset.favDir);
  // 文件夹里的物品：复制名称（一行一个，可粘贴到游戏「批量购买」）或全部加入购物车（各 1 个，购物车里再改数量）
  const inDir = () => state.favorites.filter((id) => favDirOf(id) === f.id && state.typeIndex.has(id));
  if (f && t('[data-fav-dir-copy]')) {
    const ids = inDir();
    navigator.clipboard.writeText(ids.map((id) => state.typeIndex.get(id).type.name).join('\n'))
      .then(() => showToast(`已复制 ${ids.length} 种物品的名称`, 'success'))
      .catch(() => manualCopy(ids.map((id) => state.typeIndex.get(id).type.name).join('\n')));
    return;
  }
  if (f && t('[data-fav-dir-cart]')) { addToCart(inDir().map((id) => ({ id, qty: 1 }))); return; }
  if (f && t('[data-fav-dir-rename]')) {
    const name = (prompt('重命名文件夹', f.name) || '').trim().slice(0, 40);
    if (name) { f.name = name; saveFavDirs(); renderFavorites(); }
    return;
  }
  if (f && t('[data-fav-dir-del]')) {
    const n = state.favorites.filter((id) => favDirOf(id) === f.id).length;
    if (n && !confirm(`删除文件夹「${f.name}」？里面的 ${n} 个物品会移到未分类（不会取消收藏）`)) return;
    state.favDirs.folders = state.favDirs.folders.filter((x) => x !== f);
    for (const k of Object.keys(state.favDirs.of)) if (state.favDirs.of[k] === f.id) delete state.favDirs.of[k];
    saveFavDirs();
    renderFavorites();
    return;
  }
  if (f && t('.fav-dir-head')) { f.open = !f.open; saveFavDirs(); renderFavorites(); return; }
  onListClick(event);
}

// 拖动收藏物品到文件夹 / 未分类区域（手机上用物品上的文件夹按钮）
function initFavDrag() {
  const list = $('favoritesList');
  const zone = (e) => e.target.closest('[data-fav-drop]');
  list.addEventListener('dragstart', (e) => {
    const it = e.target.closest('.mini-item[data-type-id]');
    if (!it) return;
    e.dataTransfer.setData('text/x-eve-fav', it.dataset.typeId);
    e.dataTransfer.effectAllowed = 'move';
    list.classList.add('fav-dragging');
  });
  list.addEventListener('dragend', () => { list.classList.remove('fav-dragging'); list.querySelectorAll('.drop-over').forEach((x) => x.classList.remove('drop-over')); });
  list.addEventListener('dragover', (e) => {
    const z = zone(e);
    if (!z || !e.dataTransfer.types.includes('text/x-eve-fav')) return;
    e.preventDefault();
    list.querySelectorAll('.drop-over').forEach((x) => x !== z && x.classList.remove('drop-over'));
    z.classList.add('drop-over');
  });
  list.addEventListener('dragleave', (e) => { const z = zone(e); if (z && !z.contains(e.relatedTarget)) z.classList.remove('drop-over'); });
  list.addEventListener('drop', (e) => {
    const z = zone(e);
    const id = Number(e.dataTransfer.getData('text/x-eve-fav'));
    if (!z || !id) return;
    e.preventDefault();
    const to = z.dataset.favDrop;
    const f = state.favDirs.folders.find((x) => x.id === to);
    if (f) f.open = true;
    moveFav(id, to);
  });
}

function updateFavButton() {
  const btn = $('favToggle');
  const on = state.selectedItem ? isFavorite(state.selectedItem.id) : false;
  btn.classList.toggle('active', on);
  btn.setAttribute('aria-pressed', String(on));
  btn.title = on ? '取消收藏 (F)' : '加入收藏 (F)';
}

function miniItem(typeId, { removable = false, movable = false } = {}) {
  const entry = state.typeIndex.get(typeId);
  if (!entry) return '';
  const group = state.categories.get(entry.groupId);
  const active = state.selectedItem?.id === typeId ? ' active' : '';
  return `<div class="mini-item${active}" data-type-id="${typeId}" role="button" tabindex="0"${movable ? ' draggable="true"' : ''}>
      <img src="${typeImg(typeId)}" alt="" loading="lazy" width="28" height="28">
      <span class="hit-text">
        <span class="item-name">${esc(entry.type.name)}</span>
        <span class="item-sub">${esc(group?.name || '')}</span>
      </span>
      ${movable ? `<button class="mini-remove mini-move" data-fav-move="${typeId}" title="移到文件夹" aria-label="移到文件夹">${ICONS.folder}</button>` : ''}
      ${removable ? `<button class="mini-remove" data-unfav="${typeId}" title="取消收藏" aria-label="取消收藏">${ICONS.close}</button>` : ''}
    </div>`;
}

function renderFavorites() {
  const count = state.favorites.length;
  $('favCount').hidden = !count;
  $('favCount').textContent = count;
  if (!state.catalog) return;
  const { folders } = state.favDirs;
  const known = new Set(folders.map((f) => f.id));
  const item = (id) => miniItem(id, { removable: true, movable: true });
  const loose = state.favorites.filter((id) => !known.has(favDirOf(id)));
  const dirs = folders.map((f) => {
    const ids = state.favorites.filter((id) => favDirOf(id) === f.id);
    return `<div class="fav-dir${f.open ? ' open' : ''}" data-fav-dir="${esc(f.id)}" data-fav-drop="${esc(f.id)}">
      <div class="category-header fav-dir-head" role="button" tabindex="0" aria-expanded="${f.open}">${ICONS.chevron}${ICONS.folder}<span class="category-name">${esc(f.name)}</span>
        <span class="fav-dir-acts">${ids.length ? `<button class="mini-remove" data-fav-dir-copy title="复制物品名称" aria-label="复制物品名称">${ICONS.copy}</button><button class="mini-remove" data-fav-dir-cart title="全部加入购物车" aria-label="全部加入购物车">${ICONS.cart}</button>` : ''}<button class="mini-remove" data-fav-dir-rename title="重命名" aria-label="重命名">${ICONS.edit}</button><button class="mini-remove" data-fav-dir-del title="删除文件夹" aria-label="删除文件夹">${ICONS.close}</button></span><span class="category-count">${ids.length}</span></div>
      ${f.open ? `<div class="fav-dir-items">${ids.map(item).join('') || '<p class="fav-dir-empty">空文件夹，把物品拖到这里</p>'}</div>` : ''}
    </div>`;
  }).join('');
  $('favoritesList').innerHTML = count || folders.length
    ? `<div class="fav-tools"><button class="link-btn" data-fav-newdir>＋ 新建文件夹</button>${folders.length ? '<span class="sidebar-hint">拖动物品到文件夹</span>' : ''}</div>
      ${dirs}<div class="fav-loose" data-fav-drop="">${folders.length && loose.length ? '<div class="fav-loose-title">未分类</div>' : ''}${loose.map(item).join('')}</div>`
    : `<div class="empty-state">${ICONS.star}<p>暂无收藏物品</p></div>`;
}

function renderRecent() {
  if (!state.catalog) return;
  $('recentList').innerHTML = state.recent.length
    ? state.recent.map((id) => miniItem(id)).join('') + '<button class="link-btn clear-recent" id="clearRecent">清空最近浏览</button>'
    : '<div class="empty-state"><p>还没有浏览记录</p></div>';
  $('clearRecent')?.addEventListener('click', () => {
    state.recent = [];
    store.setJSON(GK('eve-recent'), []);
    renderRecent();
  });
}

function pushRecent(typeId) {
  state.recent = [typeId, ...state.recent.filter((id) => id !== typeId)].slice(0, RECENT_LIMIT);
  store.setJSON(GK('eve-recent'), state.recent);
  if ($('recentPane').classList.contains('active')) renderRecent();
}

function renderQuickPicks() {
  if (!state.catalog) return;
  const ids = [...new Set([...state.favorites.slice(0, 6), ...QUICK_PICK_IDS])].filter((id) => state.typeIndex.has(id)).slice(0, 12);
  $('quickPicks').innerHTML = ids.length
    ? '<div class="quick-title">常用物品</div><div class="quick-grid">' + ids.map((id) => {
      const { type } = state.typeIndex.get(id);
      return `<button class="quick-chip" data-type-id="${id}" title="Type ${id}"><img src="${typeImg(id)}" alt="" width="20" height="20" loading="lazy">${esc(type.name)}</button>`;
    }).join('') + '</div>'
    : '';
}

// ===== 物品详情 =====
function setDetailVisible(visible) {
  $('emptyView').hidden = visible;
  $('detailView').hidden = !visible;
  $('arbView').hidden = true;
  $('watchView').hidden = true;
}

// 在倒卖排行里点顶栏「市场中心」：回到市场首页（选择物品的空状态）
function closeArbToCatalog() {
  state.selectedItem = null;
  setDetailVisible(false);
  document.title = 'EVE 市场总览';
  history.pushState(null, '', location.pathname + location.search);
  $('mainContent').scrollTo({ top: 0 });
}

// 一直响到点收到（alert-sound.js）：响着的时候页面顶部一条「收到」，点了停（悬浮窗里也有）；别的标签页在响也显示，点了那边一起停。
// 别的标签页关掉了收不到「停了」，5 分钟后（响铃最长时间）自己消失
let ringRemote = null;
function ringBar() {
  if (ringRemote && Date.now() - ringRemote.at > 5 * 60e3) ringRemote = null;
  const st = SND.ringState() || ringRemote;
  let el = $('ringBar');
  if (!st) { el?.remove(); return; }
  if (!el) {
    el = document.createElement('div');
    el.id = 'ringBar';
    el.className = 'ring-bar';
    el.setAttribute('role', 'alert');
    el.addEventListener('click', (e) => {
      if (!e.target.closest('[data-ring-ack]')) return;
      ringRemote = null;
      SND.stopRing();
      FF.ringAck();
      ringBar();
    });
    document.body.appendChild(el);
    if (ringRemote) setTimeout(ringBar, 5 * 60e3 + 1000);
  }
  el.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>
    <span class="ring-txt"><b>${esc(st.name)}</b><span>提示音响着</span></span><button type="button" class="ring-ack" data-ring-ack translate="no">${window.I18N?.lang === 'en' ? 'Got it' : '收到'}</button>`;
}

// 倒卖排行（#arb）：市场中心里与物品详情并列的一页，所有物品一起比交易中心差价
function openArb({ updateHash = true } = {}) {
  if (REGIONS.length < 2) return;
  if (state.currentView !== 'market') switchView('market');
  $('emptyView').hidden = true;
  $('detailView').hidden = true;
  $('watchView').hidden = true;
  $('arbView').hidden = false;
  $$('[data-type-id].active').forEach((el) => el.classList.remove('active'));
  state.selectedItem = null;
  document.title = '倒卖排行 · EVE 市场总览';
  if (updateHash && location.hash !== '#arb') history.pushState(null, '', '#arb');
  closeDrawer();
  $('mainContent').scrollTo({ top: 0 });
  showHubRank($('arbBody'), $('arbSide'));
}

// 自选看板（#watch）：收藏物品的各交易中心价格与到价提醒（watch-board.js，首次打开或开了后台提醒时加载）
let watchLoading = null;
function loadWatchBoard() {
  if (!watchLoading) watchLoading = import('./watch-board.js?v=v32').then((m) => {
    m.initWatchBoard({
      regions: REGIONS, esc, formatISK, formatPrice, formatNumber, showToast, store, fetchESI, fetchESIPaged,
      isGlobal: (t) => GLOBAL_MARKET_TYPES.has(Number(t)),
      typeName: (id) => state.typeIndex.get(id)?.type.name || 'Type ' + id,
      iconUrl: (id) => typeImg(id),
      openItem: (id) => selectItem(id),
      favorites: () => state.favorites.slice(),
      toggleFavorite,
      isActive: () => state.currentView === 'market' && !$('watchView').hidden,
      openPush: () => openAlertCenter('push')
    });
    const box = $('watchBody');
    box.addEventListener('click', (e) => m.onClick(e, box));
    box.addEventListener('change', (e) => m.onChange(e, box));
    return m;
  }).catch((error) => { watchLoading = null; throw error; });
  return watchLoading;
}
function openWatch({ updateHash = true } = {}) {
  if (state.currentView !== 'market') switchView('market');
  $('emptyView').hidden = true;
  $('detailView').hidden = true;
  $('arbView').hidden = true;
  $('watchView').hidden = false;
  $$('[data-type-id].active').forEach((el) => el.classList.remove('active'));
  state.selectedItem = null;
  document.title = '自选看板 · EVE 市场总览';
  if (updateHash && location.hash !== '#watch') history.pushState(null, '', '#watch');
  closeDrawer();
  $('mainContent').scrollTo({ top: 0 });
  loadWatchBoard().then((m) => m.showWatchBoard($('watchBody'))).catch((e) => { $('watchBody').innerHTML = '<p class="text-muted">自选看板加载失败：' + esc(e.message) + '</p>'; });
}

function renderBreadcrumb(groupId) {
  const parts = [];
  let group = state.categories.get(groupId);
  while (group) {
    parts.unshift(group);
    group = group.parentId ? state.categories.get(group.parentId) : null;
  }
  $('itemBreadcrumb').innerHTML = parts.map((g) => `<span>${esc(g.name)}</span>`).join('<span class="sep">›</span>');
}

async function selectItem(typeId, { updateHash = true } = {}) {
  const entry = state.typeIndex.get(typeId);
  if (!entry) return;
  const category = state.categories.get(entry.groupId);
  const same = state.selectedItem?.id === typeId;
  state.selectedItem = { ...entry.type, categoryId: entry.groupId, categoryName: category.name };
  if (typeId !== PLEX_ID) { $('plexCardCard').hidden = true; $('statsGrid').classList.remove('has-plex'); }   // 一卡价格只有伊甸币有，不等新行情读完

  $$('[data-type-id].active').forEach((el) => el.classList.remove('active'));
  $$(`[data-type-id="${typeId}"]`).forEach((el) => el.classList.add('active'));
  revealInTree(typeId);

  setDetailVisible(true);
  const icon = $('itemIcon');
  icon.classList.remove('broken');
  icon.src = ECHOES ? 'data:,' : typeImg(typeId, 64);
  icon.alt = entry.type.name;
  $('itemName').textContent = entry.type.name;
  $('itemTypeId').textContent = `Type ${typeId}`;
  document.title = `${entry.type.name} · ${ECHOES ? 'EVE 手游资料' : 'EVE 市场总览'}`;
  renderBreadcrumb(entry.groupId);
  syncLossesTab(entry.groupId);
  // 舰船可在装配页打开；公开合同存档三个服都有
  $('fitShipBtn').hidden = rootGroupId(entry.groupId) !== SHIP_ROOT_GROUP;
  $('contractSearchBtn').hidden = !PC_ARCHIVE;
  if (state.contentTab === 'hubs') renderHubCompare($('hubsBody'), typeId);
  updateFavButton();
  pushRecent(typeId);

  if (updateHash) {
    const hash = `#type=${typeId}`;
    if (location.hash !== hash) history.pushState(null, '', hash);
  }
  if (!same) $('mainContent').scrollTo({ top: 0 });
  if (ECHOES) { await renderEchoesItem(typeId); return; }
  await loadMarketData(typeId);
}

// 手游物品资料：装配页物品详情（fitting.js typeDetail）的属性 / 加成 / 技能需求 / 描述，直接放在详情头部下面
// 里面的技能链接在市场目录里打开那个技能，「在装配页查看」打开装配页
function echoesItemBox() {
  let box = $('echoesItem');
  if (box) return box;
  box = document.createElement('div');
  box.id = 'echoesItem';
  box.className = 'fi-pop fi-inline';
  document.querySelector('#detailView .detail-header').after(box);
  box.addEventListener('click', (e) => {
    const tab = e.target.closest('[data-fi-tab]');
    if (tab) { box.querySelectorAll('[data-fi-tab], [data-fi-pane]').forEach((el) => el.classList.toggle('active', (el.dataset.fiTab || el.dataset.fiPane) === tab.dataset.fiTab)); return; }
    const link = e.target.closest('[data-fit-info]');
    if (link) { const id = Number(link.dataset.fitInfo); if (state.typeIndex.has(id)) selectItem(id); return; }
    const fit = e.target.closest('[data-fi-fit]');
    if (fit) loadFittingModule().then((m) => m.openShip(Number(fit.dataset.fiFit))).catch((error) => showToast('装配页加载失败：' + error.message, 'error', 3000));
  });
  return box;
}
async function renderEchoesItem(id) {
  const box = echoesItemBox();
  box.innerHTML = skTitle(12) + skRows(6);
  try {
    const { html } = await (await loadFittingModule()).typeDetail(id, { inline: true });
    if (state.selectedItem?.id === id) box.innerHTML = html;
  } catch (error) {
    if (state.selectedItem?.id === id) box.innerHTML = '<p class="text-muted kb-empty">物品资料读取失败：' + esc(error.message) + '</p>';
  }
}

// ===== 单物品行情窗口（item-pop.js 入口与外壳，item-panel.js 内容在第一次打开时才加载） =====
let itemPanelModule = null;
function initItemPopups() {
  const groupPath = (id) => {
    const e = state.typeIndex.get(id);
    if (!e) return [];
    const root = state.categories.get(rootGroupId(e.groupId)), g = state.categories.get(e.groupId);
    return [...new Set([root?.name, g?.name].filter(Boolean))];
  };
  initItemPop({
    typeName: (id) => state.typeIndex.get(id)?.type.name || 'Type ' + id,
    groupPath, copyText,
    iconUrl: (id, size = 64) => typeImg(id, size),
    openItem: (id) => { switchView('market'); selectItem(id); },
    loadPanel: async () => {
      if (itemPanelModule) return itemPanelModule;
      const m = await import('./item-panel.js?v=4');
      m.initItemPanel({
        esc, formatISK, formatPrice, formatNumber, cssVar, showToast, locationName, resolveStructureNames,
        server: SERVER.id, regions: REGIONS, globalRegion: GLOBAL_MARKET_REGION, isGlobal: (t) => GLOBAL_MARKET_TYPES.has(Number(t)),
        regionOrders, regionHistory, accountToken,
        accounts: () => readEsiAccounts().map((a) => ({ id: a.character_id, name: a.character_name, scopes: Array.isArray(a.scopes) ? a.scopes : String(a.scopes || '').split(/\s+/) })),
        openEsiBind: () => { switchView('profile'); openEsiModal(); },
        typeName: (id) => state.typeIndex.get(id)?.type.name || 'Type ' + id
      });
      itemPanelModule = m;
      return m;
    }
  });
}

// 目录图标：蓝图和反应配方图片服务器只有 /bp 没有 /icon；涂装没有任何图片，用它所属舰船的图标
// （涂装名以舰船名开头，如「霍克级艾玛工业制服涂装」，取最长的匹配；多舰船通用涂装匹配不到，图片加载失败时隐藏）
const BP_ROOT_GROUP = 2, SKIN_ROOT_GROUP = 1954;
let shipNames = null;
function skinShip(name) {
  if (!shipNames) {
    shipNames = [];
    state.typeIndex.forEach(({ type, groupId }) => { if (rootGroupId(groupId) === SHIP_ROOT_GROUP) shipNames.push(type); });
    shipNames.sort((a, b) => b.name.length - a.name.length);
  }
  return shipNames.find((t) => name.startsWith(t.name))?.id || 0;
}
function treeIconUrl(id, size = 32) {
  if (ECHOES) return '';
  const e = state.typeIndex.get(Number(id));
  const root = e && rootGroupId(e.groupId);
  if (root === BP_ROOT_GROUP) return `${IMAGE_BASE}/${id}/bp?size=${size}`;
  if (root === SKIN_ROOT_GROUP) { const ship = skinShip(e.type.name); return ship ? `${IMAGE_BASE}/${ship}/icon?size=${size}` : ''; }
  return `${IMAGE_BASE}/${id}/icon?size=${size}`;
}
// 其它地方的物品图标（详情页头部、搜索结果、收藏 / 最近、常用物品、自选看板、物品弹窗、购物车）：和目录一样蓝图用 /bp、涂装用舰船图标；
// 匹配不到舰船的涂装仍给 /icon（加载失败由各处自己隐藏）
function typeImg(id, size = 32) {
  if (ECHOES) return 'data:,';
  return (state.typeIndex.size && treeIconUrl(id, size)) || `${IMAGE_BASE}/${id}/icon?size=${size}`;
}
// 物品图标加载失败（蓝图没有 /icon，市场目录里没有的蓝图——LP 商店、合同、资产、击杀里的势力蓝图等——事先不知道是蓝图）：
// 全站统一换成 /bp 再试一次；还失败才隐藏目录图标 / 交给各处自己的处理
const ICON_RE = /(\/types\/\d+\/)icon(\?|$)/;
document.addEventListener('error', (e) => {
  const img = e.target;
  if (img?.tagName !== 'IMG') return;
  if (!img.dataset.bpTried && ICON_RE.test(img.src)) {
    img.dataset.bpTried = '1';
    e.stopImmediatePropagation();
    img.classList.remove('broken');
    img.src = img.src.replace(ICON_RE, '$1bp$2');
    return;
  }
  if (img.classList.contains('tree-icon')) img.style.visibility = 'hidden';
}, true);

// 舰船（市场根分类「舰船」）才显示「近期损失」
const SHIP_ROOT_GROUP = ECHOES ? 1000 : 4;   // 手游的「舰船」市场分组是 1000
function rootGroupId(groupId) {
  let group = state.categories.get(groupId);
  while (group?.parentId) group = state.categories.get(group.parentId);
  return group?.id;
}

// 舰船级别（战场统计 zKill 布局排序用）：[排序值, 级别名]。按市场分类第二层排大小，旗舰再按第三层细分；不是舰船返回 null
const SHIP_CLASS_RANK = [1381, 1376, 1382, 1374, 1367, 1372, 1361, 1384, 1815, 1612, 391];
const CAPITAL_RANK = [812, 817, 761, 2271, 1047, 1089, 766];
function shipClass(typeId) {
  const path = [];
  for (let g = state.categories.get(state.typeIndex.get(typeId)?.groupId); g; g = state.categories.get(g.parentId)) path.unshift(g);
  if (path[0]?.id !== SHIP_ROOT_GROUP || !path[1]) return null;
  const rank = SHIP_CLASS_RANK.indexOf(path[1].id);
  const sub = path[1].id === 1381 && path[2] ? CAPITAL_RANK.indexOf(path[2].id) : -1;
  return [(rank < 0 ? SHIP_CLASS_RANK.length : rank) * 10 + (sub < 0 ? 9 : sub), (sub >= 0 ? path[2] : path[1]).name];
}

function syncLossesTab(groupId) {
  const isShip = SERVER.kb && rootGroupId(groupId) === SHIP_ROOT_GROUP;
  $('lossesTab').hidden = !isShip;
  if (!isShip && state.contentTab === 'losses') switchContentTab('orders');
  else if (isShip && state.contentTab === 'losses') renderShipLosses(state.selectedItem.id);
}

// 舰船近期损失：zKillboard 最近 200 次损失，统计常用装配
async function renderShipLosses(typeId) {
  const body = $('lossesBody');
  body.innerHTML = skCards(4, 'station-grid') + skTitle(14) + skRows(6, { img: 24 }) + skTitle(10) + skRows(8);
  try {
    const kb = await loadKillboard();
    const kills = await kb.fetchZkill(`losses/shipTypeID/${typeId}/`);
    if (state.selectedItem?.id !== typeId || state.contentTab !== 'losses') return;
    await Promise.all([kb.prepareKills(kills.slice(0, 50)), kb.prepareFitNames(kills)]);
    if (state.selectedItem?.id !== typeId || state.contentTab !== 'losses') return;
    if (!kills.length) { body.innerHTML = '<p class="text-muted kb-empty">没有近期损失记录</p>'; return; }
    const values = kills.map((k) => k.zkb.totalValue).sort((a, b) => a - b);
    const median = values[Math.floor(values.length / 2)];
    const avg = values.reduce((a, b) => a + b, 0) / values.length;
    const solo = kills.filter((k) => k.zkb.solo).length;
    const span = (new Date(kills[0].killmail_time) - new Date(kills[kills.length - 1].killmail_time)) / 86400e3;
    body.innerHTML =
      '<div class="valuation-grid station-grid">' +
        valuationCard('样本', kills.length + ' 次损失', '最近 ' + Math.max(1, Math.round(span)) + ' 天内') +
        valuationCard('损失价值中位数', formatISK(median) + ' ISK', '', 'is-sell') +
        valuationCard('平均损失价值', formatISK(avg) + ' ISK', '', 'is-order') +
        valuationCard('被单刷击毁', (solo / kills.length * 100).toFixed(0) + '%', solo + ' 次 1v1 损失') +
      '</div>' +
      '<h4 class="info-section-title section-gap">常用装配</h4>' +
      kb.commonFitHtml(kb.commonFit(kills)) +
      '<h4 class="info-section-title section-gap">最近损失</h4><div class="kb-list">' + kb.killTableHtml(kills.slice(0, 50)) + '</div>' +
      '<p class="text-muted valuation-note">数据：zKillboard</p>';
    kb.bindKillClicks(body.querySelector('.kb-list'), kills);
  } catch (error) {
    if (state.selectedItem?.id === typeId) body.innerHTML = '<p class="text-muted kb-empty">读取失败：' + esc(error.message) + '</p>';
  }
}

function setLoading(loading) {
  $('detailView').classList.toggle('is-loading', loading);
  const btn = $('refreshBtn');
  btn.disabled = loading;
  btn.classList.toggle('spinning', loading);
}

// 伊甸币（PLEX）是全服统一市场：ESI 把所有订单与成交历史都归在星域 19000001（GPMR-01），普通星域查不到。
// 订单上的空间站仍是挂单的真实地点，但在任何地方都能直接买卖，所以不分星域、不按交易中心筛选。
const GLOBAL_MARKET_REGION = 19000001;
const GLOBAL_MARKET_TYPES = new Set([44992]);
const PLEX_ID = 44992, PLEX_CARD = 500;   // 一卡 = 500 个伊甸币（PLEX）

// ===== 物品行情缓存与预取 =====
// 每个星域的订单、历史分别按「星域:物品」缓存 5 分钟（ESI 订单本身约 5 分钟更新一次），市场中心、交易中心比价、自选看板共用；刷新按钮强制重读。
// 预取：鼠标在物品上停 120 ms（触屏按下、键盘聚焦）就开始读，点进去时多半已经到了；打开物品后空闲时再取列表里前后相邻的物品。
//   选了星域：预取该星域；全宇宙：只预取五大交易中心所在星域（大部分订单都在这里），点进去先显示这几个星域的结果，其余星域后台补全后再刷新。
//   开着「交易中心比价」标签时，同时预取五个交易中心的数据（hub-compare.js 的 loadHubs，也走这里的缓存）。
const MARKET_TTL = 5 * 60e3;
const MARKET_CACHE_MAX = 800;   // 全宇宙一个物品约 80 条（70 个星域订单 + 12 个历史）
const marketCache = new Map();  // `o|h:${星域}:${物品}` -> { at, promise }
function marketCached(key, make, force) {
  const hit = marketCache.get(key);
  if (!force && hit && Date.now() - hit.at < MARKET_TTL) return hit.promise;
  const promise = make();
  marketCache.delete(key);
  marketCache.set(key, { at: Date.now(), promise });
  promise.catch(() => { if (marketCache.get(key)?.promise === promise) marketCache.delete(key); });
  while (marketCache.size > MARKET_CACHE_MAX) marketCache.delete(marketCache.keys().next().value);
  return promise;
}
// 读到新订单时通知订阅方（倒卖排行：市场中心、交易中心比价读到的新订单直接拿去更新排行）
const ordersListeners = new Set();
const notifyOrders = (typeId, regionId, list) => { for (const fn of ordersListeners) { try { fn(Number(typeId), Number(regionId), list); } catch { /* 订阅方出错不影响行情 */ } } };
const regionOrders = (typeId, regionId, force = false) => marketCached(`o:${regionId}:${typeId}`, () => fetchESIPaged(`/markets/${regionId}/orders/?order_type=all&type_id=${typeId}`).then((list) => {
  notifyOrders(typeId, regionId, list);
  return list;
}), force);
// 交易中心所在星域：一次向本站要 200 种物品的订单放进行情缓存（之后 regionOrders 直接命中），估价、制造、LP 一次查几百种时快很多；
// 本站给不了（还没读好、连不上）就什么也不做，调用方照常逐个查
const HUB_BATCH = 200;
async function prefetchHubOrders(regionId, ids) {
  regionId = Number(regionId);
  if (Date.now() < mirrorOff || !REGIONS.some((r) => r.id === regionId)) return;
  const fresh = (k) => { const h = marketCache.get(k); return h && Date.now() - h.at < MARKET_TTL; };
  const todo = [...new Set(ids.map(Number))].filter((t) => t > 0 && !GLOBAL_MARKET_TYPES.has(t) && !fresh(`o:${regionId}:${t}`)).sort((a, b) => a - b);
  const batches = [];
  for (let i = 0; i < todo.length; i += HUB_BATCH) batches.push(todo.slice(i, i + HUB_BATCH));
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(3, batches.length) }, async () => {
    while (cursor < batches.length && Date.now() >= mirrorOff) {
      const batch = batches[cursor++];
      let data = null;
      try {
        const res = await fetch(`/api/v1/market/orders?server=${SERVER.id}&region=${regionId}&types=${batch.join(',')}`);
        if (res.ok) data = await res.json();
        else if (res.status === 404) mirrorOff = Date.now() + MIRROR_OFF;
      } catch { mirrorOff = Date.now() + MIRROR_OFF; }
      if (!data?.types) return;
      const exp = Date.parse(data.expires || '');
      for (const t of batch) {
        const list = Array.isArray(data.types[t]) ? data.types[t] : [];
        if (exp) Object.defineProperty(list, 'expires', { value: exp });
        const key = `o:${regionId}:${t}`;
        marketCache.delete(key);
        marketCache.set(key, { at: Date.now(), promise: Promise.resolve(list) });
        notifyOrders(t, regionId, list);
      }
      while (marketCache.size > MARKET_CACHE_MAX) marketCache.delete(marketCache.keys().next().value);
    }
  }));
}
// 部分物品没有历史数据会返回 404
const regionHistory = (typeId, regionId, force = false) => marketCached(`h:${regionId}:${typeId}`, () => fetchESI(`/markets/${regionId}/history/?type_id=${typeId}`).catch(() => []), force);
function regionMarket(typeId, regionId, { force = false } = {}) {
  return Promise.all([regionOrders(typeId, regionId, force), regionHistory(typeId, regionId, force)]);
}
function dropMarketCache(typeId) {
  for (const k of [...marketCache.keys()]) if (k.endsWith(':' + typeId)) marketCache.delete(k);
}
function prefetchItem(typeId, { hubs = state.contentTab === 'hubs' } = {}) {
  if (!typeId || !state.typeIndex.has(typeId)) return;
  const global = GLOBAL_MARKET_TYPES.has(typeId);
  const regionId = global ? GLOBAL_MARKET_REGION : state.regionId;
  const ids = regionId ? [regionId] : REGIONS.map((r) => r.id);
  ids.forEach((id) => regionMarket(typeId, id).catch(() => {}));
  if (hubs && !global && REGIONS.length >= 2) loadHubs(typeId).catch(() => {});
}
// 打开物品后：列表里（侧栏目录 / 搜索结果）前后相邻的物品
function prefetchNeighbors(typeId) {
  const el = document.querySelector(`#sidebar .item-btn.active[data-type-id="${typeId}"]`);
  if (!el) return;
  const list = [...el.parentElement.querySelectorAll(':scope > [data-type-id]')];
  const i = list.indexOf(el);
  [list[i + 1], list[i + 2], list[i - 1]].forEach((x) => x && prefetchItem(Number(x.dataset.typeId)));
}
function initItemPrefetch() {
  let timer = 0, cur = 0;
  const idOf = (t) => { const el = t?.closest?.('[data-type-id],[data-hr-open]'); return el ? [Number(el.dataset.typeId || el.dataset.hrOpen), Boolean(el.dataset.hrOpen)] : [0, false]; };
  const arm = (e, delay) => {
    const [id, arb] = idOf(e.target);
    if (!id || id === cur || id === state.selectedItem?.id) return;
    cur = id;
    clearTimeout(timer);
    timer = setTimeout(() => prefetchItem(id, arb ? { hubs: true } : undefined), delay);   // 倒卖排行点进去打开的是比价标签
  };
  document.addEventListener('pointerover', (e) => { if (e.pointerType !== 'touch') arm(e, 120); });
  document.addEventListener('pointerout', (e) => { if (idOf(e.target)[0] === cur && !e.relatedTarget?.closest?.(`[data-type-id="${cur}"],[data-hr-open="${cur}"]`)) { clearTimeout(timer); cur = 0; } });
  document.addEventListener('touchstart', (e) => arm(e, 0), { passive: true });
  document.addEventListener('focusin', (e) => arm(e, 120));
}

async function loadMarketData(typeId, { force = false } = {}) {
  if (ECHOES) return;   // 手游没有行情接口
  // 快速切换物品时丢弃过期结果（已发出的请求读完照样进缓存，全宇宙的其余星域不再继续读）
  const seq = ++state.loadSeq;
  const current = () => seq === state.loadSeq;
  const globalMarket = GLOBAL_MARKET_TYPES.has(Number(typeId));
  state.globalMarket = globalMarket;
  const regionId = globalMarket ? GLOBAL_MARKET_REGION : state.regionId;
  setLoading(true);
  $('updateTag').textContent = '更新中…';

  try {
    // 选了星域：走缓存（悬停 / 相邻物品预取过的直接用）；全宇宙：先显示五大交易中心所在星域，其余星域读完再刷新
    let partial = false;
    const show = (orders, history) => {
      state.orders = (orders || []).slice();   // 后面会并入玩家建筑订单，不改缓存里的数组
      state.history = (history || []).slice().sort((a, b) => new Date(b.date) - new Date(a.date));
      renderStats();
      renderOrders();
      renderHistory();
      if (state.contentTab === 'chart') renderChart();
    };
    const [orders, history] = (regionId ? await regionMarket(typeId, regionId, { force })
      : await fetchUniverseMarket(typeId, {
        force, current,
        onProgress: (done, total) => {
          if (current()) $('updateTag').textContent = partial ? `其余星域读取中 ${done}/${total}` : `更新中… ${done}/${total} 个星域`;
        },
        onPartial: (o, h) => {
          if (!current()) return;
          partial = true;
          show(o, h);
          setLoading(false);
          resolveLocations(topOrders(state.orders)).then(() => { if (current()) renderOrders(); });
        }
      })) || [];
    if (!current()) return;

    show(orders, history);
    $('updateTag').textContent = (globalMarket ? '全服统一市场 · ' : '') + '更新于 ' + new Date().toLocaleTimeString('zh-CN', { hour12: false });
    $('updateTag').title = globalMarket ? '伊甸币全服统一交易：订单不分星域，所列空间站只是挂单地点' : '';
    setLoading(false);
    whenIdle(() => { if (seq === state.loadSeq) prefetchNeighbors(typeId); }, 2000);

    // 地点名称与全服均价不阻塞首屏渲染。全宇宙订单多，只解析最便宜的卖单 / 最高的买单所在地（列表默认按价格排序）
    const named = regionId ? state.orders : topOrders(state.orders);
    resolveLocations(named).then(() => { if (seq === state.loadSeq) renderOrders(); });
    loadStructureOrders(typeId, seq);
    refreshCharJumps().then((changed) => { if (changed && seq === state.loadSeq) renderOrders(); });
    getMarketPriceMap().then(() => { if (seq === state.loadSeq) renderAvgPrice(typeId); });
  } catch (error) {
    if (!current()) return;
    console.error('加载市场数据失败:', error);
    setLoading(false);
    $('updateTag').textContent = '加载失败';
    showToast('数据加载失败：' + error.message, 'error', 4000);
    state.orders = [];
    state.history = [];
    renderStats();
    renderOrders('加载失败');
    renderHistory();
  }
}

// 全宇宙订单多，只解析最便宜的卖单 / 最高的买单所在地（列表默认按价格排序）
function topOrders(orders) {
  return [
    ...orders.filter((o) => !o.is_buy_order).sort((a, b) => a.price - b.price).slice(0, 200),
    ...orders.filter((o) => o.is_buy_order).sort((a, b) => b.price - a.price).slice(0, 200)
  ];
}

// 全宇宙：ESI 订单只能按星域查，逐个星域查询后合并；
// 价格历史取该物品订单最多的 12 个星域按日期汇总（成交量相加，均价按成交量加权，最高 / 最低取极值），其余星域成交很少
// 分两步：先读五大交易中心所在星域（悬停预取过的直接命中缓存）交给 onPartial 先显示，再 10 路并发读其余星域；切换物品后（current() 为假）不再读新的星域
async function fetchUniverseMarket(typeId, { force = false, current = () => true, onProgress = () => {}, onPartial = null } = {}) {
  const regions = (await loadMarketRegions()).map((r) => r.id);
  const first = REGIONS.map((r) => r.id).filter((id) => regions.includes(id));
  const queue = regions.filter((id) => !first.includes(id));
  const byRegion = new Map();
  let done = 0;
  const one = async (id) => {
    const list = await regionOrders(typeId, id, force).catch(() => []);
    if (list.length) byRegion.set(id, list);
    onProgress(++done, regions.length);
  };
  onProgress(0, regions.length);
  await Promise.all(first.map(one));
  if (!current()) return null;
  // 五大交易中心的订单一到就先显示（不等价格历史），这几个星域的历史读完再补上；其余星域全部读完后整体刷新
  let finished = false;
  if (onPartial && queue.length) {
    const hubOrders = new Map(byRegion);
    onPartial([...hubOrders.values()].flat(), null);
    universeResult(typeId, hubOrders, force).then((r) => { if (!finished && current()) onPartial(...r); }).catch(() => {});
  }
  await Promise.all(Array.from({ length: 10 }, async () => {
    while (queue.length && current()) await one(queue.shift());
  }));
  if (!current()) return null;
  const result = await universeResult(typeId, byRegion, force);
  finished = true;
  return result;
}
async function universeResult(typeId, byRegion, force) {
  const orders = [...byRegion.values()].flat();
  const top = [...byRegion].sort((a, b) => b[1].length - a[1].length).slice(0, 12).map(([id]) => id);
  const lists = await Promise.all(top.map((id) => regionHistory(typeId, id, force)));
  const byDate = new Map();
  for (const h of lists.flat()) {
    const d = byDate.get(h.date);
    if (!d) { byDate.set(h.date, { date: h.date, volume: h.volume, order_count: h.order_count, highest: h.highest, lowest: h.lowest, sum: h.average * h.volume }); continue; }
    d.volume += h.volume;
    d.order_count += h.order_count;
    d.highest = Math.max(d.highest, h.highest);
    d.lowest = Math.min(d.lowest, h.lowest);
    d.sum += h.average * h.volume;
  }
  const history = [...byDate.values()].map(({ sum, ...d }) => ({ ...d, average: d.volume ? sum / d.volume : (d.highest + d.lowest) / 2 }));
  return [orders, history];
}

async function resolveLocations(orders) {
  await loadNpcNames();
  const ids = [...new Set(orders.map((o) => o.location_id))].filter((id) => id && !state.locationCache.has(id));
  // NPC 空间站用官方中文名；玩家建筑名称为玩家自定义，公开接口拿不到时显示 ID
  ids.forEach((id) => {
    const official = officialName(id);
    if (official) state.locationCache.set(id, official);
  });
  const structures = ids.filter((id) => id >= 1e12);
  if (structures.length) {
    await resolveStructureNames(structures);
    // 查不到名称时至少显示所在星系（订单里带 system_id）
    const systemOf = new Map(orders.map((o) => [o.location_id, o.system_id]));
    for (const id of structures) {
      const sys = officialName(systemOf.get(id));
      state.locationCache.set(id, structureNameOf(id) || (sys ? sys + ' · 玩家建筑（名称不公开）' : '玩家建筑（名称不公开）'));
    }
  }
  const npc = ids.filter((id) => !state.locationCache.has(id));
  for (let i = 0; i < npc.length; i += 500) {
    try {
      const names = await fetchESI('/universe/names/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(npc.slice(i, i + 500))
      });
      names.forEach((loc) => state.locationCache.set(loc.id, loc.name));
    } catch (error) {
      console.error('解析位置失败:', error);
    }
  }
}

// 角色当前所在星域（绑定 ESI 后点「当前位置」）：选择器里单独一项，不限交易中心，显示整个星域的订单
function locRegion() {
  const loc = store.getJSON(serverKey(LOC_REGION_KEY), null);
  return loc?.id ? { id: loc.id, name: loc.name, hub: null, here: loc.system, loc: true } : null;
}

const UNIVERSE = { id: 0, name: '全宇宙', hub: null, all: true };

// 全部星域（宁静 / 晨曦 70 个、曙光 59 个，含只有玩家建筑市场的 00 星域；虫洞、深渊没有市场）
let marketRegionsPromise = null;
function loadMarketRegions() {
  if (!marketRegionsPromise) {
    marketRegionsPromise = fetch(SERVER.mapData).then((r) => r.json()).then((d) => {
      const used = new Set(d.systems.map((sys) => sys[6]));
      state.marketRegions = d.regions.filter((r) => used.has(r[0])).map((r) => ({ id: r[0], name: r[1] }))
        .sort((a, b) => a.name.localeCompare(b.name, 'zh'));
      return state.marketRegions;
    }).catch((error) => { marketRegionsPromise = null; throw error; });
  }
  return marketRegionsPromise;
}

// ===== 玩家建筑市场（选了具体星域时）=====
// 星域订单接口只含开放公共市场的建筑；其他建筑要用角色授权逐个读 /markets/structures/{id}/
// （esi-markets.structure_markets.v1，且角色要有该建筑的停靠权限，否则 403）。
// 只有铁壁 / 星城（含势力版）能装市场模块。建筑市场接口不分物品，读一次整个建筑缓存 5 分钟，换物品不再请求。
// 预加载：页面空闲时先在后台读好「我的建筑市场」里勾选的建筑（选了具体星域时还有本星域的建筑），之后每 5 分钟后台刷新；
//   过期 30 分钟以内先用旧数据、后台刷新（刷新完通知比价 / 倒卖排行），点进物品或倒卖排行时不用再等整座建筑的订单。
const MARKET_STRUCTURE_TYPES = new Set([35833, 35834, 40340, 47512, 47513, 47514, 47515, 47516]);
const STRUCT_MARKET_SCOPE = 'esi-markets.structure_markets.v1';
const STRUCT_MARKET_TTL = 5 * 60e3;
const STRUCT_MARKET_MAX_PAGES = 50;       // 超过 5 万条订单的大型市场跳过（这类一般是公开市场，订单已在星域订单里）
const STRUCT_MARKET_STALE = 30 * 60e3;    // 过期不到 30 分钟：先用旧数据，后台刷新
const structMarkets = new Map();          // 建筑 ID -> { at, promise, data, refreshing }
const structDataListeners = new Set();    // 后台刷新完一座建筑后通知（参数：建筑 ID）
let publicMarketIds = null;
let systemRegionPromise = null;

function hasScope(token, scope) {
  const list = Array.isArray(token?.scopes) ? token.scopes : String(token?.scopes || '').split(/\s+/);
  return list.includes(scope);
}

// ===== 额外权限（绑定时按需勾选）=====
// 基础权限来自服务器配置；以下功能的权限在绑定框里勾选后追加到授权链接。
// 宁静服：本站在 CCP 开发者后台注册的应用必须也开了这些权限，否则 CCP 会拒绝授权，此时取消勾选即可。
const SCOPE_GROUPS = [
  { id: 'ui', name: '游戏内操作', desc: '设目的地、自动导航、打开游戏窗口', scopes: ['esi-ui.write_waypoint.v1', 'esi-ui.open_window.v1'] },
  { id: 'fatigue', name: '跳跃疲劳', desc: '旗舰跳跃规划读取疲劳', scopes: ['esi-characters.read_fatigue.v1'] },
  { id: 'planets', name: '行星殖民地', desc: '查看我的行星殖民地', scopes: ['esi-planets.manage_planets.v1'] },
  { id: 'research', name: '研究代理人', desc: '查看研究点数', scopes: ['esi-characters.read_agents_research.v1'] },
  { id: 'fleet', name: '舰队', desc: '查看舰队成员（需舰队指挥）', scopes: ['esi-fleets.read_fleet.v1'] },
  // 新权限默认不勾（CCP 后台的应用要先开通，否则授权会被拒）
  { id: 'corpContracts', name: '军团合同', desc: '查看军团合同', scopes: ['esi-contracts.read_corporation_contracts.v1'], optIn: true },
  { id: 'corpBp', name: '军团蓝图', desc: '制造页查看军团机库蓝图（需董事职位）', scopes: ['esi-corporations.read_blueprints.v1'], optIn: true },
  { id: 'mail', name: '游戏邮件', desc: '查看游戏邮件（只读）', scopes: ['esi-mail.read_mail.v1'], optIn: true },
  { id: 'contacts', name: '联系人声望', desc: '击杀、预警、本地等处的玩家显示蓝 / 红声望（个人、军团、联盟联系人）', scopes: ST.SCOPES, optIn: true },
  { id: 'corp', name: '军团管理', desc: '钱包、订单、工业、建筑、资产（需军团职位）',
    scopes: ['esi-characters.read_corporation_roles.v1', 'esi-wallet.read_corporation_wallets.v1', 'esi-markets.read_corporation_orders.v1',
      'esi-industry.read_corporation_jobs.v1', 'esi-corporations.read_structures.v1', 'esi-industry.read_corporation_mining.v1',
      'esi-assets.read_corporation_assets.v1', 'esi-corporations.read_divisions.v1'] },
  // 主权中心 / 天钩接口只有宁静服有；新权限默认不勾（CCP 后台的应用要先开通，否则授权会被拒）
  { id: 'sov', name: '主权设施', desc: '主权中心与天钩（需董事等职位）',
    scopes: ['esi-structures.read_corporation.v1'], tqOnly: true, optIn: true }
].filter((g) => !g.tqOnly || IS_TQ);
const SCOPE_GROUP_KEY = 'eve-esi-scope-groups';
function selectedScopeGroups() {
  const saved = store.get(SCOPE_GROUP_KEY);
  return saved == null ? SCOPE_GROUPS.filter((g) => !g.optIn).map((g) => g.id) : saved.split(',').filter(Boolean);
}
function renderScopeGroups(focus) {
  const chosen = new Set(selectedScopeGroups());
  if (focus) chosen.add(focus);
  $('scopeGroupList').innerHTML = SCOPE_GROUPS.map((g) => `<label class="scope-group${g.id === focus ? ' focus' : ''}">
      <input type="checkbox" value="${g.id}"${chosen.has(g.id) ? ' checked' : ''}><span><b>${esc(g.name)}</b><small>${esc(g.desc)}</small></span></label>`).join('');
  updateScopeGroupCount();
  if (focus) $('scopeGroups').open = true;
}
function updateScopeGroupCount() {
  const n = $('scopeGroupList').querySelectorAll('input:checked').length;
  $('scopeGroupCount').textContent = `已选 ${n} / ${SCOPE_GROUPS.length} 项`;
}
// 登录端不接受的权限：曙光服的网易官方应用不支持蓝图权限（登录后报 invalid_scope）；
// 其他被拒的权限在用户粘贴报错后记下（每个服务器分开），以后生成授权链接时去掉
const SERVER_BAD_SCOPES = { infinity: ['esi-characters.read_blueprints.v1', 'esi-corporations.read_blueprints.v1'] };
const BAD_SCOPE_KEY = 'eve-esi-bad-scopes-' + SERVER.id;
function badScopes() {
  return new Set([...(SERVER_BAD_SCOPES[SERVER.id] || []), ...String(store.get(BAD_SCOPE_KEY) || '').split(',').filter(Boolean)]);
}
// 从报错文字（JSON 或回调地址）里找出被拒的权限并记下；返回权限名或 null
function learnBadScope(text) {
  let raw = String(text || '');
  try { raw = decodeURIComponent(raw.replace(/\+/g, ' ')); } catch { /* 保持原文 */ }
  const m = raw.match(/invalid_scope[\s\S]*?'(esi-[\w.-]+)'/) || raw.match(/'(esi-[\w.-]+)' scope is not valid/);
  if (!m) return null;
  const list = badScopes();
  list.add(m[1]);
  store.set(BAD_SCOPE_KEY, [...list].filter((x) => !(SERVER_BAD_SCOPES[SERVER.id] || []).includes(x)).join(','));
  return m[1];
}
function chosenExtraScopes() {
  const ids = [...$('scopeGroupList').querySelectorAll('input:checked')].map((i) => i.value);
  store.set(SCOPE_GROUP_KEY, ids.join(','));
  return SCOPE_GROUPS.filter((g) => ids.includes(g.id)).flatMap((g) => g.scopes);
}
// 当前角色是否有某组权限
function hasScopeGroup(id) {
  const token = state.esiToken || readEsiToken();
  const g = SCOPE_GROUPS.find((x) => x.id === id);
  return Boolean(token && g && g.scopes.every((sc) => hasScope(token, sc)));
}
// 缺权限时的提示块（按钮打开绑定框并勾上这一组）
function scopeNeededHtml(id, what) {
  const g = SCOPE_GROUPS.find((x) => x.id === id);
  return `<div class="empty-state scope-needed"><p>${esc(what || g.desc)}需要「${esc(g.name)}」权限</p>
    <button class="btn btn-primary" data-scope-rebind="${id}">重新授权</button></div>`;
}
// 手机上侧栏是抽屉：页面空状态里的「打开列表」按钮（data-open-drawer）、市场全屏搜索的「取消」（data-close-drawer）
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-open-drawer]')) openDrawer();
  else if (e.target.closest('[data-close-drawer]')) closeDrawer();
});

document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-scope-rebind]');
  if (b) { if (state.currentView !== 'profile') switchView('profile'); openEsiModal(b.dataset.scopeRebind); }
});

// ===== 游戏内操作（esi-ui.*）：网页上点一下，游戏客户端里生效（角色需在线）=====
async function gameUi(path, params, okText, json) {
  if (!hasScopeGroup('ui')) { openEsiModal('ui'); showToast('需要「游戏内操作」权限', 'error', 4000); return false; }
  try {
    const body = typeof json === 'function' ? await json() : json;
    await esiAuthFetch(path + (params ? '?' + new URLSearchParams(params) : ''),
      body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { method: 'POST' });
    showToast(okText, 'success');
    return true;
  } catch (error) {
    showToast('游戏内操作失败：' + error.message + '（角色需要在线）', 'error', 4000);
    return false;
  }
}
const gameActions = {
  // 设为目的地（clear=true）或添加途经点；id 可以是星系或空间站 / 建筑
  waypoint: (id, { clear = true, first = false, name = '' } = {}) => gameUi('/ui/autopilot/waypoint/',
    { destination_id: id, clear_other_waypoints: clear, add_to_beginning: first }, clear ? `已在游戏里设为目的地${name ? '：' + name : ''}` : `已添加途经点${name ? '：' + name : ''}`),
  // 整条路线写入自动导航：第一个清空原有航点，其余依次追加
  route: async (ids, name = '') => {
    if (!ids.length) return false;
    if (ids.length > 3 && hasScopeGroup('ui')) showToast(`正在写入 ${ids.length} 个航点…`, 'info', 2500);
    for (let i = 0; i < ids.length; i++) {
      if (!hasScopeGroup('ui')) return gameUi('/ui/autopilot/waypoint/', {}, '');
      try {
        await esiAuthFetch('/ui/autopilot/waypoint/?' + new URLSearchParams({ destination_id: ids[i], clear_other_waypoints: i === 0, add_to_beginning: false }), { method: 'POST' });
      } catch (error) { showToast('写入自动导航失败：' + error.message + '（角色需要在线）', 'error', 4000); return false; }
    }
    showToast(`已写入自动导航：${ids.length} 个航点${name ? ' · ' + name : ''}`, 'success');
    return true;
  },
  market: (typeId) => gameUi('/ui/openwindow/marketdetails/', { type_id: typeId }, '已在游戏里打开市场详情'),
  contract: (contractId) => gameUi('/ui/openwindow/contract/', { contract_id: contractId }, '已在游戏里打开合同窗口'),
  info: (targetId) => gameUi('/ui/openwindow/information/', { target_id: targetId }, '已在游戏里打开信息窗口'),
  // 游戏里新建一封邮件（不发送）：标题、正文（游戏邮件的富文本写法）填好，收件人默认是当前绑定的角色自己
  mail: ({ subject, body, to, okText }) => gameUi('/ui/openwindow/newmail/', null, okText || '已在游戏里打开新邮件',
    async () => ({ subject, body, recipients: to || [(await ensureEsiToken()).character_id] }))
};

// 星系 → 星域（map-data.json 与星图共用缓存）
function systemRegions() {
  if (!systemRegionPromise) {
    systemRegionPromise = fetch(SERVER.mapData).then((r) => r.json())
      .then((d) => new Map(d.systems.map((sys) => [sys[0], sys[6]])))
      .catch((error) => { systemRegionPromise = null; throw error; });
  }
  return systemRegionPromise;
}

// 本星域内可能有市场的玩家建筑：公开市场建筑列表 + 本地已知的建筑（资产、订单、跳跃规划搜索过的），按所在星系筛选
async function regionMarketStructures(regionId, onStatus) {
  if (!publicMarketIds) publicMarketIds = fetchESI('/universe/structures/?filter=market').catch(() => { publicMarketIds = null; return []; });
  const [regions, ids] = await Promise.all([systemRegions(), publicMarketIds, loadSharedStructures()]);
  const map = structureNameMap();
  const unknown = ids.filter((id) => !map.has(id));
  if (unknown.length) {
    onStatus(`识别玩家建筑所在星系（${unknown.length} 座，首次较慢）…`);
    await resolveStructureNames(unknown);
  }
  const pub = new Set(ids);
  return [...new Set([...ids, ...map.keys()])].filter((id) => {
    const v = map.get(id);
    return v?.s && regions.get(v.s) === regionId && (pub.has(id) || MARKET_STRUCTURE_TYPES.has(v.t));
  });
}

// 读取一座建筑的全部订单，按物品分组；无权限返回 { denied }，订单太多返回 { tooBig }
function structureMarket(id, maxPages = STRUCT_MARKET_MAX_PAGES) {
  let hit = structMarkets.get(id);
  if (hit?.data?.tooBig && hit.data.pages <= maxPages) hit = null;   // 之前按小上限跳过，这次允许读
  const age = hit ? Date.now() - hit.at : Infinity;
  if (hit && age < STRUCT_MARKET_TTL) return hit.promise;
  if (hit?.data && age < STRUCT_MARKET_STALE) { refreshStructureMarket(id); return Promise.resolve(hit.data); }
  const entry = { at: Date.now() };
  entry.promise = readStructureMarket(id, maxPages).then((data) => { entry.data = data; return data; }).catch((error) => { structMarkets.delete(id); throw error; });
  structMarkets.set(id, entry);
  return entry.promise;
}
// 后台刷新：旧数据照常用，新数据读完才替换（失败就留着旧的，下次再试）
function refreshStructureMarket(id) {
  const hit = structMarkets.get(id);
  if (!hit?.data) return structureMarket(id);
  if (hit.refreshing) return hit.refreshing;
  hit.refreshing = readStructureMarket(id, hit.data.byType ? SM.PICKED_PAGES : STRUCT_MARKET_MAX_PAGES).then((data) => {
    structMarkets.set(id, { at: Date.now(), promise: Promise.resolve(data), data });
    structDataListeners.forEach((fn) => { try { fn(id); } catch { /* 单个监听出错不影响其他 */ } });
    return data;
  }).catch(() => hit.data).finally(() => { hit.refreshing = null; });
  return hit.refreshing;
}
function readStructureMarket(id, maxPages = STRUCT_MARKET_MAX_PAGES) {
  return (async () => {
    const token = await ensureEsiToken();
    const get = (page) => fetch(`${ESI_BASE}/markets/structures/${id}/?datasource=${SERVER.datasource}&page=${page}`, { headers: { Authorization: 'Bearer ' + token.access_token } });
    const first = await get(1);
    if (first.status === 403 || first.status === 404) return { denied: true };
    if (!first.ok) throw new Error('ESI ' + first.status);
    const pages = Number(first.headers.get('X-Pages')) || 1;
    if (pages > maxPages) return { tooBig: true, pages };
    const lists = [await first.json()];
    for (let p = 2; p <= pages; p += 4) {
      const batch = Array.from({ length: Math.min(4, pages - p + 1) }, (_, i) => get(p + i).then((r) => (r.ok ? r.json() : [])));
      lists.push(...await Promise.all(batch));
    }
    const byType = new Map();
    for (const o of lists.flat()) {
      if (!byType.has(o.type_id)) byType.set(o.type_id, []);
      byType.get(o.type_id).push(o);
    }
    return { byType };
  })();
}

// 预加载 / 定时刷新：勾选的建筑 + 当前星域的建筑市场；快过期（剩不到 1 分钟）的后台重读，一次一座，不和页面抢请求
let structPrefetching = null;
function prefetchStructMarkets() {
  if (structPrefetching || document.hidden) return structPrefetching;
  const token = state.esiToken || readEsiToken();
  if (!token?.access_token || !hasScope(token, STRUCT_MARKET_SCOPE)) return null;
  structPrefetching = (async () => {
    const ids = (await SM.enabledStructs()).map((x) => x.id);
    const picked = new Set(ids);
    if (state.regionId) ids.push(...await regionMarketStructures(state.regionId, () => {}).catch(() => []));
    for (const id of new Set(ids)) {
      const hit = structMarkets.get(id);
      const age = hit ? Date.now() - hit.at : Infinity;
      if (hit && !hit.data && age < STRUCT_MARKET_TTL) continue;          // 正在读
      if (hit?.data && (hit.data.denied || (hit.data.tooBig && !(picked.has(id) && hit.data.pages <= SM.PICKED_PAGES)))) continue;    // 没权限 / 太大：后台不重试（403 计入 ESI 错误额度），用到时照旧按缓存时间重读
      if (age < STRUCT_MARKET_TTL - 60e3) continue;
      await (hit?.data && !hit.data.tooBig ? refreshStructureMarket(id) : structureMarket(id, picked.has(id) ? SM.PICKED_PAGES : STRUCT_MARKET_MAX_PAGES)).catch(() => null);
    }
  })().catch(() => {}).finally(() => { structPrefetching = null; });
  return structPrefetching;
}
function startStructPrefetch() {
  whenIdle(() => prefetchStructMarkets(), 4000);
  setInterval(() => prefetchStructMarkets(), 60e3);                       // 每分钟看一次哪些快过期
  document.addEventListener('visibilitychange', () => { if (!document.hidden) prefetchStructMarkets(); });
}

// 选了具体星域（含当前位置）时：把本星域可读的玩家建筑订单并入订单簿（按订单号去重，公开市场建筑的订单本来就在星域订单里）
async function loadStructureOrders(typeId, seq) {
  const note = $('structOrdersNote');
  const show = (text, warn = false) => {
    if (seq !== state.loadSeq) return;
    note.textContent = text;
    note.classList.toggle('warn', warn);
    note.hidden = !text;
  };
  const token = state.esiToken || readEsiToken();
  if (state.globalMarket || !token?.access_token) return show('');   // 全服统一市场的订单已全部在星域订单里
  if (!hasScope(token, STRUCT_MARKET_SCOPE)) return show('玩家建筑订单需「建筑市场」权限，请重新绑定 ESI', true);
  try {
    // 选了星域：本星域的公开 / 已知市场建筑 + 「我的建筑市场」里本星域的；全宇宙：只读「我的建筑市场」（星域太多，不逐个找）
    const mine = await SM.enabledStructs();
    if (seq !== state.loadSeq) return;
    if (!state.regionId && !mine.length) return show('');
    let ids = mine.filter((x) => !state.regionId || x.region === state.regionId).map((x) => x.id);
    if (state.regionId) {
      show('查找本星域的玩家建筑市场…');
      ids = [...new Set([...await regionMarketStructures(state.regionId, show), ...ids])];
    }
    if (seq !== state.loadSeq) return;
    if (!ids.length) return show('本星域没有找到可读取的玩家建筑市场');
    let done = 0;
    const results = [];
    const queue = ids.slice();
    show(`读取玩家建筑订单 0/${ids.length}`);
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (queue.length) {
        const id = queue.shift();
        results.push([id, await structureMarket(id).catch(() => null)]);
        show(`读取玩家建筑订单 ${++done}/${ids.length}`);
      }
    }));
    if (seq !== state.loadSeq) return;
    const known = new Set(state.orders.map((o) => o.order_id));
    const map = structureNameMap();
    let readable = 0, withOrders = 0, added = 0, denied = 0, big = 0, failed = 0;
    for (const [id, r] of results) {
      if (!r) { failed++; continue; }
      if (r.denied) { denied++; continue; }
      if (r.tooBig) { big++; continue; }
      readable++;
      const list = r.byType.get(typeId) || [];
      if (list.length) withOrders++;
      for (const o of list) {
        if (known.has(o.order_id)) continue;
        known.add(o.order_id);
        state.orders.push({ ...o, system_id: map.get(id)?.s });
        added++;
      }
    }
    if (added) {
      renderStats();
      renderOrders();
      resolveLocations(state.orders).then(() => { if (seq === state.loadSeq) renderOrders(); });
    }
    show(`玩家建筑：读取 ${readable} 座市场，${withOrders} 座有本物品订单${added ? `（星域订单之外另有 ${added} 条，已并入）` : ''}`
      + (denied ? `；${denied} 座没有停靠权限` : '') + (big ? `；${big} 座订单过多跳过` : '') + (failed ? `；${failed} 座读取失败` : ''));
    note.insertAdjacentHTML('beforeend', ' · <button class="link-btn" data-struct-manage>管理玩家建筑市场</button>');
  } catch (error) {
    show('读取玩家建筑订单失败：' + error.message, true);
  }
}

function currentRegion() {
  if (state.locMode) return locRegion() || UNIVERSE;
  if (!state.regionId) return UNIVERSE;
  return REGIONS.find((r) => r.id === state.regionId)
    || { id: state.regionId, name: state.marketRegions.find((r) => r.id === state.regionId)?.name || '星域 ' + state.regionId, hub: null };
}

// 「仅交易中心」：全宇宙时为五大交易中心，选了有交易中心的星域时为该交易中心
function sideOrders(isBuy) {
  const region = currentRegion();
  const hubs = region.all ? new Set(REGIONS.map((r) => r.hub.id)) : region.hub ? new Set([region.hub.id]) : null;
  return state.orders.filter((o) => o.is_buy_order === isBuy && (!state.hubOnly || !hubs || state.globalMarket || hubs.has(o.location_id)));
}

// 数值后附带较小的单位；占位符（— / …）不加单位
function setStat(id, text, metaId, meta, unit = 'ISK') {
  const el = $(id);
  if (unit && text !== '—' && text !== '…') el.innerHTML = esc(text) + '<span class="unit">' + esc(unit) + '</span>';
  else el.textContent = text;
  if (metaId) $(metaId).textContent = meta;
}

// 卡片迷你图：values 按时间正序
function renderSparkline(svgId, values, type) {
  const svg = $(svgId);
  if (!svg) return;
  const data = values.filter((v) => Number.isFinite(v));
  if (data.length < 2) { svg.innerHTML = ''; return; }
  const max = Math.max(...data);
  const min = type === 'bar' ? 0 : Math.min(...data);
  const range = max - min || 1;
  const y = (v) => 30 - ((v - min) / range) * 28 - 1;
  if (type === 'bar') {
    const w = 100 / data.length;
    svg.innerHTML = data.map((v, i) => {
      const h = Math.max(1, ((v - min) / range) * 30);
      return `<rect class="spark-bar${i === data.length - 1 ? ' last' : ''}" x="${(i * w + w * 0.15).toFixed(2)}" y="${(30 - h).toFixed(2)}" width="${(w * 0.7).toFixed(2)}" height="${h.toFixed(2)}" rx="0.6"/>`;
    }).join('');
  } else {
    const pts = data.map((v, i) => `${((i / (data.length - 1)) * 100).toFixed(2)},${y(v).toFixed(2)}`);
    svg.innerHTML = `<path class="spark-area" d="M0,30 L${pts.join(' L')} L100,30 Z"/><path class="spark-line" d="M${pts.join(' L')}"/>`;
  }
}

function renderStats() {
  const sells = sideOrders(false);
  const buys = sideOrders(true);
  const minSell = sells.length ? Math.min(...sells.map((o) => o.price)) : null;
  const maxBuy = buys.length ? Math.max(...buys.map((o) => o.price)) : null;
  const sum = (list) => list.reduce((s, o) => s + o.volume_remain, 0);
  // 买卖中间价：（最低卖价 + 最高买价）÷ 2，卖单、买单都有才算
  const mid = minSell !== null && maxBuy !== null ? (minSell + maxBuy) / 2 : null;
  state.bestPrices = { sell: minSell, buy: maxBuy, mid };

  setStat('minSellPrice', minSell === null ? '—' : formatStatPrice(minSell), 'minSellMeta', sells.length ? `${sells.length} 单 · 共 ${formatISK(sum(sells))} 件` : '无卖单');
  setStat('maxBuyPrice', maxBuy === null ? '—' : formatStatPrice(maxBuy), 'maxBuyMeta', buys.length ? `${buys.length} 单 · 共 ${formatISK(sum(buys))} 件` : '无买单');
  $('minSellCard').title = minSell === null ? '' : `${formatPrice(minSell)} ISK · 点击复制`;
  $('maxBuyCard').title = maxBuy === null ? '' : `${formatPrice(maxBuy)} ISK · 点击复制`;
  setStat('midPrice', mid === null ? '—' : formatStatPrice(mid), 'midMeta', mid === null ? '卖单、买单都有才算' : minSell < maxBuy ? '买卖倒挂' : `价差 ${(((minSell - maxBuy) / mid) * 100).toFixed(2)}%`);
  $('midCard').title = mid === null ? '' : `（最低卖价 + 最高买价）÷ 2 = ${formatPrice(mid)} ISK · 点击复制`;
  // 伊甸币（PLEX）：一卡 = 500 个，按最低卖价算，下面是按最高买价卖掉的价
  const plex = state.selectedItem?.id === PLEX_ID;
  $('plexCardCard').hidden = !plex;
  $('statsGrid').classList.toggle('has-plex', plex);
  if (plex) {
    setStat('plexCardPrice', minSell === null ? '—' : formatStatPrice(minSell * PLEX_CARD), 'plexCardMeta', maxBuy === null ? '无买单' : `收单 ${formatStatPrice(maxBuy * PLEX_CARD)}`);
    $('plexCardCard').title = minSell === null ? '' : `${PLEX_CARD} × ${formatPrice(minSell)} = ${formatPrice(minSell * PLEX_CARD)} ISK · 点击复制`;
  }

  if (minSell !== null && maxBuy !== null) {
    const spread = minSell - maxBuy;
    // 税后倒卖利润：挂收单买入付中介费，挂卖单卖出付销售税 + 中介费（技能与税费设置全站共用）
    const f = TF.fees();
    const cost = maxBuy * (1 + f.broker);
    const profit = TF.flipProfit(maxBuy, minSell);
    setStat('spreadValue', (profit > 0 ? '+' : '') + formatStatPrice(profit), 'spreadMeta',
      `利润率 ${((profit / cost) * 100).toFixed(1)}% · ${spread < 0 ? '买卖倒挂' : '价差 ' + formatStatPrice(spread)}`);
    $('spreadValue').classList.toggle('down', profit < 0);
    $('spreadCard').title = `买卖价差 ${formatPrice(spread)} ISK（${((spread / maxBuy) * 100).toFixed(2)}%）\n每件税后利润 ${formatPrice(profit)} ISK\n按 ${formatPrice(maxBuy)} 挂收单买入（+中介费 ${TF.pct2(f.broker)}），按 ${formatPrice(minSell)} 挂卖单卖出（−销售税 ${TF.pct2(f.sales)} −中介费 ${TF.pct2(f.broker)}）\n${TF.skillSummary()} · 点击调整技能与税费`;
  } else {
    setStat('spreadValue', '—', 'spreadMeta', '数据不足');
    $('spreadValue').classList.remove('down');
    $('spreadCard').title = '点击调整技能与税费';
  }

  const recent = state.history.slice(0, 30);
  if (recent.length) {
    const avgVolume = recent.reduce((s, d) => s + d.volume, 0) / recent.length;
    const prev = state.history.slice(30, 60);
    let trend = '';
    if (prev.length) {
      const prevAvg = prev.reduce((s, d) => s + d.average, 0) / prev.length;
      const curAvg = recent.reduce((s, d) => s + d.average, 0) / recent.length;
      const pct = ((curAvg - prevAvg) / prevAvg) * 100;
      trend = ` · 均价${pct >= 0 ? '↑' : '↓'}${Math.abs(pct).toFixed(1)}%`;
    }
    setStat('volumeValue', formatISK(avgVolume), 'volumeMeta', `近 ${recent.length} 天${trend}`, '件');
  } else {
    setStat('volumeValue', '—', 'volumeMeta', '暂无成交记录');
  }
  const chrono = recent.slice().reverse();
  renderSparkline('volumeSpark', chrono.map((d) => d.volume), 'bar');
  renderSparkline('priceSpark', chrono.map((d) => d.average), 'line');
  renderAvgPrice(state.selectedItem?.id);
  renderIndicators(sells, buys, minSell);
}

// 行情指标（近 30 天，按当前市场范围的订单与成交历史）：
//   成交天数 = 30 天里有成交的天数（ESI 不返回没成交的日子）；日均量按 30 天平均
//   价格波动 = 每日均价的标准差 ÷ 平均值；日内振幅 = 每日 (最高 − 最低) ÷ 均价 的平均
//   买卖量比 = 最高收价 10% 以内的收单量 ÷ 最低卖价 10% 以内的卖单量（> 1 收的人多；排除远离市价的挂单）
//   现价偏离 = 最低卖价比 30 天成交均价高 / 低多少；全宇宙范围只看交易中心空间站的订单（偏远空间站的零星低价单不算），
//   全宇宙的历史是多个星域按日合并的，最高 / 最低价来自不同星域，不算日内振幅
//   评级：成交天数 ≥ 25 且波动 < 5% 稳定；≥ 15 天且波动 < 15% 一般；< 8 天冷门；其余波动大
function marketMetrics(history, sells, buys, minSell, merged) {
  const cutoff = Date.now() - 30 * 86400e3;
  const days = history.filter((d) => new Date(d.date).getTime() >= cutoff);
  const vol = days.reduce((t, d) => t + d.volume, 0);
  const avg = vol ? days.reduce((t, d) => t + d.average * d.volume, 0) / vol : null;
  const mean = days.length ? days.reduce((t, d) => t + d.average, 0) / days.length : 0;
  const cv = days.length > 1 && mean ? Math.sqrt(days.reduce((t, d) => t + (d.average - mean) ** 2, 0) / days.length) / mean : null;
  const range = merged ? null : days.length ? days.reduce((t, d) => t + (d.average ? (d.highest - d.lowest) / d.average : 0), 0) / days.length : null;
  const maxBuy = buys.length ? Math.max(...buys.map((o) => o.price)) : null;
  const sq = minSell == null ? 0 : sells.filter((o) => o.price <= minSell * 1.1).reduce((t, o) => t + o.volume_remain, 0);
  const bq = maxBuy == null ? 0 : buys.filter((o) => o.price >= maxBuy * 0.9).reduce((t, o) => t + o.volume_remain, 0);
  const tradeDays = days.length;
  const grade = tradeDays < 8 ? ['冷门', 'cold'] : tradeDays >= 25 && cv != null && cv < 0.05 ? ['稳定', 'good'] : tradeDays >= 15 && cv != null && cv < 0.15 ? ['一般', 'mid'] : ['波动大', 'bad'];
  const sorted = days.map((d) => d.average).filter(Boolean).sort((a, b) => a - b);
  const median = sorted.length ? (sorted.length % 2 ? sorted[(sorted.length - 1) >> 1] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2) : null;
  return { tradeDays, daily: vol / 30, avg, median, cv, range, ratio: sq ? bq / sq : null, dev: avg && minSell != null ? minSell / avg - 1 : null, grade,
    sell5: topPercentAvg(sells, true), buy5: topPercentAvg(buys, false) };
}
// 前 5% 均价（与游戏估价、Janice 等常用口径相同）：按价格从优到劣取订单，直到累计数量达到总挂单量的 5%，求加权均价；不受个别离谱挂单影响
function topPercentAvg(orders, asc, pct = 0.05) {
  if (!orders.length) return null;
  const total = orders.reduce((t, o) => t + o.volume_remain, 0);
  if (!total) return null;
  const want = Math.max(1, total * pct);
  let got = 0, isk = 0;
  for (const o of [...orders].sort((a, b) => (asc ? a.price - b.price : b.price - a.price))) {
    const take = Math.min(o.volume_remain, want - got);
    got += take;
    isk += take * o.price;
    if (got >= want) break;
  }
  return got ? isk / got : null;
}
function renderIndicators(sells, buys, minSell) {
  const box = $('marketIndicators');
  if (!box) return;
  if (!state.history.length && !sells.length && !buys.length) { box.hidden = true; return; }
  const region = currentRegion();
  const merged = region.all && !state.globalMarket;
  let ref = sells, refMin = minSell, refBuys = buys;
  if (merged) {
    const hubs = new Set(REGIONS.map((r) => r.hub.id));
    const hubSells = sells.filter((o) => hubs.has(o.location_id)), hubBuys = buys.filter((o) => hubs.has(o.location_id));
    if (hubSells.length) { ref = hubSells; refMin = Math.min(...hubSells.map((o) => o.price)); }
    if (hubBuys.length) refBuys = hubBuys;
  }
  const m = marketMetrics(state.history, ref, refBuys, refMin, merged);
  const pct = (v, d = 1) => (v == null ? '—' : (v * 100).toFixed(d) + '%');
  const chip = (label, value, title, cls = '') => `<span class="mk-chip ${cls}" title="${esc(title)}"><small>${label}</small><b>${value}</b></span>`;
  box.hidden = false;
  box.innerHTML = chip('评级', m.grade[0], '成交天数 ≥ 25 且价格波动 < 5% 为稳定；≥ 15 天且波动 < 15% 为一般；30 天里不到 8 天有成交为冷门', 'g-' + m.grade[1]) +
    chip('成交天数', `${m.tradeDays} / 30`, '近 30 天里有成交的天数') +
    chip('价格波动', pct(m.cv), '每日均价的标准差 ÷ 平均值，越小越稳') +
    chip('日内振幅', pct(m.range), merged ? '全宇宙的成交历史由多个星域合并，最高 / 最低价来自不同星域，选具体星域后显示' : '每天（最高价 − 最低价）÷ 均价 的平均') +
    chip('买卖量比', m.ratio == null ? '—' : m.ratio.toFixed(2), '最高收价 10% 以内的收单量 ÷ 最低卖价 10% 以内的卖单量；大于 1 说明收的人多') +
    chip('卖单前 5% 均价', m.sell5 == null ? '—' : formatPrice(m.sell5), '最便宜的卖单依次累计到全部卖单数量的 5%，求加权均价（游戏估价常用口径，不受个别低价挂单影响）') +
    chip('收单前 5% 均价', m.buy5 == null ? '—' : formatPrice(m.buy5), '出价最高的收单依次累计到全部收单数量的 5%，求加权均价') +
    chip('30 天中位价', m.median == null ? '—' : formatPrice(m.median), '近 30 天每日成交均价的中位数') +
    chip('现价偏离', m.dev == null ? '—' : (m.dev > 0 ? '+' : '') + pct(m.dev), (merged ? '交易中心最低卖价' : '最低卖价') + '比近 30 天成交均价（' + (m.avg ? formatPrice(m.avg) : '—') + '）高或低多少', m.dev == null ? '' : m.dev > 0.1 ? 'up-warn' : m.dev < -0.1 ? 'down-warn' : '');
}

function renderAvgPrice(typeId) {
  const map = state.marketPriceMap;
  if (!(map instanceof Map)) { setStat('avgPrice', '…', 'avgMeta', '读取中'); return; }
  const price = map.get(Number(typeId));
  setStat('avgPrice', price ? formatStatPrice(price) : '—', 'avgMeta', price ? `${formatPrice(price)} ISK` : '无全服均价');
}

function sortOrders(list, side) {
  let { key, dir } = state.orderSort[side];
  if (key === 'jumps' && !state.jumps) ({ key, dir } = { key: 'price', dir: side === 'sell' ? 'asc' : 'desc' });   // 解绑 ESI 后退回按价格
  const sign = dir === 'asc' ? 1 : -1;
  const best = side === 'sell' ? 1 : -1;
  if (key === 'jumps') {
    // 同样跳数时价格更优的在前；到不了的（虫洞、未知星系）排最后
    const jumps = new Map(list.map((o) => [o, orderJumps(o)]));
    return [...list].sort((a, b) => {
      const ja = jumps.get(a), jb = jumps.get(b);
      if (ja !== jb) return ja === Infinity ? 1 : jb === Infinity ? -1 : (ja - jb) * sign;
      return (a.price - b.price) * best;
    });
  }
  const value = (o) => key === 'total' ? o.price * o.volume_remain : key === 'issued' ? new Date(o.issued).getTime() : o[key];
  return [...list].sort((a, b) => (value(a) - value(b)) * sign);
}

// ===== 距角色跳数（绑定 ESI 时）=====
// 角色位置缓存 1 分钟；星门图来自 map-data.json，从角色所在星系做一次广度优先搜索得到到各星系的最少跳数
const CHAR_LOC_TTL = 60e3;
const charLoc = { key: '', at: 0, promise: null };
let gateGraphPromise = null;

function gateGraph() {
  if (!gateGraphPromise) {
    gateGraphPromise = fetch(SERVER.mapData).then((r) => r.json()).then((d) => {
      const index = new Map(d.systems.map((sys, i) => [sys[0], i]));
      const adj = d.systems.map(() => []);
      for (const [a, b] of d.gates || []) { adj[a].push(b); adj[b].push(a); }
      return { index, adj, systems: d.systems };
    }).catch((error) => { gateGraphPromise = null; throw error; });
  }
  return gateGraphPromise;
}

function bfsJumps(graph, from) {
  const dist = new Int16Array(graph.adj.length).fill(-1);
  const start = graph.index.get(from);
  if (start == null) return dist;
  dist[start] = 0;
  const queue = [start];
  for (let h = 0; h < queue.length; h++) {
    const u = queue[h];
    for (const v of graph.adj[u]) if (dist[v] < 0) { dist[v] = dist[u] + 1; queue.push(v); }
  }
  return dist;
}

function orderJumps(o) {
  const j = state.jumps;
  const i = j && j.index.get(o.system_id);
  const d = i == null ? -1 : j.dist[i];
  return d < 0 ? Infinity : d;
}

// 返回 true 表示跳数有变化，需要重绘订单表
function refreshCharJumps() {
  const token = state.esiToken || readEsiToken();
  if (!token?.access_token) {
    const had = Boolean(state.jumps);
    state.jumps = null;
    return Promise.resolve(had);
  }
  const key = serverKey(String(token.character_id));
  if (charLoc.key === key && (charLoc.promise || Date.now() - charLoc.at < CHAR_LOC_TTL)) return charLoc.promise || Promise.resolve(false);
  charLoc.key = key;
  charLoc.promise = (async () => {
    try {
      const [loc, graph] = await Promise.all([esiAuthFetch('/characters/' + token.character_id + '/location/'), gateGraph()]);
      if (charLoc.key !== key) return false;
      charLoc.at = Date.now();
      if (state.jumps?.key === key && state.jumps.systemId === loc.solar_system_id) return false;
      const i = graph.index.get(loc.solar_system_id);
      state.jumps = { key, systemId: loc.solar_system_id, name: i == null ? '' : graph.systems[i][1], index: graph.index, dist: bfsJumps(graph, loc.solar_system_id) };
      updateJumpsColumn();
      return true;
    } catch (error) {
      // 没有位置权限或请求失败：不显示跳数，1 分钟后再试
      charLoc.at = Date.now();
      const had = Boolean(state.jumps);
      state.jumps = null;
      updateJumpsColumn();
      return had;
    } finally {
      charLoc.promise = null;
    }
  })();
  return charLoc.promise;
}

function updateJumpsColumn() {
  const j = state.jumps;
  document.querySelector('.orders-container')?.classList.toggle('has-jumps', Boolean(j));
  $$('th.col-jumps').forEach((th) => {
    th.title = j ? `到角色所在星系 ${j.name || ''} 的最少星门跳数，点击按由近到远排序` : '';
  });
}

function jumpsCell(o) {
  const d = state.jumps ? orderJumps(o) : null;
  const text = d == null ? '' : d === Infinity ? '—' : d + '<span class="jumps-unit"> 跳</span>';
  const title = d === 0 ? ' title="就在角色所在星系"' : d === Infinity ? ' title="星门无法到达"' : '';
  return `<td class="num col-jumps${d === 0 ? ' is-here' : ''}"${title}>${text}</td>`;
}

// 地点前标注类型：NPC 空间站 / 玩家建筑（玩家建筑 ID ≥ 1e12）
function locationCell(order) {
  const name = state.locationCache.get(order.location_id);
  const isStructure = order.location_id >= 1e12;
  const badge = isStructure ? '<span class="loc-badge is-player">玩家建筑</span>' : '<span class="loc-badge">NPC建筑</span>';
  const label = name ? (isStructure ? name.replace('玩家建筑（名称不公开）', '名称不公开') : name) : '载入中…';
  return `<td class="loc" data-copy="${esc(name || 'ID ' + order.location_id)}" title="${esc(name || 'ID ' + order.location_id)}（点击复制）">${badge}${esc(label)}</td>`;
}

// 买单范围：station / solar_system / region，或数字跳数
function rangeLabel(range) {
  if (/^\d+$/.test(String(range))) return range + ' 跳';
  return zhLabel(ORDER_RANGE_ZH, range, range);
}

function renderOrderTable(side, emptyText) {
  const isBuy = side === 'buy';
  const all = sideOrders(isBuy);
  const list = sortOrders(all, side).slice(0, ORDER_ROW_LIMIT);
  const best = state.bestPrices?.[side];
  $(isBuy ? 'buyCount' : 'sellCount').textContent = all.length;
  $(isBuy ? 'buySubtitle' : 'sellSubtitle').textContent = all.length > ORDER_ROW_LIMIT ? `显示前 ${ORDER_ROW_LIMIT} 单` : '点击行复制价格';
  const body = $(isBuy ? 'buyOrdersBody' : 'sellOrdersBody');
  if (!list.length) {
    body.innerHTML = `<tr class="empty-row"><td colspan="6">${emptyText || (state.hubOnly ? '交易中心无' + (isBuy ? '买单' : '卖单') : '无' + (isBuy ? '买单' : '卖单'))}</td></tr>`;
  } else {
    body.innerHTML = list.map((o) => `<tr data-price="${o.price}"${o.price === best ? ' class="best"' : ''}>
        <td class="num price">${formatPrice(o.price)}</td>
        <td class="num" data-copy="${o.volume_remain}" title="点击复制数量">${formatNumber(o.volume_remain)}</td>
        <td class="num muted col-total" data-copy="${(o.price * o.volume_remain).toFixed(2)}" title="点击复制订单总价">${formatISK(o.price * o.volume_remain)}</td>
        ${locationCell(o)}
        ${jumpsCell(o)}
        <td class="num muted col-date">${isBuy ? esc(rangeLabel(o.range)) : formatTime(o.issued)}</td>
      </tr>`).join('');
  }
  const unnamed = list.filter((o) => !state.locationCache.has(o.location_id) && !pendingLocations.has(o.location_id));
  if (unnamed.length) {
    unnamed.forEach((o) => pendingLocations.add(o.location_id));
    const seq = state.loadSeq;
    resolveLocations(unnamed).finally(() => {
      unnamed.forEach((o) => pendingLocations.delete(o.location_id));
      if (seq === state.loadSeq) renderOrderTable(side);
    });
  }
  $$(`th.sortable[data-side="${side}"]`).forEach((th) => {
    const active = th.dataset.key === state.orderSort[side].key;
    th.classList.toggle('sorted', active);
    th.dataset.dir = active ? state.orderSort[side].dir : '';
    th.setAttribute('aria-sort', active ? (state.orderSort[side].dir === 'asc' ? 'ascending' : 'descending') : 'none');
  });
}

const pendingLocations = new Set();

function renderOrders(emptyText) {
  renderOrderTable('sell', emptyText);
  renderOrderTable('buy', emptyText);
}

function initOrderTables() {
  $$('th.sortable').forEach((th) => {
    th.tabIndex = 0;
    const sort = () => {
      const side = th.dataset.side;
      const cur = state.orderSort[side];
      if (cur.key === th.dataset.key) cur.dir = cur.dir === 'asc' ? 'desc' : 'asc';
      else state.orderSort[side] = { key: th.dataset.key, dir: (th.dataset.key === 'price' && side === 'sell') || th.dataset.key === 'jumps' ? 'asc' : 'desc' };
      renderOrderTable(side);
    };
    th.addEventListener('click', sort);
    th.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); sort(); } });
  });
  // 其他页面动态生成的可排序表头（制造、LP 商店、击杀成员等）：键盘 Enter / 空格触发点击
  document.addEventListener('keydown', (e) => {
    const th = e.target.closest?.('th.sortable:not([data-side])');
    if (th && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); th.click(); }
  });
  ['sellOrdersBody', 'buyOrdersBody'].forEach((id) => $(id).addEventListener('click', (event) => {
    const row = event.target.closest('tr[data-price]');
    if (!row) return;
    // 带 data-copy 的列（地点 / 数量 / 总价）单独点击复制各自内容，其余位置点击复制价格
    const cell = event.target.closest('td[data-copy]');
    if (cell) {
      const label = cell.classList.contains('loc') ? '地点已复制' : cell.classList.contains('col-total') ? '订单总价已复制' : '数量已复制';
      copyText(cell.dataset.copy, label);
      return;
    }
    copyText(formatPrice(Number(row.dataset.price)).replace(/,/g, ''), '价格已复制');
  }));
  $('minSellCard').addEventListener('click', () => {
    if (state.bestPrices?.sell != null) copyText(state.bestPrices.sell.toFixed(2), '最低卖价已复制');
  });
  $('maxBuyCard').addEventListener('click', () => {
    if (state.bestPrices?.buy != null) copyText(state.bestPrices.buy.toFixed(2), '最高买价已复制');
  });
  $('midCard').addEventListener('click', () => {
    if (state.bestPrices?.mid != null) copyText(state.bestPrices.mid.toFixed(2), '买卖中间价已复制');
  });
  $('plexCardCard').addEventListener('click', () => {
    if (state.bestPrices?.sell != null) copyText((state.bestPrices.sell * PLEX_CARD).toFixed(2), '一卡价格已复制');
  });
  $('spreadCard').addEventListener('click', () => TF.openFeeDialog());

  const hub = $('hubOnly');
  hub.checked = state.hubOnly;
  hub.addEventListener('change', () => {
    state.hubOnly = hub.checked;
    store.set('eve-hub-only-v2', state.hubOnly ? '1' : '0');
    renderStats();
    renderOrders();
  });
}

function historyWindow() {
  return state.history.slice(0, state.chartDays);
}

function renderHistory() {
  const rows = historyWindow();
  $('historyTableBody').innerHTML = rows.length
    ? rows.map((day, i) => {
      const prev = rows[i + 1];
      const dir = prev ? (day.average > prev.average ? 'up' : day.average < prev.average ? 'down' : '') : '';
      return `<tr>
          <td>${formatFullDate(day.date)}</td>
          <td class="num ${dir}">${formatPrice(day.average)}</td>
          <td class="num">${formatPrice(day.highest)}</td>
          <td class="num">${formatPrice(day.lowest)}</td>
          <td class="num">${formatNumber(day.volume)}</td>
          <td class="num">${formatNumber(day.order_count)}</td>
        </tr>`;
    }).join('')
    : '<tr class="empty-row"><td colspan="6">暂无历史数据</td></tr>';
}

// ===== 区域选择 =====
function updateHubLabel() {
  const region = currentRegion();
  $('hubOnlyLabel').textContent = region.all ? '仅五大交易中心' : region.hub ? '仅' + region.hub.name : state.locMode ? '整个星域（当前位置）' : '仅交易中心（本星域未设）';
  $('hubOnly').disabled = !region.all && !region.hub;
}

function renderRegionOptions() {
  const select = $('regionSelect');
  const loc = locRegion();
  const others = state.marketRegions.filter((r) => !REGIONS.some((h) => h.id === r.id));
  // 选中的星域还没载入列表时先补一项，避免显示成别的
  if (state.regionId && !state.locMode && !REGIONS.some((r) => r.id === state.regionId) && !others.some((r) => r.id === state.regionId)) others.unshift(currentRegion());
  select.innerHTML = '<option value="all">全宇宙（所有星域）</option>'
    + (loc ? `<option value="loc">当前位置 · ${esc(loc.name)}（${esc(loc.here || '')}）</option>` : '')
    + `<optgroup label="主要交易中心">${REGIONS.map((r) => `<option value="${r.id}">${esc(r.name)} · ${esc(r.hub.name.split(' ')[0])}</option>`).join('')}</optgroup>`
    + (others.length ? `<optgroup label="其他星域">${others.map((r) => `<option value="${r.id}">${esc(r.name)}</option>`).join('')}</optgroup>` : '');
  select.value = state.locMode ? 'loc' : state.regionId ? String(state.regionId) : 'all';
}

function initRegionSelect() {
  const select = $('regionSelect');
  renderRegionOptions();
  updateHubLabel();
  loadMarketRegions().then(renderRegionOptions).catch(() => {});
  select.addEventListener('change', () => {
    state.locMode = select.value === 'loc';
    state.regionId = state.locMode ? locRegion().id : Number(select.value) || 0;
    store.set(MARKET_REGION_KEY, select.value);
    updateHubLabel();
    if (state.selectedItem) loadMarketData(state.selectedItem.id);
    else whenIdle(() => prefetchStructMarkets());
  });
  $('locRegionBtn').addEventListener('click', useLocationRegion);
  updateLocRegionBtn();
}

// 绑定 ESI 后才显示「当前位置」
function updateLocRegionBtn() {
  const btn = $('locRegionBtn');
  if (btn) btn.hidden = !(state.esiToken || readEsiToken())?.access_token;
}

// 读取角色所在星系 → 星座 → 星域，切换市场到该星域（需要 esi-location.read_location.v1）
async function useLocationRegion() {
  const btn = $('locRegionBtn');
  btn.disabled = true;
  btn.classList.add('spinning');
  try {
    const token = await ensureEsiToken();
    let loc;
    try {
      loc = await esiAuthFetch('/characters/' + token.character_id + '/location/');
    } catch (error) {
      if (error.status === 403 || error.status === 401) throw new Error('当前授权没有位置权限，请在个人中心重新绑定 ESI');
      throw error;
    }
    const sys = await fetchESI(`/universe/systems/${loc.solar_system_id}/?language=zh`);
    const con = await fetchESI(`/universe/constellations/${sys.constellation_id}/`);
    const regionId = con.region_id;
    if (regionId >= 11000000) throw new Error(`${sys.name} 在虫洞里，虫洞没有市场`);
    const name = REGIONS.find((r) => r.id === regionId)?.name || (await fetchESI(`/universe/regions/${regionId}/?language=zh`)).name;
    store.setJSON(serverKey(LOC_REGION_KEY), { id: regionId, name, system: sys.name });
    state.locMode = true;
    state.regionId = regionId;
    store.set(MARKET_REGION_KEY, 'loc');
    renderRegionOptions();
    updateHubLabel();
    showToast(`已切换到 ${name}（${token.character_name || '角色'}在 ${sys.name}）`, 'success', 2600);
    if (state.selectedItem) loadMarketData(state.selectedItem.id);
  } catch (error) {
    showToast('获取当前位置失败：' + error.message, 'error', 4000);
  } finally {
    btn.disabled = false;
    btn.classList.remove('spinning');
  }
}

function refreshCurrent() {
  if (state.selectedItem && !$('refreshBtn').disabled) loadMarketData(state.selectedItem.id, { force: true });
}

function initDetailActions() {
  $('refreshBtn').addEventListener('click', refreshCurrent);
  $('gameMarketBtn').addEventListener('click', () => state.selectedItem && gameActions.market(state.selectedItem.id));
  $('favToggle').addEventListener('click', () => state.selectedItem && toggleFavorite(state.selectedItem.id));
  $('itemTypeId').addEventListener('click', () => state.selectedItem && copyText(state.selectedItem.id, 'Type ID 已复制'));
  $('copyNameBtn').addEventListener('click', () => state.selectedItem && copyText(state.selectedItem.name, '名称已复制'));
  $('itemIcon').addEventListener('error', (e) => e.target.classList.add('broken'));
  // 部分物品（蓝图、技能等）没有图标，隐藏破图
  document.addEventListener('error', (e) => {
    // 部分 NPC 舰船/武器在图片服务器上没有图标
    if (e.target.tagName === 'IMG' && e.target.closest('.search-hit, .mini-item, .quick-chip, .info-icon, .chip, .kb-fit-item, .kb-attacker, .kb-item, .kb-ship, .kb-common-row')) e.target.classList.add('broken');
  }, true);
}

// ===== 内容标签页 =====
function switchContentTab(content) {
  state.contentTab = content;
  store.set('eve-content-tab', content);
  $$('.tabs-header .tab-link').forEach((l) => {
    const active = l.dataset.content === content;
    l.classList.toggle('active', active);
    l.setAttribute('aria-selected', String(active));
  });
  $$('.tabs-content .tab-content').forEach((pane) => pane.classList.toggle('active', pane.id === `${content}Content`));
  $('ordersTools').hidden = content !== 'orders';
  $('rangeTools').hidden = content !== 'chart' && content !== 'history';
  if (content === 'chart') renderChart();
  if (content === 'losses' && state.selectedItem) renderShipLosses(state.selectedItem.id);
  if (content === 'hubs' && state.selectedItem) renderHubCompare($('hubsBody'), state.selectedItem.id);
}

function initContentTabs() {
  $$('.tabs-header .tab-link').forEach((link) => link.addEventListener('click', () => switchContentTab(link.dataset.content)));
  // 「近期损失」只对舰船显示，启动时不恢复到该标签
  if (!['orders', 'chart', 'history', 'hubs'].includes(state.contentTab)) state.contentTab = 'orders';
  if (REGIONS.length < 2) $('hubsTab').hidden = true;
  SM.initStructMarkets({ getToken: ensureEsiToken, readToken: () => state.esiToken || readEsiToken(), hasScope, structureMarket, forgetStructureMarket: (id) => structMarkets.delete(id), structureNameMap, saveStructureNames,
    systemRegions, esc, formatNumber });
  const structs = {
    load: SM.loadEnabledMarkets, quote: SM.structQuote, count: SM.enabledCount, open: SM.openStructManager, on: SM.onStructChange, readable: SM.readableStructs, enable: SM.enableStruct,
    onData: (fn) => structDataListeners.add(fn),
    regionName: (id) => state.marketRegions.find((r) => r.id === id)?.name || REGIONS.find((r) => r.id === id)?.name || ''
  };
  loadMarketRegions().catch(() => {});
  $('structOrdersNote').addEventListener('click', (e) => { if (e.target.closest('[data-struct-manage]')) SM.openStructManager(); });
  // 建筑勾选变化：订单簿重新并入
  // 建筑勾选变化：重新读订单（去掉的建筑订单要从订单簿里拿掉）；对话框里每点一次勾选都会触发，稍等再读
  let structReload = 0;
  SM.onStructChange(() => { clearTimeout(structReload); structReload = setTimeout(() => { if (state.selectedItem?.id) loadMarketData(state.selectedItem.id); prefetchStructMarkets(); }, 800); });
  startStructPrefetch();
  initItemPrefetch();
  initItemPopups();
  initHubCompare({ structs, regionOrders, regionHistory, dropMarket: dropMarketCache, regions: REGIONS, isGlobal: (t) => GLOBAL_MARKET_TYPES.has(Number(t)), fetchESI, fetchESIPaged, esc, formatISK, formatPrice, formatNumber, TF,
    skeleton: () => skTitle(10) + skRows(5) + skTitle(10) + skRows(8), openRank: () => openArb() });
  initHubRank({ myOrders: getMyOrders, structs, quote: SM.structQuote, regionOrders, onOrders: (fn) => ordersListeners.add(fn), esiUrl, showToast, regionList: regionListAll, findSystem: findSystemByName, server: SERVER.id, regions: REGIONS, isGlobal: (t) => GLOBAL_MARKET_TYPES.has(Number(t)), esc, formatISK, formatPrice, formatNumber, TF,
    typeName: (id) => state.typeIndex.get(id)?.type.name || 'Type ' + id,
    category: (id) => { const e = state.typeIndex.get(id); const g = e && state.categories.get(rootGroupId(e.groupId)); return g ? { id: g.id, name: g.name } : null; },
    isShip: (id) => { const e = state.typeIndex.get(id); return Boolean(e && rootGroupId(e.groupId) === SHIP_ROOT_GROUP); },
    iconUrl: (id) => typeImg(id), openItemPop,
    openItem: (id) => { switchContentTab('hubs'); selectItem(id); },
    openSide: () => { if (MOBILE_QUERY.matches) openDrawer(); else if ($('sidebar').classList.contains('collapsed')) toggleSidebar('market'); },
    closeSide: () => { if (MOBILE_QUERY.matches) closeDrawer(); },
    hasEsiToken: () => Boolean((state.esiToken || readEsiToken())?.access_token),
    shipCargo: () => loadFittingModule().then((m) => m.currentShipCargo()) });
  // 用过倒卖排行的浏览器：空闲时先把排行要的数据取好（建筑订单先由 startStructPrefetch 读，排行这里直接用缓存）
  let usedArb = false;
  try { usedArb = Boolean(localStorage.getItem('eve-hub-rank')); } catch { /* 无痕模式 */ }
  if (usedArb && REGIONS.length >= 2) setTimeout(() => whenIdle(() => prefetchHubRank(), 5000), 6000);
  switchContentTab(state.contentTab);

  const seg = $('rangeSeg');
  const syncSeg = () => seg.querySelectorAll('button').forEach((b) => b.classList.toggle('active', Number(b.dataset.days) === state.chartDays));
  syncSeg();
  seg.addEventListener('click', (event) => {
    const btn = event.target.closest('button[data-days]');
    if (!btn) return;
    state.chartDays = Number(btn.dataset.days);
    store.set('eve-chart-days', state.chartDays);
    syncSeg();
    renderHistory();
    if (state.contentTab === 'chart') renderChart();
  });
}

let priceChartInstance = null;

function renderChart() {
  const canvas = $('priceChart');
  if (!canvas) return;
  const rows = historyWindow().slice().reverse(); // 时间正序
  $('chartEmpty').hidden = rows.length > 0;
  if (priceChartInstance) {
    priceChartInstance.destroy();
    priceChartInstance = null;
  }
  if (!rows.length || typeof Chart === 'undefined') {
    if (typeof Chart === 'undefined' && rows.length) {
      $('chartEmpty').hidden = false;
      $('chartEmpty').textContent = '图表库加载失败，请检查网络';
    }
    return;
  }

  const textColor = cssVar('--text-secondary');
  const gridColor = cssVar('--border-primary');
  const accent = cssVar('--accent-primary');
  const buy = cssVar('--buy-color');
  const sell = cssVar('--sell-color');
  const dense = rows.length > 60;

  priceChartInstance = new Chart(canvas, {
    type: 'line',
    data: {
      labels: rows.map((d) => formatDate(d.date)),
      datasets: [
        {
          label: '平均价格', data: rows.map((d) => d.average), borderColor: accent,
          backgroundColor: accent + '22', borderWidth: 2, fill: true, tension: 0.3,
          pointRadius: dense ? 0 : 2, pointHoverRadius: 4, yAxisID: 'y', order: 0
        },
        {
          label: '最高价', data: rows.map((d) => d.highest), borderColor: buy, borderWidth: 1,
          borderDash: [4, 4], fill: false, tension: 0.3, pointRadius: 0, yAxisID: 'y', order: 0
        },
        {
          label: '最低价', data: rows.map((d) => d.lowest), borderColor: sell, borderWidth: 1,
          borderDash: [4, 4], fill: false, tension: 0.3, pointRadius: 0, yAxisID: 'y', order: 0
        },
        {
          label: '成交量', data: rows.map((d) => d.volume), type: 'bar',
          backgroundColor: textColor + '33', borderWidth: 0, yAxisID: 'y1', order: 1
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 250 },
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { position: 'top', align: 'end', labels: { color: textColor, usePointStyle: true, boxWidth: 7, boxHeight: 7, padding: 14, font: { size: 12 } } },
        tooltip: {
          backgroundColor: cssVar('--bg-elevated'), titleColor: cssVar('--text-primary'), bodyColor: textColor,
          borderColor: gridColor, borderWidth: 1, padding: 10,
          callbacks: {
            title: (items) => formatFullDate(rows[items[0].dataIndex].date),
            label: (ctx) => `${ctx.dataset.label}: ${ctx.dataset.yAxisID === 'y1' ? formatNumber(ctx.parsed.y) : formatPrice(ctx.parsed.y) + ' ISK'}`
          }
        }
      },
      scales: {
        x: { grid: { display: false }, ticks: { color: textColor, maxTicksLimit: 10, maxRotation: 0, font: { size: 11 } } },
        y: {
          position: 'left', grid: { color: gridColor },
          ticks: { color: textColor, font: { size: 11 }, callback: (v) => formatISK(v, true) }
        },
        y1: {
          position: 'right', grid: { drawOnChartArea: false }, beginAtZero: true,
          // 成交量柱只占下方约三分之一，避免遮住价格线
          suggestedMax: Math.max(...rows.map((d) => d.volume)) * 3,
          ticks: { color: textColor, font: { size: 11 }, callback: (v) => formatISK(v, true) }
        }
      }
    }
  });
}

// ===== 地址栏 hash：#type=34，支持分享链接与浏览器前进后退 =====
function typeFromHash() {
  const match = location.hash.match(/type=(\d+)/);
  const id = match ? Number(match[1]) : null;
  if (id && isEchoesId(id) !== ECHOES) { switchGame(ECHOES ? 'pc' : 'echoes'); return null; }   // 端游 / 手游的物品链接在另一种模式下打开：切过去（刷新后打开）
  return id;
}

function initHashRouting() {
  initViewHashTracking();
  window.addEventListener('popstate', () => {
    // 后退到 switchView 记下的视图（地址没有别的视图的 hash 时）
    const v = history.state?.view;
    if (v && VIEW_IDS[v] && state.currentView !== v && (!location.hash || ownsHash(v, location.hash))) { switchView(v); return; }
    if (!v && !location.hash && BN.enabled() && state.currentView !== 'market') { switchView('market'); return; }
    // 击杀记录页 / 星图的地址由各自页面处理；从其他页面后退到这些地址时切换过去
    if (location.hash.startsWith('#kb')) { if (state.currentView !== 'kb') switchView('kb'); return; }
    if (location.hash.startsWith('#map')) { if (state.currentView !== 'map') switchView('map'); return; }
    if (location.hash.startsWith('#sim')) { if (state.currentView !== 'sim') switchView('sim'); return; }
    if (location.hash.startsWith('#fly')) { if (state.currentView !== 'pilot') switchView('pilot'); return; }
    if (location.hash.startsWith('#plan')) { openSkillPlan(); return; }
    if (location.hash.startsWith('#fit/sim')) { history.replaceState(null, '', location.pathname + '#sim'); switchView('sim'); return; }
    if (location.hash.startsWith('#fit')) { if (state.currentView !== 'fit') switchView('fit'); return; }
    if (location.hash.startsWith('#pi')) { if (state.currentView !== 'pi') switchView('pi'); return; }
    if (location.hash.startsWith('#ind')) { if (state.currentView !== 'industry') switchView('industry'); else openIndustry(); return; }
    if (location.hash.startsWith('#lp')) { if (state.currentView !== 'lp') switchView('lp'); else openLp(); return; }
    if (location.hash.startsWith('#appr')) { if (state.currentView !== 'appraisal') switchView('appraisal'); return; }
    if (location.hash.startsWith('#courier')) { if (state.currentView !== 'courier') switchView('courier'); return; }
    if (location.hash.startsWith('#contracts')) { if (state.currentView !== 'contracts') switchView('contracts'); return; }
    if (location.hash.startsWith('#war')) { if (state.currentView !== 'war') switchView('war'); return; }
    if (location.hash.startsWith('#sov')) { if (state.currentView !== 'sov') switchView('sov'); else openSov(); return; }
    if (location.hash.startsWith('#abyss')) { if (state.currentView !== 'abyss') switchView('abyss'); else openAbyss(); return; }
    if (location.hash.startsWith('#bazaar')) { if (state.currentView !== 'bazaar') switchView('bazaar'); else openBazaar(); return; }
    if (location.hash.startsWith('#wh')) { if (state.currentView !== 'wh') switchView('wh'); else openWormhole(); return; }
    if (location.hash.startsWith('#plaza')) { if (state.currentView !== 'plaza') switchView('plaza'); else openPlaza(); return; }
    if (location.hash.startsWith('#news')) { if (state.currentView !== 'news') switchView('news'); else openNews(); return; }
    if (location.hash.startsWith('#guide')) { if (state.currentView !== 'guide') switchView('guide'); else openGuides(); return; }
    if (location.hash.startsWith('#ai')) { if (state.currentView !== 'ai') switchView('ai'); return; }
    if (location.hash.startsWith('#arb')) { openArb({ updateHash: false }); return; }
    if (location.hash.startsWith('#watch')) { openWatch({ updateHash: false }); return; }
    const typeId = typeFromHash();
    if (typeId && typeId !== state.selectedItem?.id) {
      switchView('market');
      selectItem(typeId, { updateHash: false });
    } else if (!typeId) {
      state.selectedItem = null;
      setDetailVisible(false);
      document.title = 'EVE 市场总览';
    }
  });
}

// ===== 快捷键帮助 =====
function toggleShortcutHelp(show = $('shortcutModal').hidden) {
  $('shortcutModal').hidden = !show;
}

// ===== 联系作者（右上角「定制」按钮）=====
// 联系方式在这里改：kind 显示名，value 号码 / 地址（留空则不显示），href 可选（点击打开）
const CONTACTS = [
  { kind: 'QQ', value: '282975795' },
  { kind: 'QQ 群', value: '729497969' },
  { kind: '邮箱', value: '282975795@qq.com', href: 'mailto:282975795@qq.com' }
];
let feedbackModule = null;   // feedback.js：「定制」弹窗里的工单（提交 / 我的工单 / 工单管理）
// 最近的脚本错误（附在报错 / 加载慢引导预填的工单里，方便定位）
const recentErrors = [];
const noteError = (msg) => { if (msg && !recentErrors.includes(msg)) { recentErrors.push(String(msg).slice(0, 300)); if (recentErrors.length > 3) recentErrors.shift(); } };
// ResizeObserver 回调里布局又变了时浏览器报的提示，无害（页面照常显示），不记
window.addEventListener('error', (e) => { if (e.message && !/^ResizeObserver loop/.test(e.message)) noteError(e.message + (e.filename ? ` (${e.filename.split('/').pop()}:${e.lineno})` : '')); });
window.addEventListener('unhandledrejection', (e) => noteError(e.reason?.message || String(e.reason || '')));
// 打开「定制 → 提交工单」并预填
function openTicket(kind, text) {
  const extra = recentErrors.length ? (window.I18N?.lang === 'en' ? '\n\nRecent errors:\n' : '\n\n最近的错误：\n') + recentErrors.join('\n') : '';
  toggleContact(true);
  feedbackModule?.then((m) => m.prefill(kind, text + extra)).catch(() => {});
}
// 加载慢引导：页面上的加载占位（骨架屏 / 「读取…」）持续 SLOW_MS 以上仍未消失，右下角提示刷新或提交工单；
// 同一页面关掉后不再提示，加载完成自动收起
const SLOW_MS = 20000;
const slowSeen = new WeakMap();
const slowDismissed = new Set();
function checkSlow() {
  const now = Date.now();
  let oldest = 0;
  for (const el of document.querySelectorAll('.sk, .pi-loading')) {
    if (!el.getClientRects().length || el.closest('[hidden]')) continue;
    if (!slowSeen.has(el)) slowSeen.set(el, now);
    oldest = Math.max(oldest, now - slowSeen.get(el));
  }
  const page = location.hash || '#';
  let guide = $('slowGuide');
  if (oldest < SLOW_MS || slowDismissed.has(page) || document.hidden) { guide?.remove(); return; }
  if (guide) return;
  guide = document.createElement('div');
  guide.id = 'slowGuide';
  guide.className = 'toast persist slow-guide show';
  guide.innerHTML = `${ICONS.info}<span><b>页面加载时间较长</b><small>可能是网络或服务器繁忙。可以刷新重试；一直加载不出来，请提交工单告诉我们。</small></span>
    <span class="slow-guide-acts"><button type="button" class="toast-act" data-slow="reload">刷新</button><button type="button" class="toast-act" data-slow="ticket">提交工单</button>
    <button type="button" class="toast-x" data-slow="close" aria-label="关闭">×</button></span>`;
  guide.addEventListener('click', (e) => {
    const act = e.target.closest('[data-slow]')?.dataset.slow;
    if (!act) return;
    if (act === 'reload') { location.reload(); return; }
    slowDismissed.add(page);
    guide.remove();
    const secs = Math.round(oldest / 1000), at = location.pathname + location.hash;
    if (act === 'ticket') openTicket('bug', window.I18N?.lang === 'en'
      ? `The page did not finish loading (waited over ${secs} s)\nPage: ${at}\nNetwork: ${navigator.onLine ? 'online' : 'offline'}`
      : `页面长时间没有加载出来（等了 ${secs} 秒以上）\n页面：${at}\n网络：${navigator.onLine ? '在线' : '离线'}`);
  });
  $('toastStack').appendChild(guide);
}
setInterval(checkSlow, 3000);
function toggleContact(show = $('contactModal').hidden) {
  $('contactModal').hidden = !show;
  if (!show) return;
  const list = CONTACTS.map((c, i) => ({ ...c, i })).filter((c) => c.value);
  $('contactList').innerHTML = list.length ? list.map((c) => `<div class="contact-item">
      <span class="contact-kind">${esc(c.kind)}</span>
      ${c.href ? `<a class="contact-value notranslate" translate="no" href="${esc(c.href)}" target="_blank" rel="noopener">${esc(c.value)}</a>` : `<b class="contact-value notranslate" translate="no">${esc(c.value)}</b>`}
      <button type="button" class="btn btn-ghost" data-contact-copy="${c.i}">复制</button>
    </div>`).join('') : '<p class="contact-note">联系方式整理中，稍后补上。</p>';
  feedbackModule?.then((m) => m.onOpen()).catch(() => {});
}
// ===== 桌面版 =====
// 左侧菜单分组（按 data-view，倒卖排行用 arb）；没列出的入口（教程、个人中心）放在最下面不分组
const RAIL_GROUPS = [
  ['common', '常用', ['market', 'appraisal', 'fit', 'map', 'kb', 'plaza', 'ai']],
  ['trade', '交易', ['arb', 'contracts', 'courier', 'lp', 'abyss', 'bazaar']],
  ['make', '生产', ['industry', 'pi', 'sov']],
  ['space', '宇宙与战斗', ['sim', 'pilot', 'war', 'wh']]
];
// 桌面版左侧菜单：入口分组、每组可折叠（记在本机）；底部「收起 / 展开」整栏只留图标。返回同步当前页高亮的函数
const RAIL_NARROW = 1100;
function initRail(header, nav) {
  let folded = {};
  try { folded = JSON.parse(localStorage.getItem('eve-rail-fold') || '{}') || {}; } catch { /* 默认全展开 */ }
  const key = (b) => (b.hasAttribute('data-arb') ? 'arb' : b.dataset.view);
  const btns = [...nav.querySelectorAll('.nav-btn')];
  const rest = btns.filter((b) => !RAIL_GROUPS.some(([, , list]) => list.includes(key(b))));
  for (const [id, name, list] of RAIL_GROUPS) {
    const g = document.createElement('div');
    g.className = 'rail-group' + (folded[id] ? ' folded' : '');
    g.dataset.group = id;
    g.innerHTML = `<button type="button" class="rail-group-head" aria-expanded="${!folded[id]}"><span>${name}</span><i class="rail-dot"></i><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button><div class="rail-group-items"></div>`;
    const box = g.lastElementChild;
    for (const k of list) { const b = btns.find((x) => key(x) === k); if (b) box.appendChild(b); }
    if (!box.children.length) continue;   // 手游模式下整组都收起来了
    g.firstElementChild.addEventListener('click', () => {
      const f = g.classList.toggle('folded');
      g.firstElementChild.setAttribute('aria-expanded', String(!f));
      folded[id] = f;
      try { localStorage.setItem('eve-rail-fold', JSON.stringify(folded)); } catch { /* 无痕模式 */ }
    });
    nav.appendChild(g);
  }
  if (rest.length) { const g = document.createElement('div'); g.className = 'rail-group rail-rest'; rest.forEach((b) => g.appendChild(b)); nav.appendChild(g); }

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'icon-btn rail-toggle';
  const sync = () => {
    const mini = document.documentElement.classList.contains('rail-mini');
    btn.title = mini ? '展开菜单' : '收起菜单';
    btn.setAttribute('aria-label', btn.title);
    btn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/><path d="${mini ? 'm13 10 2 2-2 2' : 'm15 10-2 2 2 2'}"/></svg>`;
  };
  // 窗口窄（< RAIL_NARROW）时自动收起，给内容让出位置（网页的窄屏样式按整个窗口宽度判断，不知道左边被菜单占了 212px）；
  // 窄窗口下手动点「展开」就保持展开，直到窗口变宽再变窄
  let opened = false;
  const apply = () => {
    let pref = '';
    try { pref = localStorage.getItem('eve-rail') || ''; } catch { /* 无痕模式 */ }
    const narrow = window.innerWidth < RAIL_NARROW;
    if (!narrow) opened = false;
    document.documentElement.classList.toggle('rail-mini', pref === 'mini' || (narrow && !opened));
    sync();
  };
  btn.addEventListener('click', () => {
    const mini = !document.documentElement.classList.contains('rail-mini');
    if (window.innerWidth < RAIL_NARROW) opened = !mini;   // 窄窗口下的手动展开 / 收起只管这一次，不改记住的偏好
    else try { localStorage.setItem('eve-rail', mini ? 'mini' : ''); } catch { /* 无痕模式 */ }
    document.documentElement.classList.toggle('rail-mini', mini);
    sync();
  });
  window.addEventListener('resize', apply);
  apply();
  (header.querySelector('.header-actions') || header).appendChild(btn);
  initUpdateBtn(header);
  // 折叠的组里有当前页时在组标题上点一个点
  return () => nav.querySelectorAll('.rail-group[data-group]').forEach((g) => g.classList.toggle('has-active', !!g.querySelector('.nav-btn.active')));
}
// 桌面版「检查更新」（左侧菜单底部一整行，带当前版本号）：调壳里的 update_check，
// 有新版由壳弹窗询问、下载安装后重启；已是最新等结果在这里提示。1.0.6 及更早的客户端没有这个命令，提示重开客户端（启动时会自动查）
function initUpdateBtn(header) {
  const ipc = window.__TAURI_INTERNALS__;
  const ver = String(window.__EVE_DESKTOP__ || '');
  if (!ipc || !/^\d/.test(ver)) return;
  const up = document.createElement('button');
  up.type = 'button';
  up.className = 'icon-btn rail-update';
  up.title = `检查更新（当前 v${ver}）`;
  up.setAttribute('aria-label', '检查更新');
  up.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.6-6.4"/><path d="M21 4v5h-5"/></svg><span>检查更新</span><small translate="no">v${esc(ver)}</small>`;
  up.addEventListener('click', async () => {
    if (up.classList.contains('busy')) return;
    up.classList.add('busy');
    try {
      const r = await ipc.invoke('update_check');
      if (r === 'latest') showToast(`已经是最新版本（v${ver}）`, 'success');
      else if (r === 'busy') showToast('正在检查更新…', 'info');
    } catch (e) {
      const m = String(e?.message || e);
      if (/not found|not allowed/i.test(m)) showToast('这个版本还不能手动检查：关掉客户端重新打开，启动时会自动检查更新', 'info', 6000);
      else showToast('检查更新失败：' + m, 'error', 6000);
    }
    up.classList.remove('busy');
  });
  (header.querySelector('.header-actions') || header).appendChild(up);
}
// 网页版右上角「桌面版」：说明 + 下载器
function initDesktopDl() {
  const modal = $('desktopModal');
  if (!modal) return;
  $('desktopDlBtn').addEventListener('click', () => { modal.hidden = false; });
  // 国服（晨曦 / 曙光）：桌面客户端暂时下架（封号风险，见公告），下载框里置灰
  if (SERVER.id === 'serenity' || SERVER.id === 'infinity') {
    const win = modal.querySelector('.dl-item');
    if (win) {
      win.classList.add('is-off');
      win.removeAttribute('href');
      win.removeAttribute('download');
      win.setAttribute('aria-disabled', 'true');
      const small = win.querySelector('small');
      if (small) small.textContent = '国服暂缓下载（封号风险，见公告）';
    }
  }
  modal.addEventListener('click', (e) => { if (e.target.closest('.modal-backdrop, [data-close-desktop]')) modal.hidden = true; });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !modal.hidden) modal.hidden = true; });
}

function initContact() {
  $('contactBtn').addEventListener('click', () => toggleContact(true));
  feedbackModule = import('./feedback.js?v=v6').then((m) => { m.initFeedback({ esc, showToast, server: SERVER.id, servers: SERVER_LIST.map((s) => ({ id: s.id, name: s.name })) }); return m; });
  $('contactModal').addEventListener('click', (e) => {
    if (e.target.closest('.modal-backdrop, [data-close-contact]')) { toggleContact(false); return; }
    const b = e.target.closest('[data-contact-copy]');
    if (b) { const c = CONTACTS[Number(b.dataset.contactCopy)]; copyText(c.value, `已复制 ${c.kind}`); }
  });
}

// ===== 个性化设置（右上角滑块按钮）=====
// 存在 eve-prefs（云同步会带上）；每项一个勾选框：键、名称、[不勾选的值, 勾选的值]、默认是否勾选、[只在满足条件时显示]
const PREFS = [
  ['skin', '新页面', ['default', 'eve'], true],   // 默认开；关掉（default）才回老界面
  ['mapZoom', '星图反转鼠标方向', ['normal', 'reverse'], false],   // 只反转滚轮缩放
  ['treeLines', '显示分类目录连接线', ['off', 'on'], true],
  ['treeIcons', '市场目录显示分类与物品图标', ['off', 'on'], true],
  ['kbPrice', '击杀估价按吉他卖价（不勾按吉他中间价）', ['mid', 'sell'], false],   // 全站击杀记录、会战、星图实时击杀、预警的价值口径（服务器按 price=sell 换算）
  ['iskShort', '价格缩写（如 240.00M，不勾显示完整数字）', ['off', 'on'], true],   // formatISK；切换后刷新页面
  ['deskNav', '桌面版菜单栏放在顶部（和网页版一样）', ['side', 'top'], false, () => IS_DESKTOP]   // 只在桌面版显示；index-v2.html 头部脚本读它决定加不加 desk-rail，切换后刷新页面
];
// 击杀估价口径：给本站击杀记录服务（/api/kb/）的 GET 请求统一带上 price=sell，各页面不用各自处理
let kbFetchWrapped = false;
function wrapKbFetch() {
  if (kbFetchWrapped) return;
  kbFetchWrapped = true;
  const inner = window.fetch;
  window.fetch = function (input, init) {
    if (window.__kbPriceSell && typeof input === 'string' && input.includes('/api/kb/') && !/[?&]price=/.test(input) && (!init || !init.method || init.method === 'GET')) {
      input += (input.includes('?') ? '&' : '?') + 'price=sell';
    }
    return inner.call(this, input, init);
  };
}
function applyPrefs(p = store.getJSON('eve-prefs', {})) {
  // 「EVE 风格」界面：首帧由 index-v2.html 头部脚本先设好；这里处理在设置里切换
  if (p.skin !== 'default') {
    document.documentElement.dataset.skin = 'eve';
    if (!$('misansCss')) document.head.insertAdjacentHTML('beforeend', '<link rel="stylesheet" id="misansCss" href="assets/fonts/misans/MiSansVF.min.css"><link rel="stylesheet" href="assets/fonts/smiley/smiley-sans.css">');
  } else delete document.documentElement.dataset.skin;
  document.documentElement.classList.toggle('no-tree-lines', p.treeLines === 'off');
  document.documentElement.classList.toggle('no-tree-icons', p.treeIcons === 'off');
  iskFull = p.iskShort === 'off';
  const sell = p.kbPrice === 'sell';
  wrapKbFetch();
  if (Boolean(window.__kbPriceSell) !== sell) {
    window.__kbPriceSell = sell;
    window.dispatchEvent(new Event('kb-price'));   // 击杀记录页等按新口径重新读取
  }
}
// 个性化设置分左右两栏：左边分类，右边是这一类的设置。分类里一项都没有时（手机网页版没有「菜单」）不显示；
// 上次看的分类记在本机（PREFS_CAT_KEY），下次打开还在那里
const PREF_CATS = [
  ['general', '通用', '<path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1"/><circle cx="15" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="18" r="2"/>', ['iskShort', 'kbPrice', 'mapZoom']],
  ['look', '外观', '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8M12 17v4"/>', ['skin', 'treeLines', 'treeIcons']],
  ['menu', '菜单', '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>', ['deskNav']],
  ['sound', '提示音', '<path d="M11 5 6 9H2v6h4l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14"/>', []]
];
const PREFS_CAT_KEY = 'eve-prefs-cat';
let prefsCat = store.get(PREFS_CAT_KEY, 'general');
function renderPrefs() {
  const p = store.getJSON('eve-prefs', {});
  const row = ([key, title, vals, dflt]) => `<label class="prefs-row">
      <input type="checkbox" data-pref="${key}"${(p[key] ? p[key] === vals[1] : dflt) ? ' checked' : ''}>
      <b class="prefs-title">${key === 'kbPrice' && SERVER.id !== 'tq' ? title.replaceAll('吉他', '交易中心') : title}</b>
    </label>`;
  const extra = { look: sideWidthHtml(), menu: menuLayoutHtml(), sound: SND.settingsHtml() };
  const listed = PREF_CATS.flatMap(([, , , keys]) => keys);
  const cats = PREF_CATS.map(([id, name, icon, keys]) => {
    if (id === 'general') keys = [...keys, ...PREFS.map(([key]) => key).filter((k) => !listed.includes(k))];   // 没分到类的放「通用」
    const rows = keys.map((k) => PREFS.find(([key]) => key === k)).filter((x) => x && (!x[4] || x[4]()));
    return { id, name, icon, html: rows.map(row).join('') + (extra[id] || '') };
  }).filter((c) => c.html);
  const cur = cats.find((c) => c.id === prefsCat) || cats[0];
  $('prefsBody').innerHTML = `<nav class="prefs-nav" role="tablist" aria-label="设置分类">${cats.map((c) => `<button type="button" role="tab" class="prefs-tab${c === cur ? ' active' : ''}" data-prefs-cat="${c.id}" aria-selected="${c === cur}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${c.icon}</svg><span>${c.name}</span></button>`).join('')}</nav>
    <div class="prefs-pane" role="tabpanel">${cur.html}</div>`;
  SND.fillFiles($('prefsBody'));
}
function showPrefsCat(id) {
  prefsCat = id;
  store.set(PREFS_CAT_KEY, id);
  renderPrefs();
}
// 「提示音」一节单独重画（选声音、选文件、恢复默认后）
function redrawSound() {
  const el = $('prefsSound');
  if (!el) return;
  el.outerHTML = SND.settingsHtml();
  SND.fillFiles($('prefsBody'));
}
// 侧栏宽度：拖侧栏右边缘调的宽度各自记住，这里一键全部恢复默认（手机上侧栏是抽屉，不显示）
function sideWidthHtml() {
  if (MOBILE_QUERY.matches) return '';
  return `<div class="prefs-row prefs-act"><span class="prefs-title"><b>侧栏宽度</b><small>拖侧栏右边缘调宽窄，会自动记住；双击边缘恢复这一个</small></span>
    <button type="button" class="btn btn-ghost btn-sm" data-side-reset${SR.hasCustomWidth() ? '' : ' disabled'}>全部恢复默认</button></div>`;
}
function togglePrefs(show = $('prefsModal').hidden) {
  $('prefsModal').hidden = !show;
  if (show) renderPrefs();
}
// 各提醒设置里「换声音、调音量」：关掉预警弹窗，打开个性化设置的「提示音」分类
function openSoundPrefs() {
  const ac = $('alertCenter');
  if (ac) ac.hidden = true;
  prefsCat = 'sound';
  togglePrefs(true);
}
// 弹窗固定大小：打开期间内容变化（切标签、加载完成、展开）时只变高不变矮，免得弹窗忽大忽小；关闭后复原。
// 大弹窗在 CSS 里直接固定了高度；手机上弹窗是全屏，不处理
function lockModalSize() {
  if (!window.ResizeObserver) return;
  const ro = new ResizeObserver((entries) => {
    if (MOBILE_QUERY.matches) return;
    for (const { target: c } of entries) {
      const h = c.offsetHeight;
      if (h > (c.lockH || 0)) { c.lockH = h; c.style.minHeight = Math.min(h, window.innerHeight * 0.9) + 'px'; }
    }
  });
  const watch = (modal) => {
    const c = modal.querySelector(':scope > .modal-content');
    if (!c) return;
    if (modal.hidden || !modal.isConnected) { ro.unobserve(c); c.lockH = 0; c.style.minHeight = ''; } else ro.observe(c);
  };
  document.querySelectorAll('.modal').forEach(watch);
  const isModal = (n) => n.nodeType === 1 && n.classList.contains('modal');
  new MutationObserver((list) => {
    for (const m of list) {
      if (m.type === 'attributes') { if (isModal(m.target)) watch(m.target); continue; }
      m.addedNodes.forEach((n) => isModal(n) && watch(n));
      m.removedNodes.forEach((n) => isModal(n) && watch(n));
    }
  }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
}

function initPrefs() {
  applyPrefs();
  initMenuLayoutEditor();
  $('prefsBtn').addEventListener('click', () => togglePrefs(true));
  $('prefsModal').addEventListener('click', (e) => {
    if (e.target.closest('.modal-backdrop, [data-close-prefs]')) togglePrefs(false);
    const cat = e.target.closest('[data-prefs-cat]');
    if (cat) { showPrefsCat(cat.dataset.prefsCat); $('prefsBody').querySelector('.prefs-pane').scrollTop = 0; return; }
    if (e.target.closest('[data-side-reset]')) { SR.resetSideWidths(); renderPrefs(); showToast('所有侧栏已恢复默认宽度', 'success'); }
    if (e.target.closest('#prefsSound')) SND.onEvent(e, $('prefsSound'), showToast, redrawSound).then((re) => re && redrawSound());
  });
  $('prefsModal').addEventListener('input', (e) => { if (e.target.closest('#prefsSound')) SND.onEvent(e, $('prefsSound'), showToast, redrawSound); });
  document.addEventListener('click', (e) => { if (e.target.closest('[data-open-prefs="sound"]')) { e.preventDefault(); openSoundPrefs(); } });
  $('prefsModal').addEventListener('change', (e) => {
    if (e.target.closest('#prefsSound')) { SND.onEvent(e, $('prefsSound'), showToast, redrawSound).then((re) => re && redrawSound()); return; }
    const box = e.target.closest('[data-pref]');
    if (!box) return;
    const vals = PREFS.find(([key]) => key === box.dataset.pref)[2];
    const p = { ...store.getJSON('eve-prefs', {}), [box.dataset.pref]: vals[box.checked ? 1 : 0] };
    store.setJSON('eve-prefs', p);
    applyPrefs(p);
    // 打开「EVE 风格界面」时切到深色（这套界面按深色设计；之后仍可用主题按钮换浅色）
    if (box.dataset.pref === 'skin' && box.checked && state.theme !== 'dark') { store.set('eve-theme', 'dark'); applyTheme('dark'); }
    // 价格缩写：各页面已经画好的数字不会自己变，刷新一次全部按新格式
    if (box.dataset.pref === 'iskShort' || box.dataset.pref === 'deskNav') location.reload();   // 桌面版菜单栏换位置：左侧菜单是重新排过的，刷新最省事
  });
}

// ===== 全局快捷键 =====
function initShortcuts() {
  $('shortcutHelpBtn').addEventListener('click', () => toggleShortcutHelp(true));
  $('shortcutModal').addEventListener('click', (e) => {
    if (e.target.closest('.modal-backdrop, [data-close-shortcuts]')) toggleShortcutHelp(false);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (!$('killModal').hidden) { killboardModule?.closeKillModal(); return; }
      if (!$('shortcutModal').hidden) { toggleShortcutHelp(false); return; }
      if (!$('contactModal').hidden) { toggleContact(false); return; }
      if (!$('prefsModal').hidden) { togglePrefs(false); return; }
      if (!$('esiModal').hidden) { closeEsiModal(); return; }
      if (isDrawerOpen()) { closeDrawer(); return; }
    }
    if (event.ctrlKey || event.metaKey || event.altKey || isTypingTarget(event.target) || !$('esiModal').hidden || !$('killModal').hidden) return;
    if (event.key === '?') { toggleShortcutHelp(); event.preventDefault(); return; }
    if (event.key === '[') { toggleSidebar(); event.preventDefault(); return; }
    if (event.key === '/' && state.currentView === 'map') {
      if (MOBILE_QUERY.matches) openDrawer();
      $('mapSearch').focus();
      event.preventDefault();
      return;
    }
    if (state.currentView !== 'market') return;
    switch (event.key) {
      case '/':
        if (MOBILE_QUERY.matches) openDrawer();
        else if ($('sidebar').classList.contains('collapsed')) toggleMarketSidebar();
        $('itemSearch').focus();
        $('itemSearch').select();
        break;
      case 'r': case 'R': refreshCurrent(); break;
      case 'f': case 'F': if (state.selectedItem) toggleFavorite(state.selectedItem.id); break;
      case '1': switchContentTab('orders'); break;
      case '2': switchContentTab('chart'); break;
      case '3': switchContentTab('history'); break;
      default: return;
    }
    event.preventDefault();
  });
}

// ===== 个人中心 =====
// EVE SSO 使用纯前端 PKCE 授权：授权码换令牌、刷新令牌都由浏览器直接请求 login.eveonline.com，
// 令牌只保存在本机 localStorage，本站服务器全程接触不到。服务器只提供公开的应用配置（Client ID、回调地址、权限列表）。
const ESI_API = '/api/esi';
const ESI_BASE = SERVER.esi;
const SSO_BASE = SERVER.sso;
const SERVER_QS = IS_TQ ? '' : '?server=' + SERVER.id;   // 本站接口按服务器区分（宁静服不带参数，兼容旧版）
const PKCE_KEY = 'eve-esi-pkce';          // 授权中的 state -> { verifier, at }（回调可能落在新标签页，所以放 localStorage）
const PKCE_TTL = 15 * 60e3;

function readEsiToken() {
  try { return JSON.parse(localStorage.getItem(serverKey('eve-esi-token')) || 'null'); } catch { return null; }
}

// 多账号：eve-esi-token 是当前使用的角色，eve-esi-accounts 保存所有已绑定角色的令牌（按服务器分开）
const ACCOUNTS_KEY = serverKey('eve-esi-accounts');
function readEsiAccounts() {
  let list = [];
  try { list = JSON.parse(localStorage.getItem(ACCOUNTS_KEY) || '[]'); } catch { /* 忽略 */ }
  if (!Array.isArray(list)) list = [];
  list = list.filter((a) => a?.character_id && a.access_token);
  // 旧版只存了一个令牌：并入列表
  const active = state.esiToken || readEsiToken();
  if (active?.character_id && !list.some((a) => a.character_id === active.character_id)) list.unshift(active);
  return list;
}

function writeEsiAccounts(list) {
  try {
    if (list.length) localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(list));
    else localStorage.removeItem(ACCOUNTS_KEY);
  } catch { /* 忽略 */ }
}

// 先 writeEsiToken(null) 再调用，否则当前令牌会被当作旧版单令牌重新并入
function removeEsiAccount(id) {
  writeEsiAccounts(readEsiAccounts().filter((a) => a.character_id !== id));
}

function writeEsiToken(token) {
  // 新绑定或刷新后的令牌同步进账号列表（先读列表，旧版单令牌才能在被覆盖前并入）
  const list = readEsiAccounts();
  if (token?.character_id) {
    const i = list.findIndex((a) => a.character_id === token.character_id);
    if (i >= 0) list[i] = token; else list.push(token);
  }
  writeEsiAccounts(list);
  state.esiToken = token;
  if (token) localStorage.setItem(serverKey('eve-esi-token'), JSON.stringify(token));
  else localStorage.removeItem(serverKey('eve-esi-token'));
  updateLocRegionBtn();
  renderCharSwitch();
  ST.refresh();   // 换了角色 / 重新绑定后重读声望
  if (!token && state.jumps) { state.jumps = null; charLoc.key = ''; updateJumpsColumn(); renderOrders(); }
}

function setEsiStatus(message, kind) {
  const el = $('esiStatus');
  if (el) { el.textContent = message || ''; el.className = 'status-msg' + (kind ? ' ' + kind : ''); }
}

// ---------- SSO（浏览器直连 CCP）----------
let ssoConfigPromise = null;
function ssoConfig() {
  if (!ssoConfigPromise) {
    ssoConfigPromise = fetch(ESI_API + '/config' + SERVER_QS).then(async (res) => {
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.client_id) throw new Error(data.error || '读取应用配置失败 ' + res.status);
      return data;
    }).catch((error) => { ssoConfigPromise = null; throw error; });
  }
  return ssoConfigPromise;
}

function b64url(bytes) {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomToken(size) {
  return b64url(crypto.getRandomValues(new Uint8Array(size)));
}

async function sha256(text) {
  const data = new TextEncoder().encode(text);
  if (crypto.subtle) return new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return sha256Fallback(data);   // 非 HTTPS 页面没有 crypto.subtle
}

// 纯 JS SHA-256（仅在非安全上下文中使用）
function sha256Fallback(data) {
  const K = new Uint32Array([0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]);
  const H = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const len = data.length, total = Math.ceil((len + 9) / 64) * 64;
  const buf = new Uint8Array(total);
  buf.set(data);
  buf[len] = 0x80;
  new DataView(buf.buffer).setUint32(total - 4, len * 8);
  const W = new Uint32Array(64);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < total; off += 64) {
    const view = new DataView(buf.buffer, off, 64);
    for (let i = 0; i < 16; i++) W[i] = view.getUint32(i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
      const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
      W[i] = W[i - 16] + s0 + W[i - 7] + s1;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const t1 = h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + W[i];
      const t2 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c));
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0] += a; H[1] += b; H[2] += c; H[3] += d; H[4] += e; H[5] += f; H[6] += g; H[7] += h;
  }
  const out = new Uint8Array(32);
  H.forEach((v, i) => new DataView(out.buffer).setUint32(i * 4, v));
  return out;
}

function readPkce() {
  try {
    const all = JSON.parse(localStorage.getItem(PKCE_KEY) || '{}');
    const now = Date.now();
    for (const k of Object.keys(all)) if (!(now - all[k].at < PKCE_TTL)) delete all[k];
    return all;
  } catch { return {}; }
}

function writePkce(all) {
  try {
    if (Object.keys(all).length) localStorage.setItem(PKCE_KEY, JSON.stringify(all));
    else localStorage.removeItem(PKCE_KEY);
  } catch { /* 忽略 */ }
}

// 直接向 CCP 请求令牌（授权码 / 刷新令牌）；CCP 对部分错误返回 HTML 页面，统一转成可读的提示
async function ssoToken(params) {
  const cfg = await ssoConfig();
  let res;
  try {
    // 网易 SSO 不支持跨域，经本站原样转发；宁静服浏览器直连 CCP
    res = await fetch(SERVER.tokenProxy ? ESI_API + '/sso/token' + SERVER_QS : SSO_BASE + '/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ ...params, client_id: cfg.client_id })
    });
  } catch {
    throw new Error('无法连接 EVE 登录服务器，请检查网络后重试');
  }
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { /* HTML 错误页 */ }
  if (!res.ok || !data.access_token) {
    // 网易登录服务器对无效 / 过期的授权码只返回 500 和一句通用错误
    const netease = !IS_TQ && res.status === 500 ? '授权码无效或已过期，请重新登录' : '';
    const reason = data.error_description || data.error || netease || (text.startsWith('<') ? '授权码无效或已被使用' : 'HTTP ' + res.status);
    const error = new Error(reason);
    error.status = res.status;
    throw error;
  }
  return data;
}

// 从 access_token（JWT）读取角色身份与权限；令牌由浏览器经 HTTPS 直接从 CCP 取得
function tokenIdentity(accessToken, clientId) {
  const part = accessToken.split('.')[1] || '';
  const json = decodeURIComponent(escape(atob(part.replace(/-/g, '+').replace(/_/g, '/'))));
  const claims = JSON.parse(json);
  const aud = [].concat(claims.aud || []);
  if (clientId && aud.length && !aud.includes(clientId)) throw new Error('令牌不属于本应用');
  const id = Number(String(claims.sub || '').split(':').pop());
  if (!id) throw new Error('令牌中没有角色信息');
  return { character_id: id, character_name: claims.name || '角色 ' + id, scopes: [].concat(claims.scp || []) };
}

function tokenRecord(data, base = {}) {
  return { ...base, access_token: data.access_token, refresh_token: data.refresh_token || base.refresh_token,
    expires_in: data.expires_in, expires_at: Date.now() + (data.expires_in || 1199) * 1000 };
}

// 同时有多个请求发现令牌过期时只刷新一次（CCP 的刷新令牌用一次就会更换，并发刷新会让后一个失败）
// 开了云同步时：刷新前先拉一次（别的浏览器可能已经刷新过，旧的刷新令牌已经作废），刷新后马上上传
let refreshing = null;
async function ensureEsiToken() {
  let token = state.esiToken || readEsiToken();
  if (!token || !token.access_token) throw new Error('尚未绑定 ESI');
  if (Date.now() <= (token.expires_at || 0) - 60000) return token;
  if (!refreshing) {
    refreshing = (async () => {
      if (await CS.pullTokens()) {
        const synced = readEsiToken();
        if (synced?.character_id === token.character_id) {
          state.esiToken = synced;
          if (Date.now() <= (synced.expires_at || 0) - 60000) return synced;
          token = synced;
        }
      }
      try {
        const data = await ssoToken({ grant_type: 'refresh_token', refresh_token: token.refresh_token });
        const fresh = tokenRecord(data, token);
        try { Object.assign(fresh, tokenIdentity(data.access_token)); } catch { /* 保留原身份 */ }
        writeEsiToken(fresh);
        CS.pushSoon();
        return fresh;
      } catch (error) {
        // 只有 CCP 明确拒绝（4xx）时才清除令牌；网络错误保留，下次再试
        if (error.status >= 400 && error.status < 500) {
          writeEsiToken(null);
          removeEsiAccount(token.character_id);
          throw new Error('登录已过期，请重新绑定（' + error.message + '）');
        }
        throw error;
      }
    })().finally(() => { refreshing = null; });
  }
  return refreshing;
}

// 用指定已绑定角色的令牌请求 ESI（多角色功能用，如制造规划按人物分配产线）；当前角色走 ensureEsiToken，其他角色单独刷新并写回账号列表
const accountRefreshing = new Map();
async function accountToken(id) {
  const active = state.esiToken || readEsiToken();
  if (active?.character_id === id) return ensureEsiToken();
  let token = readEsiAccounts().find((a) => a.character_id === id);
  if (!token) throw new Error('角色未绑定');
  if (Date.now() <= (token.expires_at || 0) - 60000) return token;
  if (!accountRefreshing.has(id)) {
    accountRefreshing.set(id, (async () => {
      if (await CS.pullTokens()) {
        const synced = readEsiAccounts().find((a) => a.character_id === id);
        if (synced) { if (Date.now() <= (synced.expires_at || 0) - 60000) return synced; token = synced; }
      }
      try {
        const data = await ssoToken({ grant_type: 'refresh_token', refresh_token: token.refresh_token });
        const fresh = tokenRecord(data, token);
        try { Object.assign(fresh, tokenIdentity(data.access_token)); } catch { /* 保留原身份 */ }
        writeEsiAccounts(readEsiAccounts().map((a) => (a.character_id === id ? fresh : a)));
        CS.pushSoon();
        return fresh;
      } catch (error) {
        if (error.status >= 400 && error.status < 500) { removeEsiAccount(id); throw new Error(token.character_name + ' 登录已过期，请重新绑定'); }
        throw error;
      }
    })().finally(() => accountRefreshing.delete(id)));
  }
  return accountRefreshing.get(id);
}
async function esiAccountFetch(id, path) {
  const token = await accountToken(id);
  const res = await fetch(ESI_BASE + path + (path.includes('?') ? '&' : '?') + 'datasource=' + SERVER.datasource, {
    headers: { Authorization: 'Bearer ' + token.access_token, 'Accept-Language': 'zh' }
  });
  if (!res.ok) { const error = new Error('ESI ' + res.status); error.status = res.status; throw error; }
  return res.json();
}
const esiAccountList = () => readEsiAccounts().map((a) => ({ id: a.character_id, name: a.character_name || '角色 ' + a.character_id, scopes: [].concat(a.scopes || []) }));

// ===== 全部角色：行星、资产、钱包、挖矿等页可改为按角色列出浏览器里绑定的所有角色；默认关，只看个人中心选中的角色 =====
// 所有页面共用一个开关（记在本机）；只绑了一个角色时不显示开关
const ALL_CHARS_KEY = serverKey('eve-all-chars');
let allCharsForce = null;   // 无痕模式下 localStorage 不可用时本次会话仍生效
const allChars = {
  available: () => readEsiAccounts().length > 1,
  on: () => allChars.available() && (allCharsForce ?? store.get(ALL_CHARS_KEY) === '1'),
  set(on) {
    allCharsForce = on;
    on ? store.set(ALL_CHARS_KEY, '1') : store.remove(ALL_CHARS_KEY);
    window.dispatchEvent(new CustomEvent('eve-all-chars'));
  },
  // 当前角色排第一
  list() {
    const me = myCharacterId();
    return esiAccountList().sort((a, b) => (b.id === me) - (a.id === me));
  },
  // 角色按钮：「全部角色」+ 每个绑定的角色，和个人中心那一排是同一个选择（单看某个角色时就是右上角的角色）
  picker() {
    if (!allChars.available()) return '';
    const all = allChars.on(), me = myCharacterId();
    return `<div class="ac-pick" role="group"><button type="button" class="account-chip account-all${all ? ' active' : ''}" data-ac-pick="all" aria-pressed="${all}">${icon('users')}<span>全部角色</span></button>` +
      esiAccountList().map((a) => {
        const active = !all && a.id === me, loc = all && a.id === me;
        return `<button type="button" class="account-chip${active ? ' active' : ''}${loc ? ' is-loc' : ''}" data-ac-pick="${a.id}" aria-pressed="${active}" title="${active ? '当前角色' : loc ? '定位角色 · 点击只看这个角色' : '切换到 ' + esc(a.name)}">` +
          `<img src="${gameImage('characters/' + a.id + '/portrait', 64)}" alt="" width="20" height="20" loading="lazy"><span translate="no">${esc(a.name)}</span>${loc ? icon('pin') : ''}</button>`;
      }).join('') + '</div>';
  },
  head: (a) => `<div class="ac-head"><img src="${gameImage('characters/' + a.id + '/portrait', 64)}" alt="" width="28" height="28" loading="lazy"><b translate="no">${esc(a.name)}</b></div>`,
  can: (id, scope) => hasScope(readEsiAccounts().find((a) => a.character_id === id), scope),
  canGroup: (id, group) => Boolean(SCOPE_GROUPS.find((x) => x.id === group)?.scopes.every((sc) => allChars.can(id, sc))),
  fetch: esiAccountFetch,
  paged: (id, path, max) => esiAuthFetchPaged(path, max, id)
};
// 点角色按钮：和个人中心的角色栏一样（全部角色 / 只看这个角色并切换过去）
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-ac-pick]');
  if (!b) return;
  if (b.dataset.acPick === 'all') { if (!allChars.on()) allChars.set(true); return; }
  if (allChars.on()) allChars.set(false);
  switchEsiAccount(Number(b.dataset.acPick));
});
// 别处换了（个人中心、右上角、另一处按钮）时，页面上的角色按钮跟着变；各模块自己重读数据
const redrawPickers = () => document.querySelectorAll('.ac-pick').forEach((el) => { el.outerHTML = allChars.picker(); });
// 角色选择变了（全部角色开关、换了角色）：点一个角色按钮会先后来两个事件，合成一次 eve-chars-change 再让各模块重读，免得先按旧角色读一遍
let charsTimer = 0;
const charsChanged = () => { redrawPickers(); clearTimeout(charsTimer); charsTimer = setTimeout(() => window.dispatchEvent(new CustomEvent('eve-chars-change')), 0); };
window.addEventListener('eve-all-chars', charsChanged);
window.addEventListener('eve-account-change', charsChanged);

// 已绑定角色的技能等级（skill_id -> 生效等级），缓存 10 分钟；跳跃规划与模拟装配共用
let skillCache = null;   // { id, at, promise }
function getCharacterSkills() {
  const token = state.esiToken || readEsiToken();
  if (!token?.access_token) return Promise.reject(new Error('尚未绑定 ESI'));
  const id = token.character_id;
  if (skillCache && skillCache.id === id && Date.now() - skillCache.at < 10 * 60e3) return skillCache.promise;
  const promise = (async () => {
    const data = state.characterData?.skills && !state.characterData.skills.__error && myCharacterId() === id
      ? state.characterData.skills
      : await esiAuthFetch('/characters/' + id + '/skills/');
    // active_skill_level 为当前生效等级（Alpha 克隆受限时低于已训练等级）
    const levels = new Map((data.skills || []).map((x) => [x.skill_id, x.active_skill_level ?? x.trained_skill_level ?? 0]));
    // 每个技能已有的技能点（装配页算「还差多少技能点」，含正在练的那一级的进度）
    const sp = new Map((data.skills || []).map((x) => [x.skill_id, x.skillpoints_in_skill || 0]));
    return { id, name: token.character_name || ('角色 ' + id), levels, sp };
  })();
  skillCache = { id, at: Date.now(), promise };
  promise.catch(() => { if (skillCache?.promise === promise) skillCache = null; });
  return promise;
}

// 已绑定角色的基础声望（from_id -> standing，不含社交技能加成），缓存 10 分钟；交易税费与星图代理人共用
// 需要 esi-characters.read_standings.v1
let standingCache = null;   // { id, at, promise }
function getCharacterStandings() {
  const token = state.esiToken || readEsiToken();
  if (!token?.access_token) return Promise.reject(new Error('尚未绑定 ESI'));
  const id = token.character_id;
  if (standingCache && standingCache.id === id && Date.now() - standingCache.at < 10 * 60e3) return standingCache.promise;
  const promise = (async () => {
    if (!hasScope(token, 'esi-characters.read_standings.v1')) throw new Error('授权里没有声望权限，请重新绑定 ESI');
    const list = await esiAuthFetch('/characters/' + id + '/standings/');
    return { id, name: token.character_name || ('角色 ' + id), map: new Map((list || []).map((x) => [x.from_id, x.standing])) };
  })();
  standingCache = { id, at: Date.now(), promise };
  promise.catch(() => { if (standingCache?.promise === promise) standingCache = null; });
  return promise;
}

// 角色当前的跳跃疲劳（需要「跳跃疲劳」权限）：{ minutes 剩余分钟, expires }；没有权限时返回 null
async function getFatigue() {
  if (!hasScopeGroup('fatigue')) return null;
  const token = await ensureEsiToken();
  const f = await esiAuthFetch('/characters/' + token.character_id + '/fatigue/');
  const expires = f.jump_fatigue_expire_date ? new Date(f.jump_fatigue_expire_date).getTime() : 0;
  return { minutes: Math.max(0, (expires - Date.now()) / 60e3), expires, lastJump: f.last_jump_date || null };
}

// 舰船保险（公开接口 /insurance/prices/）：type_id -> [{ name, cost, payout }]，按赔付从低到高
let insurancePromise = null;
const INSURANCE_ZH = { Basic: '基础', Standard: '标准', Bronze: '青铜', Silver: '白银', Gold: '黄金', Platinum: '铂金' };
function getInsurance() {
  if (!insurancePromise) {
    insurancePromise = fetchESI('/insurance/prices/?language=en').then((list) => new Map((list || []).map((x) => [x.type_id,
      (x.levels || []).map((l) => ({ name: INSURANCE_ZH[l.name] || l.name, cost: l.cost, payout: l.payout })).sort((a, b) => a.payout - b.payout)])))
      .catch((error) => { insurancePromise = null; throw error; });
  }
  return insurancePromise;
}

// NPC 空间站所属军团及该军团的阵营（中介费按这两项声望计算）
// ESI 的 NPC 军团资料没有阵营字段，军团 -> 阵营取 SDE 生成的 npc-corp-faction.json（build_npc.mjs）
const stationOwners = new Map();
let corpFactionPromise = null;
const loadCorpFaction = () => (corpFactionPromise ||= fetch('./npc-corp-faction.json?v=2').then((r) => r.json()).catch(() => { corpFactionPromise = null; return { corps: {}, factions: {} }; }));
function stationOwner(stationId) {
  if (!stationOwners.has(stationId)) {
    const p = (async () => {
      const [st, table] = await Promise.all([fetchESI('/universe/stations/' + stationId + '/'), loadCorpFaction()]);
      const faction = table.corps[st.owner] || 0;
      return { corp: st.owner, faction, factionName: table.factions[faction] || '' };
    })();
    p.catch(() => stationOwners.delete(stationId));
    stationOwners.set(stationId, p);
  }
  return stationOwners.get(stationId);
}

// NPC 势力 / 军团 / 代理人的官方名称（角色交易里的声望用）：{ factions: Map(势力ID -> 名称，不含「未知」), name(id) }
async function npcNamer() {
  const [table] = await Promise.all([loadCorpFaction(), loadNpcNames()]);
  const factions = new Map(Object.entries(table.factions || {}).filter(([id]) => id !== '500021').map(([id, n]) => [Number(id), n]));
  return { factions, name: (id) => factions.get(Number(id)) || officialName(id) || null };
}

// 已绑定角色当前的植入体（需要 esi-clones.read_implants.v1）
async function getCharacterImplants() {
  const token = await ensureEsiToken();
  return esiAuthFetch('/characters/' + token.character_id + '/implants/');
}

// 已绑定角色当前驾驶的舰船，items 为船上的物品（装配、无人机、货舱；资产数据 ESI 最多缓存 1 小时）
// 自己的挂单（倒卖排行标「我的订单」）：个人中心读过就用那份，否则单独读（ESI 本身缓存约 20 分钟），5 分钟内复用；没绑定或没订单权限返回 null
let myOrdersCache = null;
async function getMyOrders() {
  const token = state.esiToken || readEsiToken();
  if (!token?.access_token || !hasScope(token, 'esi-markets.read_character_orders.v1')) return null;
  const id = token.character_id;
  if (Array.isArray(state.characterData?.orders) && myCharacterId() === id) return state.characterData.orders;
  if (myOrdersCache?.id === id && Date.now() - myOrdersCache.at < 5 * 60e3) return myOrdersCache.list;
  const list = await esiAuthFetch('/characters/' + id + '/orders/');
  myOrdersCache = { id, at: Date.now(), list };
  return list;
}

async function getCurrentShip() {
  const token = await ensureEsiToken();
  const id = token.character_id;
  const [ship, assets] = await Promise.all([esiAuthFetch('/characters/' + id + '/ship/'), esiAuthFetchPaged('/characters/' + id + '/assets/')]);
  return { ...ship, items: assets.filter((a) => a.location_id === ship.ship_item_id) };
}

async function esiAuthFetch(path, options = {}) {
  const token = options.as ? await accountToken(options.as) : await ensureEsiToken();   // as：用别的已绑定角色的令牌
  const url = ESI_BASE + path + (path.includes('?') ? '&' : '?') + 'datasource=' + SERVER.datasource;
  let res;
  try {
    res = await fetch(url, {
      method: options.method || 'GET',
      headers: { Authorization: 'Bearer ' + token.access_token, 'Accept-Language': 'zh', ...(options.headers || {}) },
      body: options.body
    });
  } catch (error) {
    // 浏览器连不上 ESI（网络不通、被代理 / 广告拦截插件挡掉，或 ESI 出错时没带跨域头）：原样只有一句「Failed to fetch」
    const host = new URL(ESI_BASE).host;
    const e = new Error(`连不上 ${host}，请检查网络或代理、关掉拦截插件后点「刷新数据」重试（${error.message}）`);
    e.network = true;
    throw e;
  }
  if (!res.ok) {
    // 保留 ESI 返回的错误说明（如缺少授权范围、装配数量已满）
    const error = new Error('ESI ' + res.status);
    error.status = res.status;
    error.esiError = await res.json().then((d) => d.error || '', () => '');
    throw error;
  }
  return res.status === 204 ? null : fixShip(path, await res.json());
}

// ===== 中文映射（官方中文，Accept-Language: zh 由 ESI 返回）=====
const GENDER_ZH = { male: '男', female: '女' };
// ESI 订单范围：数字表示跳数，其余为固定值
const ORDER_RANGE_ZH = { station: '空间站', solar_system: '星系', region: '整个星域' };
const ASSET_FLAG_ZH = {
  Hangar: '机库', HangarAll: '机库', Cargo: '货舱', DroneBay: '无人机舱', DroneBayHangar: '无人机舱',
  FleetHangar: '舰队机库', FrigateEscapeBay: '护卫舰逃生舱', FrigateEscapeBayHangar: '护卫舰逃生舱',
  Deliveries: '交付仓', OfficeFolder: '办公室', CorpSAG1: '军团机库1', CorpSAG2: '军团机库2',
  CorpSAG3: '军团机库3', CorpSAG4: '军团机库4', CorpSAG5: '军团机库5', CorpSAG6: '军团机库6',
  CorpSAG7: '军团机库7', ShipHangar: '舰船机库', CommandCenterHold: '指挥中心仓',
  PlanetaryCommodityHold: '行星货物仓', FuelBay: '燃料仓', SpecialFuelBay: '特殊燃料仓',
  OreHold: '矿石仓', GasHold: '气体仓', MineralHold: '矿物仓', IceProductHold: '冰制品仓',
  IntermediateProductHold: '中间品仓', AutoFit: '自动装配', Blocked: '已锁定',
  SkillTraining: '训练中', Impounded: '被扣押', LootContainer: '战利品箱',
  Unlocked: '未锁定', Locked: '已锁定', AssetSafety: '资产安全', CorpDeliveries: '军团交付仓',
  Implant: '植入体', Skill: '技能', SubSystemBay: '子系统舱', QuafeBay: '酷菲舱',
  StructureFuel: '建筑燃料仓', ShipOffline: '离线舰船', FighterBay: '铁骑舰载机库',
  BoosterBay: '增效剂舱', CorporationGoalDeliveries: '军团目标交付仓', InfrastructureHangar: '基础设施机库',
  MoonMaterialBay: '卫星材料舱', MobileDepotHold: '移动仓库舱', ColonyResourcesHold: '殖民地资源舱'
};

// 全服均价表约 1 MB，整个会话只请求一次，并发调用共享同一个 Promise
function getMarketPriceMap() {
  if (state.marketPriceMap instanceof Map) return Promise.resolve(state.marketPriceMap);
  if (!state.marketPricePromise) {
    state.marketPricePromise = fetchESI('/markets/prices/')
      .then((prices) => new Map(
        (Array.isArray(prices) ? prices : [])
          .map((price) => [Number(price.type_id), Number(price.average_price)])
          .filter(([typeId, price]) => typeId > 0 && Number.isFinite(price) && price > 0)
      ))
      .catch(() => {
        state.marketPricePromise = null; // 失败允许下次重试
        return new Map();
      })
      .then((map) => {
        if (map.size) state.marketPriceMap = map;
        return map;
      });
  }
  return state.marketPricePromise;
}

function valuationQuantity(quantity) {
  const value = Number(quantity);
  return Number.isFinite(value) && value > 0 ? value : 1;
}

// 估值卡片里的税后金额（技能与税费设置见 trade-fees.js）
const netLine = (label, v) => '<span class="valuation-net">' + label + ' <b>' + formatISK(v) + '</b></span>';
function valuationCard(label, value, detail, kind = '') {
  // 「1.23B ISK」拆成数值 + 较小的单位
  const m = /^(.*\S)\s+(ISK)$/.exec(value);
  const shown = m ? m[1] + '<span class="unit">' + m[2] + '</span>' : value;
  return '<div class="valuation-card ' + kind + '"><span class="valuation-label">' + label + '</span><strong class="valuation-value">' + shown + '</strong><span class="valuation-detail">' + detail + '</span></div>';
}
const JOURNAL_REF_ZH = {
  player_donation: '玩家转账', market_transaction: '市场交易', transaction_tax: '交易税', broker_fee: '经纪费',
  contract_price: '合同金额', contract_collateral: '合同保证金', contract_reward: '合同报酬', contract_broker_fee: '合同经纪费',
  contract_sales_tax: '合同交易税', contract_deposit: '合同押金', contract_deposit_refund: '合同押金退还',
  bounty_prizes: '赏金', mission_reward: '任务报酬', mission_bonus: '任务奖金', agent_donation: '代理人赠予',
  office_rental_fee: '办公室租金', factory_rental_fee: '工厂租金', repair_bill: '维修费', cloning: '克隆费用',
  jump_clone_deposit: '跳跃克隆押金', insurance: '保险', war_fee: '战争费用', sovereignity_bill: '主权账单',
  structure_gate_jump: '建筑跳跃', asset_safety_wrapping: '资产安全转移', perfect_mission_escalation: '任务奖励',
  project_logistics_transport: '物流运输', industry_job_tax: '工业税', reprocessing_tax: '再处理税', planetary_import_tax: '行星进口税', planetary_export_tax: '行星出口税',
  agent_mission_reward: '任务报酬', agent_mission_time_bonus_reward: '任务时间奖励', agent_mission_collateral_paid: '任务抵押金',
  agent_mission_collateral_refunded: '任务抵押金退还', ess_escrow_transfer: 'ESS 托管转账', daily_goal_payouts: '每日目标奖励',
  corporate_reward_payout: '军团奖励', corporation_account_withdrawal: '军团账户取款', brokers_fee: '经纪费',
  manufacturing: '制造', researching_time_productivity: '时间效率研究', researching_material_productivity: '材料效率研究',
  copying: '拷贝', reaction: '反应', skill_purchase: '技能购买', item_trader_payment: '物品交易', market_escrow: '市场托管',
  market_fine_paid: '市场罚款', lp_store: 'LP 商店', kill_right_fee: '击杀权费用', medal_creation: '勋章制作',
  medal_issued: '颁发勋章', docking_fee: '停靠费', office_rental_fee_refund: '办公室租金退还', insurance_payout: '保险赔付'
};
function zhLabel(map, key, fallback) {
  const k = String(key ?? '');
  return map[k] || (fallback !== undefined ? fallback : k);
}

async function fetchNameBatch(list) {
  try {
    const res = await fetch(ESI_BASE + '/universe/names/?datasource=' + SERVER.datasource, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(list)
    });
    if (!res.ok) return null;
    return await res.json();
  } catch { return null; }
}

// 分批 + 整批失败二分重试：单个坏 ID（血统/物品实例等）不会拖垮整批。
// /universe/names/ 只返回英文，这里只用于玩家军团/联盟/角色等官方表里没有的名字。
async function resolveNames(ids) {
  const unique = [...new Set(ids.map(Number).filter((id) => id > 0))].slice(0, 2000);
  const names = new Map();
  const categories = new Map();
  async function resolveRange(start, end, depth) {
    const slice = unique.slice(start, end);
    if (!slice.length) return;
    const part = await fetchNameBatch(slice);
    if (Array.isArray(part) && part.length) {
      for (const item of part) {
        names.set(Number(item.id), item.name);
        categories.set(Number(item.id), item.category);
      }
      return;
    }
    if (depth < 2 && slice.length > 1) {
      const mid = start + Math.ceil((end - start) / 2);
      await resolveRange(start, mid, depth + 1);
      await resolveRange(mid, end, depth + 1);
    }
  }
  for (let i = 0; i < unique.length; i += 500) await resolveRange(i, Math.min(i + 500, unique.length), 0);
  return { names, categories };
}

// ===== 官方中文名称表（build_npc_names.mjs 由 CCP SDE 生成）=====
// NPC 空间站 / NPC 军团 / NPC 角色 / 星系 / 星座 / 星域；玩家自定义的名字不在表中，保留原名。
function loadNpcNames() {
  if (!state.npcNamesPromise) {
    state.npcNamesPromise = fetch('./npc-names-zh.json?v=v3r2')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status))))
      .then((data) => { state.npcNames = data; return data; })
      .catch((error) => {
        console.error('官方中文名称表加载失败:', error);
        state.npcNamesPromise = null;
        return null;
      });
  }
  return state.npcNamesPromise;
}

const NPC_TABLES = ['stations', 'systems', 'corporations', 'characters', 'constellations', 'regions'];

function officialName(id) {
  const data = state.npcNames;
  if (!data || !id) return null;
  const key = String(id);
  for (const table of NPC_TABLES) {
    const hit = data[table]?.[key];
    if (hit) return hit;
  }
  return null;
}

// 物品中文名：本地目录（ESI language=zh 生成的官方中文）优先，缺的逐个走 /universe/types/{id}/?language=zh
function catalogTypeNames() {
  if (!state.catalogTypeMap) {
    state.catalogTypeMap = new Map();
    (state.catalog?.groups || []).forEach((group) => (group.types || []).forEach((t) => state.catalogTypeMap.set(Number(t.id), t.name)));
  }
  return state.catalogTypeMap;
}

async function resolveTypeNames(ids) {
  // 目录在首屏之后异步加载；个人中心需要中文物品名时再等待它，避免重复请求 ESI。
  if (!state.catalog && state.catalogReady) await state.catalogReady;
  const local = catalogTypeNames();
  const names = new Map();
  const missing = [];
  for (const id of [...new Set(ids.map(Number).filter(Boolean))]) {
    const hit = local.get(id);
    if (hit) names.set(id, hit);
    else if (missing.length < 200) missing.push(id);
  }
  for (let i = 0; i < missing.length; i += 10) {
    const chunk = missing.slice(i, i + 10);
    const results = await Promise.all(chunk.map((id) =>
      fetch(ESI_BASE + '/universe/types/' + id + '/?datasource=' + SERVER.datasource + '&language=zh')
        .then((r) => (r.ok ? r.json() : null)).catch(() => null)
    ));
    results.forEach((info, idx) => { if (info?.name) names.set(chunk[idx], info.name); });
  }
  return names;
}

// 静态表（种族/血统）带缓存，官方中文
async function universeTable(path) {
  state.universeTables = state.universeTables || {};
  if (!state.universeTables[path]) {
    state.universeTables[path] = fetch(ESI_BASE + path + '?datasource=' + SERVER.datasource, { headers: { 'Accept-Language': 'zh' } })
      .then((r) => (r.ok ? r.json() : []))
      .catch(() => []);
  }
  return state.universeTables[path];
}

// 角色资产接口分页（X-Pages），每页 1000 条
// 分页读取（资产等）：每页单独重试——国服 ESI 偶尔断开连接或返回 5xx / 420（网关出错时不带跨域头，浏览器只报「Failed to fetch」），
// 资产多的角色页数多，任何一页失败都会让整份数据读不出来
// id：读取其他已绑定角色（默认当前角色）
async function esiAuthFetchPaged(path, maxPages = 20, id = null) {
  const token = id ? await accountToken(id) : await ensureEsiToken();
  const get = async (page) => {
    const url = ESI_BASE + path + (path.includes('?') ? '&' : '?') + 'datasource=' + SERVER.datasource + '&page=' + page;
    for (let attempt = 0; ; attempt += 1) {
      let res = null, cause;
      try {
        res = await fetch(url, { headers: { Authorization: 'Bearer ' + token.access_token } });
      } catch (error) { cause = error; }
      if (res?.ok) return res;
      const retry = !res || res.status >= 500 || res.status === 420 || res.status === 429;
      if (retry && attempt < 2) { await new Promise((r) => setTimeout(r, 1500 * (attempt + 1))); continue; }
      const where = page > 1 ? `第 ${page} 页` : '';
      const error = res ? new Error(`ESI ${res.status}${where ? '（' + where + '）' : ''}`)
        : new Error(`连不上 ${new URL(ESI_BASE).host}${where ? '（' + where + '）' : ''}，请检查网络或代理、关掉拦截插件后点「刷新数据」重试（${cause.message}）`);
      if (res) error.status = res.status; else error.network = true;
      throw error;
    }
  };
  const first = await get(1);
  const pages = Math.min(Number(first.headers.get('X-Pages')) || 1, maxPages);
  const all = [await first.json()];
  for (let page = 2; page <= pages; page += 1) all.push(await (await get(page)).json());
  return all.flat();
}

// 资产可能装在舰船/集装箱里：沿 location_id 向上找到真正的位置（空间站/玩家建筑/星系）
// 只有 location_type 为 item 时 location_id 才可能是另一件物品；国服物品 ID 会和 NPC 空间站 / 星系 ID 撞号，
// 不判断类型时空间站里的东西会被当成装在某艘别处的船里
const inItem = (a) => a.location_type === 'item' || a.location_type === 'other';
// 在太空中驾驶的舰船本身不在资产列表里，只有船上的装配 / 货物指向它的物品 ID：按装配槽位 / 货柜这类位置标记认出来，不当成玩家建筑
const SHIP_FLAG = /^(HiSlot|MedSlot|LoSlot|RigSlot|SubSystemSlot|Cargo|DroneBay|FighterBay|FighterTube|ShipHangar|FleetHangar|Specialized|FrigateEscapeBay|QuafeBay|BoosterBay|InfrastructureHangar|MobileDepotHold|StructureDeedBay)/;
const spaceShips = new Set();
function buildAssetLocations(assets) {
  const byItem = new Map(assets.map((a) => [a.item_id, a]));
  for (const a of assets) if (inItem(a) && a.location_id >= 1e12 && !byItem.has(a.location_id) && SHIP_FLAG.test(a.location_flag || '')) spaceShips.add(Number(a.location_id));
  for (const asset of assets) {
    let cur = asset;
    let depth = 0;
    asset.parent = inItem(asset) ? byItem.get(asset.location_id) || null : null;
    while (inItem(cur) && byItem.has(cur.location_id) && depth < 10) {
      cur = byItem.get(cur.location_id);
      depth += 1;
    }
    asset.rootId = Number(cur.location_id);
    asset.rootType = cur.location_type;
  }
}

const ASSET_SAFETY_ID = 2004;

// 位置名称：官方中文表（NPC 空间站/星系）→ 玩家建筑游戏内名称 → ID 兜底
function locationName(id) {
  const official = officialName(id);
  if (official) return official;
  if (id === ASSET_SAFETY_ID) return '资产安全';
  if (!id) return '未指定位置';   // 粘贴导入时没选位置
  const ship = state.characterData?.ship;
  if (ship?.ship_item_id && Number(ship.ship_item_id) === Number(id)) {
    const sys = state.characterData.location?.solar_system_id;
    return `太空中 · ${ship.ship_name || state.typeNames?.get(ship.ship_type_id) || '当前舰船'}${sys ? '（' + (officialName(sys) || sys) + '）' : ''}`;
  }
  if (spaceShips.has(Number(id))) return '太空中的舰船（当前驾驶）';
  const known = structureNameOf(id) || state.esiNames?.get(Number(id));
  if (known) return known;
  return id >= 1e12 ? '玩家建筑（名称不公开）' : '位置 #' + id;
}
// 位置是太空中驾驶的舰船时，名字前放这艘船的图标（船型来自 /characters/{id}/ship/；没有该授权时认得出是船但不知道船型，不放图标）
function locationIcon(id) {
  const ship = state.characterData?.ship;
  if (!ship?.ship_type_id || Number(ship.ship_item_id) !== Number(id)) return '';
  return `<img class="loc-ship-icon" src="${IMAGE_BASE}/${ship.ship_type_id}/icon?size=32" alt="" width="20" height="20" loading="lazy">`;
}

// ===== 玩家建筑名称 =====
// 玩家建筑名称是玩家自定义的，来源依次为：本地名称缓存 → 跳跃规划读过的建筑列表 → 服务器共享的公开建筑缓存
// → 带授权读取 /universe/structures/{id}/（需 esi-universe.read_structures.v1，且角色有权查看）。
// 查不到的建筑记一天，避免反复请求消耗 ESI 错误额度。
const STRUCTURE_NAMES_KEY = serverKey('eve-structure-names-v1');
const STRUCTURE_NAME_TTL = 7 * 86400e3;
const STRUCTURE_MISS_TTL = 86400e3;
let structureNames = null;   // id -> { n: 名称, s: 星系, t: 类型, at }，n 为空表示查不到
let sharedStructuresPromise = null;

function structureNameMap() {
  if (structureNames) return structureNames;
  structureNames = new Map();
  try {
    const raw = JSON.parse(localStorage.getItem(STRUCTURE_NAMES_KEY) || '{}');
    const now = Date.now();
    for (const [id, v] of Object.entries(raw)) {
      if (v && now - v.at < (v.n ? STRUCTURE_NAME_TTL : STRUCTURE_MISS_TTL)) structureNames.set(Number(id), v);
    }
  } catch { /* 忽略 */ }
  // 跳跃规划读过的公开 / 内部建筑列表（本地缓存 24 小时）
  try {
    const c = JSON.parse(localStorage.getItem(serverKey('eve-public-structures-v1')) || 'null');
    if (c && Array.isArray(c.list)) {
      for (const st of [...c.list, ...(c.private || [])]) {
        if (st?.id && st.name) structureNames.set(st.id, { n: st.name, s: st.system, t: st.type, at: c.at || Date.now() });
      }
    }
  } catch { /* 忽略 */ }
  return structureNames;
}

function saveStructureNames() {
  try {
    const obj = {};
    for (const [id, v] of structureNameMap()) obj[id] = v;
    localStorage.setItem(STRUCTURE_NAMES_KEY, JSON.stringify(obj));
  } catch { /* 忽略 */ }
}

function structureNameOf(id) {
  if (!(id >= 1e12)) return null;
  return structureNameMap().get(Number(id))?.n || null;
}

// 服务器共享缓存（其他用户读过的公开建筑），不需要授权，未部署时静默跳过
function loadSharedStructures() {
  if (!sharedStructuresPromise) {
    sharedStructuresPromise = fetch('/api/esi/structures' + SERVER_QS)
      .then((r) => (r.ok ? r.json() : null))
      .then((c) => {
        if (!c || !Array.isArray(c.list)) return;
        const map = structureNameMap();
        for (const st of c.list) if (st?.id && st.name && !map.get(st.id)?.n) map.set(st.id, { n: st.name, s: st.system, t: st.type, at: c.at || Date.now() });
      })
      .catch(() => {});
  }
  return sharedStructuresPromise;
}

// 解析一批建筑名称；未绑定 ESI 时只用缓存与共享数据。返回是否有新名称（调用方据此重绘）
async function resolveStructureNames(ids) {
  const map = structureNameMap();
  let list = [...new Set(ids.map(Number))].filter((id) => id >= 1e12 && !map.has(id) && !spaceShips.has(id));   // 太空中的舰船不是建筑，不查
  if (!list.length) return false;
  await loadSharedStructures();
  list = list.filter((id) => !map.has(id));
  const token = state.esiToken || readEsiToken();
  if (list.length && token) {
    const queue = list.slice(0, 300);
    let stop = false;
    const worker = async () => {
      while (queue.length && !stop) {
        const id = queue.shift();
        try {
          const info = await esiAuthFetch('/universe/structures/' + id + '/');
          map.set(id, { n: info?.name || '', s: info?.solar_system_id, t: info?.type_id, at: Date.now() });
        } catch (error) {
          // 403 = 无权查看；401 或其他错误（授权失效、网络）不记缓存，并停止本批请求
          if (/ESI 403/.test(error.message)) map.set(id, { n: '', at: Date.now() });
          else stop = true;
        }
      }
    };
    await Promise.all(Array.from({ length: 4 }, worker));
  }
  saveStructureNames();
  return ids.some((id) => structureNameOf(id));
}

// 显示名：官方中文优先，玩家军团/联盟/角色保留原名
function displayName(id) {
  if (!id) return '—';
  return officialName(id) || state.esiNames?.get(Number(id)) || 'ID ' + id;
}

function loadProfile() {
  let token = state.esiToken || readEsiToken();
  // 当前角色被解绑或令牌失效时，自动换到下一个已绑定角色
  if (!token) {
    const next = readEsiAccounts()[0];
    if (next) { writeEsiToken(next); resetCharacterState(); token = next; }
  }
  renderEsiAccounts();
  if (!token) {
    $('profileEmpty').hidden = false;
    $('profileContent').hidden = true;
    renderProfileStationNav([]);
    return;
  }
  $('profileEmpty').hidden = true;
  $('profileContent').hidden = false;
  // 已有数据时切回个人中心不重复请求，需要最新数据可点「刷新数据」
  if (state.characterData) { if (allMode()) loadAllData(); else renderProfileTab(activeProfileTab()); return; }
  loadCharacterData().catch((err) => {
    $('profileData').innerHTML = '<p class="text-muted">' + esc(err.message) + '</p>';
    showToast(err.message, 'error', 4000);
    if (!(state.esiToken || readEsiToken())) loadProfile();
  });
}

async function loadCharacterData() {
  const token = await ensureEsiToken();
  const id = token.character_id;
  if (!allMode() || !state.allData) {   // 全部角色已合并好时换定位角色，页面保持不动
    heroIdentity(allMode());
    $('profileCorp').textContent = allMode() ? '' : '数据读取中…';
    $('profileChips').innerHTML = '';
    $('profileHeroStats').hidden = true;
    $('profileData').innerHTML = skCards(5) + skTitle(12) + skRows(6) + skTitle(16) + skRows(4);
  }
  const paths = {
    character: '/characters/' + id + '/',
    wallet: '/characters/' + id + '/wallet/',
    skills: '/characters/' + id + '/skills/',
    orders: '/characters/' + id + '/orders/',
    journal: '/characters/' + id + '/wallet/journal/?page=1',
    location: '/characters/' + id + '/location/',
    ship: '/characters/' + id + '/ship/'
  };
  const [entries, assets] = await Promise.all([
    Promise.all(Object.entries(paths).map(async ([key, path]) => {
      try { return [key, await esiAuthFetch(path)]; } catch (error) { return [key, { __error: error.message }]; }
    })),
    readAssetsOr404(id, () => esiAuthFetchPaged('/characters/' + id + '/assets/')).catch((error) => ({ __error: error.message, status: error.status })),
    loadNpcNames()
  ]);
  if (myCharacterId() !== id) return;   // 读取期间切换了角色，丢弃旧角色的数据
  // 下面每次等待之后都要确认没换角色 / 解绑 / 重新授权（那时 state.characterData 会被清空或换掉），换了就停
  const data = state.characterData = Object.fromEntries(entries);
  const stale = () => state.characterData !== data;
  state.contracts = null;
  state.corpContracts = null;
  state.contractItems.clear();
  state.contractBids.clear();
  data.assets = assets;
  const ch = data.character || {};
  const assetsList = Array.isArray(assets) ? assets : [];
  const ordersList = Array.isArray(data.orders) ? data.orders : [];
  const journalList = Array.isArray(data.journal) ? data.journal : [];
  buildAssetLocations(assetsList);

  // ── 名称解析：官方内容（NPC 空间站/军团/角色、星系、物品、种族血统）用官方中文；玩家自定义名字保留原名 ──
  state.esiNames = new Map();
  const entityIds = [
    ch.corporation_id, ch.alliance_id,
    ...journalList.flatMap((j) => [j.first_party_id, j.second_party_id])
  ].filter((eid) => eid && !officialName(eid));
  const entity = await resolveNames(entityIds);
  if (stale()) return;
  for (const [key, value] of entity.names) state.esiNames.set(key, value);

  await resolveStructureNames([
    ...assetsList.map((a) => a.rootId),
    ...ordersList.map((o) => o.location_id),
    data.location?.structure_id || 0
  ]);
  if (stale()) return;

  const typeNames = await resolveTypeNames([
    data.ship?.ship_type_id,
    ...ordersList.map((o) => o.type_id),
    ...assetsList.map((a) => a.type_id)
  ]);
  if (stale()) return;
  state.typeNames = typeNames;

  // 种族/血统不在批量接口支持范围，查静态全表
  if (ch.race_id || ch.bloodline_id) {
    try {
      const [races, bloodlines] = await Promise.all([
        universeTable('/universe/races/'), universeTable('/universe/bloodlines/')
      ]);
      const race = (Array.isArray(races) ? races : []).find((r) => r.race_id === ch.race_id);
      const bl = (Array.isArray(bloodlines) ? bloodlines : []).find((b) => b.bloodline_id === ch.bloodline_id);
      ch.race_name = race?.name || '';
      ch.bloodline_name = bl?.name || '';
      ch.race_faction_id = race?.alliance_id || null;      // 种族所属阵营，如 加达里 → 500001
      ch.bloodline_corp_id = bl?.corporation_id || null;   // 血统所属 NPC 军团
    } catch { /* 拿不到就不显示 */ }
    if (stale()) return;
  }
  const iconType = await resolveLocationIconType(data.location);
  if (stale()) return;   // 读取期间切换了角色
  state.locationIconType = iconType;

  if (allMode()) loadAllData();
  else {
    renderProfileHero();
    renderProfileStationNav(stationSummaries());
    renderProfileTab(activeProfileTab());
  }
  prefetchAssetPrices();
  prefetchProfileTabs();
}

// 读完角色数据后，空闲时在后台读取战斗记录（zKillboard，缓存 5 分钟）与合同，打开对应标签页时直接显示
function prefetchProfileTabs() {
  const data = state.characterData;
  whenIdle(async () => {
    if (state.characterData !== data) return;   // 已解绑或重新读取
    const me = myCharacterId();
    if (SERVER.kb) try {
      const kb = await loadKillboard();
      const [kills] = await Promise.all([
        kb.fetchZkill(`characterID/${me}/`),
        kb.fetchZkill(`stats/characterID/${me}/`).catch(() => null)
      ]);
      await kb.prepareKills(kills);
    } catch { /* 后台预取失败不提示，打开战斗记录时会重试 */ }
    if (state.characterData === data && !state.contracts) loadContracts().catch(() => {});
  }, 4000);
}

// 浏览器空闲时执行（不支持 requestIdleCallback 时延迟执行）
function whenIdle(fn, timeout = 3000) {
  if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(() => fn(), { timeout });
  else window.setTimeout(fn, Math.min(timeout, 1500));
}

// ===== 游戏内图标（EVE 官方图片服务器）=====
const GAME_ICON = {
  capsule: 670,        // 太空舱：飞行员诞生
  skillbook: 3300,     // 技能书
  structure: 35832,    // 星城（玩家建筑类型需授权才能查询，统一用空堡图标）
  concord: 1000125     // 统合部
};

function gameImage(path, size = 64) {
  return eveImage(path, size);
}

// 当前位置图标：空间站 → 空间站建筑类型；玩家建筑 → 星城；太空中 → 所在星系的恒星
async function resolveLocationIconType(loc) {
  if (!loc || loc.__error) return null;
  try {
    if (loc.station_id) return (await fetchESI('/universe/stations/' + loc.station_id + '/')).type_id;
    if (loc.structure_id) return GAME_ICON.structure;
    const system = await fetchESI('/universe/systems/' + loc.solar_system_id + '/');
    return (await fetchESI('/universe/stars/' + system.star_id + '/')).type_id;
  } catch {
    return null;
  }
}

// ===== 角色主视觉：军团/联盟/安全等级标签 + 关键数字 =====
const ICON_PATHS = {
  user: '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  users: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  award: '<circle cx="12" cy="8" r="7"/><polyline points="8.21 13.89 7 23 12 20 17 23 15.79 13.88"/>',
  building: '<rect x="4" y="2" width="16" height="20" rx="2"/><path d="M9 22v-4h6v4"/><path d="M8 6h.01M12 6h.01M16 6h.01M8 10h.01M12 10h.01M16 10h.01M8 14h.01M12 14h.01M16 14h.01"/>',
  flag: '<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" y1="22" x2="4" y2="15"/>',
  pin: '<path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/>',
  rocket: '<path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z"/><path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z"/><path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0"/><path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5"/>',
};

function icon(name) {
  return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + (ICON_PATHS[name] || '') + '</svg>';
}

// image 为图片服务器路径（如 corporations/1000035/logo）；没有可用的游戏图标时退回线条图标
function infoCard(image, label, value, wide = false, fallback = 'user') {
  const iconHtml = image
    ? `<div class="info-icon game"><img src="${gameImage(image)}" alt="" loading="lazy" width="40" height="40"></div>`
    : `<div class="info-icon">${icon(fallback)}</div>`;
  return `<div class="info-card${wide ? ' wide' : ''}">${iconHtml}<div class="info-text"><span>${label}</span><strong>${value}</strong></div></div>`;
}

function infoSection(title, body) {
  return `<section class="info-section"><h4 class="info-section-title">${title}</h4><div class="info-grid">${body}</div></section>`;
}

function renderProfileHero() {
  const all = allMode();
  const data = profileData();
  const ch = all ? {} : data.character || {};
  heroIdentity(all);
  $('unbindEsiBtn').hidden = all;   // 全部角色时不知道要解绑哪个，切回单个角色再解绑
  const chips = [];
  if (all) {
    const list = allChars.list();
    const me = myCharacterId();
    chips.push(`<span class="chip">${icon('users')}${list.length} 个角色</span>`);
    chips.push(`<label class="chip loc-pick" title="位置、舰船、舰队、邮件、军团，以及星图定位、设路点、游戏内打开等操作都用这个角色">${icon('pin')}<span>定位角色</span>` +
      `<select data-loc-char aria-label="定位角色" translate="no">${list.map((a) => `<option value="${a.id}"${a.id === me ? ' selected' : ''}>${esc(a.name)}</option>`).join('')}</select></label>`);
  }
  const logo = (path) => `<img src="${gameImage(path, 32)}" alt="" width="16" height="16">`;
  if (ch.corporation_id) chips.push(`<span class="chip" title="军团">${logo('corporations/' + ch.corporation_id + '/logo')}${esc(displayName(ch.corporation_id))}</span>`);
  if (ch.alliance_id) chips.push(`<span class="chip" title="联盟">${logo('alliances/' + ch.alliance_id + '/logo')}${esc(displayName(ch.alliance_id))}</span>`);
  if (ch.security_status !== undefined) {
    const sec = Number(ch.security_status);
    const cls = sec >= 0 ? 'sec-high' : sec > -5 ? 'sec-low' : 'sec-null';
    chips.push(`<span class="chip ${cls}" title="角色安全等级">${logo('corporations/' + GAME_ICON.concord + '/logo')}安全等级 ${sec.toFixed(2)}</span>`);
  }
  $('profileChips').innerHTML = chips.join('');
  $('profileCorp').textContent = chips.length ? '' : (ch.race_name || '');
  if (all && !state.allData) { $('profileHeroStats').hidden = true; return; }

  const stat = (label, value, sub = '') => `<div class="hero-stat"><span class="hero-stat-label">${label}</span><span class="hero-stat-value">${value}${sub ? '<span class="hero-stat-sub">' + sub + '</span>' : ''}</span></div>`;
  const assets = Array.isArray(data.assets) ? data.assets : null;
  const orders = Array.isArray(data.orders) ? data.orders : null;
  const skillsOk = data.skills && !data.skills.__error;
  const locations = assets ? new Set(assets.map((a) => a.rootId)).size : 0;
  const sells = orders ? orders.filter((o) => !o.is_buy_order).length : 0;
  $('profileHeroStats').innerHTML =
    stat(all ? '钱包合计' : '钱包余额', typeof data.wallet === 'number' ? formatISK(data.wallet) : '—', typeof data.wallet === 'number' ? 'ISK' : '') +
    stat(all ? '技能点合计' : '技能点', skillsOk ? formatISK(data.skills.total_sp) : '—', skillsOk ? 'SP' : '') +
    stat('资产', assets ? formatNumber(assets.length) + ' 项' : '—', assets ? locations + ' 个位置' : '') +
    stat('市场订单', orders ? orders.length + ' 笔' : '—', orders ? sells + ' 卖 · ' + (orders.length - sells) + ' 收' : '');
  $('profileHeroStats').hidden = false;
}

// 头像与名字：单个角色显示本人；全部角色显示最多 4 个头像拼在一起
function heroIdentity(all) {
  const img = $('profileAvatar');
  const ring = img.parentElement;
  let grid = ring.querySelector('.avatar-grid');
  if (all) {
    const list = allChars.list().slice(0, 4);
    if (!grid) { grid = document.createElement('div'); grid.className = 'avatar-grid'; ring.appendChild(grid); }
    grid.dataset.n = list.length;
    grid.innerHTML = list.map((a) => `<img src="${gameImage('characters/' + a.id + '/portrait', 64)}" alt="">`).join('');
    img.hidden = true;
    $('profileName').textContent = '全部角色';
    return;
  }
  grid?.remove();
  img.hidden = false;
  const token = state.esiToken || readEsiToken();
  if (!token) return;
  const src = eveImage('characters/' + token.character_id + '/portrait', 128);
  if (img.getAttribute('src') !== src) img.src = src;
  $('profileName').textContent = token.character_name || ('角色 ' + token.character_id);
}

function typeName(typeId) {
  return state.typeNames?.get(Number(typeId)) || state.allData?.typeNames?.get(Number(typeId)) || 'Type ' + typeId;
}

function activeProfileTab() {
  const active = document.querySelector('.profile-tabs .tab-link.active');
  return active ? active.dataset.profile : 'info';
}

function profileRow(cells, attrs = '') {
  return '<tr' + attrs + '>' + cells.map((c) => '<td>' + c + '</td>').join('') + '</tr>';
}

// ===== 物品估值：所选交易中心（或全宇宙）的最低卖价 / 最高收购价 =====
// 资产、合同、估价、军团资产、挖矿、行星存量、击杀详情、装配等处共用同一个选择，默认吉他（曙光服为索巴色基）。
// 全宇宙：所有星域空间站与建筑订单里的最低卖 / 最高收，由击杀记录服务每小时汇总，只有宁静服可用
const VAL_UNIVERSE = { id: 0, name: '所有星域', en: 'Universe', hub: { id: 0, name: '全宇宙', system: 0 }, all: true };
const VALUATION_SOURCES = SERVER.kb ? [...REGIONS, VAL_UNIVERSE] : REGIONS;
function valuationRegion() {
  const v = store.get('eve-valuation-region');
  return VALUATION_SOURCES.find((r) => String(r.id) === v) || REGIONS[0];
}
function setValuationRegion(id) { store.set('eve-valuation-region', String(id)); }
// 估值来源下拉框；attrs 例如 'id="valuationRegion"' 或 'data-val-src'
function valuationSelect(attrs, region = valuationRegion()) {
  return '<label class="select-wrap val-src" title="估值使用的价格：交易中心空间站的最低卖价 / 最高收购价">' +
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>' +
    '<select ' + attrs + ' class="region-select" aria-label="估值价格来源">' +
      VALUATION_SOURCES.map((r) => `<option value="${r.id}"${r.id === region.id ? ' selected' : ''}>${esc(r.hub.name)} · ${esc(r.name)}</option>`).join('') +
    '</select></label>';
}
// 成交中位价：和倒卖排行同一套数据（服务器汇总的交易中心近 1 / 7 / 14 / 30 天每日成交均价的中位数，宁静服才有）；天数全站估值共用
const VAL_MED_DAYS = [1, 7, 14, 30];
const valuationMedDays = () => { const d = Number(store.get('eve-valuation-med')); return VAL_MED_DAYS.includes(d) ? d : 7; };
const hasMedPrice = () => Boolean(SERVER.kb);
const medOf = (p, days = valuationMedDays()) => p?.med?.[days] ?? null;
// 买卖中间价：（最低卖价 + 最高收价）÷ 2，卖单、收单都有才算
const splitOf = (p) => (p?.sell != null && p?.buy != null ? (p.sell + p.buy) / 2 : null);
function splitCard(label, total, priced, n) {
  return valuationCard(label + ' · 买卖中间价', formatISK(total) + ' ISK', `<span title="（最低卖价 + 最高收价）÷ 2，卖单和收单都有的物品才计入">${priced}/${n} 项同时有卖单和收单</span>`, 'is-split');
}
// 天数切换（卡片里的 24 小时 / 7 / 14 / 30 天）：记下后让同一块里的估值来源下拉框触发一次 change，各页面照常重画
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-val-med]');
  if (!b) return;
  store.set('eve-valuation-med', b.dataset.valMed);
  let el = b;
  for (let i = 0; i < 8 && el; i++, el = el.parentElement) {
    const sel = el.querySelector?.('.val-src select');
    if (sel) { sel.dispatchEvent(new Event('change', { bubbles: true })); return; }
  }
});
function medDaysPicker(days = valuationMedDays()) {
  return '<span class="val-med-days" role="group" aria-label="成交价天数">' + VAL_MED_DAYS.map((d) => `<button type="button" data-val-med="${d}" class="${d === days ? 'active' : ''}">${d === 1 ? '24 小时' : d + ' 天'}</button>`).join('') + '</span>';
}
// 一组物品（[{ type_id, quantity, is_blueprint_copy }]）按当前来源估值：{ region, sell, buy, mid, n, sellN, buyN, midN, days, price(id) }
async function valuateItems(items, onProgress) {
  const region = valuationRegion();
  const days = valuationMedDays();
  const list = items.filter((i) => !i.is_blueprint_copy && i.type_id);
  const ids = [...new Set(list.map((i) => Number(i.type_id)))];
  await fetchHubPrices(region, ids, onProgress);
  const r = { region, days, sell: 0, buy: 0, mid: 0, split: 0, n: ids.length, sellN: 0, buyN: 0, midN: 0, splitN: 0, price: (id) => { const p = hubPrice(region, id) || {}; return { ...p, mid: medOf(p, days) }; } };
  for (const i of list) {
    const p = hubPrice(region, i.type_id), q = valuationQuantity(i.quantity);
    if (p?.sell != null) r.sell += p.sell * q;
    if (p?.buy != null) r.buy += p.buy * q;
    if (splitOf(p) != null) r.split += splitOf(p) * q;
    if (medOf(p, days) != null) r.mid += medOf(p, days) * q;
  }
  r.sellN = ids.filter((t) => hubPrice(region, t)?.sell != null).length;
  r.buyN = ids.filter((t) => hubPrice(region, t)?.buy != null).length;
  r.midN = ids.filter((t) => medOf(hubPrice(region, t), days) != null).length;
  r.splitN = ids.filter((t) => splitOf(hubPrice(region, t)) != null).length;
  return r;
}
// 估值卡片：最低卖 / 最高收 / 成交中位价（宁静服）
function medCard(label, total, priced, n, region, days = valuationMedDays()) {
  return valuationCard(label + ' · 成交中位价', formatISK(total) + ' ISK',
    `<span title="${esc(region.hub.name)} 近 ${days} 天每日成交均价的中位数（与倒卖排行同一数据），不受挂单乱价影响">${priced}/${n} 种有成交价</span>` + medDaysPicker(days), 'is-mid');
}
// withSplit：资产类页面另加一张「买卖中间价」
function valuationCards(v, label = '物品估值', withSplit = false) {
  const where = esc(v.region.hub.name);
  return valuationCard(label + ' · 最低卖价', formatISK(v.sell) + ' ISK', `${v.sellN}/${v.n} 种在 ${where} 有卖单`, 'is-sell') +
    valuationCard(label + ' · 最高收价', formatISK(v.buy) + ' ISK', `${v.buyN}/${v.n} 种在 ${where} 有收单`, 'is-buy') +
    (withSplit ? splitCard(label, v.split, v.splitN, v.n) : '') +
    (hasMedPrice() ? medCard(label, v.mid, v.midN, v.n, v.region, v.days) : '');
}
const valuation = { sources: VALUATION_SOURCES, region: valuationRegion, set: setValuationRegion, select: valuationSelect, items: valuateItems, cards: valuationCards,
  medDays: valuationMedDays, hasMed: hasMedPrice, medOf, medDaysPicker };

// regionId:typeId -> { sell, buy, at }；保存在本地 12 小时，重新打开页面不必重查。点「刷新行情」清空当前市场
const HUB_PRICE_KEY = serverKey('eve-hub-prices-v3');   // v2：伊甸币改查全服统一市场，旧缓存里是空价格；v3：带成交中位价
const HUB_PRICE_TTL = 12 * 3600e3;
state.hubPriceCache = loadHubPriceCache();
state.hubPriceInflight = new Map();   // 正在查询的物品，后台预取与页面渲染共用同一请求
state.profileStation = null; // 当前查看的空间站（null 表示资产总估值）

function loadHubPriceCache() {
  const map = new Map();
  try {
    const raw = JSON.parse(localStorage.getItem(HUB_PRICE_KEY) || '{}');
    const now = Date.now();
    for (const [key, [sell, buy, at, med]] of Object.entries(raw)) {
      if (now - at < HUB_PRICE_TTL) map.set(key, { sell, buy, at, med: med || null });
    }
  } catch { /* 忽略 */ }
  return map;
}

function saveHubPriceCache() {
  try {
    const obj = {};
    for (const [key, v] of state.hubPriceCache) if (!v.failed) obj[key] = v.med ? [v.sell, v.buy, v.at || Date.now(), v.med] : [v.sell, v.buy, v.at || Date.now()];
    localStorage.setItem(HUB_PRICE_KEY, JSON.stringify(obj));
  } catch { /* 存储已满或隐私模式：只保留会话内缓存 */ }
}

// 当前市场行情中最早的查询时间（用于提示行情新旧）
function hubPriceTime(region, typeIds) {
  let oldest = Infinity;
  for (const t of typeIds) {
    const at = state.hubPriceCache.get(region.id + ':' + t)?.at;
    if (at && at < oldest) oldest = at;
  }
  return Number.isFinite(oldest) ? oldest : null;
}

async function fetchHubPrices(region, typeIds, onProgress, maxAge = HUB_PRICE_TTL) {
  const keyOf = (t) => region.id + ':' + t;
  const fresh = (t) => { const c = state.hubPriceCache.get(keyOf(t)); return c && (c.failed || Date.now() - c.at <= maxAge); };   // 读取失败的本次会话不再重试
  const todo = typeIds.filter((t) => !fresh(t) && !state.hubPriceInflight.has(keyOf(t)));
  const waiting = typeIds.map((t) => state.hubPriceInflight.get(keyOf(t))).filter(Boolean);
  let done = typeIds.length - todo.length - waiting.length;
  onProgress?.(done, typeIds.length);
  waiting.forEach((p) => p.then(() => onProgress?.(++done, typeIds.length)));
  const resolvers = new Map();
  for (const t of todo) state.hubPriceInflight.set(keyOf(t), new Promise((res) => resolvers.set(t, res)));
  const settle = (typeId, entry) => {
    state.hubPriceCache.set(keyOf(typeId), entry);
    state.hubPriceInflight.delete(keyOf(typeId));
    resolvers.get(typeId)();
    onProgress?.(++done, typeIds.length);
  };
  let rest = todo;
  // 本站服务器约每 5 分钟整读交易中心订单（宁静服全宇宙价格每小时汇总），一次查 200 种；
  // 服务不可用（国服刚开始读、旧版不支持国服）时退回逐个物品查（先问本站行情缓存，再直连 ESI）
  if (SERVER.kb || !region.all) {
    const viaServer = todo.filter((t) => !GLOBAL_MARKET_TYPES.has(Number(t)));
    const ok = new Set();
    for (let i = 0; i < viaServer.length; i += 200) {
      const batch = viaServer.slice(i, i + 200);
      let data = null;
      try {
        const res = await fetch(`/api/v1/prices?server=${SERVER.id}&types=${batch.join(',')}&hub=${region.all ? 'all' : region.id}`);
        if (res.ok) data = await res.json();
      } catch { /* 走 ESI */ }
      if (!data?.hub || !data.types || (data.server || 'tq') !== SERVER.id) break;   // 旧版服务器不认 server 参数，给的是宁静服
      for (const t of batch) {
        const p = data.types[t] || {};
        settle(t, { sell: p.sell ?? null, buy: p.buy ?? null, med: p.med || null, at: Date.now() });
        ok.add(t);
      }
    }
    rest = todo.filter((t) => !ok.has(t));
  }
  let cursor = 0;
  const worker = async () => {
    while (cursor < rest.length) {
      const typeId = rest[cursor++];
      let entry = { sell: null, buy: null, at: Date.now() };
      try {
        const global = GLOBAL_MARKET_TYPES.has(Number(typeId));   // 伊甸币：全服统一市场，不限交易中心
        if (region.all && !global) throw new Error('全宇宙价格需要击杀记录服务');
        const orders = await fetchESIPaged(`/markets/${global ? GLOBAL_MARKET_REGION : region.id}/orders/?order_type=all&type_id=${typeId}`);
        for (const o of orders) {
          if (!global && o.location_id !== region.hub.id) continue;
          if (o.is_buy_order) entry.buy = entry.buy === null ? o.price : Math.max(entry.buy, o.price);
          else entry.sell = entry.sell === null ? o.price : Math.min(entry.sell, o.price);
        }
      } catch { entry = { sell: null, buy: null, failed: true }; }
      settle(typeId, entry);
    }
  };
  await Promise.all([...Array.from({ length: 8 }, worker), ...waiting]);
  if (todo.length) saveHubPriceCache();
}

// 需要查询行情的资产物品：蓝图副本无法出售；没有全服均价的物品基本不可交易。按估算价值排序，最多 1500 种
async function tradableAssetTypes(assets) {
  const avgMap = await getMarketPriceMap();
  const qtyByType = new Map();
  assets.forEach((a) => { if (!a.is_blueprint_copy) qtyByType.set(a.type_id, (qtyByType.get(a.type_id) || 0) + valuationQuantity(a.quantity)); });
  return [...qtyByType.keys()].filter((t) => avgMap.size === 0 || avgMap.has(t))
    .sort((x, y) => (avgMap.get(y) || 0) * qtyByType.get(y) - (avgMap.get(x) || 0) * qtyByType.get(x))
    .slice(0, 1500);
}

// 绑定后读完角色数据，浏览器空闲时在后台算好资产估值所需行情；打开资产页时直接用缓存
function prefetchAssetPrices() {
  const assets = profileData().assets;
  if (!Array.isArray(assets) || !assets.length) return;
  const run = async () => {
    try {
      if (profileData().assets !== assets) return;   // 已解绑、重新读取或切换了全部角色
      const region = valuationRegion();
      const tradable = await tradableAssetTypes(assets);
      if (tradable.some((t) => !state.hubPriceCache.has(region.id + ':' + t))) await fetchHubPrices(region, tradable);
      if (profileData().assets === assets) renderProfileStationNav(stationSummaries());
    } catch { /* 后台预取失败不提示，打开资产页时会重试 */ }
  };
  if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(run, { timeout: 5000 });
  else window.setTimeout(run, 1500);
}

function hubPrice(region, typeId) {
  return state.hubPriceCache.get(region.id + ':' + typeId);
}

// 按位置汇总资产，供侧栏站点树和表格分组使用
function stationSummaries() {
  const assets = Array.isArray(profileData().assets) ? profileData().assets : [];
  const region = valuationRegion();
  const days = valuationMedDays();
  const map = new Map();
  for (const a of assets) {
    if (!map.has(a.rootId)) map.set(a.rootId, { id: a.rootId, name: locationName(a.rootId), assets: [], sell: 0, buy: 0, mid: 0, split: 0 });
    const group = map.get(a.rootId);
    group.assets.push(a);
    const p = a.is_blueprint_copy ? null : hubPrice(region, a.type_id);
    const qty = valuationQuantity(a.quantity);
    if (p?.sell != null) group.sell += p.sell * qty;
    if (p?.buy != null) group.buy += p.buy * qty;
    if (splitOf(p) != null) group.split += splitOf(p) * qty;
    if (medOf(p, days) != null) group.mid += medOf(p, days) * qty;
  }
  return [...map.values()].sort((x, y) => y.sell - x.sell || y.assets.length - x.assets.length);
}

const ASSET_ROW_LIMIT = 500; // 单个空间站最多显示的行数（估值仍按全部物品计算）

// 装配槽位：HiSlot0 → 高槽 1，RigSlot2 → 改装件槽 3
const FITTING_SLOT_ZH = { Hi: '高槽', Med: '中槽', Lo: '低槽', Rig: '改装件槽', SubSystem: '子系统槽', Service: '服务槽' };

function assetFlagLabel(flag) {
  const m = /^(Hi|Med|Lo|Rig|SubSystem|Service)Slot(\d)$/.exec(flag || '');
  if (m) return FITTING_SLOT_ZH[m[1]] + ' ' + (Number(m[2]) + 1);
  return zhLabel(ASSET_FLAG_ZH, flag, flag || '');
}

// ===== 突变装备（深渊）：/dogma/dynamic/items/{type_id}/{item_id}/ =====
// 每件突变装备属性不同，资产里只能看到型号；按 item_id 读真实属性，与原型装备（source_type_id）的属性逐项对比。
// 属性中文名与单位来自 dogma-attr-zh.json（build_dogma_names.mjs 由 SDE 生成）。击杀邮件里没有 item_id，无法读取。
const isMutated = (name, a) => a.is_singleton && /深渊|Abyssal/.test(name) && !/纤维|Filament/.test(name);
let dogmaNamesPromise = null;
const dogmaNames = () => dogmaNamesPromise || (dogmaNamesPromise = fetch('./dogma-attr-zh.json?v=1').then((r) => r.json()).catch(() => { dogmaNamesPromise = null; return { attrs: {}, units: {} }; }));
const SKIP_UNITS = new Set([115, 116, 117, 119, 129, 136, 137, 140, 141, 142]);
function fmtAttr(v, unit, units) {
  const n = (x, d = 2) => Number(x.toFixed(d)).toLocaleString('zh-CN');
  switch (unit) {
    case 101: return n(v / 1000) + ' 秒';
    case 108: case 111: return n((1 - v) * 100) + '%';
    case 109: return n((v - 1) * 100) + '%';
    case 127: return n(v * 100) + '%';
    default: return n(v) + (units[unit] ? ' ' + units[unit] : '');
  }
}
// 深渊装备估价（MutaMarket，经 kb_service 代理）：突变属性弹窗与估价页共用，首次用到时加载
let abyssalLoading = null;
function loadAbyssal() {
  if (!abyssalLoading) abyssalLoading = import('./abyssal.js?v=v4').then((m) => {
    m.initAbyssal({ esc, formatISK, formatNumber, resolveTypeNames, openDynamicItem });
    return m;
  }).catch((error) => { abyssalLoading = null; throw error; });
  return abyssalLoading;
}
function mountAbyssal(el, typeId, itemId) {
  loadAbyssal().then((m) => { if (el.isConnected) m.mountItem(el, typeId, itemId); })
    .catch((error) => { el.innerHTML = '<p class="text-muted">深渊估价加载失败：' + esc(error.message) + '</p>'; });
}

async function openDynamicItem(typeId, itemId) {
  let modal = $('dynModal');
  if (!modal) {
    modal = document.createElement('div');
    modal.className = 'modal';
    modal.id = 'dynModal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.innerHTML = `<div class="modal-backdrop" data-dyn-close></div><div class="modal-content dyn-modal">
      <div class="modal-header"><h3 id="dynTitle">突变属性</h3><button class="modal-close" data-dyn-close aria-label="关闭"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button></div>
      <div class="modal-body" id="dynBody"></div></div>`;
    document.body.appendChild(modal);
    modal.addEventListener('click', (e) => { if (e.target.closest('[data-dyn-close]')) modal.hidden = true; });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !modal.hidden) { e.stopImmediatePropagation(); modal.hidden = true; } }, true);
  }
  modal.hidden = false;
  const body = $('dynBody');
  body.innerHTML = '<div id="dynAttrs"><div class="pi-loading">读取突变属性…</div></div><div id="dynAby"></div>';
  const attrsEl = $('dynAttrs');
  mountAbyssal($('dynAby'), typeId, itemId);
  try {
    const [dyn, names] = await Promise.all([fetchESI(`/dogma/dynamic/items/${typeId}/${itemId}/`), dogmaNames()]);
    const [source, typeNames] = await Promise.all([
      fetchESI(`/universe/types/${dyn.source_type_id}/`).catch(() => null),
      resolveTypeNames([typeId, dyn.source_type_id, dyn.mutator_type_id])
    ]);
    const base = new Map((source?.dogma_attributes || []).map((x) => [x.attribute_id, x.value]));
    const rows = dyn.dogma_attributes.map((x) => ({ id: x.attribute_id, value: x.value, base: base.get(x.attribute_id), meta: names.attrs[x.attribute_id] }))
      .filter((r) => r.meta && !SKIP_UNITS.has(r.meta[1]) && r.base !== undefined)
      // 负值属性（如缠绕光束的速度加成 -50%）按绝对值比较：幅度越大效果越强
      .map((r) => ({ ...r, diff: !r.base ? 0 : r.base < 0 ? (Math.abs(r.value) - Math.abs(r.base)) / Math.abs(r.base) : (r.value - r.base) / Math.abs(r.base) }))
      .sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));
    const changed = rows.filter((r) => Math.abs(r.diff) > 1e-6);
    const creator = dyn.created_by ? (await resolveNames([dyn.created_by]).catch(() => ({ names: new Map() }))).names.get(dyn.created_by) : '';
    $('dynTitle').textContent = typeNames.get(typeId) || '突变属性';
    const row = (r) => {
      // 百分比类单位（108/111）数值越小越好显示时取反
      const better = r.meta[2] ? r.diff > 0 : r.diff < 0;
      const cls = Math.abs(r.diff) < 1e-6 ? '' : better ? 'up' : 'down';
      return `<tr><td>${esc(r.meta[0])}</td><td>${esc(fmtAttr(r.base, r.meta[1], names.units))}</td><td><b class="${cls}">${esc(fmtAttr(r.value, r.meta[1], names.units))}</b></td>
        <td class="${cls}">${Math.abs(r.diff) < 1e-6 ? '—' : (r.diff > 0 ? '+' : '') + (r.diff * 100).toFixed(1) + '%'}</td></tr>`;
    };
    if (!attrsEl.isConnected) return;
    attrsEl.innerHTML = `<p class="dyn-meta">原型：<b>${esc(typeNames.get(dyn.source_type_id) || dyn.source_type_id)}</b> · 突变质体：${esc(typeNames.get(dyn.mutator_type_id) || dyn.mutator_type_id)}${creator ? ' · 制作者：' + esc(creator) : ''}</p>
      <div class="table-scroll"><table class="pc-mini-table"><thead><tr><th>属性</th><th>原型</th><th>突变后</th><th>变化</th></tr></thead><tbody>${changed.map(row).join('')}</tbody></table></div>
      ${rows.length > changed.length ? `<details class="dyn-more"><summary>未变化的属性（${rows.length - changed.length}）</summary><table class="pc-mini-table"><tbody>${rows.filter((r) => !changed.includes(r)).map(row).join('')}</tbody></table></details>` : ''}
`;
  } catch (error) {
    if (attrsEl.isConnected) attrsEl.innerHTML = '<p class="text-muted">突变属性读取失败：' + esc(error.message) + '</p>';
  }
}

function assetSlotLabel(asset) {
  const flag = assetFlagLabel(asset.location_flag);
  return asset.parent ? flag + ' · ' + typeName(asset.parent.type_id) : flag;
}

// 确保当前估价市场的行情已查询完毕；渲染已过期（切走/换站）时返回 null
async function ensureAssetPrices(box, assets, seq) {
  const region = valuationRegion();
  const tradable = await tradableAssetTypes(assets);
  if (seq !== state.assetRenderSeq) return null;
  if (tradable.some((t) => !state.hubPriceCache.has(region.id + ':' + t))) {
    box.innerHTML = '<div class="loading-block"><span class="spinner"></span><span id="priceProgress">正在查询 ' + esc(region.hub.name) + ' 行情…</span></div>';
    await fetchHubPrices(region, tradable, (done, total) => {
      const el = $('priceProgress');
      if (el) el.textContent = '正在查询 ' + region.hub.name + ' 行情 ' + done + ' / ' + total;
    });
    if (seq !== state.assetRenderSeq) return null;
  }
  return { region, tradable };
}

function assetToolbar(region, extra = '') {
  return '<div class="valuation-toolbar">' + extra +
    '<span class="toolbar-spacer"></span>' +
    valuationSelect('id="valuationRegion"', region) +
    '<button class="btn btn-ghost" id="tradeFeeBtn" title="技能与交易税费：估值卡片的税后金额按此计算">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M19 5 5 19"/><circle cx="6.5" cy="6.5" r="2.5"/><circle cx="17.5" cy="17.5" r="2.5"/></svg><span>' + esc(TF.summary()) + '</span></button>' +
    '<button class="btn" id="refreshPricesBtn" title="清除缓存并重新查询行情">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg><span>刷新行情</span></button>' +
  '</div>';
}

// 估价市场选择 + 刷新行情；资产页与合同详情共用
function bindAssetToolbar(region, tab = 'assets') {
  $('valuationRegion').addEventListener('change', (e) => {
    setValuationRegion(e.target.value);
    renderProfileTab(tab);
  });
  $('tradeFeeBtn')?.addEventListener('click', () => TF.openFeeDialog());
  $('refreshPricesBtn').addEventListener('click', () => {
    for (const key of [...state.hubPriceCache.keys()]) if (key.startsWith(region.id + ':')) state.hubPriceCache.delete(key);
    saveHubPriceCache();
    renderProfileTab(tab);
  });
}

// ===== 资产里的深渊装备估价：默认不估，点按钮后开启（记在本机）=====
// 每件先看 MutaMarket 已有的估价（只读，不会导入），MutaMarket 没有的再用本站模型（kb_service AbyssalModel）；
// 晨曦 / 曙光只有本站模型（用本站读的国服公开合同训练，服务器按 server 选模型）
const ABY_EST = Boolean(SERVER.kb) || SERVER.id === 'serenity' || SERVER.id === 'infinity';
const ABY_ASSET_KEY = 'eve-abyss-assets';
let abyAssetForce = null;   // 本次会话里点过的开关（无痕模式下 localStorage 不可用时也生效）
const abyAssetOn = () => { if (abyAssetForce != null) return abyAssetForce; try { return localStorage.getItem(ABY_ASSET_KEY) === '1'; } catch { return false; } };
const abyEst = new Map();   // item_id -> { value, source, model, error }
let abyEstRun = null;
const mutatedAssets = (list) => list.filter((a) => a.item_id && isMutated(typeName(a.type_id), a));
function estimateAbyssalAssets(list) {
  if (abyEstRun) return abyEstRun;
  const todo = list.filter((a) => !abyEst.has(a.item_id));
  if (!todo.length) return null;
  abyEstRun = (async () => {
    for (let i = 0; i < todo.length; i += 50) {
      const chunk = todo.slice(i, i + 50);
      try {
        const r = await fetch('/api/v1/abyssal/estimate', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ items: chunk.map((a) => ({ type_id: a.type_id, item_id: a.item_id })), server: SERVER.id }) });
        const body = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(body.error?.message || 'HTTP ' + r.status);
        chunk.forEach((a, j) => abyEst.set(a.item_id, body.results?.[j] || { error: '无结果' }));
      } catch (e) {
        chunk.forEach((a) => abyEst.set(a.item_id, { error: e.message, retry: true }));
      }
    }
  })().finally(() => {
    abyEstRun = null;
    if (activeProfileTab() === 'assets') renderProfileTab('assets');
  });
  return abyEstRun;
}
function abySummary(list) {
  const items = mutatedAssets(list);
  const out = { items, value: 0, n: 0, muta: 0, model: 0, failed: 0, retry: 0 };
  for (const a of items) {
    const x = abyEst.get(a.item_id);
    if (x?.value) { out.value += x.value; out.n++; x.source === 'mutamarket' ? out.muta++ : out.model++; }
    else if (x) { out.failed++; if (x.retry) out.retry++; }
  }
  return out;
}
// 资产估值卡片网格里的一张：未开启时是按钮，开启后是合计
function abyAssetCard(list) {
  if (!ABY_EST) return '';
  const s = abySummary(list);
  if (!s.items.length) return '';
  if (!abyAssetOn()) {
    return valuationCard('深渊装备', s.items.length + ' 件', '<button class="btn btn-sm" data-aby-assets="on">估价</button>', 'is-aby');
  }
  if (abyEstRun || s.items.some((a) => !abyEst.has(a.item_id))) {
    estimateAbyssalAssets(s.items);
    return valuationCard('深渊参考估价', '估价中…', '', 'is-aby');
  }
  return valuationCard('深渊参考估价', formatISK(s.value) + ' ISK',
    '<span title="MutaMarket ' + s.muta + ' 件 · 本站模型 ' + s.model + ' 件">' + s.n + '/' + s.items.length + ' 件有估价 · 不计入市场估值</span>' +
    '<span class="aby-act">' + (s.retry ? '<button class="btn btn-ghost btn-sm" data-aby-assets="retry">重试</button>' : '') +
    '<button class="btn btn-ghost btn-sm" data-aby-assets="off" title="不再自动估价深渊装备">关闭估价</button></span>', 'is-aby');
}
function abyAssetPill(a) {
  if (!abyAssetOn()) return '';
  const x = abyEst.get(a.item_id);
  if (!x) return ' <span class="pill aby-est-pill">估价中…</span>';
  if (!x.value) return ` <span class="pill aby-est-pill is-none" title="${esc(x.error || '')}">无估价</span>`;
  const src = x.source === 'mutamarket' ? 'MutaMarket' : '本站模型';
  const tip = x.source === 'mutamarket' ? 'MutaMarket 模型估价' : x.model?.scaled ? `本站模型估价（宁静服模型按本服比例 ×${x.model.scaled.ratio.toFixed(2)} 折算）`
    : `本站模型估价${x.model ? `（${x.model.data_count} 条合同数据，R² ${x.model.r2.toFixed(2)}）` : ''}`;
  return ` <span class="pill aby-est-pill" title="${esc(tip)}">≈ ${formatISK(x.value)} · ${src}</span>`;
}
function bindAbyAssets(box) {
  box.querySelectorAll('[data-aby-assets]').forEach((b) => b.addEventListener('click', () => {
    const act = b.dataset.abyAssets;
    try { act === 'off' ? localStorage.removeItem(ABY_ASSET_KEY) : localStorage.setItem(ABY_ASSET_KEY, '1'); } catch { /* 无痕模式：只在本次生效 */ }
    if (act === 'retry') for (const [k, v] of abyEst) if (v.retry) abyEst.delete(k);
    abyAssetForce = act !== 'off';
    renderProfileTab('assets');
  }));
}

// 资产页扩展（净值趋势、清仓小助手）：asset-tools.js
let assetTools = null;
let assetToolsLoading = null;
function loadAssetTools() {
  if (!assetToolsLoading) assetToolsLoading = import('./asset-tools.js?v=v7').then((m) => {
    m.initAssetTools({ esc, formatISK, formatNumber, typeName, serverKey, store, TF, server: SERVER.id, regions: REGIONS, showToast,
      regionHistory: (t, r) => (GLOBAL_MARKET_TYPES.has(Number(t)) ? regionHistory(t, GLOBAL_MARKET_REGION) : regionHistory(t, r)),   // 伊甸币是全服统一市场
      isActive: () => !$('profileView').hidden && activeProfileTab() === 'assets' });
    assetTools = m;
    return m;
  }).catch((error) => { assetToolsLoading = null; throw error; });
  return assetToolsLoading;
}

// ===== 粘贴导入的资产 =====
// 国服 ESI 的资产接口从 2026-11 下旬起时好时坏（返回 404，接口清单里也没有了）。读到 404 时，资产页可以把游戏里复制的物品列表
// 按位置粘贴进来（每个角色、每个位置一份，同一位置再导入就覆盖），存在本机；资产页、全部角色、制造规划的库存在 ESI 404 时用它代替，
// ESI 恢复后自动改回 ESI 的数据。粘贴的物品没有单件 ID，也不知道装在哪个箱子 / 船里，只按位置合计。
const PASTED_ASSETS_KEY = serverKey('eve-pasted-assets-v1');   // { 角色 ID: { 位置 ID: { at, items: [[typeId, 数量]] } } }，位置 0 = 未指定
const pastedAll = () => store.getJSON(PASTED_ASSETS_KEY, {}) || {};
const pastedLocs = (charId) => Object.entries(pastedAll()[charId] || {})
  .map(([id, v]) => ({ id: Number(id), at: v.at, items: v.items || [] })).sort((x, y) => y.at - x.at);
function pastedAssets(charId) {
  const locs = pastedLocs(charId);
  if (!locs.length) return null;
  return locs.flatMap((l) => l.items.map(([type_id, quantity]) => ({
    type_id, quantity, location_id: l.id, location_type: 'station', location_flag: 'Hangar', is_singleton: false, pasted: l.at
  })));
}
function savePastedLoc(charId, locId, items) {
  const all = pastedAll();
  const mine = { ...(all[charId] || {}) };
  if (items) mine[locId] = { at: Date.now(), items };
  else Reflect.deleteProperty(mine, String(locId));
  if (Object.keys(mine).length) all[charId] = mine;
  else Reflect.deleteProperty(all, String(charId));
  try { localStorage.setItem(PASTED_ASSETS_KEY, JSON.stringify(all)); return true; } catch { showToast('本机存储不可用，粘贴的资产没存上', 'error', 4000); return false; }
}
// 读资产：ESI 返回 404 时用粘贴的资产代替；没粘贴过就把 404 原样抛出（资产页据此显示粘贴入口）
async function readAssetsOr404(charId, read) {
  try { return await read(); } catch (error) {
    const list = error?.status === 404 ? pastedAssets(charId) : null;
    if (list) return list;
    throw error;
  }
}
// 导入 / 删除之后：当前角色的资产换成最新的粘贴数据，重画资产页
async function applyPastedAssets(charId) {
  const d = state.characterData;
  if (!d || myCharacterId() !== charId) return;
  const list = pastedAssets(charId);
  d.assets = list || { __error: 'ESI 404', status: 404 };
  if (list) {
    buildAssetLocations(list);
    const names = await resolveTypeNames(list.map((a) => a.type_id)).catch(() => new Map());
    state.typeNames = new Map([...(state.typeNames || []), ...names]);
    await resolveStructureNames(list.map((a) => a.rootId)).catch(() => {});
  }
  allCharCache.delete(charId);
  if (myCharacterId() !== charId) return;
  if (!allMode()) renderProfileHero();   // 顶部「资产 N 项 · N 个位置」
  if (activeProfileTab() === 'assets') renderProfileTab('assets');
}
// 粘贴面板的位置选项：当前停靠的位置、已粘贴过的、订单所在的、交易中心；其他 NPC 空间站 / 读过名字的玩家建筑用搜索
function pasteLocOptions(charId) {
  const d = state.characterData || {};
  const here = Number(d.location?.station_id || d.location?.structure_id) || 0;
  const pasted = pastedLocs(charId).map((l) => l.id);
  const orders = Array.isArray(d.orders) ? [...new Set(d.orders.map((o) => Number(o.location_id)))] : [];
  const out = [];
  const seen = new Set();
  const add = (group, ids) => { for (const id of ids) if (id && !seen.has(id)) { seen.add(id); out.push({ id, name: locationName(id), group }); } };
  add('当前位置', [here]);
  add('已粘贴', pasted);
  add('订单所在', orders);
  add('交易中心', REGIONS.map((r) => Number(r.hub.id)));
  out.push({ id: 0, name: locationName(0), group: '' });
  return { list: out, here };
}
function searchPasteLocs(q) {
  const lq = q.trim().toLowerCase();
  if (lq.length < 2) return [];
  const hit = (s) => String(s || '').toLowerCase().includes(lq);
  const out = [];
  for (const [id, v] of structureNameMap()) if (v?.n && hit(v.n) && out.length < 15) out.push({ id: Number(id), name: v.n, sub: '玩家建筑' });
  for (const [id, n] of Object.entries(state.npcNames?.stations || {})) {
    if (out.length >= 40) break;
    if (hit(n)) out.push({ id: Number(id), name: n, sub: '' });
  }
  return out;
}
function mountAssetPaste(box, { charId, reason, open }) {
  const el = document.createElement('div');
  box.prepend(el);
  const locs = pastedLocs(charId);
  const { list, here } = pasteLocOptions(charId);
  assetTools.mountPaste(el, {
    reason, open,
    locs: list,
    pick: state.profileStation ?? (here || locs[0]?.id || 0),
    pasted: locs.map((l) => ({ id: l.id, name: locationName(l.id), n: l.items.length, at: l.at })),
    search: searchPasteLocs,
    onImport: async (locId, text) => {
      const m = await loadAppraisalModule();
      const { items, unknown } = await m.parseItems(text);
      if (!items.size) return { n: 0, unknown };
      if (!savePastedLoc(charId, locId, [...items])) return { n: 0, unknown, failed: true };
      await applyPastedAssets(charId);
      return { n: items.size, unknown, name: locationName(locId) };
    },
    onRemove: async (locId) => {
      if (locId == null) for (const l of pastedLocs(charId)) savePastedLoc(charId, l.id, null);
      else savePastedLoc(charId, locId, null);
      await applyPastedAssets(charId);
    }
  });
}

async function renderAssetsTab(box) {
  await loadAssetTools().catch(() => null);
  const data = profileData();
  const assets = Array.isArray(data.assets) ? data.assets : null;
  // ESI 读不到资产（404）：单个角色时可以粘贴导入
  const pasteReason = IS_TQ ? 'ESI 读不到资产（404）' : 'ESI 读不到资产（404）：国服 ESI 的资产接口目前不可用';
  const canPaste = assetTools && !allMode() && myCharacterId();
  if (!assets && canPaste && data.assets?.status === 404) {
    box.innerHTML = '';
    mountAssetPaste(box, { charId: myCharacterId(), reason: pasteReason, open: true });
    return;
  }
  if (!assets) { box.innerHTML = '<p class="text-muted">资产读取失败或权限不足' + (data.assets?.__error ? '：' + esc(data.assets.__error) : '') + '</p>'; return; }
  if (!assets.length) { box.innerHTML = '<p class="text-muted">暂无资产记录</p>'; return; }

  const seq = (state.assetRenderSeq = (state.assetRenderSeq || 0) + 1);
  const ctx = await ensureAssetPrices(box, assets, seq);
  if (!ctx || activeProfileTab() !== 'assets') return;

  const groups = stationSummaries();
  const station = state.profileStation == null ? null : groups.find((g) => g.id === state.profileStation);
  if (!station) state.profileStation = null;
  renderProfileStationNav(groups);
  if (station) renderStationAssets(box, station, groups, ctx);
  else renderAssetsOverview(box, groups, ctx);
  if (canPaste && assets.some((a) => a.pasted)) mountAssetPaste(box, { charId: myCharacterId(), reason: pasteReason, open: false });
  bindAssetToolbar(ctx.region);
  $('clearanceBtn')?.addEventListener('click', () => {
    $('profileStationNav')?.querySelectorAll('.active').forEach((b) => b.classList.remove('active'));
    assetTools.showClearance(box, assets, () => renderProfileTab('assets'));
  });
  bindAbyAssets(box);
}

// 「资产估值」：总估值 + 各空间站汇总
function renderAssetsOverview(box, groups, { region, tradable }) {
  const data = profileData();
  const assets = data.assets;
  const orders = Array.isArray(data.orders) ? data.orders : [];
  const sellOrders = orders.filter((o) => !o.is_buy_order);
  const buyOrders = orders.filter((o) => o.is_buy_order);
  const sellOrderTotal = sellOrders.reduce((s, o) => s + o.price * o.volume_remain, 0);
  const buyOrderTotal = buyOrders.reduce((s, o) => s + o.price * o.volume_remain, 0);
  const assetSell = groups.reduce((s, g) => s + g.sell, 0);
  const assetBuy = groups.reduce((s, g) => s + g.buy, 0);
  const assetMid = groups.reduce((s, g) => s + g.mid, 0);
  const assetSplit = groups.reduce((s, g) => s + g.split, 0);
  const showMid = hasMedPrice();
  const nonBpc = assets.filter((a) => !a.is_blueprint_copy);
  const splitPriced = nonBpc.filter((a) => splitOf(hubPrice(region, a.type_id)) != null).length;
  const sellPriced = nonBpc.filter((a) => hubPrice(region, a.type_id)?.sell != null).length;
  const buyPriced = nonBpc.filter((a) => hubPrice(region, a.type_id)?.buy != null).length;
  const failed = tradable.filter((t) => hubPrice(region, t)?.failed).length;
  const priceAt = hubPriceTime(region, tradable);

  const rows = groups.map((g) => {
    const share = assetSell ? (g.sell / assetSell) * 100 : 0;
    return `<tr class="station-summary-row" data-open-station="${g.id}" tabindex="0" title="查看该空间站的资产">
        <td>${locationIcon(g.id)}<span class="station-link">${esc(g.name)}</span></td>
        <td>${formatNumber(g.assets.length)}</td>
        <td class="down">${g.sell ? formatISK(g.sell) : '—'}</td>
        <td class="up">${g.buy ? formatISK(g.buy) : '—'}</td>
        <td>${g.split ? formatISK(g.split) : '—'}</td>
        ${showMid ? `<td class="mid-cell">${g.mid ? formatISK(g.mid) : '—'}</td>` : ''}
        <td><span class="share-bar"><i style="width:${share.toFixed(1)}%"></i></span>${share ? share.toFixed(1) + '%' : '—'}</td>
      </tr>`;
  }).join('');

  const charId = allMode() ? 'all' : myCharacterId();   // 全部角色的净资产走势单独记
  const walletOk = typeof data.wallet === 'number';
  // 粘贴导入的资产往往只有几个位置，不记进净值趋势，免得走势忽高忽低
  if (!assets.some((a) => a.pasted)) assetTools?.recordNetWorth(charId, { sell: assetSell, buy: assetBuy, orders: sellOrderTotal + buyOrderTotal, wallet: walletOk ? data.wallet : null });
  box.innerHTML =
    assetToolbar(region, '<h3 class="asset-view-title">资产总估值</h3><button type="button" class="btn btn-ghost" id="clearanceBtn" title="每种物品去哪个交易中心卖、直接卖收单还是挂卖单">清仓小助手</button>') +
    (assetTools ? assetTools.netWorthHtml(charId) : '') +
    '<div class="valuation-grid">' +
      valuationCard('资产估值 · 最低卖价', formatISK(assetSell) + ' ISK', sellPriced + '/' + nonBpc.length + ' 项在 ' + esc(region.hub.name) + ' 有卖单' + netLine('挂卖单税后', assetSell * TF.netSell()), 'is-sell') +
      valuationCard('资产估值 · 最高收价', formatISK(assetBuy) + ' ISK', buyPriced + '/' + nonBpc.length + ' 项在 ' + esc(region.hub.name) + ' 有收单' + netLine('卖给收单税后', assetBuy * TF.netBuy()), 'is-buy') +
      splitCard('资产估值', assetSplit, splitPriced, nonBpc.length) +
      (showMid ? medCard('资产估值', assetMid, nonBpc.filter((a) => medOf(hubPrice(region, a.type_id)) != null).length, nonBpc.length, region) : '') +
      valuationCard('我的卖单', formatISK(sellOrderTotal) + ' ISK', sellOrders.length + ' 笔' + netLine('全部成交税后', sellOrderTotal * TF.netBuy()), 'is-order') +
      valuationCard('我的收单', formatISK(buyOrderTotal) + ' ISK', buyOrders.length + ' 笔', 'is-order') +
      valuationCard('资产 + 订单合计', formatISK(assetSell + sellOrderTotal + buyOrderTotal) + ' ISK',
        '按收价：' + formatISK(assetBuy + sellOrderTotal + buyOrderTotal) + ' ISK · 不含钱包', 'is-total') +
      abyAssetCard(assets) +
    '</div>' +
    '<p class="text-muted valuation-note" title="' + esc(region.hub.name) + ' 最低卖价 / 最高收价；蓝图副本与无行情物品不计入；行情本地缓存 12 小时">' +
      formatNumber(assets.length) + ' 项 · ' + groups.length + ' 个位置' +
      (priceAt ? ' · 行情 ' + new Date(priceAt).toLocaleString('zh-CN', { hour12: false, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '') +
      (failed ? ' · <span class="down">' + failed + ' 种行情查询失败</span>' : '') + '</p>' +
    '<div class="table-scroll"><table class="pc-mini-table station-summary"><thead><tr>' +
      '<th>空间站</th><th>物品数</th><th>卖价估值</th><th>收价估值</th><th>中间价估值</th>' + (showMid ? '<th>成交价估值</th>' : '') + '<th>占比（按卖价）</th>' +
    '</tr></thead><tbody>' + rows + '</tbody></table></div>' +
    (allMode() ? acAssetTable(region) : '');
  if (allMode()) bindAcSwitch(box);
  if (assetTools && box.querySelector('[data-nw-plot]')) loadKbCharts().then((m) => assetTools.bindNetWorth(box, m)).catch(() => {});
}

// ===== 全部角色（合并视图）=====
// 个人中心顶部角色栏的「全部角色」：把绑定的所有角色当成一个角色看——
//   合在一起：资产（按位置合并，物品前面是所属角色的头像）、市场订单、钱包（余额相加、流水合并）、合同、交易记录、战斗记录；
//   按角色分节：技能（概要）、克隆、挖矿、研究；
//   定位角色（就是当前令牌的角色，在头部的下拉框里换）：位置 / 舰船、舰队、邮件、军团，以及星图定位、设路点、游戏内打开等操作，和单角色时一样。
// 开关就是原来各页的「全部角色」（allChars，记在本机）；行星、工业页里的按钮也是它。
const allMode = () => allChars.on();
const profileData = () => (allMode() ? state.allData : state.characterData) || {};
const myIds = () => new Set(allMode() ? esiAccountList().map((a) => a.id) : [myCharacterId()]);
const allKey = () => esiAccountList().map((a) => a.id).sort((a, b) => a - b).join(',');
const ownerName = (id) => esiAccountList().find((a) => a.id === id)?.name || '角色 ' + id;
// 合并视图里每条记录前面的小头像（鼠标移上去显示角色名）
const ownerTag = (id) => (id ? `<img class="ac-own" src="${gameImage('characters/' + id + '/portrait', 32)}" alt="" width="18" height="18" loading="lazy" title="${esc(ownerName(id))}">` : '');
const allCharCache = new Map();   // 角色 ID -> { at, promise }（定位角色直接用已读好的数据）
state.allData = null;             // { key, chars: [{ id, name, d }], assets, orders, journal, wallet, skills, typeNames, names, queues }
let allDataLoading = null;

function charSummaryData(id) {
  const d = state.characterData;
  if (id === myCharacterId() && d) return Promise.resolve(d);
  const hit = allCharCache.get(id);
  if (hit && Date.now() - hit.at < 5 * 60e3) return hit.promise;
  // 没授权的项目不请求，免得一串 403
  const need = (scope, fn) => (allChars.can(id, scope) ? fn().catch((error) => ({ __error: error.message })) : Promise.resolve({ __error: '没有权限' }));
  const get = (scope, path) => need(scope, () => allChars.fetch(id, '/characters/' + id + path));
  const promise = Promise.all([
    allChars.can(id, 'esi-assets.read_assets.v1')
      ? readAssetsOr404(id, () => allChars.paged(id, '/characters/' + id + '/assets/')).catch((error) => ({ __error: error.message }))
      : Promise.resolve(pastedAssets(id) || { __error: '没有权限' }),
    get('esi-markets.read_character_orders.v1', '/orders/'),
    get('esi-wallet.read_character_wallet.v1', '/wallet/'),
    get('esi-wallet.read_character_wallet.v1', '/wallet/journal/?page=1'),
    get('esi-skills.read_skills.v1', '/skills/'),
    get('esi-location.read_location.v1', '/location/'),
    get('esi-location.read_ship_type.v1', '/ship/'),
    fetchESI('/characters/' + id + '/').catch((error) => ({ __error: error.message }))
  ]).then(([assets, orders, wallet, journal, skills, location, ship, character]) => {
    if (Array.isArray(assets)) buildAssetLocations(assets);
    return { assets, orders, wallet, journal, skills, location, ship, character };
  });
  allCharCache.set(id, { at: Date.now(), promise });
  return promise;
}

// 读齐所有角色并合并；已合并过（角色没变）就直接重画
function loadAllData() {
  if (!allMode()) return Promise.resolve();
  if (state.allData?.key === allKey()) { renderAllProfile(); return Promise.resolve(); }
  if (!allDataLoading) allDataLoading = loadAllDataImpl().finally(() => { allDataLoading = null; });
  return allDataLoading;
}

async function loadAllDataImpl() {
  const key = allKey();
  const chars = allChars.list();
  state.allData = null;
  state.allContracts = null;
  renderEsiAccounts();
  renderProfileHero();
  $('profileData').innerHTML = skCards(5) + skTitle(12) + skRows(6);
  const datas = await Promise.all(chars.map((a) => charSummaryData(a.id)));
  if (!allMode() || allKey() !== key) return;
  // 每条记录标上所属角色（_owner）；全部角色都读失败时保留第一个错误
  const merge = (k) => {
    if (!datas.some((d) => Array.isArray(d[k]))) return { __error: datas.map((d) => d[k]?.__error).find(Boolean) || '读取失败' };
    const out = [];
    datas.forEach((d, i) => { if (Array.isArray(d[k])) for (const x of d[k]) { x._owner = chars[i].id; out.push(x); } });
    return out;
  };
  const assets = merge('assets'), orders = merge('orders'), journal = merge('journal');
  if (Array.isArray(journal)) journal.sort((x, y) => new Date(y.date) - new Date(x.date) || (y.id || 0) - (x.id || 0));
  const total = (vals) => (vals.length ? vals.reduce((t, v) => t + v, 0) : null);
  const wallet = total(datas.map((d) => d.wallet).filter((v) => typeof v === 'number'));
  const sp = total(datas.filter((d) => d.skills && !d.skills.__error).map((d) => d.skills.total_sp || 0));
  const list = (x) => (Array.isArray(x) ? x : []);
  const [typeNames, names] = await Promise.all([
    resolveTypeNames([...list(assets).map((a) => a.type_id), ...list(orders).map((o) => o.type_id), ...datas.map((d) => d.ship?.ship_type_id)]),
    resolveNames([...list(journal).flatMap((j) => [j.first_party_id, j.second_party_id]), ...datas.flatMap((d) => [d.character?.corporation_id, d.character?.alliance_id])]
      .filter((x) => x && !officialName(x))).then((r) => r.names).catch(() => new Map()),
    resolveStructureNames([...list(assets).map((a) => a.rootId), ...list(orders).map((o) => o.location_id), ...datas.map((d) => d.location?.structure_id || 0)]).catch(() => {})
  ]);
  if (!allMode() || allKey() !== key) return;
  state.allData = {
    key, chars: chars.map((a, i) => ({ ...a, d: datas[i] })), assets, orders, journal, wallet,
    skills: sp == null ? { __error: '没有权限' } : { total_sp: sp }, typeNames, names, queues: null
  };
  renderAllProfile();
  prefetchAssetPrices();
}

function renderAllProfile() {
  state.esiNames = state.esiNames || new Map();
  for (const [k, v] of state.allData.names) state.esiNames.set(k, v);
  renderEsiAccounts();
  renderProfileHero();
  renderProfileStationNav(stationSummaries());
  renderProfileTab(activeProfileTab());
}

// 定位角色的数据以 state.characterData 为准（切换定位角色后是新读的）
function allCharData(id) {
  if (id === myCharacterId() && state.characterData) return state.characterData;
  return state.allData?.chars.find((c) => c.id === id)?.d || {};
}

const acName = (a) => `<button type="button" class="link-btn ac-name" data-ac-switch="${a.id}" title="只看这个角色"><img src="${gameImage('characters/' + a.id + '/portrait', 32)}" alt="" width="20" height="20" loading="lazy"><span translate="no">${esc(a.name)}</span></button>`;
const acFail = (x) => `<span class="text-muted" title="${esc(x?.__error || '')}">—</span>`;
function bindAcSwitch(box) {
  box.querySelectorAll('[data-ac-switch]').forEach((b) => b.addEventListener('click', () => {
    allChars.set(false);
    switchEsiAccount(Number(b.dataset.acSwitch));
  }));
}

// 角色概览：每个角色一行——所属、位置、舰船、钱包、技能点，可以把任一角色设为定位角色
function renderAllInfo(box) {
  const me = myCharacterId();
  const rows = allChars.list().map((a) => {
    const d = allCharData(a.id);
    const ok = (x) => (x && !x.__error ? x : null);
    const ch = ok(d.character) || {};
    const loc = ok(d.location), ship = ok(d.ship), skills = ok(d.skills);
    const where = loc ? displayName(loc.solar_system_id) + (loc.station_id ? ' · ' + locationName(loc.station_id) : loc.structure_id ? ' · ' + locationName(loc.structure_id) : '') : '';
    return `<tr${a.id === me ? ' class="ac-loc-row"' : ''}>
      <td>${acName(a)}${ch.corporation_id ? `<span class="cell-sub">${esc(displayName(ch.corporation_id))}${ch.alliance_id ? ' · ' + esc(displayName(ch.alliance_id)) : ''}</span>` : ''}</td>
      <td class="ac-where">${loc ? esc(where) : acFail(d.location)}</td>
      <td>${ship ? esc(typeName(ship.ship_type_id)) + (ship.ship_name ? `<span class="cell-sub" translate="no">${gameHtml(ship.ship_name)}</span>` : '') : acFail(d.ship)}</td>
      <td>${typeof d.wallet === 'number' ? formatISK(d.wallet) : acFail(d.wallet)}</td>
      <td>${skills ? formatISK(skills.total_sp) : acFail(d.skills)}</td>
      <td>${a.id === me ? `<span class="pill ac-loc-pill">${icon('pin')}定位角色</span>` : `<button type="button" class="btn btn-ghost btn-sm" data-loc-set="${a.id}" title="位置、舰船、舰队、邮件、军团，以及设路点、游戏内打开等操作改用这个角色">设为定位角色</button>`}</td></tr>`;
  }).join('');
  box.innerHTML = '<div class="table-scroll"><table class="pc-mini-table ac-table ac-info"><thead><tr>' +
    '<th>角色</th><th>位置</th><th>舰船</th><th>钱包</th><th>技能点</th><th></th></tr></thead><tbody>' + rows + '</tbody></table></div>';
  bindAcSwitch(box);
  box.querySelectorAll('[data-loc-set]').forEach((b) => b.addEventListener('click', () => switchEsiAccount(Number(b.dataset.locSet))));
}

// 技能：每个角色的技能点、未分配技能点、正在训练的技能和队列结束时间
async function renderAllSkills(box) {
  const all = state.allData;
  const chars = allChars.list();
  if (!all.queues) {
    box.innerHTML = skRows(chars.length + 1);
    const queues = await Promise.all(chars.map((a) => (allChars.can(a.id, 'esi-skills.read_skillqueue.v1')
      ? allChars.fetch(a.id, '/characters/' + a.id + '/skillqueue/').catch((error) => ({ __error: error.message }))
      : Promise.resolve({ __error: '没有权限' }))));
    const names = await resolveTypeNames(queues.flatMap((q) => (Array.isArray(q) ? q.map((x) => x.skill_id) : [])));
    for (const [k, v] of names) all.typeNames.set(k, v);
    all.queues = new Map(chars.map((a, i) => [a.id, queues[i]]));
    if (state.allData !== all || activeProfileTab() !== 'skills' || !allMode()) return;
  }
  const now = Date.now();
  const rows = chars.map((a) => {
    const d = allCharData(a.id);
    const sk = d.skills && !d.skills.__error ? d.skills : null;
    const q = all.queues.get(a.id);
    let train = acFail(q), end = acFail(q);
    if (Array.isArray(q)) {
      const list = [...q].sort((x, y) => x.queue_position - y.queue_position);
      const live = list.filter((x) => x.finish_date && Date.parse(x.finish_date) > now);
      const cur = live[0];
      train = !list.length ? '<span class="text-muted">队列是空的</span>'
        : !live.length && list.some((x) => !x.finish_date) ? '<span class="text-muted">已暂停</span>'
        : cur ? esc(typeName(cur.skill_id)) + ' ' + cur.finished_level : '<span class="text-muted">已全部完成</span>';
      const last = live.length ? Date.parse(live[live.length - 1].finish_date) : null;
      end = last ? left(last - now) : '—';
    }
    return `<tr><td>${acName(a)}</td><td>${sk ? formatISK(sk.total_sp) : acFail(d.skills)}</td><td>${sk?.unallocated_sp ? formatISK(sk.unallocated_sp) : '—'}</td><td class="ac-train">${train}</td><td>${end}</td></tr>`;
  }).join('');
  box.innerHTML = '<div class="table-scroll"><table class="pc-mini-table ac-table ac-skills"><thead><tr>' +
    '<th>角色</th><th>技能点</th><th>未分配</th><th>正在训练</th><th>队列剩余</th></tr></thead><tbody>' + rows + '</tbody></table></div>';
  bindAcSwitch(box);
}
// 剩余时间：3 天 4 小时 / 5 小时 20 分 / 12 分钟
function left(ms) {
  if (ms <= 0) return '—';
  const h = Math.floor(ms / 3600e3), d = Math.floor(h / 24), m = Math.floor((ms % 3600e3) / 60e3);
  return d ? `${d} 天 ${h % 24} 小时` : h ? `${h} 小时 ${m} 分` : `${Math.max(1, m)} 分钟`;
}

// 资产总估值页底部：各角色的资产、订单、钱包
function acAssetTable(region) {
  const rows = allChars.list().map((a) => {
    const d = allCharData(a.id);
    const list = Array.isArray(d.assets) ? d.assets : null;
    let sell = 0;
    for (const x of list || []) {
      const p = x.is_blueprint_copy ? null : hubPrice(region, x.type_id);
      if (p?.sell != null) sell += p.sell * valuationQuantity(x.quantity);
    }
    const orders = Array.isArray(d.orders) ? d.orders.reduce((t, o) => t + o.price * o.volume_remain, 0) : null;
    const wallet = typeof d.wallet === 'number' ? d.wallet : null;
    return { a, d, list, sell, orders, wallet, sum: sell + (orders || 0) + (wallet || 0) };
  }).sort((x, y) => y.sum - x.sum);
  return '<h4 class="info-section-title section-gap">各角色</h4><div class="table-scroll"><table class="pc-mini-table ac-table"><thead><tr>' +
    '<th>角色</th><th>物品数</th><th>卖价估值</th><th>订单</th><th>钱包</th><th>合计</th></tr></thead><tbody>' +
    rows.map((r) => `<tr><td>${acName(r.a)}</td>` +
      (r.list ? `<td>${formatNumber(r.list.length)}</td><td class="down">${formatISK(r.sell)}</td>` : `<td>${acFail(r.d.assets)}</td><td></td>`) +
      `<td>${r.orders == null ? acFail(r.d.orders) : formatISK(r.orders)}</td><td>${r.wallet == null ? acFail(r.d.wallet) : formatISK(r.wallet)}</td>` +
      `<td><b>${formatISK(r.sum)}</b></td></tr>`).join('') +
    '</tbody></table></div>';
}

window.addEventListener('eve-all-chars', () => {
  renderEsiAccounts();
  if (!state.characterData) return;
  if (allMode()) { loadAllData(); return; }
  renderProfileHero();
  renderProfileStationNav(stationSummaries());
  renderProfileTab(activeProfileTab());
});

// 单个空间站：只显示本站物品与本站估值
function renderStationAssets(box, station, groups, { region, tradable }) {
  const total = groups.reduce((s, g) => s + g.sell, 0);
  // 物品就在交易中心空间站（吉他 4-4 等）：多一列「近 3 天涨跌」，近期上涨的提示可考虑出货（asset-tools.js，按所在星域的每日成交历史）
  const trendHub = assetTools ? REGIONS.find((r) => r.hub.id === station.id) : null;
  const trendCell = (a) => (a.is_blueprint_copy ? '<span class="muted-cell">—</span>' : `<span data-trend="${a.type_id}">${assetTools.trendCell(trendHub.id, a.type_id)}</span>`);
  const list = [...station.assets].sort((x, y) => {
    const px = x.is_blueprint_copy ? 0 : hubPrice(region, x.type_id)?.sell ?? 0;
    const py = y.is_blueprint_copy ? 0 : hubPrice(region, y.type_id)?.sell ?? 0;
    return py * valuationQuantity(y.quantity) - px * valuationQuantity(x.quantity);
  });
  const nonBpc = list.filter((a) => !a.is_blueprint_copy);
  const sellPriced = nonBpc.filter((a) => hubPrice(region, a.type_id)?.sell != null).length;
  const buyPriced = nonBpc.filter((a) => hubPrice(region, a.type_id)?.buy != null).length;
  const showMid = hasMedPrice();
  const midPriced = nonBpc.filter((a) => medOf(hubPrice(region, a.type_id)) != null).length;
  const splitPriced = nonBpc.filter((a) => splitOf(hubPrice(region, a.type_id)) != null).length;
  const kinds = new Set(list.map((a) => a.type_id)).size;

  // 装在舰船 / 集装箱里的物品收进所在的顶层物品：顶层行显示件数与连同内容物的总价值，点一下展开明细
  const worth = (a, k) => {
    const p = a.is_blueprint_copy ? null : hubPrice(region, a.type_id);
    const v = k === 'mid' ? medOf(p) : p?.[k];
    return v == null ? null : v * valuationQuantity(a.quantity);
  };
  const topOf = (a) => { let c = a; for (let i = 0; c.parent && i < 10; i += 1) c = c.parent; return c; };
  const inside = new Map();
  for (const a of list) if (a.parent) { const t = topOf(a); if (!inside.has(t)) inside.set(t, []); inside.get(t).push(a); }
  const sum = (a, k) => [a, ...(inside.get(a) || [])].reduce((t, x) => t + (worth(x, k) || 0), 0);
  const tops = list.filter((a) => !a.parent)
    .map((a) => ({ a, sell: sum(a, 'sell') })).sort((x, y) => y.sell - x.sell);
  const priceCells = (a, group) => {
    const p = a.is_blueprint_copy ? null : hubPrice(region, a.type_id);
    const cell = (k, cls) => {
      const own = worth(a, k);
      if (!group) return '<strong class="' + cls + '">' + (own == null ? '—' : formatISK(own)) + '</strong>';
      const all = sum(a, k);
      return `<strong class="${cls}" title="${esc('本体 ' + (own == null ? '—' : formatISK(own)) + ' + 内容物 ' + formatISK(all - (own || 0)))}">${all ? formatISK(all) : '—'}</strong>`;
    };
    const mid = () => {
      const v = group ? sum(a, 'mid') : worth(a, 'mid');
      return v ? `<span class="mid-cell">${formatISK(v)}</span>` : '<span class="muted-cell">—</span>';
    };
    return [
      p?.sell == null ? '<span class="muted-cell">—</span>' : formatPrice(p.sell), cell('sell', 'down'),
      p?.buy == null ? '<span class="muted-cell">—</span>' : formatPrice(p.buy), cell('buy', 'up'),
      ...(showMid ? [mid()] : [])
    ];
  };
  const all = allMode();
  const nameCell = (a, name) => (all ? ownerTag(a._owner) : '') + esc(name) + (a.is_blueprint_copy ? ' <span class="pill">蓝图副本</span>' : '') +
    (isMutated(name, a) ? ` <button class="pill dyn-btn" data-dyn="${a.type_id}:${a.item_id}" title="查看这件突变装备的真实属性">突变属性</button>` + abyAssetPill(a) : '');
  const rows = tops.slice(0, ASSET_ROW_LIMIT).map(({ a }, i) => {
    const name = typeName(a.type_id);
    const kids = inside.get(a);
    const key = (x, n) => esc((n + (all ? ' ' + ownerName(x._owner) : '')).toLowerCase());   // 全部角色时也能按角色名筛选
    const trendTd = (x) => (trendHub ? [trendCell(x)] : []);
    const typeAttr = (x) => (trendHub && !x.is_blueprint_copy ? ` data-type="${x.type_id}"` : '');
    if (!kids) return profileRow([nameCell(a, name), formatNumber(a.quantity ?? 1), ...priceCells(a, false), ...trendTd(a), esc(assetSlotLabel(a))], ` data-filter="${key(a, name)}"` + typeAttr(a));
    kids.sort((x, y) => (worth(y, 'sell') || 0) - (worth(x, 'sell') || 0));
    const head = profileRow([
      `<span class="asset-fold" aria-hidden="true"></span>` + nameCell(a, name) + ` <span class="pill">含 ${formatNumber(kids.length)} 件</span>`,
      formatNumber(a.quantity ?? 1), ...priceCells(a, true), ...trendTd(a), esc(assetSlotLabel(a))
    ], ` class="asset-group" data-group="${i}" tabindex="0" title="点击展开 / 收起里面的物品" data-filter="${key(a, name)}"` + typeAttr(a));
    return head + kids.map((k) => {
      const kn = typeName(k.type_id);
      return profileRow([nameCell(k, kn), formatNumber(k.quantity ?? 1), ...priceCells(k, false), ...trendTd(k), esc(assetSlotLabel(k))],
        ` class="asset-child" data-in="${i}" hidden data-filter="${key(k, kn)}"` + typeAttr(k));
    }).join('');
  }).join('');

  box.innerHTML =
    assetToolbar(region,
      '<button class="btn btn-ghost" data-back-assets title="返回资产总估值">' +
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 18 9 12 15 6"/></svg><span>资产估值</span></button>' +
      '<h3 class="asset-view-title" title="' + esc(station.name) + '">' + locationIcon(station.id) + esc(station.name) + '</h3>') +
    '<div class="valuation-grid station-grid">' +
      valuationCard('本站估值 · 最低卖价', formatISK(station.sell) + ' ISK', sellPriced + '/' + nonBpc.length + ' 项在 ' + esc(region.hub.name) + ' 有卖单' + netLine('挂卖单税后', station.sell * TF.netSell()), 'is-sell') +
      valuationCard('本站估值 · 最高收价', formatISK(station.buy) + ' ISK', buyPriced + '/' + nonBpc.length + ' 项在 ' + esc(region.hub.name) + ' 有收单' + netLine('卖给收单税后', station.buy * TF.netBuy()), 'is-buy') +
      splitCard('本站估值', station.split, splitPriced, nonBpc.length) +
      (showMid ? medCard('本站估值', station.mid, midPriced, nonBpc.length, region) : '') +
      valuationCard('物品', formatNumber(list.length) + ' 项', kinds + ' 种物品') +
      valuationCard('占总资产', total ? ((station.sell / total) * 100).toFixed(1) + '%' : '—', '按最低卖价') +
      abyAssetCard(list) +
      (trendHub ? '<div class="valuation-card is-rise"></div>' : '') +
    '</div>' +
    '<div class="station-filter search-box"><svg class="search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/></svg>' +
      '<input type="search" id="stationFilter" placeholder="筛选本站物品" autocomplete="off" aria-label="筛选本站物品"></div>' +
    '<div class="table-scroll"><table class="pc-mini-table asset-table"><thead><tr>' +
      '<th>物品</th><th>数量</th><th>最低卖价</th><th>卖价估值</th><th>最高收价</th><th>收价估值</th>' + (showMid ? '<th>成交价估值</th>' : '') +
      (trendHub ? '<th class="asset-trend-h" title="近 3 天成交均价比之前 30 天每日成交均价的中位数（' + esc(trendHub.name) + '星域）">近 3 天涨跌</th>' : '') + '<th>槽位</th>' +
    '</tr></thead><tbody>' + rows + '</tbody></table></div>' +
    (tops.length > ASSET_ROW_LIMIT ? '<p class="text-muted valuation-note">另有 ' + (tops.length - ASSET_ROW_LIMIT) + ' 项未显示</p>' : '');

  // 筛选：命中内容物时连同所在的舰船一起显示；没有筛选时只显示已展开的内容物
  const open = new Set();
  const tbody = box.querySelector('.asset-table tbody');
  let onlyRise = false;   // 只看近期上涨的（涨跌卡片上的按钮）
  const applyRows = () => {
    const q = $('stationFilter')?.value.trim().toLowerCase() || '';
    const on = Boolean(q || onlyRise);
    const hit = (tr) => (!q || tr.dataset.filter.includes(q)) && (!onlyRise || tr.dataset.rise === '1');
    const groupHit = new Set();
    tbody.querySelectorAll('tr.asset-child').forEach((tr) => {
      const g = tr.dataset.in;
      const self = on && hit(tr);
      if (self) groupHit.add(g);
      tr.hidden = !(self || (open.has(g) && (!on || hit(tbody.querySelector(`tr[data-group="${g}"]`)))));
    });
    tbody.querySelectorAll('tr:not(.asset-child)').forEach((tr) => {
      tr.hidden = !hit(tr) && !groupHit.has(tr.dataset.group);
      if (tr.dataset.group != null) tr.classList.toggle('open', open.has(tr.dataset.group) || groupHit.has(tr.dataset.group));
    });
  };
  const toggle = (tr) => { const g = tr.dataset.group; if (open.has(g)) open.delete(g); else open.add(g); applyRows(); };
  tbody.addEventListener('click', (e) => {
    const tr = e.target.closest('tr.asset-group');
    if (tr && !e.target.closest('button, a')) toggle(tr);
  });
  tbody.addEventListener('keydown', (e) => {
    const tr = e.target.closest?.('tr.asset-group');
    if (tr && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); toggle(tr); }
  });
  $('stationFilter').addEventListener('input', debounce(applyRows, 120));
  if (!trendHub) return;

  // 近期涨跌：查完一批就填进表格和卡片（不重画整页，展开的分组和筛选都保留）
  const worthOf = (a) => (a.is_blueprint_copy ? 0 : (hubPrice(region, a.type_id)?.sell ?? 0) * valuationQuantity(a.quantity));
  const market = tradable ? new Set(tradable) : null;
  const ids = [...new Set(list.filter((a) => !a.is_blueprint_copy && (!market || market.has(a.type_id))).map((a) => a.type_id))];
  const paintTrends = () => {
    if (!tbody.isConnected) return;
    tbody.querySelectorAll('[data-trend]').forEach((el) => { el.innerHTML = assetTools.trendCell(trendHub.id, Number(el.dataset.trend)); });
    tbody.querySelectorAll('tr[data-type]').forEach((tr) => { tr.dataset.rise = assetTools.trendOf(trendHub.id, Number(tr.dataset.type))?.rise ? '1' : ''; });
    const card = box.querySelector('.valuation-card.is-rise');
    const run = assetTools.trendProgress(trendHub.id);
    const rising = list.filter((a) => !a.is_blueprint_copy && assetTools.trendOf(trendHub.id, a.type_id)?.rise);
    const kinds = new Set(rising.map((a) => a.type_id)).size;
    if (!kinds) onlyRise = false;
    const label = '近期上涨 · 可考虑出货';
    card.outerHTML = run
      ? valuationCard(label, '读取中…', `近期价格 ${run.done}/${run.total} 种`, 'is-rise')
      : valuationCard(label, kinds + ' 种', kinds
        ? `卖价估值 ${formatISK(rising.reduce((t, a) => t + worthOf(a), 0))} ISK<button class="btn btn-ghost btn-sm" data-rise-only>${onlyRise ? '显示全部' : '只看这些'}</button>`
        : '近 3 天没有明显上涨的物品', 'is-rise');
    if (onlyRise || !run) applyRows();
  };
  box.querySelector('.valuation-grid').addEventListener('click', (e) => {
    if (!e.target.closest('[data-rise-only]')) return;
    onlyRise = !onlyRise;
    paintTrends();
  });
  assetTools.loadTrends(trendHub.id, ids, paintTrends);
  paintTrends();
}

async function renderProfileTab(tab) {
  const box = $('profileData');
  const all = allMode();
  const data = profileData();
  const ch = all ? {} : data.character || {};
  if (ch.__error) { box.innerHTML = '<p class="text-muted">角色信息读取失败：' + esc(ch.__error) + '</p>'; return; }
  box.dataset.skills = '';   // 技能页的训练队列异步返回时，只在仍停留在技能页时重绘
  box.dataset.tab = tab;   // 手机布局按分栏重排表格（CSS #profileData[data-tab]）
  box.dataset.all = all ? '1' : '';
  if (all) {
    if (!state.allData) { box.innerHTML = skCards(5) + skTitle(12) + skRows(6); loadAllData(); return; }
    if (tab === 'info') { renderAllInfo(box); return; }
    if (tab === 'skills') { await renderAllSkills(box); return; }
  }

  if (tab === 'skills') {
    try {
      const m = await loadSkillsModule();
      await m.renderSkills(box, data, (state.esiToken || readEsiToken())?.character_id);
    } catch (error) {
      box.innerHTML = '<p class="text-muted">技能页加载失败：' + esc(error.message) + '</p>';
    }
    return;
  }

  if (tab === 'info') {
    const skillsOk = data.skills && !data.skills.__error;
    const ship = data.ship && !data.ship.__error ? data.ship : null;
    const loc = data.location && !data.location.__error ? data.location : null;
    const skillCount = skillsOk ? (data.skills.skills || []).length : null;
    const where = loc ? displayName(loc.solar_system_id) + (loc.station_id ? ' · ' + locationName(loc.station_id) : loc.structure_id ? ' · ' + locationName(loc.structure_id) : '') : '未公开';
    const sec = ch.security_status;
    const corpLogo = ch.corporation_id ? 'corporations/' + ch.corporation_id + '/logo' : null;
    const charId = (state.esiToken || readEsiToken())?.character_id;
    box.innerHTML =
      infoSection('身份',
        infoCard(ch.race_faction_id ? 'corporations/' + ch.race_faction_id + '/logo' : null, '种族', esc(ch.race_name || '—')) +
        infoCard(ch.bloodline_corp_id ? 'corporations/' + ch.bloodline_corp_id + '/logo' : null, '血统', esc(ch.bloodline_name || '—'), false, 'users') +
        infoCard(charId ? 'characters/' + charId + '/portrait' : null, '性别', esc(zhLabel(GENDER_ZH, ch.gender, ch.gender || '—'))) +
        infoCard('types/' + GAME_ICON.capsule + '/icon', '生日', ch.birthday ? new Date(ch.birthday).toLocaleDateString('zh-CN') : '—') +
        (ch.title ? infoCard(corpLogo, '头衔', `<span translate="no">${gameHtml(ch.title)}</span>`, false, 'award') : '')) +
      infoSection('所属',
        infoCard(corpLogo, '军团', ch.corporation_id ? esc(displayName(ch.corporation_id)) : '—', false, 'building') +
        infoCard(ch.alliance_id ? 'alliances/' + ch.alliance_id + '/logo' : null, '联盟', ch.alliance_id ? esc(displayName(ch.alliance_id)) : '无', false, 'flag') +
        infoCard('corporations/' + GAME_ICON.concord + '/logo', '安全等级', sec !== undefined ? Number(sec).toFixed(2) : '—')) +
      infoSection('当前状态',
        infoCard(state.locationIconType ? 'types/' + state.locationIconType + '/icon' : null, '当前位置', esc(where), true, 'pin') +
        infoCard(ship ? 'types/' + ship.ship_type_id + '/icon' : null, '当前舰船', ship ? esc(typeName(ship.ship_type_id)) + (ship.ship_name ? `（<span translate="no">${gameHtml(ship.ship_name)}</span>）` : '') : '未公开', false, 'rocket') +
        infoCard('types/' + GAME_ICON.skillbook + '/icon', '技能', skillCount === null ? '权限不足' : skillCount + ' 项'));
    return;
  }

  if (tab === 'assets') {
    await renderAssetsTab(box);
    return;
  }

  if (tab === 'contracts') {
    await renderContractsTab(box);
    return;
  }

  if (tab === 'combat') {
    await renderCombatTab(box);
    return;
  }

  if (['clones', 'mining', 'research', 'fleet', 'corp', 'mail'].includes(tab)) {
    try {
      const m = await loadMoreModule();
      if (activeProfileTab() === tab) await m.renderMore(tab, box);
    } catch (error) {
      box.innerHTML = '<p class="text-muted">页面加载失败：' + esc(error.message) + '</p>';
    }
    return;
  }

  if (tab === 'trades') {
    try {
      const m = await loadTradesModule();
      if (activeProfileTab() === 'trades') await m.renderTrades(box);
    } catch (error) {
      box.innerHTML = '<p class="text-muted">交易记录加载失败：' + esc(error.message) + '</p>';
    }
    return;
  }

  if (tab === 'orders') {
    try {
      const m = await loadOrderWatch();
      const acAll = all ? { ids: allChars.list().map((a) => a.id).filter((id) => Array.isArray(allCharData(id).orders)), can: allChars.can, fetch: allChars.fetch } : null;
      if (activeProfileTab() === 'orders') await m.renderOrders(box, data.orders, myCharacterId(), acAll);
    } catch (error) {
      box.innerHTML = '<p class="text-muted">订单页加载失败：' + esc(error.message) + '</p>';
    }
    return;
  }

  if (tab === 'wallet') {
    const journal = Array.isArray(data.journal) ? data.journal : null;
    const walletOk = typeof data.wallet === 'number'; // ESI /wallet/ 直接返回余额数字
    // 全部角色：自己角色之间的转账两边一进一出，不算收入和支出
    const mine = myIds();
    const internal = (j) => all && mine.has(j.first_party_id) && mine.has(j.second_party_id);
    const counted = journal ? journal.filter((j) => !internal(j)) : [];
    const income = counted.filter((j) => j.amount > 0).reduce((t, j) => t + j.amount, 0);
    const spend = counted.filter((j) => j.amount < 0).reduce((t, j) => t + j.amount, 0);
    const innerN = journal ? journal.length - counted.length : 0;
    let html = '<div class="valuation-grid wallet-grid">' +
      valuationCard(all ? '钱包合计' : '钱包余额', walletOk ? formatPrice(data.wallet) + ' ISK' : '权限不足', all ? state.allData.chars.length + ' 个角色' : '') +
      valuationCard('近期收入', formatISK(income) + ' ISK', '最近 ' + (journal ? journal.length : 0) + ' 条流水', 'is-buy') +
      valuationCard('近期支出', formatISK(Math.abs(spend)) + ' ISK', innerN ? '不含角色间转账 ' + innerN + ' 条' : '', 'is-sell') +
      '</div>' + (journal ? walletChartHtml(journal, internal) : '') + (journal ? '<div data-ratting></div>' : '') + (all ? acWalletTable(internal) : '');
    if (journal && journal.length) {
      html += '<div class="table-scroll"><table class="pc-mini-table wallet-mini"><thead><tr><th>时间</th><th>类型</th><th>对方</th><th>金额</th></tr></thead><tbody>' +
        journal.slice(0, 50).map((j) => profileRow([
          j.date ? new Date(j.date).toLocaleString('zh-CN', { hour12: false }) : '',
          (all ? ownerTag(j._owner) : '') + esc(zhLabel(JOURNAL_REF_ZH, j.ref_type, j.ref_type || '')) + (internal(j) ? ' <span class="pill">角色间</span>' : ''),
          esc(displayName(j.amount < 0 && j.first_party_id === (j._owner || myCharacterId()) ? j.second_party_id : j.first_party_id)),   // 支出时对方是收款方
          '<span class="' + (j.amount >= 0 ? 'up' : 'down') + '">' + (j.amount >= 0 ? '+' : '') + formatISK(j.amount) + '</span>'
        ])).join('') + '</tbody></table></div>' +
        (journal.length > 50 ? '<p class="text-muted">仅显示最近 50 条（共 ' + journal.length + ' 条）</p>' : '');
    } else {
      html += '<p class="text-muted">暂无钱包流水</p>';
    }
    box.innerHTML = html;
    if (all) bindAcSwitch(box);
    bindWalletChart(box).catch(() => {});
    if (journal) mountRatting(box, journal);
  }
}

// 全部角色的钱包页：各角色余额与近期收支（角色间转账不算）
function acWalletTable(internal) {
  const rows = allChars.list().map((a) => {
    const d = allCharData(a.id);
    const journal = Array.isArray(d.journal) ? d.journal.filter((j) => !internal(j)) : null;
    return { a, d, wallet: typeof d.wallet === 'number' ? d.wallet : null, journal,
      inc: journal ? journal.filter((j) => j.amount > 0).reduce((t, j) => t + j.amount, 0) : 0,
      out: journal ? -journal.filter((j) => j.amount < 0).reduce((t, j) => t + j.amount, 0) : 0 };
  }).sort((x, y) => (y.wallet || 0) - (x.wallet || 0));
  return '<div class="table-scroll section-gap"><table class="pc-mini-table ac-table"><thead><tr><th>角色</th><th>余额</th><th>近期收入</th><th>近期支出</th></tr></thead><tbody>' +
    rows.map((r) => '<tr>' + `<td>${acName(r.a)}</td>` +
      `<td>${r.wallet == null ? acFail(r.d.wallet) : formatPrice(r.wallet)}</td>` +
      (r.journal ? `<td class="up">+${formatISK(r.inc)}</td><td class="down">−${formatISK(r.out)}</td>` : `<td>${acFail(r.d.journal)}</td><td></td>`) + '</tr>').join('') +
    '</tbody></table></div>';
}

// 钱包 · 刷怪收益（ratting.js）：第 1 页流水满了（ESI 每页 2500 条）就补读全部页，赏金可能在后面几页
let rattingLoading = null;
const loadRattingModule = () => (rattingLoading ||= import('./ratting.js?v=5').catch((e) => { rattingLoading = null; throw e; }));
async function mountRatting(box, journal) {
  const slot = box.querySelector('[data-ratting]');
  if (!slot) return;
  try {
    const m = await loadRattingModule();
    const cid = myCharacterId();
    let list = journal;
    if (allMode()) {   // 全部角色：合并的流水一起算，各角色军团税率不同，税按流水里的 tax 字段
      const draw = () => {
        if (!slot.isConnected) return;
        slot.innerHTML = m.rattingHtml(list, { esc, formatISK, formatNumber, valuationCard, corpTaxRate: null, systemName: (id) => officialName(id) || 'ID ' + id });
        m.bindRatting(slot, draw);
      };
      draw();
      return;
    }
    if (journal.length >= 2500) {
      if (state.characterData.journalAllFor !== cid) {
        state.characterData.journalAll = await esiAuthFetchPaged('/characters/' + cid + '/wallet/journal/', 20).catch(() => null);
        state.characterData.journalAllFor = cid;
      }
      list = state.characterData.journalAll || journal;
    }
    // 军团税率（公开接口，按军团缓存）：刷怪收益的军团税按它算
    const corp = state.characterData.character?.corporation_id;
    let corpTaxRate = null;
    if (corp) {
      state.corpTaxRates ||= new Map();
      if (!state.corpTaxRates.has(corp)) {
        const r = await fetchESI('/corporations/' + corp + '/').then((c) => (typeof c.tax_rate === 'number' ? c.tax_rate : null)).catch(() => null);
        if (r !== null) state.corpTaxRates.set(corp, r);
        corpTaxRate = r;
      } else corpTaxRate = state.corpTaxRates.get(corp);
    }
    const draw = () => {
      if (!slot.isConnected) return;
      slot.innerHTML = m.rattingHtml(list, { esc, formatISK, formatNumber, valuationCard, corpTaxRate, systemName: (id) => officialName(id) || 'ID ' + id });
      m.bindRatting(slot, draw);
    };
    draw();
  } catch (error) {
    slot.innerHTML = '<p class="text-muted">刷怪收益加载失败：' + esc(error.message) + '</p>';
  }
}

// 钱包每日统计：流水按本地日期汇总，每天的收入、支出与当天最后一笔后的余额（流水的 balance 字段）；没有流水的日子沿用前一天的余额。
// 图由 kb-charts.js 的 drawWallet 画（与击杀统计图表同一套样式）
let walletDays = [];
const dayStart = (ms) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
// 全部角色：每个角色各自算每天的余额（没有流水的天沿用前一天），再逐日相加；skip 的流水（角色间转账）不算收支
function walletChartHtml(journal, skip = () => false) {
  const owners = new Map();
  for (const j of journal) {
    if (!j.date || typeof j.balance !== 'number') continue;
    const k = j._owner || 0;
    if (!owners.has(k)) owners.set(k, []);
    owners.get(k).push({ t: Date.parse(j.date), id: j.id || 0, b: j.balance, a: j.amount || 0, skip: skip(j) });
  }
  walletDays = [];
  if (!owners.size) return '';
  const series = [...owners.values()].map((list) => {
    list.sort((x, y) => x.t - y.t || x.id - y.id);
    const byDay = new Map();
    for (const j of list) {
      const k = dayStart(j.t);
      const d = byDay.get(k) || { bal: 0, inc: 0, out: 0 };
      d.bal = j.b;
      if (!j.skip) { if (j.a > 0) d.inc += j.a; else d.out -= j.a; }
      byDay.set(k, d);
    }
    return { first: dayStart(list[0].t), start: list[0].b - list[0].a, byDay };   // start：第一笔之前的余额
  });
  const first = Math.min(...series.map((x) => x.first)), last = dayStart(Date.now());
  const bal = series.map((x) => x.start);
  for (let t = first; t <= last; t = dayStart(t + 36 * 3600e3)) {   // 加 36 小时再取 0 点：跨夏令时也不会跳过或重复一天
    const day = { t, bal: 0, inc: 0, out: 0 };
    series.forEach((x, i) => {
      const d = x.byDay.get(t);
      if (d) { bal[i] = d.bal; day.inc += d.inc; day.out += d.out; }
      day.bal += bal[i];
    });
    walletDays.push(day);
  }
  if (walletDays.length < 2) return '';
  const inc = walletDays.reduce((s2, d) => s2 + d.inc, 0), out = walletDays.reduce((s2, d) => s2 + d.out, 0);
  const startBal = series.reduce((t, x) => t + x.start, 0), endBal = walletDays[walletDays.length - 1].bal;
  return `<div class="nw-card wallet-chart">
    <div class="kb-br-chart-head">
      <h4>每日余额与收支<small>最近 ${walletDays.length} 天</small></h4>
      <div class="kb-br-legend wl-legend"><span class="bal"><i></i>余额</span><span class="inc"><i></i>收入</span><span class="out"><i></i>支出</span></div>
      <span class="kb-chart-note">期间 <b class="${endBal >= startBal ? 'up' : 'down'}">${endBal >= startBal ? '+' : '−'}${esc(formatISK(Math.abs(endBal - startBal)))}</b> · 收入 ${esc(formatISK(inc))} · 支出 ${esc(formatISK(out))}</span>
    </div>
    <div class="kb-br-plot" data-wallet-plot><svg></svg><div class="kb-br-tip" hidden></div></div>
  </div>`;
}
let kbChartsLoading = null;
const loadKbCharts = () => (kbChartsLoading ||= import('./kb-charts.js?v=v5').catch((e) => { kbChartsLoading = null; throw e; }));
async function bindWalletChart(box) {
  const plot = box.querySelector('[data-wallet-plot]');
  if (!plot || walletDays.length < 2) return;
  const m = await loadKbCharts();
  const date = (t, long) => { const d = new Date(t); return long ? d.toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short' }) : `${d.getMonth() + 1}/${d.getDate()}`; };
  m.drawWallet(plot, walletDays, { isk: (v) => formatISK(v), date });
}

// 个人中心 · 技能：首次打开时加载
let skillsLoading = null;
function loadSkillsModule() {
  if (!skillsLoading) skillsLoading = import('./skills-page.js?v=v36').then((m) => {
    m.initSkills({ esc, formatNumber, esiAuthFetch, store, showPlan: async (el, opt) => (await loadFittingModule()).showPlan(el, false, opt) });
    return m;
  }).catch((error) => { skillsLoading = null; throw error; });
  return skillsLoading;
}

// 个人中心 · 克隆 / 挖矿 / 研究 / 舰队 / 军团：首次打开时加载
let moreLoading = null;
function loadMoreModule() {
  if (!moreLoading) moreLoading = import('./profile-more.js?v=v18').then((m) => {
    m.initProfileMore({
      allChars, esc, formatISK, formatPrice, formatNumber, fetchESI, esiAuthFetch, esiAuthFetchPaged, resolveTypeNames, resolveNames,
      resolveStructureNames, locationName, officialName, gameImage, valuationCard, valuation, getCharacterSkills, getMarketPriceMap,
      openMapSystem, game: gameActions, hasScopeGroup, scopeNeededHtml, store, showToast,
      tokenInfo: () => state.esiToken || readEsiToken(),
      hasScope: (scope) => hasScope(state.esiToken || readEsiToken(), scope),
      isActive: (tab) => state.currentView === 'profile' && activeProfileTab() === tab
    });
    return m;
  }).catch((error) => { moreLoading = null; throw error; });
  return moreLoading;
}

// 个人中心 · 我的订单（改单小助手 + 订单变化报告）：打开订单页或开了后台监控时加载
let orderWatchLoading = null;
function loadOrderWatch() {
  if (!orderWatchLoading) orderWatchLoading = import('./order-watch.js?v=v31').then((m) => {
    m.initOrderWatch({
      esc, formatISK, formatPrice, formatNumber, showToast, copyText, addToCart, fetchESI, fetchESIPaged, esiAuthFetch, esiAuthFetchPaged, ensureEsiToken,
      hasEsiToken: () => Boolean((state.esiToken || readEsiToken())?.access_token),
      hasScope: (scope) => hasScope(state.esiToken || readEsiToken(), scope),
      typeName, locationName, resolveTypeNames, store, serverKey, ownerTag,
      selectItem: (typeId) => { switchView('market'); selectItem(typeId); },
      isActive: () => !$('profileView').hidden && activeProfileTab() === 'orders',
      openPush: () => openAlertCenter('push')
    });
    const box = $('profileData');
    box.addEventListener('click', (e) => { if (activeProfileTab() === 'orders') m.onClick(e, box); });
    box.addEventListener('change', (e) => { if (activeProfileTab() === 'orders') m.onChange(e, box); });
    return m;
  }).catch((error) => { orderWatchLoading = null; throw error; });
  return orderWatchLoading;
}

// 个人中心 · 交易记录与盈亏：首次打开时加载
let tradesLoading = null;
function loadTradesModule() {
  if (!tradesLoading) tradesLoading = import('./trades.js?v=v11').then((m) => {
    m.initTrades({
      esc, formatISK, formatPrice, formatNumber, esiAuthFetch, esiAuthFetchPaged, resolveTypeNames, resolveNames,
      resolveStructureNames, locationName, officialName, gameImage, valuationCard, getJitaPrices, ownerTag,
      all: () => (allMode() ? { ids: allChars.list().map((a) => a.id), can: allChars.can, fetch: allChars.fetch, paged: allChars.paged } : null),
      tokenInfo: () => state.esiToken || readEsiToken(),
      hasScope: (scope) => hasScope(state.esiToken || readEsiToken(), scope),
      selectItem: (typeId) => { switchView('market'); selectItem(typeId); },
      isActive: () => state.currentView === 'profile' && activeProfileTab() === 'trades'
    });
    return m;
  }).catch((error) => { tradesLoading = null; throw error; });
  return tradesLoading;
}

// 与市场中心选物品一致：选中空间站只看本站，选「资产估值」看总估值
function switchProfileTab(tab, stationId) {
  state.profileStation = tab === 'assets' && stationId != null ? Number(stationId) : null;
  if (tab === 'contracts') state.contractView.id = null;
  $$('.profile-tabs .tab-link').forEach((link) => link.classList.toggle('active', link.dataset.profile === tab));
  syncProfileNavActive(tab);
  profileEntered(tab);   // 手机：从功能宫格进入子页
  document.querySelector('.profile-scroll')?.scrollTo({ top: 0 });
  // 要异步读取的分栏先换成骨架屏，不让上一个分栏的内容停留到新数据回来
  if (state.characterData && !['info', 'wallet', 'assets'].includes(tab)) $('profileData').innerHTML = skCards(4) + skToolbar(3) + skRows(8);
  if (state.characterData) renderProfileTab(tab);
}

function openContract(contractId) {
  state.contractView.id = contractId;
  document.querySelector('.profile-scroll')?.scrollTo({ top: 0 });
  renderProfileTab('contracts');
}

function syncProfileNavActive(tab = activeProfileTab()) {
  const station = state.profileStation;
  $$('#profileNav .profile-nav-btn').forEach((link) => link.classList.toggle('active', link.dataset.profile === tab && station == null));
  $$('#profileNav .profile-nav-station').forEach((link) => link.classList.toggle('active', Number(link.dataset.stationId) === station));
}

// 侧栏「空间站资产」站点树：可整体折叠，按卖价估值排序
function renderProfileStationNav(stations) {
  const nav = $('profileStationNav');
  if (!nav) return;
  $('stationCount').textContent = stations.length;
  $('stationCount').hidden = !stations.length;
  if (!stations.length) {
    nav.innerHTML = '<span class="profile-nav-empty">' + (state.characterData ? '暂无空间站资产' : '绑定后显示空间站') + '</span>';
    return;
  }
  const hasPrices = stations.some((s) => s.sell > 0);
  nav.innerHTML = stations.map((s) =>
    `<button class="profile-nav-station" data-profile="assets" data-station-id="${s.id}" title="${esc(s.name)}">
        <span class="station-name">${locationIcon(s.id)}${esc(s.name)}</span>
        <span class="station-meta">${s.assets.length} 项${hasPrices && s.sell ? ' · ' + formatISK(s.sell) : ''}</span>
      </button>`).join('');
  syncProfileNavActive();
}

// ===== 合同查询 =====
// 类别与游戏内「合同」窗口一致：物品交换 / 拍卖 / 快递（租借为旧类型，有记录时才显示）
const CONTRACT_TYPE_ZH = { item_exchange: '物品交换', auction: '拍卖', courier: '快递', loan: '租借', unknown: '未知' };
const CONTRACT_TYPE_ORDER = ['item_exchange', 'auction', 'courier', 'loan', 'unknown'];
const CONTRACT_STATUS_ZH = {
  outstanding: '待接受', in_progress: '进行中', finished_issuer: '已完成', finished_contractor: '已完成',
  finished: '已完成', cancelled: '已取消', rejected: '已拒绝', failed: '已失败', deleted: '已删除', reversed: '已撤销'
};
const CONTRACT_AVAILABILITY_ZH = { public: '公开', personal: '私人', corporation: '军团', alliance: '联盟' };
// 状态筛选分组；「已过期」= 到期仍未被接受
const CONTRACT_STATUS_GROUPS = [
  ['all', '全部状态'], ['outstanding', '待接受'], ['in_progress', '进行中'], ['finished', '已完成'],
  ['expired', '已过期'], ['closed', '已取消 / 拒绝 / 失败']
];
const CONTRACT_ROLES = [['all', '全部合同'], ['issuer', '我发起的'], ['acceptor', '我接受的'], ['assignee', '指派给我的']];
// 军团合同（「军团合同」权限，/corporations/{id}/contracts/）：角色按军团算——代表军团发起 / 军团接受 / 指派给军团
const CORP_CONTRACT_ROLES = [['all', '全部合同'], ['issuer', '军团发起的'], ['acceptor', '军团接受的'], ['assignee', '指派给军团的']];
// 联盟合同：ESI 没有联盟合同接口，列的是个人与军团接口里给联盟的合同（去重）；军团接口也会带上这些，它们只归联盟，不算军团合同。
// 「给联盟」= 可见范围为联盟，或指派对象就是自己的联盟（游戏里「私人」合同填联盟名，可见范围不是 alliance）
const isAllyContract = (c) => c.availability === 'alliance' || (state.contractAlly != null && c.assignee_id === state.contractAlly);
const ALLY_CONTRACT_ROLES = [['all', '全部合同'], ['issuer', '我发起的'], ['acceptor', '我接受的']];
const CONTRACT_SOURCES = [['me', '个人合同'], ['corp', '军团合同'], ['alliance', '联盟合同']];
const contractRoleOpts = (src) => (src === 'corp' ? CORP_CONTRACT_ROLES : src === 'alliance' ? ALLY_CONTRACT_ROLES : CONTRACT_ROLES);
// 当前来源的合同列表（或 { __error }）；没读过时为 null。全部角色时「个人」是各角色个人合同合在一起，军团仍是定位角色的军团
const myContracts = () => (allMode() ? state.allContracts : state.contracts);
function contractSource(src) {
  if (src === 'me') return myContracts();
  const corp = state.corpContracts;
  if (src === 'corp') return corp && !corp.__error ? corp.filter((c) => !isAllyContract(c)) : corp;
  const mine = myContracts();
  const lists = [mine, hasScopeGroup('corpContracts') ? corp : null].filter(Array.isArray);
  if (!lists.length) return mine?.__error ? mine : corp?.__error ? corp : null;
  const seen = new Set();
  return lists.flat().filter((c) => isAllyContract(c) && !seen.has(c.contract_id) && seen.add(c.contract_id));
}

state.contracts = null;              // 合同列表（或 { __error }）
state.allContracts = null;           // 全部角色：各角色个人合同合并（同一份只留一条，_char = 读到它的角色）
state.contractItems = new Map();     // contract_id -> items
state.contractBids = new Map();      // contract_id -> bids
state.corpContracts = null;          // 军团合同列表（或 { __error }），每份带 _corp
state.contractAlly = null;           // 当前角色的联盟（读合同时一起读），分联盟合同用
state.contractView = { type: 'all', status: 'all', role: 'all', id: null, src: 'me' };

function myCharacterId() {
  return (state.esiToken || readEsiToken())?.character_id;
}

function contractStatusKey(c) {
  if (c.status === 'outstanding' && c.date_expired && new Date(c.date_expired) < new Date()) return 'expired';
  if (['finished', 'finished_issuer', 'finished_contractor'].includes(c.status)) return 'finished';
  if (['cancelled', 'rejected', 'failed', 'deleted', 'reversed'].includes(c.status)) return 'closed';
  return c.status;
}

function contractStatusPill(c) {
  const key = contractStatusKey(c);
  const text = key === 'expired' ? '已过期' : zhLabel(CONTRACT_STATUS_ZH, c.status, c.status);
  return `<span class="pill status-${key}">${esc(text)}</span>`;
}

// asCorp：按军团算（军团合同）；联盟合同不管来自哪个接口都按自己算。me 可以是一组角色（全部角色）
function contractRoles(c, me, asCorp = Boolean(c._corp)) {
  const roles = [];
  const is = (x) => (me instanceof Set ? me.has(x) : x === me);
  if (asCorp) {
    if (c.issuer_corporation_id === me && c.for_corporation) roles.push('issuer');
    if (c.acceptor_id === me) roles.push('acceptor');
    if (c.assignee_id === me) roles.push('assignee');
    return roles;
  }
  if (is(c.issuer_id)) roles.push('issuer');
  if (is(c.acceptor_id)) roles.push('acceptor');
  if (is(c.assignee_id)) roles.push('assignee');
  return roles;
}

// 合同金额摘要：物品交换看价格/报酬，快递看报酬，拍卖看起拍价/一口价
function contractAmount(c) {
  if (c.type === 'courier') return `<strong>${formatISK(c.reward)}</strong><span class="cell-sub">抵押 ${formatISK(c.collateral)}</span>`;
  if (c.type === 'auction') return `<strong>${formatISK(c.price)}</strong>${c.buyout ? `<span class="cell-sub">一口价 ${formatISK(c.buyout)}</span>` : ''}`;
  if (c.price > 0) return `<strong>${formatISK(c.price)}</strong>${c.reward > 0 ? `<span class="cell-sub">另付 ${formatISK(c.reward)}</span>` : ''}`;
  if (c.reward > 0) return `<strong class="up">+${formatISK(c.reward)}</strong><span class="cell-sub">发起方支付</span>`;
  return '<span class="muted-cell">—</span>';
}

function contractLocation(c) {
  if (c.type === 'courier' && c.end_location_id && c.end_location_id !== c.start_location_id) {
    return esc(locationName(c.start_location_id)) + ' <span class="route-arrow">→</span> ' + esc(locationName(c.end_location_id));
  }
  return esc(locationName(c.start_location_id));
}

// 进行中的读取复用同一个 Promise（后台预取与打开合同页可能同时触发）
function loadContracts() {
  if (!state.contractsLoading) state.contractsLoading = loadContractsImpl().finally(() => { state.contractsLoading = null; });
  return state.contractsLoading;
}

async function loadContractsImpl() {
  const me = myCharacterId();
  try {
    const [list, aff] = await Promise.all([esiAuthFetchPaged('/characters/' + me + '/contracts/'), myAffil().catch(() => null)]);
    state.contractAlly = aff?.alliance ?? null;
    state.contracts = list;
  } catch (error) {
    state.contracts = { __error: error.message };
    return;
  }
  await resolveContractParties(state.contracts);
}
// 当前角色所在军团与联盟（角色资料里有就用，没有读公开接口）
async function myAffil() {
  const ch = state.characterData?.character;
  if (ch?.corporation_id) return { corp: ch.corporation_id, alliance: ch.alliance_id || null };   // 换角色时 characterData 会清空重读
  const info = await fetchESI('/characters/' + myCharacterId() + '/');
  return { corp: info.corporation_id, alliance: info.alliance_id || null };
}
function loadCorpContracts() {
  if (!state.corpContractsLoading) state.corpContractsLoading = loadCorpContractsImpl().finally(() => { state.corpContractsLoading = null; });
  return state.corpContractsLoading;
}
function loadAllContracts() {
  if (!state.allContractsLoading) state.allContractsLoading = loadAllContractsImpl().finally(() => { state.allContractsLoading = null; });
  return state.allContractsLoading;
}
async function loadAllContractsImpl() {
  const key = allKey();
  const chars = allChars.list().filter((a) => allChars.can(a.id, 'esi-contracts.read_character_contracts.v1'));
  const lists = await Promise.all(chars.map((a) => allChars.paged(a.id, '/characters/' + a.id + '/contracts/')
    .then((list) => list.map((c) => ({ ...c, _char: a.id }))).catch((error) => ({ __error: error.message }))));
  if (allKey() !== key) return;
  const ok = lists.filter(Array.isArray);
  const seen = new Set();
  state.allContracts = ok.length ? ok.flat().filter((c) => !seen.has(c.contract_id) && seen.add(c.contract_id))
    : { __error: lists.find((l) => l?.__error)?.__error || '没有角色有「个人合同」权限' };
  if (!state.contractAlly) state.contractAlly = (await myAffil().catch(() => null))?.alliance ?? null;
  await resolveContractParties(state.allContracts);
}

async function loadCorpContractsImpl() {
  try {
    const { corp, alliance } = await myAffil();
    state.contractAlly = alliance;
    const list = await esiAuthFetchPaged('/corporations/' + corp + '/contracts/');
    state.corpContracts = list.map((c) => ({ ...c, _corp: corp }));
  } catch (error) {
    state.corpContracts = { __error: error.status === 403 ? '没有「军团合同」权限，或军团不允许读取' : error.message };
    return;
  }
  await resolveContractParties(state.corpContracts);
}
async function resolveContractParties(contracts) {
  // 玩家/军团/联盟名称保留原名；地点用官方中文站名，玩家建筑尝试读取名称
  const parties = contracts.flatMap((c) => [c.issuer_id, c.acceptor_id, c.assignee_id, c.issuer_corporation_id])
    .filter((id) => id && !officialName(id) && !state.esiNames.has(id));
  const named = await resolveNames(parties);
  for (const [key, value] of named.names) state.esiNames.set(key, value);
  await ST.lookupIds(contracts.flatMap((c) => [c.issuer_id, c.acceptor_id]));   // 对方声望（发起人 / 接受人一定是角色）
  await resolveStructureNames(contracts.flatMap((c) => [c.start_location_id, c.end_location_id]));
}

async function renderContractsTab(box) {
  const view = state.contractView.src;
  const corpScope = hasScopeGroup('corpContracts');
  if (view === 'corp' && !corpScope) { renderContractList(box); return; }
  // 联盟合同要个人和军团两份（没有军团权限时只读个人）
  const loads = [
    view !== 'corp' && (allMode() ? (!state.allContracts || state.allContractsLoading) && loadAllContracts : (!state.contracts || state.contractsLoading) && loadContracts),
    view !== 'me' && corpScope && (!state.corpContracts || state.corpContractsLoading) && loadCorpContracts
  ].filter(Boolean);
  if (loads.length) {
    box.innerHTML = skCards(4, 'contract-grid') + skToolbar(4) + skRows(10);
    await Promise.all(loads.map((f) => f()));
    if (activeProfileTab() !== 'contracts' || state.contractView.src !== view) return;
  }
  const src = contractSource(view) || [];
  if (src.__error) { renderContractList(box); return; }
  const contract = state.contractView.id != null && src.find((c) => c.contract_id === state.contractView.id);
  if (contract) await renderContractDetail(box, contract);
  else { state.contractView.id = null; renderContractList(box); }
}

function renderContractList(box) {
  const view = state.contractView;
  const corp = view.src === 'corp';
  const noScope = corp && !hasScopeGroup('corpContracts');
  const src = noScope ? [] : contractSource(view.src) || [];
  const acAll = allMode() && !corp;
  const me = corp ? state.corpContracts?.[0]?._corp : acAll ? myIds() : myCharacterId();
  const all = (src.__error ? [] : [...src]).sort((a, b) => new Date(b.date_issued) - new Date(a.date_issued));
  const byRoleStatus = all.filter((c) =>
    (view.role === 'all' || contractRoles(c, me, corp).includes(view.role)) &&
    (view.status === 'all' || contractStatusKey(c) === view.status));
  const counts = { all: byRoleStatus.length };
  byRoleStatus.forEach((c) => { counts[c.type] = (counts[c.type] || 0) + 1; });
  const types = CONTRACT_TYPE_ORDER.filter((t) => t !== 'unknown' && t !== 'loan' || counts[t]);
  const list = byRoleStatus.filter((c) => view.type === 'all' || c.type === view.type);
  const region = valuationRegion();

  const select = (id, options, value) => `<select id="${id}" class="plain-select">` +
    options.map(([v, label]) => `<option value="${v}"${v === value ? ' selected' : ''}>${label}</option>`).join('') + '</select>';

  const rows = list.map((c) => {
    const roles = contractRoles(c, me, corp);
    const roleText = corp ? (roles.includes('issuer') ? '军团发起' : roles.includes('acceptor') ? '军团接受' : roles.includes('assignee') ? '指派给军团' : '')
      : roles.includes('issuer') ? '我发起' : roles.includes('acceptor') ? '我接受' : roles.includes('assignee') ? '指派给我' : '';
    const counterpart = roles.includes('issuer') ? (c.acceptor_id || c.assignee_id) : c.issuer_id;
    // 全部角色：标上是自己哪个角色发起 / 接受 / 被指派的
    const who = acAll ? (roles.includes('issuer') ? c.issuer_id : roles.includes('acceptor') ? c.acceptor_id : roles.includes('assignee') ? c.assignee_id : c._char) : null;
    return `<tr class="contract-row" data-contract-id="${c.contract_id}" tabindex="0">
        <td><span class="pill type-${c.type}">${esc(zhLabel(CONTRACT_TYPE_ZH, c.type, c.type))}</span></td>
        <td class="contract-title"><strong><span class="pill type-${c.type} type-inline">${esc(zhLabel(CONTRACT_TYPE_ZH, c.type, c.type))}</span>${esc(c.title || '（无标题）')}</strong><span class="cell-sub">#${c.contract_id}${roleText ? ' · ' + (who ? ownerTag(who) : '') + '<span>' + roleText + '</span>' : ''}</span></td>
        <td>${contractStatusPill(c)}</td>
        <td>${counterpart ? (counterpart === c.issuer_id || counterpart === c.acceptor_id ? ST.badge(ST.entById(counterpart)) : '') + esc(displayName(counterpart)) : '<span class="muted-cell">—</span>'}</td>
        <td class="num">${contractAmount(c)}${contractMarkable(c) ? `<span class="contract-mkt" data-cmark="${c.contract_id}">${contractMarketMark(c, region) || ''}</span>` : ''}</td>
        <td class="contract-loc">${contractLocation(c)}</td>
        <td class="num muted">${formatTime(c.date_issued)}</td>
      </tr>`;
  }).join('');

  box.innerHTML =
    '<div class="valuation-toolbar contract-toolbar">' +
      '<div class="segmented contract-types" role="group" aria-label="合同类别">' +
        `<button data-ctype="all" class="${view.type === 'all' ? 'active' : ''}">全部 <span class="seg-count">${counts.all}</span></button>` +
        types.map((t) => `<button data-ctype="${t}" class="${view.type === t ? 'active' : ''}">${CONTRACT_TYPE_ZH[t]} <span class="seg-count">${counts[t] || 0}</span></button>`).join('') +
      '</div>' +
      '<span class="toolbar-spacer"></span>' +
      select('contractSrc', CONTRACT_SOURCES, view.src) +
      select('contractRole', contractRoleOpts(view.src), view.role) +
      select('contractStatus', CONTRACT_STATUS_GROUPS, view.status) +
    '</div>' +
    (noScope ? scopeNeededHtml('corpContracts', '查看军团合同')
      : src.__error ? '<p class="text-muted">合同读取失败或权限不足：' + esc(src.__error) + '</p>'
      : list.length
      ? '<div class="table-scroll"><table class="pc-mini-table contract-table"><thead><tr>' +
          '<th>类别</th><th>合同</th><th>状态</th><th>对方</th><th class="num">金额</th><th>地点</th><th class="num">发布</th>' +
        '</tr></thead><tbody>' + rows + '</tbody></table></div>'
      : '<p class="text-muted">没有符合条件的合同</p>') +
    '<p class="text-muted valuation-note" title="ESI 只返回最近 30 天">共 ' + all.length + ' 份合同' +
      (view.src === 'alliance' ? (hasScopeGroup('corpContracts') ? ' · 个人与军团合同里给联盟的' : ' · 没有「军团合同」权限，只列出个人合同里给联盟的 <button type="button" class="link-btn" data-scope-rebind="corpContracts">重新授权</button>') : '') + '</p>';

  $('contractSrc').addEventListener('change', (e) => {
    view.src = e.target.value; view.id = null;
    if (!contractRoleOpts(view.src).some(([v]) => v === view.role)) view.role = 'all';
    renderContractsTab(box);
  });
  $('contractRole').addEventListener('change', (e) => { view.role = e.target.value; renderContractList(box); });
  $('contractStatus').addEventListener('change', (e) => { view.status = e.target.value; renderContractList(box); });
  if (list.some((c) => contractMarketMark(c, region) === null)) loadContractMarks(list, box);
  else contractMarkRun++;
}

// 读合同物品（拍卖还有出价）；列表估值和详情页可能同时要同一份，进行中的请求共用
const contractFetches = new Map();
function fetchContractParts(c) {
  if (contractFetches.has(c.contract_id)) return contractFetches.get(c.contract_id);
  const who = c._char && c._char !== myCharacterId() ? c._char : null;   // 全部角色：用读到这份合同的角色的令牌
  const get = who ? (path) => allChars.fetch(who, path) : esiAuthFetch;
  const base = c._corp ? '/corporations/' + c._corp + '/contracts/' + c.contract_id : '/characters/' + (who || myCharacterId()) + '/contracts/' + c.contract_id;
  const jobs = [];
  if (!state.contractItems.has(c.contract_id)) {
    jobs.push(get(base + '/items/')
      .then((items) => state.contractItems.set(c.contract_id, items || []))
      .catch((error) => state.contractItems.set(c.contract_id, { __error: error.message, status: error.status })));
  }
  if (c.type === 'auction' && !state.contractBids.has(c.contract_id)) {
    jobs.push(get(base + '/bids/')
      .then((bids) => state.contractBids.set(c.contract_id, bids || []))
      .catch(() => state.contractBids.set(c.contract_id, [])));
  }
  const p = Promise.all(jobs).finally(() => contractFetches.delete(c.contract_id));
  contractFetches.set(c.contract_id, p);
  return p;
}

async function loadContractDetailData(c) {
  await fetchContractParts(c);
  const items = state.contractItems.get(c.contract_id);
  if (Array.isArray(items)) {
    const missing = items.map((i) => i.type_id).filter((t) => !state.typeNames?.has(t));
    if (missing.length) {
      const names = await resolveTypeNames(missing);
      state.typeNames = state.typeNames || new Map();
      for (const [k, v] of names) state.typeNames.set(k, v);
    }
    const bidders = (state.contractBids.get(c.contract_id) || []).map((b) => b.bidder_id).filter((id) => !state.esiNames.has(id));
    if (bidders.length) {
      const named = await resolveNames(bidders);
      for (const [k, v] of named.names) state.esiNames.set(k, v);
    }
  }
}

// 估值：raw_quantity = -2 为蓝图副本，不能上架，不计入
function valueContractItems(items, region) {
  const sum = { sell: 0, buy: 0, mid: 0, sellPriced: 0, buyPriced: 0, midPriced: 0, count: 0 };
  for (const item of items) {
    if (item.raw_quantity === -2) continue;
    sum.count += 1;
    const p = hubPrice(region, item.type_id);
    if (p?.sell != null) { sum.sell += p.sell * item.quantity; sum.sellPriced += 1; }
    if (p?.buy != null) { sum.buy += p.buy * item.quantity; sum.buyPriced += 1; }
    if (medOf(p) != null) { sum.mid += medOf(p) * item.quantity; sum.midPriced += 1; }
  }
  return sum;
}

// 合同价与估值比较：负数表示合同价低于估值
function compareCard(label, price, value, noun = '合同价') {
  if (!value) return valuationCard(label, '无行情', '');
  const diff = price - value;
  const text = (diff <= 0 ? '低 ' : '高 ') + formatISK(Math.abs(diff)) + ' ISK';
  return valuationCard(label, text, noun + '为估值的 ' + ((price / value) * 100).toFixed(1) + '%', diff <= 0 ? 'is-buy' : 'is-sell');
}

function contractVerdict(price, given) {
  if (!price || !given.count || (!given.sell && !given.buy)) return '';
  if (given.buy && price <= given.buy) return '<span class="verdict good">低于最高收购价</span>';
  if (given.sell && price <= given.sell) return '<span class="verdict ok">低于市场最低卖价</span>';
  return '<span class="verdict bad">高于市场最低卖价</span>';
}

// 收购合同的结论：报酬与索取物品价值比较（站在接受方角度）
function requestVerdict(pay, wanted) {
  if (!pay || (!wanted.sell && !wanted.buy)) return '';
  if (wanted.sell && pay >= wanted.sell) return '<span class="verdict good">报酬高于最低卖价</span>';
  if (wanted.buy && pay >= wanted.buy) return '<span class="verdict ok">报酬高于最高收购价</span>';
  return '<span class="verdict bad">报酬低于最高收购价</span>';
}

// ===== 合同列表的「对比市价」标记 =====
// 和详情页结论同一口径：合同价（拍卖为最高出价，没人出价为起拍价）对比物品在估值来源的最低卖价估值；收购合同为报酬对比索取物品。
// 相差 5% 以内算接近市价。快递、既提供又索取物品的交换、价格为 0 的不标。返回 null = 物品或行情还没读到
const CONTRACT_MKT_NEAR = 0.05;
const contractMarkable = (c) => (c.type === 'item_exchange' || c.type === 'auction') && c.status !== 'deleted';
function contractMarketMark(c, region) {
  if (!contractMarkable(c)) return '';
  const items = state.contractItems.get(c.contract_id);
  if (items === undefined || (c.type === 'auction' && !state.contractBids.has(c.contract_id))) return null;
  if (!Array.isArray(items)) return '';
  if (items.some((i) => i.raw_quantity !== -2 && !state.hubPriceCache.has(region.id + ':' + i.type_id))) return null;
  const given = valueContractItems(items.filter((i) => i.is_included), region);
  const wanted = valueContractItems(items.filter((i) => !i.is_included), region);
  let price, ref, label;
  if (given.count && !wanted.count) {
    const top = c.type === 'auction' ? Math.max(0, ...state.contractBids.get(c.contract_id).map((b) => b.amount)) : 0;
    price = top || c.price;
    label = c.type === 'auction' ? (top ? '当前最高出价' : '起拍价') : '合同价格';
    ref = given;
  } else if (!given.count && wanted.count) {
    price = c.reward || c.price;
    label = '报酬';
    ref = wanted;
  } else return '';
  if (!price) return '';
  const what = ref === wanted ? '索取物品' : '物品';
  if (!ref.sell) return `<span class="pill" title="${what}在${esc(region.hub.name)}都没有卖单">无行情</span>`;
  const r = price / ref.sell;
  const tip = [label + '为估值的 ' + (r * 100).toFixed(1) + '%', what + '按' + region.hub.name + '最低卖价估值 ' + formatISK(ref.sell) + ' ISK'];
  if (ref.sellPriced < ref.count) tip.push(ref.sellPriced + '/' + ref.count + ' 项有卖单');
  const title = esc(tip.join(' · '));
  if (Math.abs(r - 1) <= CONTRACT_MKT_NEAR) return `<span class="pill mkt-near" title="${title}">接近市价</span>`;
  if (r > 1) return `<span class="pill sell" title="${title}">${r >= 2 ? '市价的 ' + (r >= 10 ? Math.round(r) : r.toFixed(1)) + ' 倍' : '高于市价 ' + Math.round((r - 1) * 100) + '%'}</span>`;
  return `<span class="pill buy" title="${title}">低于市价 ${Math.min(99, Math.round((1 - r) * 100))}%</span>`;
}

// 列表打开后在后台读物品（每批 20 份，4 个并发）和行情，读完一批就把这批的标记填上；切走或重画列表时停下。
// 连续读失败（多半是权限或合同已不存在）就不再继续，免得一串 4xx
let contractMarkRun = 0;
async function loadContractMarks(list, box) {
  const run = ++contractMarkRun;
  const region = valuationRegion();
  const live = () => run === contractMarkRun && box.isConnected && activeProfileTab() === 'contracts' && state.contractView.id == null && valuationRegion() === region;
  const todo = list.filter((c) => contractMarketMark(c, region) === null);
  let fails = 0;
  for (let i = 0; i < todo.length && live() && fails < 3; i += 20) {
    const batch = todo.slice(i, i + 20);
    let cursor = 0;
    const worker = async () => {
      while (cursor < batch.length && live() && fails < 3) {
        const c = batch[cursor++];
        await fetchContractParts(c);
        const items = state.contractItems.get(c.contract_id);
        fails = Array.isArray(items) ? 0 : fails + 1;
      }
    };
    await Promise.all(Array.from({ length: 4 }, worker));
    const types = [...new Set(batch.flatMap((c) => {
      const items = state.contractItems.get(c.contract_id);
      return Array.isArray(items) ? items.filter((x) => x.raw_quantity !== -2).map((x) => x.type_id) : [];
    }))];
    if (types.length && live()) await fetchHubPrices(region, types).catch(() => {});
    if (run !== contractMarkRun) return;
    paintContractMarks(box, region);
  }
}

function paintContractMarks(box, region) {
  const src = contractSource(state.contractView.src);
  if (!Array.isArray(src)) return;
  const byId = new Map(src.map((c) => [c.contract_id, c]));
  box.querySelectorAll('[data-cmark]').forEach((el) => {
    const c = byId.get(Number(el.dataset.cmark));
    const mark = c && contractMarketMark(c, region);
    if (mark != null && el.innerHTML !== mark) el.innerHTML = mark;
  });
}

async function renderContractDetail(box, c) {
  const region = valuationRegion();
  const needsData = !state.contractItems.has(c.contract_id) || (c.type === 'auction' && !state.contractBids.has(c.contract_id));
  if (needsData) {
    box.innerHTML = skCards(4, 'contract-grid') + skTitle(10) + skRows(8, { img: 24 });
    await loadContractDetailData(c);
    if (state.contractView.id !== c.contract_id || activeProfileTab() !== 'contracts') return;
  }
  const items = state.contractItems.get(c.contract_id);
  const itemList = Array.isArray(items) ? items : [];
  const typeIds = [...new Set(itemList.filter((i) => i.raw_quantity !== -2).map((i) => i.type_id))];
  if (typeIds.some((t) => !state.hubPriceCache.has(region.id + ':' + t))) {
    box.innerHTML = '<div class="loading-block"><span class="spinner"></span><span id="priceProgress">正在查询 ' + esc(region.hub.name) + ' 行情…</span></div>';
    await fetchHubPrices(region, typeIds, (done, total) => {
      const el = $('priceProgress');
      if (el) el.textContent = '正在查询 ' + region.hub.name + ' 行情 ' + done + ' / ' + total;
    });
    if (state.contractView.id !== c.contract_id || activeProfileTab() !== 'contracts') return;
  }

  const given = valueContractItems(itemList.filter((i) => i.is_included), region);     // 发起方提供
  const wanted = valueContractItems(itemList.filter((i) => !i.is_included), region);   // 发起方索取
  const bids = [...(state.contractBids.get(c.contract_id) || [])].sort((a, b) => b.amount - a.amount);
  const topBid = bids[0]?.amount || 0;
  const showMid = hasMedPrice();
  const midCard = (label, v) => showMid && v.count ? medCard(label, v.mid, v.midPriced, v.count, region) : '';

  // —— 估值卡片 ——
  let cards = '';
  if (c.type === 'courier') {
    const perM3 = c.volume ? c.reward / c.volume : 0;
    cards =
      valuationCard('报酬', formatISK(c.reward) + ' ISK', c.volume ? formatNumber(c.volume, 1) + ' m³ · ' + formatPrice(perM3) + ' ISK/m³' : '—', 'is-buy') +
      valuationCard('抵押金', formatISK(c.collateral) + ' ISK', '', 'is-order') +
      valuationCard('物品估值 · 最低卖价', formatISK(given.sell) + ' ISK', given.sellPriced + '/' + given.count + ' 项有卖单', 'is-sell') +
      valuationCard('物品估值 · 最高收价', formatISK(given.buy) + ' ISK', given.buyPriced + '/' + given.count + ' 项有收单', 'is-buy') +
      midCard('物品估值', given) +
      valuationCard('抵押金覆盖率', given.sell ? ((c.collateral / given.sell) * 100).toFixed(1) + '%' : '—', '', c.collateral >= given.sell ? 'is-buy' : 'is-sell');
  } else if (!given.count && wanted.count) {
    // 收购合同：发起方只索取物品并支付报酬（或价格），比较报酬与索取物品的市场价值
    const pay = c.reward || c.price;
    cards =
      valuationCard(c.reward ? '发起方支付报酬' : '合同价格', formatISK(pay) + ' ISK', '') +
      valuationCard('索取物品 · 最低卖价', formatISK(wanted.sell) + ' ISK', wanted.sellPriced + '/' + wanted.count + ' 项在 ' + esc(region.hub.name) + ' 有卖单', 'is-sell') +
      valuationCard('索取物品 · 最高收价', formatISK(wanted.buy) + ' ISK', wanted.buyPriced + '/' + wanted.count + ' 项在 ' + esc(region.hub.name) + ' 有收单', 'is-buy') +
      midCard('索取物品', wanted) +
      (pay ? compareCard('报酬对比卖价估值', pay, wanted.sell, '报酬') + compareCard('报酬对比收价估值', pay, wanted.buy, '报酬') : '') +
      (pay && showMid && wanted.mid ? compareCard('报酬对比成交价估值', pay, wanted.mid, '报酬') : '');
  } else {
    const price = c.type === 'auction' ? (topBid || c.price) : c.price;
    const priceLabel = c.type === 'auction' ? (topBid ? '当前最高出价' : '起拍价') : '合同价格';
    const priceDetail = c.type === 'auction'
      ? (c.buyout ? '一口价 ' + formatISK(c.buyout) + ' · ' : '') + bids.length + ' 次出价'
      : (c.reward > 0 ? '发起方另付报酬 ' + formatISK(c.reward) : '');
    cards =
      valuationCard(priceLabel, formatISK(price) + ' ISK', priceDetail) +
      valuationCard('物品估值 · 最低卖价', formatISK(given.sell) + ' ISK', given.sellPriced + '/' + given.count + ' 项在 ' + esc(region.hub.name) + ' 有卖单', 'is-sell') +
      valuationCard('物品估值 · 最高收价', formatISK(given.buy) + ' ISK', given.buyPriced + '/' + given.count + ' 项在 ' + esc(region.hub.name) + ' 有收单', 'is-buy') +
      midCard('物品估值', given) +
      (given.count && price ? compareCard('对比卖价估值', price, given.sell, priceLabel) + compareCard('对比收价估值', price, given.buy, priceLabel) : '') +
      (given.count && price && showMid && given.mid ? compareCard('对比成交价估值', price, given.mid, priceLabel) : '');
    if (wanted.count) {
      cards += valuationCard('索取物品 · 最低卖价', formatISK(wanted.sell) + ' ISK', wanted.sellPriced + '/' + wanted.count + ' 项有卖单', 'is-order') +
        valuationCard('索取物品 · 最高收价', formatISK(wanted.buy) + ' ISK', wanted.buyPriced + '/' + wanted.count + ' 项有收单', 'is-order');
    }
  }

  // —— 合同信息 ——
  const kv = (k, v) => v ? `<div class="kv"><span>${k}</span><strong>${v}</strong></div>` : '';
  const date = (d) => d ? new Date(d).toLocaleString('zh-CN', { hour12: false }) : '';
  const info =
    kv('类别', esc(zhLabel(CONTRACT_TYPE_ZH, c.type, c.type))) +
    kv('状态', contractStatusPill(c)) +
    kv('可见范围', esc(zhLabel(CONTRACT_AVAILABILITY_ZH, c.availability, c.availability)) + (c.for_corporation ? '（代表军团）' : '')) +
    kv('发起人', ST.badge(ST.entById(c.issuer_id)) + esc(displayName(c.issuer_id))) +
    kv('发起军团', c.issuer_corporation_id ? esc(displayName(c.issuer_corporation_id)) : '') +
    kv('指派对象', c.assignee_id ? esc(displayName(c.assignee_id)) : '') +
    kv('接受人', c.acceptor_id ? esc(displayName(c.acceptor_id)) : '') +
    kv(c.type === 'courier' ? '起点' : '地点', esc(locationName(c.start_location_id))) +
    kv('终点', c.type === 'courier' && c.end_location_id ? esc(locationName(c.end_location_id)) : '') +
    kv('完成期限', c.type === 'courier' && c.days_to_complete ? c.days_to_complete + ' 天' : '') +
    kv('发布时间', date(c.date_issued)) +
    kv('到期时间', date(c.date_expired)) +
    kv('接受时间', date(c.date_accepted)) +
    kv('完成时间', date(c.date_completed));

  // —— 物品表 ——
  const itemRows = itemList.map((i) => {
    const bpc = i.raw_quantity === -2;
    const p = bpc ? null : hubPrice(region, i.type_id);
    return profileRow([
      `<span class="item-cell"><img src="${IMAGE_BASE}/${i.type_id}/icon?size=32" alt="" width="24" height="24" loading="lazy">${esc(typeName(i.type_id))}${bpc ? ' <span class="pill">蓝图副本</span>' : ''}</span>`,
      formatNumber(i.quantity),
      i.is_included ? '<span class="pill buy">提供</span>' : '<span class="pill sell">索取</span>',
      p?.sell == null ? '<span class="muted-cell">—</span>' : formatPrice(p.sell),
      '<strong class="down">' + (p?.sell == null ? '—' : formatISK(p.sell * i.quantity)) + '</strong>',
      p?.buy == null ? '<span class="muted-cell">—</span>' : formatPrice(p.buy),
      '<strong class="up">' + (p?.buy == null ? '—' : formatISK(p.buy * i.quantity)) + '</strong>',
      ...(showMid ? [medOf(p) == null ? '<span class="muted-cell">—</span>' : `<span class="mid-cell" title="单价 ${formatPrice(medOf(p))}">${formatISK(medOf(p) * i.quantity)}</span>`] : [])
    ]);
  }).join('');

  const bidRows = bids.map((b) => profileRow([esc(displayName(b.bidder_id)), formatPrice(b.amount) + ' ISK', date(b.date_bid)])).join('');

  box.innerHTML =
    assetToolbar(region,
      '<button class="btn btn-ghost" data-back-contracts title="返回合同列表">' +
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 18 9 12 15 6"/></svg><span>合同列表</span></button>' +
      '<h3 class="asset-view-title" title="' + esc(c.title || '') + '">' +
        '<span class="pill type-' + c.type + '">' + esc(zhLabel(CONTRACT_TYPE_ZH, c.type, c.type)) + '</span> ' + esc(c.title || '（无标题）') + '</h3>' +
      `<button class="btn btn-ghost" data-game-contract="${c.contract_id}" title="在游戏里打开这个合同（需要「游戏内操作」权限，角色需在线）">游戏内打开</button>`) +
    (c.type === 'courier' ? ''
      : !given.count && wanted.count ? requestVerdict(c.reward || c.price, wanted)
      : contractVerdict(c.type === 'auction' ? (topBid || c.price) : c.price, given)) +
    '<div class="valuation-grid contract-grid">' + cards + '</div>' +
    '<div class="kv-grid">' + info + '</div>' +
    (Array.isArray(items)
      ? (itemList.length
        ? '<div class="table-scroll"><table class="pc-mini-table asset-table contract-items"><thead><tr>' +
            '<th>物品</th><th>数量</th><th>方向</th><th>最低卖价</th><th>卖价估值</th><th>最高收价</th><th>收价估值</th>' + (showMid ? '<th>成交价估值</th>' : '') +
          '</tr></thead><tbody>' + itemRows + '</tbody></table></div>'
        : '<p class="text-muted">该合同没有物品</p>')
      : '<p class="text-muted">合同物品读取失败：' + esc(items?.__error || '') + '</p>') +
    (bids.length
      ? '<h4 class="info-section-title section-gap">出价记录</h4><div class="table-scroll"><table class="pc-mini-table bid-table"><thead><tr><th>出价人</th><th>出价</th><th>时间</th></tr></thead><tbody>' + bidRows + '</tbody></table></div>'
      : '') +
    '';

  bindAssetToolbar(region, 'contracts');
}

// ===== 战斗记录（zKillboard）=====
state.combatFilter = 'all';

// ===== 国服战斗记录：zKillboard 不收录国服，改从 ESI 读角色最近的击杀邮件 =====
// /characters/{id}/killmails/recent/（esi-killmails.read_killmails.v1）给出击杀 ID 与 hash，
// 再逐个读公开的 /killmails/{id}/{hash}/。价值按 ESI 全服均价估算（舰船 + 物品，蓝图副本不计），格式与 zKillboard 一致以复用击杀列表与详情。
const KILLMAIL_SCOPE = 'esi-killmails.read_killmails.v1';
const esiKillCache = new Map();   // killmail_id -> 带估值的击杀（击杀邮件不会变）
const esiCombat = new Map();      // 角色 ID -> { at, promise }

function killmailWithValue(km, hash, prices) {
  let dropped = 0;
  let destroyed = prices.get(km.victim.ship_type_id) || 0;
  const walk = (items) => {
    for (const it of items || []) {
      const p = it.singleton === 2 ? 0 : prices.get(it.item_type_id) || 0;
      dropped += p * (it.quantity_dropped || 0);
      destroyed += p * (it.quantity_destroyed || 0);
      walk(it.items);
    }
  };
  walk(km.victim.items);
  const players = (km.attackers || []).filter((a) => a.character_id).length;
  return { ...km, zkb: { hash, totalValue: dropped + destroyed, droppedValue: dropped, destroyedValue: destroyed,
    solo: players === 1, npc: players === 0, awox: false, locationID: null, valueLabel: '按 ESI 全服均价估值' } };
}

// id：全部角色时读其他角色的（用它自己的令牌）
function loadEsiKills(id = myCharacterId()) {
  const hit = esiCombat.get(id);
  if (hit && Date.now() - hit.at < 5 * 60e3) return hit.promise;
  const promise = (async () => {
    const path = '/characters/' + id + '/killmails/recent/';
    const refs = (await (id === myCharacterId() ? esiAuthFetchPaged(path, 4) : allChars.paged(id, path, 4))).slice(0, 200);
    const prices = await getMarketPriceMap();
    const kills = [];
    let cursor = 0;
    await Promise.all(Array.from({ length: 8 }, async () => {
      while (cursor < refs.length) {
        const ref = refs[cursor++];
        let kill = esiKillCache.get(ref.killmail_id);
        if (!kill) {
          try {
            kill = killmailWithValue(await fetchESI(`/killmails/${ref.killmail_id}/${ref.killmail_hash}/`), ref.killmail_hash, prices);
            esiKillCache.set(ref.killmail_id, kill);
          } catch { continue; }
        }
        kills.push(kill);
      }
    }));
    return kills.sort((a, b) => new Date(b.killmail_time) - new Date(a.killmail_time));
  })();
  esiCombat.set(id, { at: Date.now(), promise });
  promise.catch(() => { if (esiCombat.get(id)?.promise === promise) esiCombat.delete(id); });
  return promise;
}

async function renderEsiCombat(box) {
  const me = myCharacterId();
  const link = kbSiteLink('pilot', me);
  const siteBtn = link ? `<a class="btn btn-ghost" href="${link}" target="_blank" rel="noopener">在${esc(SERVER.kbSite.name)}查看 ↗</a>` : '';
  if (!hasScope(state.esiToken || readEsiToken(), KILLMAIL_SCOPE)) {
    box.innerHTML = '<div class="empty-state"><p title="' + KILLMAIL_SCOPE + '">战斗记录需要击杀记录权限</p>' +
      '<div class="empty-actions"><button class="btn btn-primary" data-esi-rebind>重新授权</button>' + siteBtn + '</div></div>';
    return;
  }
  box.innerHTML = skCards(6) + skToolbar(3) + skRows(10);
  let kb, kills;
  try {
    kb = await loadKillboard();
    kills = await loadEsiKills();
    if (activeProfileTab() !== 'combat' || myCharacterId() !== me) return;
    await kb.prepareKills(kills);
  } catch (error) {
    if (activeProfileTab() === 'combat') box.innerHTML = '<p class="text-muted">战斗记录读取失败：' + esc(error.message) + '</p>';
    return;
  }
  if (activeProfileTab() !== 'combat' || myCharacterId() !== me) return;
  const isLoss = (k) => k.victim.character_id === me;
  const losses = kills.filter(isLoss);
  const wins = kills.filter((k) => !isLoss(k));
  const finalBlows = wins.filter((k) => (k.attackers || []).some((a) => a.final_blow && a.character_id === me)).length;
  const solo = wins.filter((k) => k.zkb.solo).length;
  const sum = (list) => list.reduce((t, k) => t + (k.zkb.totalValue || 0), 0);
  const destroyedIsk = sum(wins), lostIsk = sum(losses);
  const efficiency = destroyedIsk + lostIsk ? destroyedIsk / (destroyedIsk + lostIsk) * 100 : null;
  const filter = state.combatFilter;
  const shown = filter === 'kills' ? wins : filter === 'losses' ? losses : kills;
  box.innerHTML =
    '<div class="valuation-grid">' +
      valuationCard('近期参与击杀', formatNumber(wins.length) + ' 艘', '单刷 ' + formatNumber(solo) + ' 次', 'is-buy') +
      valuationCard('最后一击', formatNumber(finalBlows) + ' 次', '', 'is-buy') +
      valuationCard('近期损失', formatNumber(losses.length) + ' 艘', '', 'is-sell') +
      valuationCard('击毁价值', formatISK(destroyedIsk) + ' ISK', '', 'is-buy') +
      valuationCard('损失价值', formatISK(lostIsk) + ' ISK', '', 'is-sell') +
      valuationCard('ISK 效率', efficiency == null ? '—' : efficiency.toFixed(1) + '%', '', 'is-total') +
    '</div>' +
    '<div class="valuation-toolbar section-gap">' +
      '<div class="segmented" role="group" aria-label="战斗记录筛选">' +
        [['all', '全部', kills.length], ['kills', '参与击杀', wins.length], ['losses', '损失', losses.length]].map(([key, label, n]) =>
          `<button data-combat-filter="${key}" class="${filter === key ? 'active' : ''}">${label} <span class="seg-count">${n}</span></button>`).join('') +
      '</div>' +
      '<span class="toolbar-spacer"></span>' + siteBtn +
    '</div>' +
    '<div class="kb-list">' + kb.killTableHtml(shown, { me, showSide: true }) + '</div>' +
    '<p class="text-muted valuation-note" title="角色最近 200 条击杀邮件，价值按全服均价估算">数据：' + esc(SERVER.full) + ' ESI</p>';
  kb.bindKillClicks(box.querySelector('.kb-list'), kills, { focus: { kind: 'character', id: me } });
}

// 全部角色：各角色最近的击杀记录合在一起（同一场只算一次），自己任一角色是受害者就算损失；生涯统计各角色会重复计算同一场，不用
async function renderAllCombat(box) {
  const chars = allChars.list();
  const ids = myIds();
  box.innerHTML = skCards(6) + skToolbar(3) + skRows(10);
  let kb, kills;
  try {
    kb = await loadKillboard();
    const lists = await Promise.all(SERVER.kb
      ? chars.map((a) => kb.fetchZkill(`characterID/${a.id}/`).catch(() => []))
      : chars.filter((a) => allChars.can(a.id, KILLMAIL_SCOPE)).map((a) => loadEsiKills(a.id).catch(() => [])));
    const seen = new Set();
    kills = lists.flat().filter((k) => k && !seen.has(k.killmail_id) && seen.add(k.killmail_id))
      .sort((a, b) => new Date(b.killmail_time) - new Date(a.killmail_time));
    if (activeProfileTab() !== 'combat' || !allMode()) return;
    await kb.prepareKills(kills);
  } catch (error) {
    if (activeProfileTab() === 'combat') box.innerHTML = '<p class="text-muted">战斗记录读取失败：' + esc(error.message) + '</p>';
    return;
  }
  if (activeProfileTab() !== 'combat' || !allMode()) return;
  const isLoss = (k) => ids.has(k.victim.character_id);
  const losses = kills.filter(isLoss);
  const wins = kills.filter((k) => !isLoss(k));
  const finalBlows = wins.filter((k) => (k.attackers || []).some((a) => a.final_blow && ids.has(a.character_id))).length;
  const solo = wins.filter((k) => k.zkb?.solo).length;
  const sum = (list) => list.reduce((t, k) => t + (k.zkb?.totalValue || 0), 0);
  const destroyedIsk = sum(wins), lostIsk = sum(losses);
  const efficiency = destroyedIsk + lostIsk ? destroyedIsk / (destroyedIsk + lostIsk) * 100 : null;
  const filter = state.combatFilter;
  const shown = filter === 'kills' ? wins : filter === 'losses' ? losses : kills;
  box.innerHTML =
    '<div class="valuation-grid">' +
      valuationCard('近期参与击杀', formatNumber(wins.length) + ' 艘', '单刷 ' + formatNumber(solo) + ' 次', 'is-buy') +
      valuationCard('最后一击', formatNumber(finalBlows) + ' 次', '', 'is-buy') +
      valuationCard('近期损失', formatNumber(losses.length) + ' 艘', '', 'is-sell') +
      valuationCard('击毁价值', formatISK(destroyedIsk) + ' ISK', '', 'is-buy') +
      valuationCard('损失价值', formatISK(lostIsk) + ' ISK', '', 'is-sell') +
      valuationCard('ISK 效率', efficiency == null ? '—' : efficiency.toFixed(1) + '%', chars.length + ' 个角色合计', 'is-total') +
    '</div>' +
    '<div class="valuation-toolbar section-gap">' +
      '<div class="segmented" role="group" aria-label="战斗记录筛选">' +
        [['all', '全部', kills.length], ['kills', '参与击杀', wins.length], ['losses', '损失', losses.length]].map(([key, label, n]) =>
          `<button data-combat-filter="${key}" class="${filter === key ? 'active' : ''}">${label} <span class="seg-count">${n}</span></button>`).join('') +
      '</div>' +
    '</div>' +
    '<div class="kb-list">' + kb.killTableHtml(shown, { me: ids, showSide: true }) + '</div>' +
    '<p class="text-muted valuation-note">数据：' + (SERVER.kb ? 'zKillboard' : esc(SERVER.full) + ' ESI') + '</p>';
  kb.bindKillClicks(box.querySelector('.kb-list'), kills, { focus: { kind: 'character', id: ids } });
}

async function renderCombatTab(box) {
  if (allMode()) { await renderAllCombat(box); return; }
  const me = myCharacterId();
  if (!SERVER.kb) { await renderEsiCombat(box); return; }
  box.innerHTML = skCards(6) + skToolbar(3) + skRows(10);
  let kb, kills, stats;
  try {
    kb = await loadKillboard();
    [kills, stats] = await Promise.all([
      kb.fetchZkill(`characterID/${me}/`),
      kb.fetchZkill(`stats/characterID/${me}/`).catch(() => null)
    ]);
    if (activeProfileTab() !== 'combat') return;
    await kb.prepareKills(kills);
  } catch (error) {
    box.innerHTML = '<p class="text-muted">战斗记录读取失败：' + esc(error.message) + '</p>';
    return;
  }
  if (activeProfileTab() !== 'combat') return;

  const isLoss = (k) => k.victim.character_id === me;
  const losses = kills.filter(isLoss);
  const wins = kills.filter((k) => !isLoss(k));
  const finalBlows = wins.filter((k) => (k.attackers || []).some((a) => a.final_blow && a.character_id === me)).length;
  const sum = (list) => list.reduce((t, k) => t + (k.zkb.totalValue || 0), 0);
  const filter = state.combatFilter;
  const shown = filter === 'kills' ? wins : filter === 'losses' ? losses : kills;

  // 生涯统计（zKillboard stats）；没有数据时用近期记录估算
  const lifetime = stats && stats.shipsDestroyed !== undefined;
  const destroyedIsk = lifetime ? stats.iskDestroyed || 0 : sum(wins);
  const lostIsk = lifetime ? stats.iskLost || 0 : sum(losses);
  const efficiency = destroyedIsk + lostIsk ? destroyedIsk / (destroyedIsk + lostIsk) * 100 : null;
  const cards =
    valuationCard(lifetime ? '生涯参与击杀' : '近期参与击杀', formatNumber(lifetime ? stats.shipsDestroyed || 0 : wins.length) + ' 艘', lifetime ? '单刷 ' + formatNumber(stats.soloKills || 0) + ' 次' : '最近 ' + kills.length + ' 条记录', 'is-buy') +
    // zKillboard 生涯统计不含最后一击次数，只能按已读取的近期记录统计
    valuationCard('最后一击', formatNumber(finalBlows) + ' 次', '', 'is-buy') +
    valuationCard(lifetime ? '生涯损失' : '近期损失', formatNumber(lifetime ? stats.shipsLost || 0 : losses.length) + ' 艘', lifetime ? '单刷被杀 ' + formatNumber(stats.soloLosses || 0) + ' 次' : '', 'is-sell') +
    valuationCard('击毁价值', formatISK(destroyedIsk) + ' ISK', lifetime ? 'zKillboard 生涯统计' : '近期记录合计', 'is-buy') +
    valuationCard('损失价值', formatISK(lostIsk) + ' ISK', lifetime ? 'zKillboard 生涯统计' : '近期记录合计', 'is-sell') +
    valuationCard('ISK 效率', efficiency == null ? '—' : efficiency.toFixed(1) + '%',
      lifetime ? '危险度 ' + (stats.dangerRatio ?? '—') + '% · 团战 ' + (stats.gangRatio ?? '—') + '%' : '', 'is-total');

  box.innerHTML =
    '<div class="valuation-grid">' + cards + '</div>' +
    '<div class="valuation-toolbar section-gap">' +
      '<div class="segmented" role="group" aria-label="战斗记录筛选">' +
        [['all', '全部', kills.length], ['kills', '参与击杀', wins.length], ['losses', '损失', losses.length]].map(([key, label, n]) =>
          `<button data-combat-filter="${key}" class="${filter === key ? 'active' : ''}">${label} <span class="seg-count">${n}</span></button>`).join('') +
      '</div>' +
      '<span class="toolbar-spacer"></span>' +
      `<a class="btn btn-ghost" href="https://zkillboard.com/character/${me}/" target="_blank" rel="noopener">在 zKillboard 查看 ↗</a>` +
    '</div>' +
    '<div class="kb-list">' + kb.killTableHtml(shown, { me, showSide: true }) + '</div>' +
    '<p class="text-muted valuation-note">数据：zKillboard</p>';
  kb.bindKillClicks(box.querySelector('.kb-list'), kills, { focus: { kind: 'character', id: me } });
}

// ===== ESI 绑定 =====
// 国服（晨曦 / 曙光）：网易登录需要一个设备 ID，由本站向网易申请（网易接口只接受官方页面来源，浏览器不能直接请求）
async function neteaseDevice() {
  const res = await fetch(ESI_API + '/sso/device' + SERVER_QS).catch(() => null);
  const data = res ? await res.json().catch(() => ({})) : {};
  if (!res?.ok || !data.device_id) throw new Error(data.error || '网易设备初始化失败，请稍后重试');
  return { device_id: data.device_id };
}

// 授权链接：PKCE 的 verifier 只保存在本机，CCP 换令牌时校验，授权码被截获也无法使用；host = 服务器托管预警的专用授权
async function authUrl(scopes, host = false) {
  const cfg = await ssoConfig();
  const verifier = randomToken(48);
  const challenge = b64url(await sha256(verifier));
  const device = SERVER.needDevice ? await neteaseDevice() : {};
  const authState = randomToken(24);
  const pending = readPkce();
  pending[authState] = { verifier, at: Date.now(), server: SERVER.id, ...(host ? { host: true } : {}) };
  writePkce(pending);
  const authorize = SSO_BASE + '/authorize?' + new URLSearchParams({
    response_type: 'code',
    redirect_uri: cfg.redirect_uri,
    client_id: cfg.client_id,
    scope: scopes.filter((sc) => !badScopes().has(sc)).join(' '),
    state: authState,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    ...SERVER.authParams,
    ...device
  });
  // 国服：先经网易 /account/logoff 登出旧会话再回跳授权页（ceve-market 同款做法），
  // 浏览器残留的网易登录态会被自动清掉，不再出现 Missing Netease token；欧服保持直连
  return IS_TQ
    ? authorize
    : SSO_BASE.replace(/\/v2\/oauth$/, '') + '/account/logoff?returnUrl=' + encodeURIComponent('/v2/oauth/authorize?' + authorize.split('?')[1]);
}

// 服务器托管预警（alert-host.js）：单独授权一次，换到的刷新令牌直接交给服务器，不存进本机账号
async function hostAuthLink(scopes) {
  const cfg = await ssoConfig();
  return authUrl(scopes.filter((sc) => (cfg.scopes || []).includes(sc)), true);
}
async function hostAuthFinish(raw) {
  const bad = learnBadScope(raw);
  if (bad) throw new Error(`登录服务器不支持权限 ${bad}，请重新授权`);
  let params;
  try { params = new URL(raw, location.href).searchParams; } catch { throw new Error('地址格式不正确'); }
  if (params.get('error')) throw new Error('授权失败：' + params.get('error'));
  const code = params.get('code'), cbState = params.get('state');
  if (!code || !cbState) throw new Error('地址里缺少 code 或 state，请复制登录后的完整地址');
  const pending = readPkce();
  const entry = pending[cbState];
  if (!entry?.host) throw new Error(entry ? '这是绑定角色的登录地址，请粘贴到「绑定 ESI」里' : '授权已过期，请重新授权');
  const cfg = await ssoConfig();
  let data;
  try {
    const extra = SERVER.manualCallback ? { redirect_uri: cfg.redirect_uri } : {};
    data = await ssoToken({ grant_type: 'authorization_code', code, code_verifier: entry.verifier, ...extra });
  } catch (error) {
    throw new Error('CCP 拒绝了授权（' + error.message + '）');
  } finally {
    delete pending[cbState];
    writePkce(pending);
  }
  if (!data.refresh_token) throw new Error('登录服务器没有返回刷新令牌');
  return { refresh_token: data.refresh_token, client_id: cfg.client_id };
}
// 击杀预警的舰船类别 → 舰船 ID（服务器没有市场分类）；按类别组合缓存
let shipTypeCache = { key: '', ids: [] };
function shipTypesOf(classes) {
  const key = [...classes].sort().join(',');
  if (shipTypeCache.key !== key) {
    const want = new Set(classes);
    shipTypeCache = { key, ids: [...state.typeIndex.keys()].filter((id) => want.has(shipClassOf(id))).slice(0, 3000) };
  }
  return shipTypeCache.ids;
}

async function generateAuthLink() {
  const btn = $('generateAuthBtn');
  btn.disabled = true;
  setEsiStatus('正在生成授权链接…');
  try {
    const cfg = await ssoConfig();
    const url = await authUrl([...new Set([...(cfg.scopes || []), ...chosenExtraScopes()])]);
    $('authLink').value = url;
    $('openAuthBtn').href = url;
    $('authLinkBox').hidden = false;
    setEsiStatus('已生成，点「打开」登录', 'success');
  } catch (error) {
    setEsiStatus('生成失败：' + error.message, 'error');
  } finally {
    btn.disabled = false;
  }
}

// 登录端拒绝某项权限：去掉它，重新生成授权链接
function rejectedScope(scope) {
  $('callbackUrl').value = '';
  generateAuthLink().then(() => setEsiStatus(`已去掉不支持的权限 ${scope}，请重新登录`, 'error'));
}

async function bindEsiCallback() {
  const raw = $('callbackUrl').value.trim();
  if (!raw) { setEsiStatus('请粘贴登录后的完整回调地址', 'error'); $('callbackUrl').focus(); return; }
  const bad = learnBadScope(raw);
  if (bad) { rejectedScope(bad); return; }
  let params;
  try { params = new URL(raw, location.href).searchParams; } catch { setEsiStatus('地址格式不正确', 'error'); return; }
  if (params.get('error')) { setEsiStatus('授权失败：' + params.get('error'), 'error'); return; }
  const code = params.get('code');
  const cbState = params.get('state');
  if (!code || !cbState) { setEsiStatus('回调地址缺少 code 或 state', 'error'); return; }
  const btn = $('bindCallbackBtn');
  btn.disabled = true;
  setEsiStatus('正在绑定…');
  try {
    const pending = readPkce();
    const entry = pending[cbState];
    if (!entry) throw new Error('授权状态已过期，请重新生成链接');
    if (entry.host) throw new Error('这是服务器托管预警的授权地址，请粘贴到「预警 → 消息推送 → 服务器托管」里');
    let data;
    try {
      const extra = SERVER.manualCallback ? { redirect_uri: (await ssoConfig()).redirect_uri } : {};   // 网易换令牌要求带回调地址
      data = await ssoToken({ grant_type: 'authorization_code', code, code_verifier: entry.verifier, ...extra });
    } catch (error) {
      throw new Error('CCP 拒绝了授权（' + error.message + '）');
    } finally {
      delete pending[cbState];
      writePkce(pending);
    }
    const cfg = await ssoConfig();
    // 国服复用的是网易官方 ESI 网页的应用，令牌受众不是本站，不做核对
    const identity = tokenIdentity(data.access_token, IS_TQ ? cfg.client_id : null);
    const existed = readEsiAccounts().some((a) => a.character_id === identity.character_id);
    writeEsiToken({ ...tokenRecord(data), ...identity });
    $('callbackUrl').value = '';
    $('authLinkBox').hidden = true;
    setEsiStatus('');
    closeEsiModal();
    showToast((existed ? '已更新授权：' : '已绑定：') + identity.character_name, 'success');
    resetCharacterState();
    switchView('profile');
  } catch (error) {
    setEsiStatus(error.message || '绑定失败', 'error');
  } finally {
    btn.disabled = false;
  }
}

let modalReturnFocus = null;

// ---------- 多账号切换 ----------
// 换角色后清掉按角色缓存的数据（角色数据、技能、跳数、各页面的「我的」数据）
function resetCharacterState() {
  state.characterData = null;
  state.profileStation = null;
  skillCache = null;
  standingCache = null;
  esiCombat.clear();
  TF.resetCharacter();
  renderProfileStationNav([]);
  if (state.jumps || charLoc.key) {
    state.jumps = null;
    charLoc.key = '';
    updateJumpsColumn();
    if (state.orders) renderOrders();
  }
  window.dispatchEvent(new CustomEvent('eve-account-change'));
}

function switchEsiAccount(id) {
  if (id === myCharacterId()) return;
  const account = readEsiAccounts().find((a) => a.character_id === id);
  if (!account) return;
  writeEsiToken(account);
  resetCharacterState();
  loadProfile();
  showToast((allMode() ? '定位角色改为 ' : '已切换到 ') + (account.character_name || '角色 ' + id), 'success');
}

function renderEsiAccounts() {
  renderCharSwitch();
  const box = $('profileAccounts');
  if (!box) return;
  const list = readEsiAccounts();
  const current = myCharacterId();
  box.hidden = !list.length;
  const all = allMode();
  // 绑了不止一个角色时，最前面是「全部角色」：资产、订单、钱包等合在一起看
  box.innerHTML = (list.length > 1 ? `<button type="button" class="account-chip account-all${all ? ' active' : ''}" data-account-all aria-pressed="${all}" title="${all ? '正在看全部角色' : '把所有角色合在一起看：资产、订单、钱包、合同、交易、战斗记录'}">${icon('users')}<span>全部角色</span></button>` : '') +
    list.map((a) => {
    const active = !all && a.character_id === current;
    const loc = all && a.character_id === current;   // 全部角色时，定位角色带个定位图标
    return `<button type="button" class="account-chip${active ? ' active' : ''}${loc ? ' is-loc' : ''}" data-account="${a.character_id}" aria-pressed="${active}" title="${active ? '当前角色' : loc ? '定位角色 · 点击只看这个角色' : '切换到 ' + esc(a.character_name || '')}">
      <img src="${eveImage('characters/' + a.character_id + '/portrait', 64)}" alt="" width="24" height="24" loading="lazy"><span>${esc(a.character_name || '角色 ' + a.character_id)}</span>${loc ? icon('pin') : ''}</button>`;
  }).join('') + `<button type="button" class="account-chip account-add" data-account-add title="再绑定一个角色">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg><span>添加角色</span></button>`;
}

// 顶栏快捷切换角色（服务器切换旁边）：游戏内邮件、星图设定目的地等都发给这里选中的角色，多开时不用进个人中心换
// 全部角色模式下只换定位角色，页面仍合在一起看
function charSwitchHtml() {
  const list = readEsiAccounts();
  const me = myCharacterId();
  const all = allMode();
  const CHECK = '<svg class="sm-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
  return `<div class="server-menu-head">${all ? '全部角色 · 选择定位角色' : '切换角色'}</div>` +
    list.map((a) => {
      const on = a.character_id === me;
      return `<button type="button" role="menuitemradio" aria-checked="${on}" data-char-switch="${a.character_id}">` +
        `<img src="${eveImage('characters/' + a.character_id + '/portrait', 64)}" alt="" width="28" height="28" loading="lazy">` +
        `<span class="sm-text"><b translate="no">${esc(a.character_name || '角色 ' + a.character_id)}</b></span>${CHECK}</button>`;
    }).join('') +
    '<div class="cm-sep" role="separator"></div>' +
    `<button type="button" role="menuitem" class="cm-act" data-char-add><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg><span class="sm-text">添加角色</span></button>` +
    `<button type="button" role="menuitem" class="cm-act" data-char-profile>${icon('user')}<span class="sm-text">个人中心</span></button>`;
}

let charMenuHtml = '';
function renderCharSwitch() {
  const box = $('charSwitch');
  if (!box) return;
  const list = readEsiAccounts();
  const me = list.find((a) => a.character_id === myCharacterId()) || null;
  box.hidden = !me;
  if (!me) { closeCharMenu(); return; }
  const name = me.character_name || '角色 ' + me.character_id;
  const img = $('charSwitchAvatar');
  const src = eveImage('characters/' + me.character_id + '/portrait', 64);
  if (img.getAttribute('src') !== src) img.src = src;
  $('charSwitchName').textContent = name;
  const btn = $('charSwitchBtn');
  btn.title = (allMode() ? '全部角色 · 定位角色 ' : '当前角色 ') + name + (list.length > 1 ? ' · 点击切换' : '');
  btn.setAttribute('aria-label', btn.title);   // 手机上只有头像
  const menu = $('charMenu');
  if (menu.hidden) return;
  // 菜单开着时内容有变才重画（全部角色合并数据时会反复调到这里），焦点留在原来那一行
  const html = charSwitchHtml();
  if (html === charMenuHtml) return;
  const at = document.activeElement?.closest?.('#charMenu [data-char-switch]')?.dataset.charSwitch;
  menu.innerHTML = charMenuHtml = html;
  if (at) menu.querySelector(`[data-char-switch="${at}"]`)?.focus();
}

function closeCharMenu() {
  const menu = $('charMenu');
  if (!menu || menu.hidden) return;
  menu.hidden = true;
  $('charSwitchBtn').setAttribute('aria-expanded', 'false');
}

function initCharSwitch() {
  const server = document.querySelector('.header-actions .server-switch');
  if (!server) return;
  server.insertAdjacentHTML('afterend', `<div class="char-switch" id="charSwitch" hidden>
      <button class="char-btn" id="charSwitchBtn" type="button" aria-haspopup="menu" aria-expanded="false">
        <img id="charSwitchAvatar" alt="" width="24" height="24"><span class="char-name" id="charSwitchName" translate="no"></span>
        <svg class="server-caret" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
      </button>
      <div class="server-menu char-menu" id="charMenu" role="menu" aria-label="切换角色" hidden></div>
    </div>`);
  const btn = $('charSwitchBtn'), menu = $('charMenu');
  const open = () => {
    menu.innerHTML = charMenuHtml = charSwitchHtml();
    menu.hidden = false;
    menu.style.right = '';
    const left = menu.getBoundingClientRect().left;
    if (left < 8) menu.style.right = `${left - 8}px`;   // 很窄的手机上往右挪，不出屏幕左边
    btn.setAttribute('aria-expanded', 'true');
    (menu.querySelector('[aria-checked="true"]') || menu.querySelector('button'))?.focus();
  };
  btn.addEventListener('click', () => (menu.hidden ? open() : closeCharMenu()));
  $('serverStatus')?.addEventListener('click', closeCharMenu);   // 服务器按钮会拦住冒泡，打开它时这里先收起
  document.addEventListener('click', (e) => { if (!e.target.closest('#charSwitch')) closeCharMenu(); });
  menu.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    closeCharMenu();
    if (b.hasAttribute('data-char-add')) { switchView('profile'); openEsiModal(); return; }
    if (b.hasAttribute('data-char-profile')) { switchView('profile'); return; }
    if (b.dataset.charSwitch) switchEsiAccount(Number(b.dataset.charSwitch));
  });
  menu.addEventListener('keydown', (e) => {
    const items = [...menu.querySelectorAll('button')];
    const i = items.indexOf(document.activeElement);
    if (e.key === 'Escape') { closeCharMenu(); btn.focus(); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
    }
  });
  renderCharSwitch();
}

function openEsiModal(scopeFocus) {
  modalReturnFocus = document.activeElement;
  renderScopeGroups(typeof scopeFocus === 'string' ? scopeFocus : null);
  $('esiModal').hidden = false;
  requestAnimationFrame(() => $('generateAuthBtn').focus());
}

function closeEsiModal() {
  $('esiModal').hidden = true;
  modalReturnFocus?.focus?.();
}

function initESIModal() {
  $('bindEsiBtn').addEventListener('click', openEsiModal);
  $$('[data-cloud-sync]').forEach((b) => b.addEventListener('click', () => CS.openCloudSync()));
  $('closeEsiModal').addEventListener('click', closeEsiModal);
  $('esiModal').querySelector('.modal-backdrop').addEventListener('click', closeEsiModal);
  $('generateAuthBtn').addEventListener('click', generateAuthLink);
  $('scopeGroupList').addEventListener('change', () => { updateScopeGroupCount(); $('authLinkBox').hidden = true; });
  $('bindCallbackBtn').addEventListener('click', bindEsiCallback);
  $('callbackUrl').addEventListener('keydown', (e) => { if (e.key === 'Enter') bindEsiCallback(); });
  $('copyAuthBtn').addEventListener('click', () => {
    const value = $('authLink').value;
    if (value) copyText(value, '授权链接已复制');
  });
  $('refreshProfileBtn').addEventListener('click', () => {
    const btn = $('refreshProfileBtn');
    btn.disabled = true;
    btn.classList.add('spinning');
    allCharCache.clear();
    state.allData = null;
    skillCache = null;
    window.dispatchEvent(new CustomEvent('eve-char-refresh'));   // 技能规划等缓存了角色数据的页面重读
    loadCharacterData()
      .then(() => showToast('角色数据已刷新', 'success'))
      .catch((e) => showToast(e.message, 'error', 4000))
      .finally(() => { btn.disabled = false; btn.classList.remove('spinning'); });
  });
  $('unbindEsiBtn').addEventListener('click', () => {
    const token = state.esiToken || readEsiToken();
    const name = token?.character_name || '当前角色';
    const others = readEsiAccounts().length > 1;
    if (!window.confirm(`确定解绑 ${name}？本地保存的该角色 ESI 令牌将被清除。` + (others ? '解绑后自动切换到其它已绑定角色。' : ''))) return;
    writeEsiToken(null);
    if (token?.character_id) removeEsiAccount(token.character_id);
    resetCharacterState();
    loadProfile();
    showToast(`已解绑 ${name}`, 'success');
  });
  $('profileAccounts')?.addEventListener('click', (e) => {
    if (e.target.closest('[data-account-add]')) { openEsiModal(); return; }
    if (e.target.closest('[data-account-all]')) { if (!allMode()) allChars.set(true); return; }
    const chip = e.target.closest('[data-account]');
    if (!chip) return;
    if (allMode()) allChars.set(false);
    switchEsiAccount(Number(chip.dataset.account));
  });
  // 全部角色：换定位角色（页面仍是全部角色）
  $('profileChips').addEventListener('change', (e) => {
    const sel = e.target.closest('[data-loc-char]');
    if (sel) switchEsiAccount(Number(sel.value));
  });
  $$('.profile-tabs .tab-link').forEach((link) => link.addEventListener('click', () => switchProfileTab(link.dataset.profile)));
  initMobileProfile(MOBILE_QUERY, (tab) => switchProfileTab(tab));
}


// ===== 购物车（cart.js）：各页面「加入购物车」写本地存储，点右上角图标才加载弹窗 =====
const CART_KEY = serverKey('eve-cart-v1');
function readCart() {
  const c = store.getJSON(CART_KEY, null) || {};
  return { items: Array.isArray(c.items) ? c.items : [], history: Array.isArray(c.history) ? c.history : [] };
}
function writeCart(cart, quiet = false) {
  store.setJSON(CART_KEY, cart);
  syncCartBadge(cart);
  window.dispatchEvent(new CustomEvent('eve-cart-change', { detail: { quiet } }));
}
function syncCartBadge(cart = readCart()) {
  const btn = $('cartBtn');
  if (!btn) return;
  const n = cart.items.length;
  btn.querySelector('.cart-count').textContent = n ? (n > 99 ? '99+' : String(n)) : '';
  btn.classList.toggle('has-items', n > 0);
  btn.title = n ? `购物车（${n} 种物品）` : '购物车';
}
// items: [{ id, qty, name?, en? }]；同一物品数量累加
function addToCart(list, { silent = false } = {}) {
  const cart = readCart();
  const byId = new Map(cart.items.map((x) => [x.id, x]));
  let added = 0;
  for (const it of list) {
    const id = Number(it.id), qty = Math.max(1, Math.round(Number(it.qty) || 1));
    if (!id) continue;
    const name = it.name || state.typeIndex.get(id)?.type.name || typeName(id);
    const hit = byId.get(id);
    if (hit) hit.qty += qty;
    else { const x = { id, name, qty, ...(it.en ? { en: it.en } : {}) }; byId.set(id, x); cart.items.push(x); }
    added++;
  }
  writeCart(cart);
  if (!silent && added) showToast(added === 1 ? `已加入购物车：${list[0].name || byId.get(Number(list[0].id))?.name}` : `已加入购物车 ${added} 种物品`, 'success');
  return added;
}
let cartVolumes = {};
let cartModule = null;
function typeByName(name) {
  const key = String(name || '').trim().toLowerCase();
  if (!key) return null;
  if (!state.typeByNameMap) {
    state.typeByNameMap = new Map();
    for (const { type } of state.typeIndex.values()) state.typeByNameMap.set(String(type.name).toLowerCase(), type);
  }
  return state.typeByNameMap.get(key) || null;
}
function openCartModal() {
  if (!cartModule) cartModule = Promise.all([import('./cart.js?v=v6'), loadVolumes().then((v) => { cartVolumes = v || {}; })]).then(([m]) => {
    m.initCart({
      esc, formatISK, formatNumber, showToast, copyText, store, valuation, typeByName, readCart, writeCart, addToCart, esiUrl, favStar: favStarHtml,
      typeById: (id) => state.typeIndex.get(Number(id))?.type || null,
      eveTypeIcon: (id) => typeImg(id),
      typeVolume: (id) => cartVolumes[id] || 0,
      isEn: () => window.I18N?.lang === 'en',
      openItem: (id) => { switchView('market'); selectItem(id); }
    });
    return m;
  }).catch((error) => { cartModule = null; throw error; });
  cartModule.then((m) => m.openCart()).catch((e) => showToast('购物车加载失败：' + e.message, 'error'));
}
function initCartButton() {
  $('cartBtn')?.addEventListener('click', openCartModal);
  $('cartAddItem')?.addEventListener('click', () => { if (state.selectedItem) addToCart([{ id: state.selectedItem.id, qty: 1, name: state.selectedItem.name }]); });
  // 物品详情（装配页的详情悬浮窗）、在合同中搜索、舰船在装配页查看
  $('itemInfoBtn')?.addEventListener('click', (e) => {
    const id = state.selectedItem?.id;
    if (!id) return;
    const btn = e.currentTarget;
    loadFittingModule().then((m) => m.openInfo(id, btn)).catch((error) => showToast('物品详情读取失败：' + error.message, 'error', 3000));
  });
  $('contractSearchBtn')?.addEventListener('click', async () => {
    const it = state.selectedItem;
    if (!it) return;
    try {
      const m = await loadContractsModule();
      m.searchItem(it.id, it.name);
      history.pushState(null, '', location.pathname + '#contracts');
      switchView('contracts');
    } catch (error) { showToast('合同页加载失败：' + error.message, 'error', 3000); }
  });
  $('fitShipBtn')?.addEventListener('click', () => {
    const id = state.selectedItem?.id;
    if (id) loadFittingModule().then((m) => m.openShip(id)).catch((error) => showToast('装配页加载失败：' + error.message, 'error', 3000));
  });
  window.addEventListener('storage', (e) => { if (e.key === CART_KEY) syncCartBadge(); });
  syncCartBadge();
}

// ===== 预警（右上角铃铛，alert-center.js）：击杀预警、本地日志、本地红名与邮件设置合在一个弹窗；铃铛的点任一开启就亮，本地日志刚有敌情或本地有红名时变红 =====
const alertState = { kill: null, intel: null, local: null, ov: null, sos: null };
function syncAlertBtn() {
  const btn = $('killAlertBtn');
  const k = alertState.kill, i = alertState.intel, l = alertState.local, s = alertState.sos, o = alertState.ov;
  btn.classList.toggle('on', Boolean(k?.on || i?.on || l?.on || s?.on || o?.on));
  btn.classList.toggle('alert', Boolean(i?.alert || l?.alert || o?.alert));
  btn.title = `击杀预警：${k ? k.text : '未开启'}；本地日志：${i ? i.text : '未开启'}${l?.on ? '；' + l.text : ''}${o?.on ? '；' + o.text : ''}${s?.on ? (window.I18N?.lang === 'en' ? '; Wormhole SOS: ' + (s.text.startsWith('检查失败') ? 'check failed' : 'on · checked every minute') : '；虫洞求救：' + s.text) : ''}`;
  setTabState('kill', k?.on);
  setTabState('intel', i?.on);
  setTabState('local', l?.on);
  setTabState('ov', o?.on);
  setTabState('sos', s?.on);
  setTabState('mail', Boolean((k?.on && k.mail) || (i?.on && i.mail) || s?.mail));
}

// ===== 本地日志 · 敌情预警（intel.js）：默认关闭；开启过的话页面打开时加载并尝试恢复监听 =====
let intelModule = null;
function loadIntel() {
  if (!intelModule) intelModule = import('./intel.js?v=v38').then(async (m) => {
    await m.initIntel({
      esc, showToast, gateGraph, bfsJumps, esiAuthFetch, esiUrl, openMapSystem,
      tokenInfo: () => state.esiToken || readEsiToken(),
      hasScope: (scope) => hasScope(state.esiToken || readEsiToken(), scope)
    });
    const sync = () => { alertState.intel = m.status(); syncAlertBtn(); };
    m.onChange(sync);
    sync();
    return m;
  }).catch((error) => { intelModule = null; throw error; });
  return intelModule;
}
function initIntelButton() {
  let on = false;
  try { on = JSON.parse(localStorage.getItem('eve-intel-v1') || '{}').on === true; } catch { /* 忽略 */ }
  if (on) loadIntel().catch(() => {});
}

// ===== 击杀预警（kill-alert.js）：开启后才加载模块并开始检测 =====
const KILL_ALERT_KEY = serverKey('eve-kill-alert-v1');
let killAlertModule = null;
function loadKillAlert() {
  if (!killAlertModule) killAlertModule = import('./kill-alert.js?v=v51').then((m) => {
    m.initKillAlert({
      esc, formatISK, showToast, esiAuthFetch, gateGraph, bfsJumps, resolveTypeNames, resolveNames, officialName, eveImage,
      tokenInfo: () => state.esiToken || readEsiToken(),
      hasScope: (scope) => hasScope(state.esiToken || readEsiToken(), scope),
      openEsiBind: () => { switchView('profile'); openEsiModal(); },
      openKill: async (id) => { if (!id) return; const kb = await loadKillboard(); kb.openServiceKill(id); },
      shipClasses, shipClassOf, regionList: regionListAll
    });
    const sync = () => { alertState.kill = m.status(); syncAlertBtn(); AH.sync(); };
    m.onChange(sync);
    sync();
    return m;
  }).catch((error) => { killAlertModule = null; throw error; });
  return killAlertModule;
}
// 全部 K 空间星域（官方中文名 / 英文模式下为英文名），按名称排序
async function regionListAll() {
  await loadNpcNames();
  return Object.entries(state.npcNames?.regions || {}).map(([id, name]) => ({ id: Number(id), name })).filter((r) => r.id < 11000000).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
}
// 按名字找星系（当前服务器星图，不区分大小写）：{ id, name, region }
async function findSystemByName(name) {
  const graph = await gateGraph();
  const key = String(name).trim().toLowerCase();
  const sys = graph.systems.find((x) => String(x[1]).toLowerCase() === key);
  return sys ? { id: sys[0], name: sys[1], region: sys[6] } : null;   // map-data：[id, 名称, x, y, z, 安全等级, 星域, …]
}

// 舰船类别（击杀预警过滤用）：市场分类「舰船」下的二级分组，旗舰再细分到三级（航母、无畏、泰坦……）
const CAPITAL_GROUP = 1381;
function shipClasses() {
  if (!state.categories?.size) return [];
  const kids = (pid) => [...state.categories.values()].filter((g) => g.parentId === pid);
  return kids(SHIP_ROOT_GROUP).flatMap((g) => (g.id === CAPITAL_GROUP ? kids(CAPITAL_GROUP) : [g])).map((g) => ({ id: g.id, name: g.name }));
}
function shipClassOf(typeId) {
  const entry = state.typeIndex.get(Number(typeId));
  if (!entry) return null;
  let g = state.categories.get(entry.groupId), prev = null, prev2 = null;
  while (g?.parentId) { prev2 = prev; prev = g; g = state.categories.get(g.parentId); }
  if (g?.id !== SHIP_ROOT_GROUP || !prev) return null;
  if (prev.id === CAPITAL_GROUP) {
    // prev 是二级（旗舰），要三级：从类型所在分组往上找父级是旗舰的那层
    let x = state.categories.get(entry.groupId);
    while (x && x.parentId !== CAPITAL_GROUP) x = state.categories.get(x.parentId);
    return x?.id ?? prev.id;
  }
  return prev.id;
}
// ===== 本地红名（local-watch.js）：共享游戏画面看本地频道，出现红名报警；点到标签页或打开悬浮窗时才加载 =====
let localModule = null;
function loadLocal() {
  if (!localModule) localModule = import('./local-watch.js?v=v37').then((m) => {
    m.initLocalWatch({
      esc, showToast, resolveNames, resolveTypeNames,
      selfNames: () => readEsiAccounts().map((a) => a.character_name).filter(Boolean)
    });
    const sync = () => { alertState.local = m.status(); syncAlertBtn(); };
    m.onChange(sync);
    sync();
    return m;
  }).catch((error) => { localModule = null; throw error; });
  return localModule;
}

// ===== 总览预警（ov-watch.js）：看总览的类型一列，出现设定的东西就报警；点到标签页时才加载 =====
let ovModule = null;
function loadOv() {
  if (!ovModule) ovModule = import('./ov-watch.js?v=16').then((m) => {
    m.initOvWatch({ esc, showToast });
    const sync = () => { alertState.ov = m.status(); syncAlertBtn(); };
    m.onChange(sync);
    sync();
    return m;
  }).catch((error) => { ovModule = null; throw error; });
  return ovModule;
}

// ===== 虫洞求救提醒（sos-watch.js）：开启过的话页面打开即加载并开始检查；铃铛「虫洞求救」标签页或虫洞页「求救」里设置 =====
const SOS_WATCH_KEY = serverKey('eve-sos-watch-v1');
let sosModule = null;
function loadSosWatch() {
  if (!sosModule) sosModule = import('./sos-watch.js?v=v15').then((m) => {
    m.initSosWatch({
      esc, formatISK, showToast, resolveNames, esiAuthFetch,
      tokenInfo: () => state.esiToken || readEsiToken(),
      hasScope: (scope) => hasScope(state.esiToken || readEsiToken(), scope),
      accounts: () => readEsiAccounts().map((a) => ({ id: a.character_id, name: a.character_name, scopes: Array.isArray(a.scopes) ? a.scopes : String(a.scopes || '').split(/\s+/) })),
      openEsiBind: () => { switchView('profile'); openEsiModal(); },
      openWhSystem: (name) => { location.hash = '#wh/system/' + encodeURIComponent(name); }
    });
    const sync = () => { alertState.sos = m.status(); syncAlertBtn(); AH.sync(); };
    m.onChange(sync);
    sync();
    return m;
  }).catch((error) => { sosModule = null; throw error; });
  return sosModule;
}

function initKillAlerts() {
  initCartButton();
  initIntelButton();
  initAlertCenter({ loadKill: loadKillAlert, loadIntel, loadLocal, loadOv, loadSos: loadSosWatch, esc, showToast,
    host: { authLink: hostAuthLink, authFinish: hostAuthFinish, shipTypes: shipTypesOf,
      killSettings: () => loadKillAlert().then((m) => m.settings()), sosSettings: () => loadSosWatch().then((m) => m.settings()),
      battleSettings: () => (battlesPromise || Promise.resolve(null)).then((m) => m?.getBattleSettings() || {}),
      priceAlerts: () => loadWatchBoard().then((m) => m.hostedAlerts()) } });
  // 悬浮窗（float-feed.js）：要哪种内容就加载对应模块；悬浮窗里点了击杀 / 物品，在主页面打开
  FF.initFloatFeed({
    showToast,
    openKill: async (id) => { if (!id) return; const kb = await loadKillboard(); kb.openServiceKill(id); },
    openItem: (id) => selectItem(id),
    openChar: (id) => { if (id) location.hash = '#kb/character/' + id; },
    openSys: (id) => { if (id) openMapSystem(id); },
    openHash: (hash) => { location.hash = hash; },
    // 悬浮窗里点了物品 / 击杀：详情在悬浮窗那边显示，这里只生成内容
    detail: async (kind, id, opt) => {
      if (kind === 'item') return (await loadFittingModule()).typeDetail(id);
      if (kind === 'kill') return (await loadKillboard()).killDetail(id, opt.val);
      if (kind === 'char') return (await loadKbPageModule()).charDetail(id);
      throw new Error('kind');
    },
    // 一直响到点收到：悬浮窗 / 别的标签页点了「收到」；别的标签页在响
    ringAck: () => { ringRemote = null; SND.stopRing(); ringBar(); },
    ringRemote: (on, name) => { ringRemote = on ? { name, at: Date.now() } : null; ringBar(); }
  });
  SND.onRing((st) => { FF.ring(st); ringBar(); });
  FF.setLoader('kill', loadKillAlert);
  FF.setLoader('price', () => loadWatchBoard().then((m) => m.startFloat()));
  FF.setLoader('local', () => loadLocal().then((m) => m.startFloat()));
  FF.setLoader('intel', () => loadIntel().then((m) => m.startFloat()));
  FF.setLoader('chat', () => loadIntel().then((m) => m.startFloat()));
  $('killAlertBtn').addEventListener('click', () => openAlertCenter());
  // 已开启的话页面打开即开始检测
  let on = false;
  try { const t = JSON.parse(localStorage.getItem(KILL_ALERT_KEY) || '{}'); on = t.on === true || (t.watchOn === true && t.watch?.length > 0) || (t.regionOn === true && t.regions?.length > 0) || t.bigOn === true; } catch { /* 忽略 */ }
  if (on) loadKillAlert().catch(() => {});
  if (store.getJSON(SOS_WATCH_KEY, {})?.on) loadSosWatch().catch(() => {});
}

// 自选看板开了后台监控到价、或到价提醒要推送到企业微信 / 邮箱时，启动即加载
function initWatchBackground() {
  const check = () => {
    const w = store.getJSON('eve-watch-board', {});
    if ((w?.bg || AP.wants('price')) && Object.values(w?.alerts || {}).flat().some((a) => a.on)) loadWatchBoard().catch(() => {});
  };
  check();
  AP.onPushChange(check);
}
// 角色提醒（技能队列、工业任务、行星开采、订单成交、合同）：有企业微信 / 邮箱要推这几种时才加载（char-alerts.js）
let charAlertsLoading = null;
function initCharAlerts() {
  const check = () => {
    if (charAlertsLoading || !['skill', 'job', 'pi', 'sold', 'contract'].some((s) => AP.wants(s))) return;
    charAlertsLoading = import('./char-alerts.js?v=v8').then((m) => m.initCharAlerts({
      esiAuthFetch, ensureEsiToken, fetchESI, typeName, resolveTypeNames, store, serverKey, showToast, iskFull: isIskFull,
      hasEsiToken: () => Boolean((state.esiToken || readEsiToken())?.access_token),
      hasScope: (scope) => hasScope(state.esiToken || readEsiToken(), scope),
      sysName: (id) => officialName(id) || String(id),
      placeNames: async (ids) => {
        const list = [...new Set(ids.filter(Boolean))];
        await resolveLocations(list.map((id) => ({ location_id: id }))).catch(() => {});
        return (id) => (id ? state.locationCache.get(id) || officialName(id) || '' : '');
      }
    })).catch((error) => { charAlertsLoading = null; console.warn(error); });
  };
  check();
  AP.onPushChange(check);
}
function initOrderWatchBackground() {
  if (store.getJSON('eve-order-watch', {})?.bg && (state.esiToken || readEsiToken())) loadOrderWatch().catch(() => {});
}

// ===== 初始化应用 =====
function init() {
  window.__eveBooted = true;   // index-v2.html 里的兜底提示据此判断脚本是否加载成功
  BN.initBackNav({ showToast });   // 要在 initViewHashTracking 之前（它包在 back-nav 的 pushState 外面）
  // 云同步拉到别处改的 ESI 令牌：当前角色的令牌直接换上（其余设置要刷新页面）
  CS.initCloudSync({ esc, showToast, onApplied: (keys) => { if (keys.includes(serverKey('eve-esi-token'))) state.esiToken = readEsiToken(); } });
  if (!ECHOES) {
    ST.initStandings({ tokenInfo: () => state.esiToken || readEsiToken(), hasScope, fetchPaged: esiAuthFetchPaged });
    initKillAlerts();
    initOrderWatchBackground();
    initWatchBackground();
    initCharAlerts();
  } else initCartButton();   // 物品详情、「在装配页查看」按钮也在这里绑定（手游模式下购物车按钮是隐藏的）
  TF.initTradeFees({
    esc, showToast, getCharacterSkills, getCharacterStandings, stationOwner, officialName,
    hasEsiToken: () => Boolean((state.esiToken || readEsiToken())?.access_token),
    openEsiBind: () => { switchView('profile'); openEsiModal(); }
  });
  // 技能或税费改动：刷新市场详情的倒卖利润与资产估值
  TF.onChange(() => {
    if (state.selectedItem && state.orders) renderStats();
    if (state.contentTab === 'hubs') refreshHubCompare($('hubsBody'));
    refreshHubRank($('arbBody'));
    if (state.characterData && activeProfileTab() === 'assets') renderProfileTab('assets');
  });
  initTheme();
  if (ECHOES) hidePcOnly();
  else if (!IS_TQ) stashNav((b) => b.dataset.view === 'news');   // 官网动态只有宁静服
  initServerSwitch();
  if (!ECHOES) initCharSwitch();   // 要在 initNavigation 之前：小按钮排在它后面
  if (!ECHOES) initBattleWatch();
  initNavigation();
  initMobileNav();
  initSidebar();
  if (!ECHOES) initRegionSelect();
  initDetailActions();
  initOrderTables();
  if (!ECHOES) initContentTabs();
  initESIModal();
  initHashRouting();
  initShortcuts();
  initContact();
  initPrefs();
  lockModalSize();
  initDesktopDl();
  if (location.hash.startsWith('#map')) switchView('map');   // 星图分享链接
  if (location.hash.startsWith('#kb')) switchView('kb');     // 击杀记录分享链接
  if (location.hash.startsWith('#fit/sim')) history.replaceState(null, '', location.pathname + '#sim');   // 旧地址：对战模拟原在装配页
  if (location.hash.startsWith('#sim')) switchView('sim');   // 战场模拟
  if (location.hash.startsWith('#fly')) switchView('pilot');   // 驾驶模拟
  if (location.hash.startsWith('#plan')) openSkillPlan();    // 旧地址：技能规划已移到个人中心 · 技能
  if (location.hash.startsWith('#fit')) switchView('fit');   // 装配分享链接
  if (location.hash.startsWith('#pi')) switchView('pi');     // 行星工业
  if (location.hash.startsWith('#ind')) switchView('industry');   // 制造
  if (location.hash.startsWith('#lp')) switchView('lp');          // LP 商店
  if (location.hash.startsWith('#appr')) switchView('appraisal'); // 估价
  if (location.hash.startsWith('#courier')) switchView('courier'); // 快递合同
  if (location.hash.startsWith('#contracts')) switchView('contracts'); // 合同
  if (location.hash.startsWith('#war')) switchView('war'); // 战争
  if (location.hash.startsWith('#sov')) switchView('sov'); // 主权规划
  if (location.hash.startsWith('#abyss')) switchView('abyss'); // 深渊市场
  if (location.hash.startsWith('#bazaar')) switchView('bazaar'); // 角色交易
  if (location.hash.startsWith('#wh')) switchView('wh'); // 虫洞
  if (location.hash.startsWith('#plaza')) switchView('plaza'); // 广场
  if (location.hash.startsWith('#news')) switchView('news'); // 官网动态
  if (location.hash.startsWith('#guide')) switchView('guide'); // 教程
  if (location.hash.startsWith('#ai')) switchView('ai'); // AI 助手
  renderFavorites();
  bindPagePreload();
  if (!ECHOES) {
    loadServerStatus();
    setInterval(loadServerStatus, 5 * 60 * 1000);
  }

  // 目录约 1.18 MB，放到首屏绘制之后加载，不阻塞个人中心和基础页面。
  state.catalogReady = new Promise((resolve) => {
    const start = () => {
      loadCatalog().finally(() => {
        resolve();
        const typeId = typeFromHash();
        if (typeId && state.typeIndex.has(typeId)) selectItem(typeId, { updateHash: false });
        else if (location.hash.startsWith('#arb')) openArb({ updateHash: false });
        else if (location.hash.startsWith('#watch')) openWatch({ updateHash: false });
        if (ECHOES) whenIdle(() => loadFittingModule().then((m) => m.preloadFitting()).catch(() => {}), 3000);
        else preloadPages();
      });
    };
    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(start, { timeout: 800 });
    } else {
      window.setTimeout(start, 0);
    }
  });
  if (!ECHOES) loadProfile();
}

// 首屏与目录加载完后，空闲时依次预取击杀记录页与星图（模块 + 数据），用户点开时直接显示；省流量模式下不预取
function preloadPages() {
  if (navigator.connection?.saveData) return;
  whenIdle(async () => {
    try {
      const kbPage = await loadKbPageModule();
      await kbPage.prefetchKbHome();
    } catch { /* 未部署击杀记录服务等：打开页面时再处理 */ }
    whenIdle(async () => {
      try {
        const map = await loadStarMapModule();
        await map.preloadStarMap();
      } catch { /* 打开星图时会重试并提示 */ }
      whenIdle(async () => {
        try { await (await loadFittingModule()).preloadFitting(); } catch { /* 打开装配页时会重试并提示 */ }
        // 常去的其他页面依次预取
        const queue = frequentPages();
        const next = () => { const v = queue.shift(); if (v) whenIdle(async () => { await preloadPage(v); next(); }, 4000); };
        next();
      }, 8000);
    }, 5000);
  }, 3000);
}

// 其他页面的预加载：鼠标悬停 / 按下 / 键盘聚焦到导航按钮时就开始取该页的模块与基础数据（各模块的 preload()），点进去直接显示；
// 常去的页面（eve-page-visits 记每页打开次数与最近一次，近 30 天、最多 4 个）在首屏、击杀记录、星图、装配预取完后空闲时依次预取。省流量模式下都不预取
const PAGE_PRELOAD = {
  kb: () => loadKbPageModule().then((m) => m.prefetchKbHome()),
  map: () => loadStarMapModule().then((m) => m.preloadStarMap()),
  fit: () => loadFittingModule().then((m) => m.preloadFitting()),
  sim: () => loadFittingModule().then((m) => m.preloadFitting()),
  pilot: () => loadFittingModule().then((m) => m.preloadFitting()),
  plan: () => loadFittingModule().then((m) => m.preloadFitting()),
  pi: () => loadPiModule().then((m) => m.preload()),
  industry: () => loadIndustryModule().then((m) => m.preload()),
  lp: () => loadLpModule().then((m) => m.preload()),
  courier: () => loadCourierModule().then((m) => m.preload()),
  war: () => loadWarModule().then((m) => m.preload()),
  sov: () => loadSovModule().then((m) => m.preload()),
  abyss: () => loadAbyssModule().then((m) => m.preload()),
  bazaar: () => loadBazaarModule().then((m) => m.preload()),
  wh: () => loadWormholeModule().then((m) => m.preload()),
  plaza: () => loadPlazaModule().then((m) => m.preload()),
  news: () => loadNewsModule(),
  guide: () => loadGuidesModule().then((m) => m.preload()),
  appraisal: () => loadAppraisalModule()
};
const preloadedAt = new Map();
function preloadPage(view) {
  const run = PAGE_PRELOAD[view];
  if (!run || navigator.connection?.saveData || view === state.currentView) return Promise.resolve();
  if (Date.now() - (preloadedAt.get(view) || 0) < 120e3) return Promise.resolve();   // 两分钟内不重复
  preloadedAt.set(view, Date.now());
  return Promise.resolve().then(run).catch(() => { preloadedAt.delete(view); });
}
const VISIT_KEY = 'eve-page-visits';
function recordVisit(view) {
  try {
    const v = JSON.parse(localStorage.getItem(VISIT_KEY) || '{}');
    v[view] = [(v[view]?.[0] || 0) + 1, Date.now()];
    localStorage.setItem(VISIT_KEY, JSON.stringify(v));
  } catch { /* 无痕模式 */ }
}
function frequentPages() {
  let v = {};
  try { v = JSON.parse(localStorage.getItem(VISIT_KEY) || '{}'); } catch { /* 无痕模式 */ }
  const since = Date.now() - 30 * 86400e3;
  return Object.entries(v).filter(([k, [, at]]) => PAGE_PRELOAD[k] && !['kb', 'map', 'fit'].includes(k) && at > since)
    .sort((a, b) => b[1][0] - a[1][0]).slice(0, 4).map(([k]) => k);
}
function bindPagePreload() {
  let timer = 0;
  const btnOf = (e) => e.target.closest?.('.nav-btn[data-view]:not([data-arb])');
  const go = (b, delay) => { clearTimeout(timer); timer = setTimeout(() => preloadPage(b.dataset.view), delay); };
  document.addEventListener('pointerover', (e) => { const b = btnOf(e); if (b && !b.contains(e.relatedTarget)) go(b, 100); });
  document.addEventListener('pointerout', (e) => { const b = btnOf(e); if (b && !b.contains(e.relatedTarget)) clearTimeout(timer); });
  document.addEventListener('touchstart', (e) => { const b = btnOf(e); if (b) go(b, 0); }, { passive: true });
  document.addEventListener('focusin', (e) => { const b = btnOf(e); if (b) go(b, 0); });
}

// 启动应用
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
