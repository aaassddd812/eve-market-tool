// ===== 击杀预警 =====
// 绑定 ESI 后可开启（默认关闭）：按角色当前所在星系（/location/，每 30 秒读一次），实时检测周边 N 跳（默认 3 跳，可设 1–10）内的击杀。
// 数据来源：
//   击杀记录服务 /api/kb/live（每 6 秒取一次），每条击杀都有 ID 与 hash：宁静服来自 R2Z2，晨曦 / 曙光来自 CEVE 市场 KM 广播（server=）；
//   服务没有该服务器的数据时（未部署 / 未开启国服收录），国服退回 ESI /universe/system_kills/（各星系过去 1 小时击杀数，约每小时更新）的增量判断，没有具体击杀邮件。
// 提醒方式：
//   游戏内邮件（默认开）：给自己发一封 EVE 邮件（esi-mail.send_mail.v1），带击杀报告链接 killReport:ID:HASH，游戏里点开即可看 KM；
//     同一分钟内的多条击杀合并成一封，两封之间至少隔 60 秒；同时开了多个标签页时只由一个标签页发送。
//     收件人在「预警」弹窗的「邮件」标签页设置（alert-mail.js，与本地日志共用通讯录与发信间隔），这里勾选发给谁；英文界面发英文邮件。
//   企业微信 / 邮箱（alert-push.js，在「微信 / 邮箱」标签页设置，这里只开关）：一行文字 + 击杀详情链接（pushAlert）。
//   网页特效（默认关）：屏幕边缘红色闪烁 + 右上角预警卡片（点击查看击杀详情）。
//   提示音、系统通知（默认关，与网页特效互相独立）：系统通知在浏览器后台也能看到，点击打开击杀详情；多个标签页同一条只响一次（ring）。
// 人物关注（与位置预警相互独立，默认关闭）：关注的角色产生 KM 时提醒，可分别选「击杀」（参与击杀，含最后一击）/「损失」/「全部」。
//   实时缓冲里每条击杀带全部玩家攻击者的角色 ID（att）；退回每小时统计时不可用。
// 星域监控（与位置预警相互独立）：指定星域里的任何击杀都提醒，不需要绑定。
// 过滤条件（位置预警与星域监控共用）：最低价值、受害者舰船类别、只提醒 N 秒内发生的击杀（zKillboard 收录有延迟，过旧的不提醒）。
// 高价值播报（与上面都相互独立，默认关闭，用户工单「高于 10 亿的 KM 自动弹出，喜欢吃瓜」）：本服任何价值达到门槛（默认 10 亿）的击杀都提醒，
//   不需要绑定；只弹金色卡片（不闪红边）、提示音 / 系统通知自己选，不发游戏邮件、不推送、不受过滤条件和角色离线影响。
//   已经按位置 / 星域 / 人物关注提醒过的同一条不再播报。宁静服参考：10 亿以上每天约 460 条，50 亿以上约 30 条，100 亿以上约 7 条。
// 人物关注也可以关注军团 / 联盟：成员损失，或成员参与击杀（实时缓冲里带全部攻击者的军团 / 联盟 ID：ao）。
// 角色离线时不提醒（默认开）：每分钟读一次 ESI /characters/{id}/online/（esi-location.read_online.v1），离线期间的预警只记进「最近预警」，不发邮件 / 特效 / 提示音 / 通知。
// 浏览器后台标签页的定时器会被降频（约每分钟一次），预警可能延迟。
// 设置面板和本地日志合在右上角铃铛的「预警」弹窗里（alert-center.js），这里只画「击杀预警」标签页（mountPanel / showPanel）。
// 悬浮窗（float-feed.js）：状态或最近预警有变化时把最近预警推给悬浮窗（floatData），标签页顶部有「悬浮窗」按钮。
// 人物历史：每条预警出来后读受害者在击杀记录服务里近 30 天的统计（/api/v1/pilots）和最近 5 条击杀 / 损失（/api/kb/feed），
//   悬浮窗里完整显示（最新一条展开），预警卡片、最近预警里显示一行摘要；同一角色 10 分钟内不重复读。

import { SERVER, IS_TQ, serverKey, esiUrl, kbSiteLink } from './server.js?v=s4';
import * as AM from './alert-mail.js?v=v8';
import * as AP from './alert-push.js?v=v16';
import * as SND from './alert-sound.js?v=v2';
import * as ST from './standings.js?v=v6';
import * as FF from './float-feed.js?v=v12';

let ctx;   // esc, formatISK, showToast, eveImage, esiAuthFetch, tokenInfo, hasScope, gateGraph, bfsJumps, resolveTypeNames, resolveNames, officialName, openKill, openEsiModal
const KEY = serverKey('eve-kill-alert-v1');
// 默认什么都不开：总开关、游戏内邮件都关着；打开总开关后默认用网页特效提醒（和本地日志、本地红名的网页卡片一样）
const DEFAULTS = { on: false, jumps: 3, mail: false, web: true, sound: false, notify: false, pods: true, watchOn: false, watch: [],   // watch: [{ id, name, kind: character|corporation|alliance, mode: both|kills|losses }]
  minValue: 0, classes: [], maxAge: 0, regionOn: false, regions: [], offlineMute: true,   // classes: 舰船类别（市场分组 ID），空 = 全部；regions: [{ id, name }]
  attSt: ['friend', 'neutral', 'hostile'],   // 攻击者声望：攻击者里有这些归类（standings.js）的才提醒，三个都选 = 不过滤
  bigOn: false, bigMin: 1e9, bigWeb: true, bigSound: false, bigNotify: false };   // 高价值播报：门槛、弹卡片、提示音、系统通知
const MIN_VALUES = [[0, '不限'], [1e7, '1000 万'], [1e8, '1 亿'], [1e9, '10 亿'], [1e10, '100 亿']];
const BIG_VALUES = [[1e9, '10 亿'], [3e9, '30 亿'], [5e9, '50 亿'], [1e10, '100 亿'], [5e10, '500 亿']];
const BIG_KEEP = 10;   // 最近预警里最多留几条播报（播报多，别把真正的预警挤掉）
const MAX_AGES = [[0, '不限'], [60, '1 分钟'], [180, '3 分钟'], [600, '10 分钟'], [1800, '30 分钟']];
const KIND_ZH = { character: '角色', corporation: '军团', alliance: '联盟' };
const REGION_MAX = 20;
const WATCH_MAX = 50;
const MODE_ZH = { both: '击杀与损失', kills: '只看击杀', losses: '只看损失' };
const T = { ...DEFAULTS };
const S = {
  timerLoc: 0, timerKills: 0, system: 0, systemName: '', range: new Map(), status: '', cursor: null, busy: false,
  seen: new Set(), history: [], mailQueue: [], mailTimer: 0, snapshot: null, snapshotAt: '', charId: 0, hourly: false,
  online: null, timerOnline: 0,       // 角色是否在线（null = 不知道 / 没开这项）
  backlog: null                       // 开启（或换人物）时实时缓冲里已有的击杀，读到位置后补进最近预警
};
const CATCHUP_AGE = 1800;              // 补旧击杀：时间条件「不限」时只补最近 30 分钟
const TAB = Math.random().toString(36).slice(2);
const LEADER_KEY = 'eve-kill-alert-leader';
const LOC_POLL = 30e3;
const LIVE_POLL = 6e3;
const NETEASE_POLL = 5 * 60e3;
const LOC_SCOPE = 'esi-location.read_location.v1';
const ONLINE_SCOPE = 'esi-location.read_online.v1';
const ONLINE_POLL = 60e3;   // ESI 在线状态缓存 60 秒
const subs = new Set();

function load() {
  try { Object.assign(T, JSON.parse(localStorage.getItem(KEY) || '{}')); } catch { /* 忽略 */ }
  T.jumps = Math.min(10, Math.max(1, Math.round(Number(T.jumps) || 3)));
  if (!Array.isArray(T.watch)) T.watch = [];
  T.watch.forEach((e) => { if (!e.kind) e.kind = 'character'; });
  if (!Array.isArray(T.classes)) T.classes = [];
  if (!Array.isArray(T.attSt) || !T.attSt.length) T.attSt = [...DEFAULTS.attSt];
  if (!Array.isArray(T.regions)) T.regions = [];
  if (!BIG_VALUES.some(([v]) => v === T.bigMin)) T.bigMin = DEFAULTS.bigMin;
}
function save() { try { localStorage.setItem(KEY, JSON.stringify(T)); } catch { /* 忽略 */ } }

export const settings = () => T;
const watching = () => T.watchOn && T.watch.length > 0;
const regionWatching = () => T.regionOn && T.regions.length > 0 && !S.hourly;
const bigWatching = () => T.bigOn && !S.hourly;
const bigLabel = () => (BIG_VALUES.find(([v]) => v === T.bigMin) || BIG_VALUES[0])[1];
function watchText() {
  const parts = [];
  if (watching()) parts.push(!S.hourly ? `正在关注 ${T.watch.length} 个角色 / 军团 / 联盟` : `${SERVER.full}没有实时击杀数据，人物关注不可用`);
  if (regionWatching()) parts.push(`正在监控 ${T.regions.length} 个星域`);
  if (T.bigOn) parts.push(!S.hourly ? `正在播报 ${bigLabel()} 以上的击杀` : `${SERVER.full}没有实时击杀数据，高价值播报不可用`);
  return parts.join('；');
}
const muted = () => T.offlineMute && S.online === false;
export const status = () => ({ on: T.on || watching() || regionWatching() || bigWatching(), mail: T.mail, text: [T.on ? S.status : '', watchText(), muted() ? '角色离线，暂停提醒' : ''].filter(Boolean).join('；') || '预警未开启', area: S.status, system: S.systemName, count: S.range.size, history: S.history });
export function onChange(fn) { subs.add(fn); return () => subs.delete(fn); }
function notify() {
  for (const fn of subs) { try { fn(); } catch (e) { console.error(e); } }
  FF.publish('kill', floatData());
}
// 悬浮窗显示的内容：最近预警（中英文各一份描述，悬浮窗按界面语言选）
function floatData() {
  const st = status();
  return {
    on: st.on, status: st.text,
    items: st.history.map(floatItem)
  };
}
// 两行：第一行星系、舰船、价值（place / near / ship / val），第二行谁被几个人打掉（sub）；zh / en 整句给旧版悬浮窗页面用
const floatItem = (a) => ({
  key: a.id + ':' + a.at, id: a.id, open: Boolean(a.id && !a.hourly), at: a.at, muted: Boolean(a.muted),
  badge: a.big ? '高价值' : a.watch ? (a.watch.role === 'loss' ? '损失' : '击杀') : a.region ? '星域' : a.jumps === 0 ? '本星系' : a.jumps + ' 跳',
  tone: a.big ? 'warn' : a.watch ? (a.watch.role === 'loss' ? 'loss' : 'kill') : !a.region && a.jumps <= 1 ? 'near' : '',
  zh: describe(a), en: describeEn(a), value: a.value ? ctx.formatISK(a.value) + ' ISK' : '',
  place: a.systemName || '', ship: a.hourly ? '' : a.ship || '', val: a.value ? ctx.formatISK(a.value) : '',
  // 标签不是跳数的（高价值、人物关注、星域）跳数写在星系后面
  near: (a.big || a.watch || a.region) && a.jumps != null ? { zh: a.jumps === 0 ? '本星系' : a.jumps + ' 跳', en: jumpsEn(a.jumps) } : null,
  sub: floatSub(a), vb: a.vEnt && !a.hourly ? ST.badge(a.vEnt) : '',   // vb：受害者声望小标（蓝加 / 红减，中立不标）
  who: a.victim || '', hist: a.hist ? floatHist(a.hist, a.id) : null
});
// 第二行：「Zu Tsang 被 12 人击杀（敌对 3）」；人物关注写关注的是谁；星域监控、高价值播报前面带星域
function floatSub(a) {
  if (a.hourly) return { zh: `过去一小时新增击杀 ${a.added} 次`, en: `${a.added} new kills in the past hour` };
  const n = a.attackers || 0;
  const by = { zh: n ? `被 ${n} 人击杀` : '被击杀', en: n ? `killed by ${n}` : 'killed' };
  let zh, en;
  if (a.watch?.role === 'loss') { zh = `关注的 ${whoOf(a.watch)} ${by.zh}`; en = `${a.watch.name} ${by.en}`; }
  else if (a.watch) { zh = `关注的 ${whoOf(a.watch)} 参与击杀${a.victim ? '，受害者 ' + a.victim : ''}`; en = `${a.watch.name} on the kill${a.victim ? ', victim ' + a.victim : ''}`; }
  else { zh = (a.victim ? a.victim + ' ' : '') + by.zh; en = (a.victim ? a.victim + ' ' : '') + by.en; }
  const st = a.st ? ST.GROUPS.filter(([g]) => a.st[g]) : [];
  if (st.length) {
    zh += `（${st.map(([g, l]) => l + ' ' + a.st[g]).join('、')}）`;
    en += ` (${st.map(([g]) => a.st[g] + ' ' + ST_EN[g]).join(', ')})`;
  }
  const area = a.region || a.regionName || '';
  return area ? { zh: area + ' · ' + zh, en: area + ' · ' + en } : { zh, en };
}
// 历史里去掉这条预警本身
const floatHist = (h, self) => ({
  kills: h.kills, losses: h.losses, destroyed: ctx.formatISK(h.destroyed), lost: ctx.formatISK(h.lost), solo: h.solo,
  ships: h.ships.slice(0, 3),
  recent: h.recent.filter((r) => !self || r.id !== self).map((r) => ({ ...r, value: r.value ? ctx.formatISK(r.value) : '', at: Date.parse(r.time) || 0 }))
});
// 测试预警用的示例历史
const TEST_HIST = () => ({
  kills: 12, losses: 3, destroyed: 2.15e9, lost: 3.2e8, solo: 2, ships: [[AM.L('金鹏级（测试）', 'Raven (test)'), 6]],
  recent: [[false, 1.8e8, 20], [true, 3.2e8, 95], [false, 6.4e7, 260]].map(([loss, value, min], i) => ({
    id: 0, loss, value, time: new Date(Date.now() - min * 60e3).toISOString(),
    ship: AM.L(loss ? '金鹏级（测试）' : '狂怒者级（测试）', loss ? 'Raven (test)' : 'Rupture (test)'), system: S.systemName || sysName(30000142), other: AM.L('测试飞行员 ' + (i + 2), 'Test Pilot ' + (i + 2))
  }))
});
function setStatus(text) { S.status = text; notify(); }

export function initKillAlert(context) {
  ctx = context;
  load();
  AM.initAlertMail(ctx);   // 旧版收件人设置（T.mailSelf / mailTo）由 alert-mail.js 直接从存储里搬过去
  AM.onMailChange(renderPanel);
  ST.onStandings(renderPanel);
  AP.onPushChange(renderPanel);
  AM.registerSource('kill', { label: '击杀预警', on: () => T.mail, set: (on) => update({ mail: on }) });
  // 换人物：上一个人物周边的击杀从最近预警里去掉（人物关注、星域监控、播报不看位置，留着），再按新人物重新补
  window.addEventListener('eve-account-change', () => {
    S.system = 0; S.range = new Map(); S.charId = 0;
    S.history = S.history.filter((x) => x.watch || x.region || x.big);
    S.seen = new Set(S.history.map((x) => x.id));
    notify();
    restart();
  });
  // 多个标签页：只有「领头」的标签页发游戏邮件，避免重复
  setInterval(claimLeader, 10e3);
  claimLeader();
  restart();
  FF.publish('kill', floatData());
}

function claimLeader() {
  try {
    const cur = JSON.parse(localStorage.getItem(LEADER_KEY) || 'null');
    if (!cur || cur.id === TAB || Date.now() - cur.at > 25e3) localStorage.setItem(LEADER_KEY, JSON.stringify({ id: TAB, at: Date.now() }));
  } catch { /* 忽略 */ }
}
function isLeader() {
  try { return JSON.parse(localStorage.getItem(LEADER_KEY) || 'null')?.id === TAB; } catch { return true; }
}

export function update(patch) {
  Object.assign(T, patch);
  T.jumps = Math.min(10, Math.max(1, Math.round(Number(T.jumps) || 3)));
  save();
  if ('jumps' in patch && S.system) computeRange(S.system);
  // 位置预警或人物关注的开关变化、关注名单从空到有时重新开始检测
  if ('on' in patch || 'watchOn' in patch || 'regionOn' in patch || 'bigOn' in patch || (('watch' in patch || 'regions' in patch) && !S.timerKills)) restart();
  else if ('offlineMute' in patch) startOnline();
  notify();
  if ('mail' in patch) AM.refresh();
}

function stop() {
  clearInterval(S.timerLoc); clearInterval(S.timerKills); clearInterval(S.timerOnline);
  S.timerLoc = S.timerKills = S.timerOnline = 0;
}

// 角色在线状态：开了「离线时不提醒」且有权限时每分钟读一次；读不到时按在线处理（照常提醒）
function startOnline() {
  clearInterval(S.timerOnline);
  S.timerOnline = 0;
  S.online = null;
  if (T.offlineMute && (T.on || watching() || regionWatching()) && ctx.tokenInfo() && ctx.hasScope(ONLINE_SCOPE)) {
    pollOnline();
    S.timerOnline = setInterval(pollOnline, ONLINE_POLL);
  }
  notify();
}
async function pollOnline() {
  const token = ctx.tokenInfo();
  if (!token) return;
  try {
    const r = await ctx.esiAuthFetch('/characters/' + token.character_id + '/online/');
    const online = r?.online !== false;
    if (online !== S.online) { S.online = online; notify(); }
  } catch {
    if (S.online !== null) { S.online = null; notify(); }
  }
}

export function restart() {
  stop();
  const watch = (watching() && !S.hourly) || regionWatching() || bigWatching();
  startOnline();
  if (!T.on && !watch) { setStatus(T.on ? '' : '位置预警未开启'); return; }
  S.cursor = null;
  S.snapshot = null;
  S.backlog = null;
  let area = T.on;
  // 位置预警要读角色位置；人物关注只用公开的实时击杀，不绑定也能用（游戏邮件提醒仍需绑定）
  if (area && !ctx.tokenInfo()) { setStatus('需要先绑定 ESI'); area = false; }
  else if (area && !ctx.hasScope(LOC_SCOPE)) { setStatus('缺少位置权限，请重新绑定 ESI'); area = false; }
  if (area) {
    setStatus('正在读取角色位置…');
    pollLocation();
    S.timerLoc = setInterval(pollLocation, LOC_POLL);
  } else if (!T.on) setStatus('位置预警未开启');
  // 实时击杀同时服务于位置预警与人物关注；国服退回每小时统计后只有位置预警
  if (!S.hourly) { if (area || watch) { pollLive(); S.timerKills = setInterval(pollLive, LIVE_POLL); } }
  else if (area) { pollSystemKills(); S.timerKills = setInterval(pollSystemKills, NETEASE_POLL); }
}

async function pollLocation() {
  const token = ctx.tokenInfo();
  if (!token || !T.on) return;
  try {
    const loc = await ctx.esiAuthFetch('/characters/' + token.character_id + '/location/');
    if (loc.solar_system_id !== S.system || token.character_id !== S.charId) {
      S.charId = token.character_id;
      await computeRange(loc.solar_system_id);
    }
  } catch (error) {
    setStatus('读取角色位置失败：' + error.message);
  }
}

async function computeRange(systemId) {
  const graph = await ctx.gateGraph();
  const dist = ctx.bfsJumps(graph, systemId);
  const range = new Map();
  dist.forEach((d, i) => { if (d >= 0 && d <= T.jumps) range.set(graph.systems[i][0], d); });
  S.system = systemId;
  S.range = range;
  S.dist = dist;
  const i = graph.index.get(systemId);
  S.systemName = i == null ? (ctx.officialName(systemId) || '星系 ' + systemId) : graph.systems[i][1];
  S.graph = graph;
  setStatus(i == null ? `角色在 ${S.systemName}（虫洞或无星门星系），只监控本星系` : `正在监控 ${S.systemName} 周边 ${T.jumps} 跳内 ${range.size} 个星系`);
  if (i == null) range.set(systemId, 0);
  catchUp();
}

const sysName = (id) => {
  const i = S.graph?.index.get(id);
  return i == null ? ctx.officialName(id) || '星系 ' + id : S.graph.systems[i][1];
};

// 某星系距角色当前位置的跳数（不知道位置时为 null）
function jumpsTo(systemId) {
  const i = S.graph?.index.get(systemId);
  if (i == null || !S.dist) return null;
  return S.dist[i] >= 0 ? S.dist[i] : null;
}

// 关注名单里的角色 / 军团 / 联盟是否出现在这条击杀里：受害者 = 损失；攻击者（含最后一击）= 击杀
function watchMatch(k) {
  if (!watching()) return null;
  for (const e of T.watch) {
    const key = e.kind === 'corporation' ? 'corporation_id' : e.kind === 'alliance' ? 'alliance_id' : 'character_id';
    if (e.mode !== 'kills' && k.victim?.[key] === e.id) return { ...e, role: 'loss' };
    if (e.mode !== 'losses' && (k.final?.[key] === e.id || (e.kind === 'character' ? k.att || [] : k.ao || []).includes(e.id))) return { ...e, role: 'kill' };
  }
  return null;
}

// 位置预警 / 星域监控的过滤条件
function passes(k) {
  const pod = [670, 33328].includes(k.ship_type_id);
  if (pod && !T.pods) return false;
  if (T.minValue && (k.value || 0) < T.minValue) return false;
  if (T.classes.length && !pod && !T.classes.includes(ctx.shipClassOf?.(k.ship_type_id) ?? -1)) return false;
  return true;
}

// ---------- 声望 ----------
const entOf = (p) => (p ? { char: p.character_id || 0, corp: p.corporation_id || 0, alliance: p.alliance_id || 0 } : null);
// 攻击者按声望归类计数 { friend, neutral, hostile }；没有声望数据返回 null。没有玩家攻击者（NPC）算中立
function attStandings(k, affs) {
  if (!ST.ready()) return null;
  const n = { friend: 0, neutral: 0, hostile: 0 };
  const att = k.att || [];
  if (!att.length) { n.neutral = 1; return n; }
  for (const id of att) n[ST.group(affs.get(id) || { char: id }) || 'neutral']++;
  return n;
}
// 过滤条件里的「攻击者声望」：没绑定 / 没授权联系人时提示
function stFilterHtml() {
  const tip = '攻击者里至少有一名所选声望的玩家才提醒；同军团、同联盟、正声望算友方，负声望算敌对，NPC 击杀算中立';
  const note = ST.ready() ? (T.attSt.length === 3 ? '全选 = 不过滤' : '') : ST.missingScope() ? '绑定 ESI 时勾选「联系人声望」后可用' : !ctx.tokenInfo() ? '绑定 ESI 后可用' : '读取联系人中…';
  return `<div class="ka-opt ka-stack" title="${tip}"><span><b>攻击者声望</b>${note ? `<small>${note}</small>` : ''}</span>
    <div class="ka-chips">${ST.GROUPS.map(([g, l]) => `<button type="button" class="ka-chip toggle st-chip-${g}${T.attSt.includes(g) ? ' on' : ''}" data-ka-st="${g}"${ST.ready() ? '' : ' disabled'}>${l}</button>`).join('')}</div></div>`;
}
const stSummary = (st) => (st ? ST.GROUPS.filter(([g]) => st[g]).map(([g, l]) => `${l} ${st[g]}`).join(' · ') : '');

// ---------- 实时击杀 ----------
async function pollLive() {
  if (S.busy || !(T.on || watching() || regionWatching() || bigWatching())) return;
  S.busy = true;
  try {
    const first = S.cursor == null;
    const res = await fetch('/api/kb/live?after=' + (first ? -1 : S.cursor) + (first ? '&initial=0' : '') + (IS_TQ ? '' : '&server=' + SERVER.id));
    if (!res.ok) {
      if (res.status === 404 && IS_TQ) setStatus('没有部署击杀记录服务，宁静服无法实时预警');
      else if (!IS_TQ && (res.status === 400 || res.status === 404)) { S.hourly = true; S.busy = false; restart(); if (panel) drawPanel(); }   // 服务没有国服数据：退回每小时统计
      return;
    }
    const data = await res.json();
    S.cursor = data.cursor;
    // 第一次只取游标，不提醒旧击杀；位置预警把其中范围内的补进最近预警（initial=0 时服务端返回整个实时缓冲，最近 300 条）
    if (first) { S.backlog = { kills: data.kills || [], names: data.names || {} }; catchUp(); return; }
    // 人物关注优先（同一条击杀只提醒一次）；位置预警按跳数范围与太空舱设置
    const hits = [];
    for (const k of data.kills || []) {
      if (S.seen.has(k.id)) continue;
      if (T.maxAge && (Date.now() - new Date(k.time)) / 1000 > T.maxAge) continue;
      const w = watchMatch(k);
      const ok = !w && passes(k);
      if (w) hits.push({ k, w });
      else if (ok && T.on && S.range.has(k.system_id)) hits.push({ k });
      else if (ok && regionWatching() && T.regions.some((r) => r.id === k.region_id)) hits.push({ k, region: T.regions.find((r) => r.id === k.region_id).name });
      else if (bigWatching() && (k.value || 0) >= T.bigMin) hits.push({ k, big: true });   // 高价值播报：不看过滤条件
    }
    if (!hits.length) return;
    hits.forEach(({ k }) => S.seen.add(k.id));
    const types = await ctx.resolveTypeNames(hits.flatMap(({ k }) => [k.ship_type_id, k.final?.ship_type_id])).catch(() => new Map());
    const names = data.names || {};
    // 声望：攻击者角色 → 军团 / 联盟（公开接口），按已绑定角色的联系人归类（播报不按声望过滤，不用查）
    const affs = ST.ready() ? await ST.affiliation(hits.filter((h) => !h.big).flatMap(({ k }) => k.att || [])).catch(() => new Map()) : new Map();
    // 播报要星系名、星域名：没开位置预警时还没读星门图
    if (hits.some((h) => h.big)) {
      if (!S.graph) S.graph = await ctx.gateGraph().catch(() => null);
      if (!S.regionNames) S.regionNames = await ctx.regionList().catch(() => null);
    }
    for (const { k, w, region, big } of hits) {
      const st = big ? null : attStandings(k, affs);
      if (!w && st && !T.attSt.some((g) => st[g] > 0)) continue;   // 攻击者声望不符合（人物关注不过滤）
      raise(killEntry(k, names, types, st, { w, region, big }));
    }
  } catch { /* 网络错误：下次再试 */ } finally { S.busy = false; }
}

function killEntry(k, names, types, st, { w, region, big } = {}) {
  return {
    id: k.id, hash: k.hash, system: k.system_id, jumps: w || region || big ? jumpsTo(k.system_id) : S.range.get(k.system_id), time: k.time, value: k.value,
    watch: w ? { id: w.id, name: w.name, role: w.role, kind: w.kind } : null, region: region || null,
    big: big || false, regionName: big ? S.regionNames?.find((r) => r.id === k.region_id)?.name || '' : '',
    ship: types.get(k.ship_type_id) || 'Type ' + k.ship_type_id,
    victim: names[k.victim?.character_id] || names[k.victim?.corporation_id] || ctx.officialName(k.victim?.corporation_id) || '',
    attackers: k.attackers, final: names[k.final?.character_id] || (k.final?.ship_type_id ? types.get(k.final.ship_type_id) : '') || '',
    vEnt: entOf(k.victim), st
  };
}

// 开启预警（或换人物）之前已经发生的击杀：跳数范围内、符合过滤与时间条件的补进最近预警，按击杀时间排，不响铃、不推送。
// 实时缓冲和角色位置哪个后到，就在那边补
async function catchUp() {
  const b = S.backlog;
  if (!b || !T.on || !S.range.size) return;
  S.backlog = null;
  const maxAge = T.maxAge || CATCHUP_AGE;
  const ks = b.kills.filter((k) => !S.seen.has(k.id) && S.range.has(k.system_id) && passes(k) && (Date.now() - new Date(k.time)) / 1000 <= maxAge)
    .sort((x, y) => new Date(x.time) - new Date(y.time));
  if (!ks.length) return;
  ks.forEach((k) => S.seen.add(k.id));
  const types = await ctx.resolveTypeNames(ks.flatMap((k) => [k.ship_type_id, k.final?.ship_type_id])).catch(() => new Map());
  const affs = ST.ready() ? await ST.affiliation(ks.flatMap((k) => k.att || [])).catch(() => new Map()) : new Map();
  for (const k of ks) {
    const st = attStandings(k, affs);
    if (st && !T.attSt.some((g) => st[g] > 0)) continue;
    raise({ ...killEntry(k, b.names, types, st), old: true });
  }
}

// ---------- 晨曦 / 曙光（击杀记录服务没有该服数据时）：各星系过去 1 小时击杀数的增量 ----------
async function pollSystemKills() {
  if (!T.on) return;
  try {
    const res = await fetch(esiUrl('/universe/system_kills/'));
    if (!res.ok) return;
    const stamp = res.headers.get('last-modified') || '';
    const list = await res.json();
    const now = new Map(list.map((x) => [x.system_id, (x.ship_kills || 0) + (T.pods ? x.pod_kills || 0 : 0)]));
    const prev = S.snapshot;
    S.snapshot = now;
    if (!prev || stamp === S.snapshotAt) { S.snapshotAt = stamp; return; }
    S.snapshotAt = stamp;
    if (!S.range.size) return;
    for (const [sys, jumps] of S.range) {
      const added = (now.get(sys) || 0) - (prev.get(sys) || 0);
      if (added > 0 || (!prev.has(sys) && now.get(sys) > 0)) {
        raise({ id: 'sk-' + sys + '-' + stamp, system: sys, jumps, time: new Date().toISOString(), count: now.get(sys), added: Math.max(added, now.get(sys) || 0), hourly: true });
      }
    }
  } catch { /* 下次再试 */ }
}

// ---------- 人物历史 ----------
const HIST_TTL = 10 * 60e3;
const histCache = new Map();   // 角色 ID -> { at, p }
function victimHistory(cid) {
  const hit = histCache.get(cid);
  if (hit && Date.now() - hit.at < HIST_TTL) return hit.p;
  const srv = IS_TQ ? '' : '&server=' + SERVER.id;
  const get = (url) => fetch(url + srv).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const p = (async () => {
    const [pl, feed] = await Promise.all([get('/api/v1/pilots?ids=' + cid), get('/api/kb/feed?limit=5&character=' + cid)]);
    const st = pl?.pilots?.[cid];
    const kills = feed?.kills || [];
    if (!st && !kills.length) return null;
    const top = (st?.ships || []).slice(0, 3);   // 接口返回全部开过的船，常开只取前 3 种
    const types = await ctx.resolveTypeNames([...top.map(([t]) => t), ...kills.map((k) => k.ship_type_id)]).catch(() => new Map());
    const tn = (id) => types.get(id) || 'Type ' + id;
    const nm = feed?.names || {};
    return {
      kills: st?.kills ?? 0, losses: st?.losses ?? 0, destroyed: st?.destroyed || 0, lost: st?.lost || 0, solo: st?.solo || 0,
      ships: top.map(([t, n]) => [tn(t), n]),
      recent: kills.map((k) => {
        const loss = k.victim?.character_id === cid;
        return { id: k.id, loss, ship: tn(k.ship_type_id), system: sysName(k.system_id), value: k.value || 0, time: k.time,
          other: (loss ? nm[k.final?.character_id] : nm[k.victim?.character_id] || nm[k.victim?.corporation_id]) || '' };
      })
    };
  })();
  histCache.set(cid, { at: Date.now(), p });
  if (histCache.size > 200) histCache.delete(histCache.keys().next().value);
  return p;
}
// 一行摘要（预警卡片、最近预警）
const histLine = (h) => (h ? `<small class="ka-hist-line"><span>近 30 天</span> <span class="k"><span>击杀</span> ${h.kills}</span> / <span class="l"><span>损失</span> ${h.losses}</span>${h.ships.length ? ` · <span>常开</span> ${ctx.esc(h.ships[0][0])}` : ''}</small>` : '');

// ---------- 提醒 ----------
function raise(a) {
  a.systemName = sysName(a.system);
  // 角色离线：只记进最近预警，不提醒（播报不受影响）
  if (muted() && !a.big) a.muted = true;
  const entry = { ...a, at: a.old ? new Date(a.time).getTime() : Date.now() };   // 补进来的旧击杀按击杀时间显示「几分钟前」
  S.history.unshift(entry);
  // 播报只留最近 BIG_KEEP 条
  let nb = 0;
  S.history = S.history.filter((x) => !x.big || ++nb <= BIG_KEEP);
  S.history.length = Math.min(S.history.length, 30);
  notify();
  if (!a.muted && !a.big && !a.old) FF.alert('kill');   // 播报不把悬浮窗切过来
  // 受害者的历史：读到后补进最近预警、悬浮窗和还在显示的预警卡片
  if (!a.hourly && a.vEnt?.char) {
    victimHistory(a.vEnt.char).then((h) => {
      if (!h) return;
      entry.hist = h;
      notify();
      const box = layer?.querySelector(`.ka-card[data-ka-kill="${a.id}"] .ka-hist`);
      if (box) box.innerHTML = histLine(h);
    });
  }
  if (a.muted || a.old) return;
  if (a.big) { if (T.bigWeb) bigCard(a); ring(a); return; }   // 播报：不发邮件、不推送
  if (T.web) webAlert(a);
  ring(a);
  if (T.mail) queueMail(a);
  if (!a.test) pushAlert(a);
}

// 推送、系统通知里的附加信息：价值、攻击者人数与声望归类（邮件跟随界面语言，不经 i18n 翻译）
const ST_EN = { friend: 'friendly', neutral: 'neutral', hostile: 'hostile' };
function extraText(a) {
  const st = a.st ? ST.GROUPS.filter(([g]) => a.st[g]).map(([g, l]) => AM.L(l + ' ' + a.st[g], a.st[g] + ' ' + ST_EN[g])).join(AM.L('、', ', ')) : '';
  return [a.value ? ctx.formatISK(a.value) + ' ISK' : '',
    a.attackers ? AM.L(a.attackers + ' 名攻击者', a.attackers + (a.attackers === 1 ? ' attacker' : ' attackers')) + (st ? AM.L(`（${st}）`, ` (${st})`) : '') : ''].filter(Boolean).join(' · ');
}
// 企业微信 / 邮箱（alert-push.js）：一行文字 + 击杀详情链接（宁静服 zKillboard，国服击坠榜）
function pushAlert(a) {
  const extra = extraText(a);
  const id = a.id && !a.hourly ? Number(a.id) : 0;
  AP.push('kill', { sig: 'kill|' + (a.id || a.time), text: AM.L(describe(a), describeEn(a)) + (extra ? ' · ' + extra : ''), url: id ? (IS_TQ ? `https://zkillboard.com/kill/${id}/` : kbSiteLink('kill', id)) : '' });
}

// 提示音、系统通知：与网页特效各自独立；多个标签页同时收到同一条只响一次
const RING_KEY = 'eve-kill-alert-ring';
function ring(a) {
  const sound = a.big ? T.bigSound : T.sound, notify = a.big ? T.bigNotify : T.notify;
  if (!sound && !notify) return;
  const id = String(a.id || a.time);
  try {
    const last = JSON.parse(localStorage.getItem(RING_KEY) || 'null');
    if (!a.test && last && last.id === id && Date.now() - last.at < 60e3) return;
    localStorage.setItem(RING_KEY, JSON.stringify({ id, at: Date.now() }));
  } catch { /* 忽略 */ }
  if (sound) { if (a.big) chime(); else beep(a.jumps === 0); }
  if (notify && window.Notification?.permission === 'granted') {
    const title = a.big ? AM.L('高价值击杀', 'High-value kill') : a.watch ? AM.L('人物关注', 'Watchlist') : AM.L('击杀预警', 'Kill alert');
    const extra = extraText(a);
    const body = AM.L(describe(a), describeEn(a)) + (extra ? '\n' + extra : '');
    try {
      const n = new Notification(title, { body, tag: 'eve-kill-alert-' + id, renotify: true });
      n.onclick = () => { window.focus(); n.close(); if (a.id && !a.hourly && !a.test) ctx.openKill(Number(a.id)); };
    } catch { /* 部分浏览器只允许 Service Worker 通知 */ }
  }
}

const where = (a) => a.jumps == null ? a.systemName : `${a.systemName}（${a.jumps === 0 ? '本星系' : a.jumps + ' 跳'}）`;
const badge = (a) => a.big ? '<span class="ka-badge big">高价值</span>' : a.watch ? `<span class="ka-badge ${a.watch.role === 'loss' ? 'loss' : 'kill'}">${a.watch.role === 'loss' ? '损失' : '击杀'}</span>`
  : a.region ? '<span class="ka-badge">星域</span>' : `<span class="ka-badge">${a.jumps === 0 ? '本星系' : a.jumps + ' 跳'}</span>`;
const whoOf = (w) => (w.kind && w.kind !== 'character' ? `${KIND_ZH[w.kind]} ${w.name}` : w.name);
function describe(a) {
  if (a.hourly) return `${a.systemName}（${a.jumps} 跳）过去一小时新增击杀 ${a.added} 次`;
  if (a.watch) return a.watch.role === 'loss'
    ? `关注的 ${whoOf(a.watch)} 损失了${a.ship} · ${where(a)}`
    : `关注的 ${whoOf(a.watch)} 参与击杀了${a.victim ? a.victim + '的' : ''}${a.ship} · ${where(a)}`;
  if (a.region) return `${a.region} · ${where(a)} ${a.victim ? a.victim + '的' : ''}${a.ship}被击毁`;
  if (a.big) return `${a.regionName ? a.regionName + ' · ' : ''}${where(a)} ${a.victim ? a.victim + '的' : ''}${a.ship}被击毁`;
  return `${a.systemName}（${a.jumps} 跳）${a.victim ? a.victim + '的' : ''}${a.ship}被击毁`;
}

// 游戏内邮件：合并、限速，只由领头标签页发送
function queueMail(a) {
  if (!AM.canMail()) return;
  S.mailQueue.push(a);
  if (S.mailTimer) return;
  S.mailTimer = setTimeout(flushMail, AM.nextSlot());
}

async function flushMail(force = false) {
  S.mailTimer = 0;
  const list = S.mailQueue.splice(0);
  if (!list.length || (!force && !isLeader())) return null;
  if (!ctx.tokenInfo()) return null;
  const subject = mailSubject(list);
  const body = (AM.EN ? mailBodyEn : mailBodyZh)(list);
  return AM.sendMail('kill', subject, body);
}
// 邮件标题与正文（英文界面发英文，舰船 / 星系名在英文模式下本来就是英文）
function mailSubject(list) {
  const first = list[0];
  const watched = list.filter((x) => x.watch).length;
  if (!AM.EN) {
    return list.length === 1 ? (first.watch ? '人物关注：' : '击杀预警：') + describe(first)
      : watched === list.length ? `人物关注：关注的角色产生了 ${list.length} 条 KM`
        : watched ? `击杀预警：${list.length} 条（其中关注人物 ${watched} 条）`
          : `击杀预警：附近 ${list.length} 起击杀（最近 ${Math.min(...list.map((x) => x.jumps ?? 99))} 跳）`;
  }
  return list.length === 1 ? (first.watch ? 'Watchlist: ' : 'Kill alert: ') + describeEn(first)
    : watched === list.length ? `Watchlist: ${list.length} new killmails`
      : watched ? `Kill alert: ${list.length} kills (${watched} watchlist)`
        : `Kill alert: ${list.length} kills nearby (closest ${Math.min(...list.map((x) => x.jumps ?? 99))} jumps)`;
}
const jumpsEn = (n) => (n === 0 ? 'same system' : n === 1 ? '1 jump' : n + ' jumps');
function describeEn(a) {
  const ship = (a.victim ? a.victim + "'s " : '') + a.ship;
  if (a.hourly) return `${a.systemName} (${jumpsEn(a.jumps)}): ${a.added} new kills in the last hour`;
  if (a.watch) return a.watch.role === 'loss' ? `${a.watch.name} lost a ${a.ship} · ${a.systemName}` : `${a.watch.name} killed ${ship} · ${a.systemName}`;
  if (a.region) return `${a.region} · ${a.systemName}: ${ship} destroyed`;
  if (a.big) return `${a.regionName ? a.regionName + ' · ' : ''}${a.systemName}: ${ship} destroyed`;
  return `${a.systemName} (${jumpsEn(a.jumps)}): ${ship} destroyed`;
}
const mailTime = (t) => new Date(t).toLocaleTimeString(AM.EN ? 'en-GB' : 'zh-CN', { hour12: false });
const mailSys = (a) => `<a href="showinfo:5//${a.system}">${ctx.esc(a.systemName)}</a>`;
const mailKm = (a, label) => (a.hash ? ` · <a href="killReport:${a.id}:${a.hash}">${label}</a>` : '');
const mailWho = (a, name) => `<a href="showinfo:${{ corporation: 2, alliance: 16159 }[a.watch.kind] || 1377}//${a.watch.id}">${ctx.esc(name)}</a>`;
function mailFrame(list, intro, line, more, foot) {
  return `<font size="14">${intro}</font><br><br>` + list.slice(0, 20).map(line).join('<br>') + (list.length > 20 ? `<br>${more(list.length - 20)}` : '') +
    `<br><br><font size="10" color="#ff888888">${foot}</font>`;
}
function mailBodyZh(list) {
  const who = AM.ownerWord('kill');   // 发给别人时说清楚是谁的预警
  const first = list[0];
  const watched = list.filter((x) => x.watch).length;
  const line = (a) => {
    const sys = mailSys(a);
    if (a.hourly) return `${sys}（${a.jumps} 跳）：过去一小时新增击杀 ${a.added} 次（国服没有实时击杀邮件，数据来自 ESI 每小时统计）`;
    const km = mailKm(a, '查看击杀报告');
    if (a.watch) {
      const w = mailWho(a, whoOf(a.watch));
      const what = a.watch.role === 'loss' ? `${w} <b>损失</b>了${ctx.esc(a.ship)}` : `${w} <b>参与击杀</b>了${ctx.esc(a.victim ? a.victim + '的' : '')}${ctx.esc(a.ship)}`;
      return `【关注】${what} · ${sys}${a.jumps != null ? `（距你 ${a.jumps} 跳）` : ''}${a.value ? '，价值 ' + ctx.formatISK(a.value) + ' ISK' : ''} · ${mailTime(a.time)}${km}`;
    }
    return `${a.region ? '【' + ctx.esc(a.region) + '】' : ''}${sys}${a.jumps != null ? `（${a.jumps} 跳）` : ''}：${ctx.esc(a.victim ? a.victim + '的' : '')}${ctx.esc(a.ship)}被击毁` +
      `${a.value ? '，价值 ' + ctx.formatISK(a.value) + ' ISK' : ''}${a.attackers ? '，' + a.attackers + ' 名攻击者' : ''}${a.final ? '（最后一击：' + ctx.esc(a.final) + '）' : ''} · ${mailTime(a.time)}${km}`;
  };
  const regional = list.filter((x) => x.region).length;
  const intro = watched === list.length ? `人物关注：${who}关注的角色 / 军团 / 联盟产生了新的 KM。`
    : regional === list.length - watched ? `星域监控：${who}监控的星域发生了击杀${watched ? '，另有关注的对象产生了 KM' : ''}。`
      : `击杀预警：${who}所在的 ${ctx.esc(S.systemName || first.systemName || '')} 周边 ${T.jumps} 跳内发生了击杀${regional ? '，监控的星域也有击杀' : ''}${watched ? '，另有关注的对象产生了 KM' : ''}。`;
  return mailFrame(list, intro, line, (n) => `……另有 ${n} 起`, '来自 EVE Market 击杀预警，可在网页右上角的铃铛里关闭或调整范围。');
}
function mailBodyEn(list) {
  const who = AM.ownerWord('kill');
  const whose = who === 'you' ? 'your' : who + "'s";
  const first = list[0];
  const watched = list.filter((x) => x.watch).length;
  const kindEn = { corporation: 'Corporation ', alliance: 'Alliance ' };
  const line = (a) => {
    const sys = mailSys(a);
    if (a.hourly) return `${sys} (${jumpsEn(a.jumps)}): ${a.added} new kills in the last hour (no live killmails on this server; hourly ESI statistics)`;
    const km = mailKm(a, 'Kill report');
    const value = a.value ? `, worth ${ctx.formatISK(a.value)} ISK` : '';
    const ship = ctx.esc((a.victim ? a.victim + "'s " : '') + a.ship);
    if (a.watch) {
      const w = mailWho(a, (kindEn[a.watch.kind] || '') + a.watch.name);
      const what = a.watch.role === 'loss' ? `${w} <b>lost</b> a ${ctx.esc(a.ship)}` : `${w} <b>was on the kill</b> of ${ship}`;
      return `[Watchlist] ${what} · ${sys}${a.jumps != null ? ` (${jumpsEn(a.jumps)} from you)` : ''}${value} · ${mailTime(a.time)}${km}`;
    }
    return `${a.region ? '[' + ctx.esc(a.region) + '] ' : ''}${sys}${a.jumps != null ? ` (${jumpsEn(a.jumps)})` : ''}: ${ship} destroyed${value}` +
      `${a.attackers ? `, ${a.attackers} attacker${a.attackers > 1 ? 's' : ''}` : ''}${a.final ? ` (final blow: ${ctx.esc(a.final)})` : ''} · ${mailTime(a.time)}${km}`;
  };
  const regional = list.filter((x) => x.region).length;
  const also = watched ? '; watched pilots / corporations / alliances also have new killmails' : '';
  const intro = watched === list.length ? `Watchlist: ${whose} watched pilots / corporations / alliances have new killmails.`
    : regional === list.length - watched ? `Region watch: kills in ${whose} watched regions${also}.`
      : `Kill alert: kills within ${T.jumps} jumps of ${ctx.esc(S.systemName || first.systemName || '')}, where ${who === 'you' ? 'you are' : who + ' is'}${regional ? '; also kills in watched regions' : ''}${also}.`;
  return mailFrame(list, intro, line, (n) => `…and ${n} more`, 'Sent by EVE Market kill alerts. Turn it off or change the range from the bell icon at the top right of the site.');
}

// 网页特效：屏幕边缘闪烁 + 预警卡片
let layer = null;
function ensureLayer() {
  if (layer) return layer;
  layer = document.createElement('div');
  layer.className = 'ka-layer';
  layer.innerHTML = '<div class="ka-flash"></div><div class="ka-cards" aria-live="assertive"></div>';
  document.body.appendChild(layer);
  layer.addEventListener('click', (e) => {
    const close = e.target.closest('[data-ka-close]');
    if (close) { close.closest('.ka-card')?.remove(); return; }
    const card = e.target.closest('[data-ka-kill]');
    if (card) { ctx.openKill(Number(card.dataset.kaKill)); card.remove(); }
  });
  return layer;
}

export function webAlert(a) {
  const el = ensureLayer();
  const flash = el.querySelector('.ka-flash');
  flash.classList.remove('on');
  void flash.offsetWidth;   // 重新触发动画
  flash.classList.add('on');
  clearTimeout(flash._t);
  flash._t = setTimeout(() => flash.classList.remove('on'), 3200);
  const cards = el.querySelector('.ka-cards');
  const card = document.createElement('div');
  card.className = 'ka-card' + (a.watch ? ' watch' : a.jumps === 0 ? ' here' : '');
  if (a.id && !a.hourly && !a.test) card.dataset.kaKill = a.id;
  card.innerHTML = `<div class="ka-head">${badge(a)}<b>${a.watch ? '人物关注' : '击杀预警'}</b>
      <button class="ka-close" data-ka-close aria-label="关闭">×</button></div>
    <div class="ka-body">${a.vEnt ? ST.badge(a.vEnt) : ''}${ctx.esc(describe(a))}</div>
    <div class="ka-meta">${a.value ? ctx.formatISK(a.value) + ' ISK · ' : ''}${a.attackers ? a.attackers + ' 名攻击者' + (a.st ? `（${stSummary(a.st)}）` : '') + ' · ' : ''}${new Date(a.time).toLocaleTimeString('zh-CN', { hour12: false })}</div>
    <div class="ka-hist">${histLine(a.hist)}</div>`;
  cards.prepend(card);
  while (cards.children.length > 4) cards.lastChild.remove();
  setTimeout(() => card.remove(), 45e3);
}

// 高价值播报的卡片：和预警卡片同一列，金色、不闪红边，20 秒后自己消失
function bigCard(a) {
  const cards = ensureLayer().querySelector('.ka-cards');
  const card = document.createElement('div');
  card.className = 'ka-card big';
  if (a.id && !a.test) card.dataset.kaKill = a.id;
  card.innerHTML = `<div class="ka-head">${badge(a)}<b>高价值击杀</b><strong class="ka-big-v">${ctx.formatISK(a.value)} ISK</strong>
      <button class="ka-close" data-ka-close aria-label="关闭">×</button></div>
    <div class="ka-body">${a.vEnt ? ST.badge(a.vEnt) : ''}${ctx.esc(describe(a))}</div>
    <div class="ka-meta">${a.attackers ? a.attackers + ' 名攻击者' + (a.final ? '（最后一击：' + ctx.esc(a.final) + '）' : '') + ' · ' : ''}${new Date(a.time).toLocaleTimeString('zh-CN', { hour12: false })}</div>
    <div class="ka-hist">${histLine(a.hist)}</div>`;
  cards.prepend(card);
  while (cards.children.length > 4) cards.lastChild.remove();
  setTimeout(() => card.remove(), 20e3);
}
// 播报的提示音：默认两声柔和的正弦波（预警的方波太吓人）；声音和音量在个性化设置里换（alert-sound.js）
function chime() { SND.play('big', 2); }

function beep(urgent) { SND.play('kill', urgent ? 4 : 2); }

// 测试：网页提醒（特效、提示音、系统通知中开着的）/ 游戏内邮件
export function test(kind) {
  const a = { id: 0, test: true, system: S.system || 30000142, jumps: 2, time: new Date().toISOString(), ship: AM.L('金鹏级（测试）', 'Raven (test)'), victim: AM.L('测试飞行员', 'Test Pilot'), value: 432000000, attackers: 8 };
  a.systemName = S.systemName || sysName(a.system);
  if (kind === 'web') {
    const float = FF.isOpen('kill');
    if (!T.web && !T.sound && !T.notify && !float) { ctx.showToast('先打开网页特效、提示音或系统通知', 'info'); return; }
    if (T.web) webAlert(a);
    ring(a);
    // 悬浮窗开着：临时插一条测试预警（不记进最近预警，下次刷新就没了）
    if (float) { const d = floatData(); d.items.unshift({ ...floatItem({ ...a, at: Date.now(), hist: TEST_HIST() }), key: 'test:' + Date.now(), open: false }); FF.publish('kill', d); }
    return;
  }
  if (kind === 'big') {
    if (!T.bigWeb && !T.bigSound && !T.bigNotify) { ctx.showToast('先打开弹出卡片、提示音或系统通知', 'info'); return; }
    const b = { ...a, jumps: null, big: true, regionName: AM.L('伏尔戈', 'The Forge'), ship: AM.L('乌鸦级（测试）', 'Raven (test)'), value: 2.35e9, attackers: 23, final: AM.L('测试飞行员 2', 'Test Pilot 2') };
    if (T.bigWeb) bigCard(b);
    ring(b);
    return;
  }
  if (kind === 'mail') {
    if (!AM.canMail()) { AM.testToast(null); return; }
    S.mailQueue.push(a);
    flushMail(true).then(AM.testToast);
  }
}

// ---------- 设置面板（「预警」弹窗的「击杀预警」标签页）----------
let panel = null;      // 标签页容器
let shell = null;      // { close, isOpen }：弹窗由 alert-center.js 管
// 设置行：左边名称（可带一行短说明），右边开关；详细说明放在悬停提示里
const sw = (key, label, sub = '', tip = '') => `<label class="ka-opt"${tip ? ` title="${tip}"` : ''}><span><b>${label}</b>${sub ? `<small>${sub}</small>` : ''}</span><input type="checkbox" class="ka-switch" data-ka-set="${key}"${T[key] ? ' checked' : ''}></label>`;
const sec = (title, body, extra = '') => `<section class="ka-sec"><h4 class="ka-h">${title}${extra}</h4>${body}</section>`;
function renderPanel() {
  if (!panel || !shell.isOpen(panel)) return;
  // 重绘时保留正在输入的关注角色名
  const keep = ['[data-ka-name]', '[data-ka-region]'].map((sel) => {
    const el = panel.querySelector(sel);
    return el ? { sel, value: el.value, focus: document.activeElement === el } : null;
  }).filter(Boolean);
  const mode = panel.querySelector('[data-ka-mode]')?.value;
  drawPanel();
  for (const k of keep) {
    const el = panel.querySelector(k.sel);
    if (!el) continue;
    el.value = k.value;
    if (k.focus) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
  }
  if (mode) panel.querySelector('[data-ka-mode]').value = mode;
}

// 添加关注
async function addWatch(text, mode) {
  text = text.trim();
  if (!text) return;
  if (T.watch.length >= WATCH_MAX) { ctx.showToast(`最多关注 ${WATCH_MAX} 个`, 'error'); return; }
  const hit = await AM.resolveEntity(text);
  if (!hit) { ctx.showToast('没有找到，请输入完整名称或 ID', 'error', 4000); return; }
  if (T.watch.some((e) => e.id === hit.id)) { ctx.showToast(`已经关注了 ${hit.name}`, 'error'); return; }
  update({ watch: [...T.watch, { id: hit.id, name: hit.name, kind: hit.kind, mode }] });
  const el = panel?.querySelector('[data-ka-name]');
  if (el) el.value = '';
  ctx.showToast(`已关注${KIND_ZH[hit.kind]} ${hit.name}（${MODE_ZH[mode]}）`, 'success');
}

async function addRegion(text) {
  text = text.trim();
  if (!text) return;
  const list = await ctx.regionList();
  const key = text.toLowerCase();
  const hit = list.find((r) => r.name.toLowerCase() === key) || list.find((r) => r.name.toLowerCase().includes(key));
  if (!hit) { ctx.showToast('没有找到这个星域', 'error'); return; }
  if (T.regions.some((r) => r.id === hit.id)) { ctx.showToast(`已经在监控 ${hit.name}`, 'error'); return; }
  if (T.regions.length >= REGION_MAX) { ctx.showToast(`最多监控 ${REGION_MAX} 个星域`, 'error'); return; }
  update({ regions: [...T.regions, { id: hit.id, name: hit.name }] });
  const el = panel?.querySelector('[data-ka-region]');
  if (el) el.value = '';
}
const entityImg = (e) => ctx.eveImage((e.kind === 'corporation' ? 'corporations/' + e.id + '/logo' : e.kind === 'alliance' ? 'alliances/' + e.id + '/logo' : 'characters/' + e.id + '/portrait'), 64);
const opts = (list, cur) => list.map(([v, l]) => `<option value="${v}"${Number(cur) === v ? ' selected' : ''}>${l}</option>`).join('');

function drawPanel() {
  const token = ctx.tokenInfo();
  const st = status();
  const ago = (t) => { const m = Math.floor((Date.now() - t) / 60e3); return m < 1 ? '刚刚' : m < 60 ? m + ' 分钟前' : Math.floor(m / 60) + ' 小时前'; };
  const pill = (on, text) => `<span class="ka-status${on ? ' on' : ''}"><i></i>${ctx.esc(text)}</span>`;
  panel.innerHTML = `
    <div class="ka-top">${pill(st.on, st.text)}${FF.buttonHtml('kill')}</div>
    ${token ? '' : '<p class="ka-warn">位置预警需要先在「个人中心」绑定 ESI</p>'}
    ${!S.hourly ? '' : `<p class="ka-warn" title="用 ESI 各星系过去一小时击杀数的增量判断，约每小时更新">${ctx.esc(SERVER.full)}没有实时击杀数据：提醒会延迟，星域监控、高价值播报与人物关注不可用</p>`}
    ${sec('位置预警', `<div class="ka-list">
      ${sw('on', '开启位置预警')}
      <label class="ka-opt"><span><b>检测范围</b></span><span class="ka-ctl"><input type="number" class="cr-input" min="1" max="10" step="1" value="${T.jumps}" data-ka-jumps aria-label="检测范围（跳）" title="1–10 跳"> 跳</span></label>
      ${sw('pods', '包括太空舱')}
    </div>`)}
    ${sec('提醒方式', `<div class="ka-list">
      ${sw('mail', '游戏内邮件', '', '发 EVE 邮件，附击杀报告链接（每分钟最多一封，多条合并）')}
      ${T.mail ? AM.pickerHtml('kill') : ''}
      ${AP.switchHtml('kill')}
      ${sw('web', '网页特效', '', '屏幕边缘红色闪烁 + 右上角预警卡片')}
      ${sw('sound', '提示音', '<button type="button" class="link-btn" data-open-prefs="sound">换声音、调音量</button>', '有新预警时播放提示音，本星系的更急促')}
      ${sw('notify', '系统通知', '', '浏览器在后台时也能看到（需要允许通知）')}
      ${sw('offlineMute', '角色离线时不提醒', S.online === false ? '角色当前离线' : S.online ? '角色当前在线' : '', '每分钟读一次角色在线状态，离线期间的预警只记在「最近预警」里，不发邮件、不弹特效、不响提示音')}
      ${T.offlineMute && token && !ctx.hasScope(ONLINE_SCOPE) ? '<p class="ka-warn" title="esi-location.read_online.v1">缺少在线状态权限，暂照常提醒</p>' : ''}
    </div>
    <div class="ka-actions"><button class="btn btn-ghost btn-sm" data-ka-test="web">测试网页提醒</button><button class="btn btn-ghost btn-sm" data-ka-test="mail"${token ? '' : ' disabled'}>发送测试邮件</button></div>`)}
    ${sec('星域监控', `<div class="ka-list">
      ${sw('regionOn', '开启星域监控', '', '指定星域里发生的任何击杀都提醒，不需要绑定 ESI')}
      <div class="ka-opt ka-stack"><div class="ka-watch-add">
        <input type="text" class="cr-input" data-ka-region list="kaRegionList" placeholder="添加星域" autocomplete="off" aria-label="监控星域">
        <datalist id="kaRegionList">${(S.regionNames || []).map((r) => `<option value="${ctx.esc(r.name)}"></option>`).join('')}</datalist>
        <button class="btn btn-primary btn-sm" data-ka-radd>添加</button>
      </div>
      ${T.regions.length ? `<div class="ka-chips">${T.regions.map((r) => `<span class="ka-chip">${ctx.esc(r.name)}<button class="ka-close" data-ka-rdel="${r.id}" aria-label="移除">×</button></span>`).join('')}</div>` : ''}</div>
    </div>`)}
    ${sec('高价值播报', `<div class="ka-list">
      ${sw('bigOn', '开启高价值播报', '', '本服任何价值达到门槛的击杀都弹出提醒，不需要绑定 ESI；不发游戏邮件、不推送，不受下面的过滤条件影响')}
      <label class="ka-opt"${IS_TQ ? ' title="宁静服参考：10 亿以上每天约 460 条（平均 3 分钟一条），50 亿以上约 30 条，100 亿以上约 7 条"' : ''}><span><b>播报门槛</b></span><select class="cr-input" data-ka-num="bigMin" aria-label="播报门槛">${opts(BIG_VALUES, T.bigMin)}</select></label>
      ${sw('bigWeb', '弹出卡片', '', '右上角弹出金色卡片，点开看击杀详情，20 秒后自己消失')}
      ${sw('bigSound', '提示音', '<button type="button" class="link-btn" data-open-prefs="sound">换声音、调音量</button>', '默认和预警的提示音不一样，柔和一些')}
      ${sw('bigNotify', '系统通知', '', '浏览器在后台时也能看到（需要允许通知）')}
    </div>
    <div class="ka-actions"><button class="btn btn-ghost btn-sm" data-ka-test="big">测试播报</button></div>`)}
    ${sec('过滤条件', `<div class="ka-list">
      <label class="ka-opt"><span><b>最低价值</b></span><select class="cr-input" data-ka-num="minValue" aria-label="最低价值">${opts(MIN_VALUES, T.minValue)}</select></label>
      <label class="ka-opt" title="击杀记录收录有延迟，过旧的不再提醒"><span><b>只提醒多久内的</b></span><select class="cr-input" data-ka-num="maxAge" aria-label="时效">${opts(MAX_AGES, T.maxAge)}</select></label>
      <div class="ka-opt ka-stack"><span><b>舰船类别</b><small>${T.classes.length ? `已选 ${T.classes.length} 类` : '不选 = 全部'}</small></span>
        <div class="ka-chips">${(ctx.shipClasses?.() || []).map((c) => `<button type="button" class="ka-chip toggle${T.classes.includes(c.id) ? ' on' : ''}" data-ka-class="${c.id}">${ctx.esc(c.name)}</button>`).join('')}</div></div>
      ${stFilterHtml()}
    </div>`, '<small>位置预警与星域监控</small>')}
    ${sec('人物关注', `<div class="ka-list">
      ${sw('watchOn', '开启人物提醒', '', '关注的角色 / 军团 / 联盟产生 KM 时提醒')}
      <div class="ka-opt ka-stack"><div class="ka-watch-add">
        <input type="text" class="cr-input" data-ka-name placeholder="角色 / 军团 / 联盟全名或 ID" autocomplete="off" spellcheck="false" aria-label="关注角色">
        <select class="cr-input" data-ka-mode aria-label="提醒类型">${Object.entries(MODE_ZH).map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select>
        <button class="btn btn-primary btn-sm" data-ka-add>添加</button>
      </div>
      ${T.watch.length ? `<ul class="ka-watch">${T.watch.map((e) => `<li><img src="${entityImg(e)}" alt="" width="24" height="24" loading="lazy">
        <span>${ctx.esc(e.name)}${e.kind !== 'character' ? `<small> · ${KIND_ZH[e.kind]}</small>` : ''}</span><select class="cr-input" data-ka-wmode="${e.id}" aria-label="提醒类型">${Object.entries(MODE_ZH).map(([k, l]) => `<option value="${k}"${e.mode === k ? ' selected' : ''}>${l}</option>`).join('')}</select>
        <button class="ka-close" data-ka-del="${e.id}" title="取消关注" aria-label="取消关注">×</button></li>`).join('')}</ul>` : ''}</div>
    </div>`)}
    ${sec('最近预警', st.history.length ? `<ul class="ka-history">${st.history.map((a) => `<li${a.id && !a.hourly ? ` data-ka-open="${a.id}"` : ''}>${badge(a)}<span>${a.vEnt ? ST.badge(a.vEnt) : ''}${ctx.esc(describe(a))}${a.st ? `<small class="ka-st">攻击者 ${stSummary(a.st)}</small>` : ''}${histLine(a.hist)}</span><small>${a.muted ? '离线未提醒 · ' : ''}${ago(a.at)}</small></li>`).join('')}</ul>` : '<p class="ka-empty">还没有预警</p>')}
    <p class="ka-note">网页需保持打开（可在后台）</p>`;
}

// 把标签页挂到弹窗里（只挂一次）；opts：{ close() 关掉弹窗, isOpen(el) 这个标签页是否正显示 }
export function mountPanel(el, opts) {
  if (panel) return;
  panel = el;
  shell = opts;
  AM.bindPicker(panel);
  AP.bindSwitch(panel);
  panel.addEventListener('click', (e) => {
    const t = e.target.closest('[data-ka-test]');
    if (t) { test(t.dataset.kaTest); return; }
    const open = e.target.closest('[data-ka-open]');
    if (open) { shell.close(); ctx.openKill(Number(open.dataset.kaOpen)); return; }
    if (e.target.closest('[data-ka-add]')) { addWatch(panel.querySelector('[data-ka-name]').value, panel.querySelector('[data-ka-mode]').value); return; }
    if (e.target.closest('[data-ka-radd]')) { addRegion(panel.querySelector('[data-ka-region]').value); return; }
    const rdel = e.target.closest('[data-ka-rdel]');
    if (rdel) { update({ regions: T.regions.filter((r) => r.id !== Number(rdel.dataset.kaRdel)) }); return; }
    const sg = e.target.closest('[data-ka-st]');
    if (sg) { const g = sg.dataset.kaSt; const next = T.attSt.includes(g) ? T.attSt.filter((x) => x !== g) : [...T.attSt, g]; if (next.length) update({ attSt: next }); else ctx.showToast('至少选一种', 'error'); return; }
    const cls = e.target.closest('[data-ka-class]');
    if (cls) { const id = Number(cls.dataset.kaClass); update({ classes: T.classes.includes(id) ? T.classes.filter((x) => x !== id) : [...T.classes, id] }); return; }
    const del = e.target.closest('[data-ka-del]');
    if (del) update({ watch: T.watch.filter((x) => x.id !== Number(del.dataset.kaDel)) });
  });
  panel.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('[data-ka-name]')) { e.preventDefault(); addWatch(e.target.value, panel.querySelector('[data-ka-mode]').value); }
    if (e.key === 'Enter' && e.target.matches('[data-ka-region]')) { e.preventDefault(); addRegion(e.target.value); }
  });
  panel.addEventListener('change', async (e) => {
    const set = e.target.closest('[data-ka-set]');
    if (set) {
      if ((set.dataset.kaSet === 'notify' || set.dataset.kaSet === 'bigNotify') && set.checked) {
        if (!window.Notification) { set.checked = false; ctx.showToast('这个浏览器不支持系统通知', 'error'); return; }
        if (Notification.permission !== 'granted') {
          const p = await Notification.requestPermission().catch(() => 'denied');
          if (p !== 'granted') { set.checked = false; ctx.showToast('浏览器没有允许通知', 'error'); return; }
        }
      }
      if (set.dataset.kaSet === 'on' && set.checked && !ctx.tokenInfo()) { set.checked = false; shell.close(); ctx.openEsiBind(); return; }
      update({ [set.dataset.kaSet]: set.checked });
      return;
    }
    if (e.target.matches('[data-ka-jumps]')) { update({ jumps: Number(e.target.value) }); return; }
    if (e.target.matches('[data-ka-num]')) { update({ [e.target.dataset.kaNum]: Number(e.target.value) }); return; }
    const wm = e.target.closest('[data-ka-wmode]');
    if (wm) update({ watch: T.watch.map((x) => (x.id === Number(wm.dataset.kaWmode) ? { ...x, mode: wm.value } : x)) });
  });
  onChange(renderPanel);
}
// 切到这个标签页时
export function showPanel() {
  renderPanel();
  AM.loadMailLists();
  if (!S.regionNames) ctx.regionList().then((list) => { S.regionNames = list; renderPanel(); }).catch(() => {});
}
