// ===== 击杀记录（KB）=====
// 数据来源：zKillboard 公开 API（https://zkillboard.com/api/），浏览器可直接请求（CORS: *），无需授权。
// 一次请求即返回完整击杀邮件（受害者、攻击者、物品）及 zKill 估值（zkb）。
// 按 zKillboard 的使用约定：请求串行、间隔发送，结果缓存 5 分钟。
import { SERVER, IS_TQ, HUB, NO_KB_MESSAGE, serverKey, esiUrl, eveImage, kbSiteLink } from './server.js?v=s4';
import { skCards, skRows, skEntityHead, skTitle } from './skeleton.js?v=v18';
import { fullIn } from './eve-time.js?v=v1';
import * as ST from './standings.js?v=v6';

let app;

const ZKILL = 'https://zkillboard.com/api/';
const CACHE_TTL = 5 * 60e3;
const MIN_GAP = 600;            // 两次请求的最小间隔（毫秒）
const cache = new Map();        // path -> { at, data }
let queue = Promise.resolve();
let lastRequest = 0;

const $ = (id) => document.getElementById(id);
const img = (path, size) => eveImage(path, size);

export function initKillboard(context) {
  app = context;
  $('killModal').addEventListener('click', (e) => {
    if (e.target.closest('.modal-backdrop, [data-close-kill]')) closeKill();
    // 相关击杀里点一条：在弹窗里打开那条
    const rel = e.target.closest('[data-related-kill]');
    if (rel) { if (Number(rel.dataset.relatedKill) !== shownKill?.killmail_id) openServiceKill(Number(rel.dataset.relatedKill)); return; }
    // 人物 / 军团 / 联盟链接、生成现场还原报告：关闭弹窗，地址栏切到 #kb/... 后由击杀记录页打开对应统计页 / 战场统计。
    // 手机上弹窗开着时压了一条历史（back-nav.js，返回键关弹窗用），直接跟着链接走会被当成按了返回、地址又改回去；
    // 所以自己 pushState（顶上是弹窗那条时会替换掉它），再发 popstate 让页面路由切过去。按住 Ctrl / ⌘ / Shift 点的照旧在新标签页打开
    const link = e.target.closest('a[data-kb-entity], a[data-kill-br]');
    if (link && !(e.ctrlKey || e.metaKey || e.shiftKey)) {
      e.preventDefault();
      closeKill();
      history.pushState(null, '', link.getAttribute('href'));
      dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
      return;
    }
    const fit = e.target.closest('[data-kill-tab]');
    if (fit) switchKillTab(fit.dataset.killTab);
    if (e.target.closest('[data-share-kill]') && shownKill) { shareKill(); return; }
    if (e.target.closest('[data-kill-game]') && shownKill) { openInGame(); return; }
    // 去装配页查看：关闭弹窗，在模拟装配中打开这艘船与击杀时的装配
    const go = e.target.closest('[data-kill-fit]');
    if (go && shownKill && !go.disabled) {
      const kill = shownKill;
      go.disabled = true;
      app.openKillFit(kill).then((ok) => { if (ok) closeKill(); else go.disabled = false; });
    }
  });
  // 切换估值价格来源：重算交易中心估值后重绘（保留当前标签页）
  $('killModal').addEventListener('change', async (e) => {
    if (!e.target.matches('[data-val-src]') || !shownArgs) return;
    app.valuation.set(e.target.value);
    const args = shownArgs, tab = $('killBody').querySelector('[data-kill-tab].active')?.dataset.killTab;
    const val = await killValuation(args.kill);
    if (shownArgs !== args) return;
    $('killBody').innerHTML = renderKill(args.kill, val, args.priceNote, args.focus);
    mountKillRadial(args.kill);
    if (tab) switchKillTab(tab);
  });
}

// 船体 + 全部物品（含货柜内）按所选交易中心的最低卖 / 最高收估值；singleton 2 为蓝图副本
function killValuation(kill) {
  const list = [{ type_id: kill.victim.ship_type_id, quantity: 1 }];
  const walk = (items) => { for (const it of items || []) { list.push({ type_id: it.item_type_id, quantity: (it.quantity_dropped || 0) + (it.quantity_destroyed || 0), is_blueprint_copy: it.singleton === 2 }); walk(it.items); } };
  walk(kill.victim.items);
  return app.valuation.items(list);
}

// ---------- 请求 ----------
export function fetchZkill(path) {
  if (!SERVER.kb) return Promise.reject(new Error(NO_KB_MESSAGE));
  const hit = cache.get(path);
  if (hit && Date.now() - hit.at < CACHE_TTL) return Promise.resolve(hit.data);
  const job = queue.then(async () => {
    const again = cache.get(path);
    if (again && Date.now() - again.at < CACHE_TTL) return again.data;
    const wait = Math.max(0, lastRequest + MIN_GAP - Date.now());
    if (wait) await new Promise((r) => setTimeout(r, wait));
    lastRequest = Date.now();
    const res = await fetch(ZKILL + path);
    if (!res.ok) throw new Error('zKillboard ' + res.status);
    const text = await res.text();
    const data = text ? JSON.parse(text) : [];
    cache.set(path, { at: Date.now(), data });
    return data;
  });
  queue = job.catch(() => {});
  return job;
}

// ---------- 名称与星系信息 ----------
let mapData = null;
async function loadSystems() {
  if (!mapData) {
    mapData = fetch(SERVER.mapData).then((r) => r.json()).then((d) => {
      const regions = new Map(d.regions.map(([id, name]) => [id, name]));
      const systems = new Map(d.systems.map((s) => [s[0], { sec: s[5], region: regions.get(s[6]) || '', regionId: s[6], constId: s[7], nbr: [] }]));
      // 星门连接（gates 为 systems 数组下标对），供战场统计选择邻近星系
      for (const [a, b] of d.gates || []) {
        const sa = d.systems[a]?.[0], sb = d.systems[b]?.[0];
        if (sa && sb) { systems.get(sa).nbr.push(sb); systems.get(sb).nbr.push(sa); }
      }
      const factions = new Map(Object.entries(d.factions).map(([id, f]) => [Number(id), f.name]));
      const consts = new Map((d.constellations || []).map(([id, , region]) => [id, region]));   // 星座 → 星域
      return { systems, factions, consts };
    }).catch(() => ({ systems: new Map(), factions: new Map(), consts: new Map() }));
  }
  return mapData;
}

const names = new Map();       // 玩家角色/军团/联盟（原名）
const typeNames = new Map();
let systemTable = new Map();
let factionTable = new Map();   // NPC 阵营中文名（攻击者可能是阵营 NPC）
let constTable = new Map();     // 星座 → 星域

// 为击杀列表准备名称：官方中文（NPC、星系、物品）+ 玩家原名
export async function prepareKills(kills, { attackers = 'final' } = {}) {
  await app.loadNpcNames();
  const loaded = await loadSystems();
  systemTable = loaded.systems;
  factionTable = loaded.factions;
  const parties = new Set();
  const types = new Set();
  for (const k of kills) {
    const v = k.victim;
    [v.character_id, v.corporation_id, v.alliance_id].forEach((id) => id && parties.add(id));
    types.add(v.ship_type_id);
    const list = attackers === 'all' ? k.attackers : k.attackers.filter((a) => a.final_blow);
    for (const a of list) {
      [a.character_id, a.corporation_id, a.alliance_id].forEach((id) => id && parties.add(id));
      if (a.ship_type_id) types.add(a.ship_type_id);
      if (a.weapon_type_id) types.add(a.weapon_type_id);
    }
    if (attackers === 'all') collectItems(v.items || [], types);
  }
  const unknown = [...parties].filter((id) => !names.has(id) && !app.officialName(id) && !factionTable.has(id));
  if (unknown.length) {
    const named = await app.resolveNames(unknown);
    for (const [k, v] of named.names) names.set(k, v);
  }
  const missingTypes = [...types].filter((t) => t && !typeNames.has(t));
  if (missingTypes.length) {
    const resolved = await app.resolveTypeNames(missingTypes);
    for (const [k, v] of resolved) typeNames.set(k, v);
  }
}

function collectItems(items, types) {
  for (const it of items) {
    types.add(it.item_type_id);
    if (it.items) collectItems(it.items, types);
  }
}

// NPC 军团（1000000–1999999）与阵营在击杀记录页没有统计页，不加链接
const linkable = (kind, id) => id && (kind !== 'corporation' || id < 1000000 || id >= 2000000);
const partyLink = (kind, id, text) => {
  const label = app.esc(text ?? partyName(id));
  return linkable(kind, id) ? `<a class="kb-link" href="#kb/${kind}/${id}" data-kb-entity="${kind}:${id}" translate="no">${label}</a>` : label;
};

// 声望小标（已绑定角色的联系人，standings.js）：p 是击杀邮件里的受害者 / 攻击者
const stOf = (p) => ST.badge({ char: p?.character_id, corp: p?.corporation_id, alliance: p?.alliance_id });

const partyName = (id) => (id ? app.officialName(id) || factionTable.get(id) || names.get(id) || 'ID ' + id : '');
const typeName = (id) => typeNames.get(id) || 'Type ' + id;

// 供击杀记录页复用：确保星系安全等级 / 星域数据已加载
export async function ensureSystems() {
  await app.loadNpcNames();
  const loaded = await loadSystems();
  systemTable = loaded.systems;
  factionTable = loaded.factions;
  constTable = loaded.consts;
}

// 击杀记录页的地点统计页：星系所属星座 / 星域，星座所属星域与星系数，星域的星座数与星系数
export function placeInfo(kind, id) {
  if (kind === 'system') { const s = systemTable.get(id); return { constellation: s?.constId || null, region: s?.regionId || null }; }
  let systems = 0, consts = 0;
  if (kind === 'constellation') {
    for (const s of systemTable.values()) if (s.constId === id) systems++;
    return { region: constTable.get(id) || null, systems };
  }
  for (const s of systemTable.values()) if (s.regionId === id) systems++;
  for (const r of constTable.values()) if (r === id) consts++;
  return { constellations: consts, systems };
}

// 星门跳数 ≤ maxJumps 的邻近星系（不含自身），按跳数排序：[{ id, jumps }]
export function systemNeighbors(id, maxJumps = 1) {
  const seen = new Map([[id, 0]]);
  let frontier = [id];
  for (let j = 1; j <= maxJumps; j++) {
    const next = [];
    for (const s of frontier) for (const n of systemTable.get(s)?.nbr || []) if (!seen.has(n)) { seen.set(n, j); next.push(n); }
    frontier = next;
  }
  seen.delete(id);
  return [...seen].map(([sid, jumps]) => ({ id: sid, jumps }));
}

export function systemLabel(id) {
  const sys = systemTable.get(id);
  const name = app.officialName(id) || '星系 ' + id;
  if (!sys) return { name, sec: null, secText: '虫洞', color: '#9b7bd4', region: '' };
  const d = sys.sec > 0 && sys.sec < 0.05 ? 0.1 : Math.sign(sys.sec) * Math.round(Math.abs(sys.sec) * 10) / 10 || 0;   // 00 显示负数，与游戏一致
  const color = d >= 0.5 ? 'var(--buy-color)' : d > 0 ? 'var(--warning)' : 'var(--sell-color)';
  return { name, sec: d, secText: d.toFixed(1), color, region: sys.region };
}

function timeAgo(iso) {
  const diff = Date.now() - new Date(iso).getTime();
  if (diff < 3600e3) return Math.max(1, Math.floor(diff / 60e3)) + ' 分钟前';
  if (diff < 86400e3) return Math.floor(diff / 3600e3) + ' 小时前';
  if (diff < 86400e3 * 30) return Math.floor(diff / 86400e3) + ' 天前';
  return new Date(iso).toLocaleDateString('zh-CN');
}

// 击杀时间：两行同样格式，北京时间（UTC+8）与游戏内时间（EVE 时间 = UTC）
function killTime(iso) {
  const sec = Math.floor(Date.parse(iso) / 1000);
  if (!Number.isFinite(sec)) return '—';
  return `${fullIn(sec, 'cn')} <small class="kb-tz">UTC+8</small><br>${fullIn(sec, 'eve')} <small class="kb-tz">UTC</small>`;
}

function killTags(z) {
  const tags = [];
  if (z.solo) tags.push('<span class="kb-tag solo">单刷</span>');
  if (z.npc) tags.push('<span class="kb-tag npc">NPC</span>');
  if (z.awox) tags.push('<span class="kb-tag awox">误伤</span>');
  return tags.join('');
}

// ---------- 列表 ----------
// 表格行：me 为角色 ID 时标注「击杀 / 损失」
export function killTableHtml(kills, { me = null, showSide = false } = {}) {
  if (!kills.length) return '<p class="text-muted kb-empty">没有击杀记录</p>';
  const rows = kills.map((k) => {
    const v = k.victim;
    const fb = k.attackers.find((a) => a.final_blow) || k.attackers[0] || {};
    const sys = systemLabel(k.solar_system_id);
    const loss = me != null && (me instanceof Set ? me.has(v.character_id) : v.character_id === me);   // 全部角色：me 是一组角色
    return `<tr class="kb-row" data-kill="${k.killmail_id}" tabindex="0">
        ${showSide ? `<td class="kb-side"><span class="pill ${loss ? 'sell' : 'buy'}">${loss ? '损失' : '击杀'}</span></td>` : ''}
        <td class="kb-ship"><span class="kb-ship-inner"><img src="${img(`types/${v.ship_type_id}/icon`, 64)}" alt="" width="32" height="32" loading="lazy">
          <span><strong>${app.esc(typeName(v.ship_type_id))}</strong>${killTags(k.zkb)}</span></span></td>
        <td class="kb-party kb-victim-cell"><strong translate="no">${stOf(v)}${app.esc(partyName(v.character_id) || partyName(v.corporation_id))}</strong>
          <span class="cell-sub" translate="no">${app.esc(partyName(v.corporation_id))}${v.alliance_id ? ' · ' + app.esc(partyName(v.alliance_id)) : ''}</span></td>
        <td class="kb-party kb-final-cell"><strong${fb.character_id ? ' translate="no"' : ''}>${stOf(fb)}${app.esc(partyName(fb.character_id) || typeName(fb.ship_type_id))}</strong>
          <span class="cell-sub">${k.attackers.length} 名攻击者</span></td>
        <td class="kb-loc"><strong>${app.esc(sys.name)} <span style="color:${sys.color}">${sys.secText}</span></strong>
          <span class="cell-sub">${app.esc(sys.region)}</span></td>
        <td class="num kb-value"><strong>${app.formatISK(k.zkb.totalValue)}</strong><span class="cell-sub">${timeAgo(k.killmail_time)}</span></td>
      </tr>`;
  }).join('');
  return `<div class="table-scroll"><table class="pc-mini-table kb-table"><thead><tr>
      ${showSide ? '<th>类型</th>' : ''}<th>舰船</th><th>受害者</th><th>最后一击</th><th>地点</th><th class="num">价值</th>
    </tr></thead><tbody>${rows}</tbody></table></div>`;
}

// 紧凑列表（星图详情面板）
export function killCompactHtml(kills) {
  if (!kills.length) return '<p class="legend-empty">最近没有击杀记录</p>';
  return kills.map((k) => `<button class="kb-item" data-kill="${k.killmail_id}">
      <img src="${img(`types/${k.victim.ship_type_id}/icon`, 64)}" alt="" width="30" height="30" loading="lazy">
      <span class="kb-item-text"><strong>${app.esc(typeName(k.victim.ship_type_id))}</strong>
        <small translate="no">${stOf(k.victim)}${app.esc(partyName(k.victim.character_id) || partyName(k.victim.corporation_id))}</small></span>
      <span class="kb-item-meta"><b>${app.formatISK(k.zkb.totalValue)}</b><small>${timeAgo(k.killmail_time)}</small></span>
    </button>`).join('');
}

// 击杀记录服务（/api/kb/feed）的摘要行 → 列表要的样子（只有受害者和最后一击）；点开时按 ID 向服务读完整击杀（service）
export function fromServiceRows(rows, rowNames = {}) {
  for (const [k, v] of Object.entries(rowNames || {})) if (v) names.set(Number(k), v);
  return rows.map((r) => ({
    killmail_id: r.id, killmail_time: r.time, solar_system_id: r.system_id, service: true,
    victim: { ...r.victim, ship_type_id: r.ship_type_id },
    attackers: r.final ? [{ ...r.final, final_blow: true }] : [],
    zkb: { totalValue: r.value, solo: r.solo, npc: r.npc }
  }));
}

// 列表点击 → 详情；kills 用于按 ID 查找
export function bindKillClicks(container, kills, opts = {}) {
  const byId = new Map(kills.map((k) => [k.killmail_id, k]));
  const open = (el) => {
    const k = byId.get(Number(el.dataset.kill));
    if (k?.service) openServiceKill(k.killmail_id);
    else if (k) openKill(k, { focus: opts.focus });
  };
  container.addEventListener('click', (e) => { const el = e.target.closest('[data-kill]'); if (el && container.contains(el)) open(el); });
  container.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const el = e.target.closest('[data-kill]');
    if (el) open(el);
  });
}

// ---------- 详情 ----------
// ESI 物品栏位编号 → 装配分组
const SLOT_GROUPS = [
  ['high', '高槽', (f) => f >= 27 && f <= 34],
  ['mid', '中槽', (f) => f >= 19 && f <= 26],
  ['low', '低槽', (f) => f >= 11 && f <= 18],
  ['rig', '改装件', (f) => f >= 92 && f <= 99],
  ['sub', '子系统', (f) => f >= 125 && f <= 132],
  ['drone', '无人机舱', (f) => f === 87],
  ['fighter', '铁骑舰载机库', (f) => f === 158 || (f >= 159 && f <= 163)],
  ['implant', '植入体', (f) => f === 89],
  ['cargo', '货舱', (f) => f === 5],
  ['other', '其他舱室', () => true]
];

function slotGroup(flag) {
  return SLOT_GROUPS.find(([, , test]) => test(flag))[0];
}

let currentKill = null;
let shownKill = null;   // 弹窗中正在显示的击杀
let shownArgs = null;   // 重绘所需：{ kill, priceNote }

// options.priceNote：总价值的估值说明（单项按所选交易中心估值）
// options.load：异步加载击杀数据（先打开弹窗显示加载状态）
// options.focus：{ kind: 'character' | 'corporation' | 'alliance', id }——从某人 / 军团 / 联盟的页面点进来时，攻击者里属于它的行高亮
export async function openKill(kill, options = {}) {
  const token = {};
  currentKill = token;
  shownKill = null;
  shownArgs = null;
  const modal = $('killModal');
  const body = $('killBody');
  modal.hidden = false;
  $('killShare').hidden = true;
  $('killGame').hidden = true;
  body.innerHTML = skEntityHead() + skCards(3) + skTitle(12) + skRows(8, { img: 24 });
  try {
    if (options.load) ({ kill, prices: options.prices } = await options.load());
    if (currentKill !== token) return;
    const [val] = await Promise.all([killValuation(kill), prepareKills([kill], { attackers: 'all' })]);
    if (currentKill !== token) return;
    shownArgs = { kill, priceNote: options.priceNote, focus: options.focus || null };
    body.innerHTML = renderKill(kill, val, shownArgs.priceNote, shownArgs.focus);
    shownKill = kill;
    mountKillRadial(kill);
    $('killShare').hidden = false;
    $('killGame').hidden = !kill.zkb?.hash || !app.game?.mail;
    nearestOf(kill).then((near) => {
      const el = currentKill === token && body.querySelector('[data-kill-near]');
      if (el && near) { el.textContent = near.text; el.hidden = false; }
    });
  } catch (error) {
    if (currentKill === token) body.innerHTML = '<p class="text-muted kb-empty">击杀详情读取失败：' + app.esc(error.message) + '</p>';
    return;
  }
  $('killTitle').textContent = typeName(kill.victim.ship_type_id) + ' · 击杀详情';
}

// 打开击杀记录服务（/api/kb/）中的击杀：完整击杀邮件 + 逐项吉他中间价 / 卖价（按站点设置，星图弹幕等处使用）
const SERVICE_PRICE_NOTE_MID = IS_TQ ? '总价值、掉落与摧毁价值按吉他海4 最低卖价与最高收购价的中间值估算（缺一侧时取另一侧，均无时取全服均价）。'
  : `总价值、掉落与摧毁价值按${HUB.hub.name} 最低卖价与最高收购价的中间值估算（缺一侧时取另一侧，均无时取${SERVER.full}全服均价）。`;
// 站点设置「击杀估价按吉他卖价」打开时（modern-app kbPrice）
const servicePriceNote = () => (window.__kbPriceSell ? `总价值、掉落与摧毁价值按${IS_TQ ? '吉他海4' : HUB.hub.name} 最低卖价估算（没有卖单时取公开合同最低价或全服均价）。` : SERVICE_PRICE_NOTE_MID);
export function openServiceKill(id) {
  return openKill(null, { priceNote: servicePriceNote(), load: () => loadServiceKill(id) });
}
// 悬浮窗（float-detail.html）里的击杀详情：主页面生成整页内容推过去；valSrc 为切换的估值价格来源
export async function killDetail(id, valSrc = '') {
  if (valSrc) app.valuation.set(valSrc);
  const { kill } = await loadServiceKill(id);
  const [val] = await Promise.all([killValuation(kill), prepareKills([kill], { attackers: 'all' })]);
  return { title: typeName(kill.victim.ship_type_id) + ' · 击杀详情', html: renderKillFloat(kill, val, servicePriceNote(), valSrc ? 'fit' : 'attackers') };
}
async function loadServiceKill(id) {
  const res = await fetch('/api/kb/kill/' + id + (IS_TQ ? '' : '?server=' + SERVER.id));
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || '击杀记录服务 ' + res.status);
  for (const [k, v] of Object.entries(data.names || {})) if (v) names.set(Number(k), v);
  const km = data.killmail;
  const players = (km.attackers || []).filter((a) => a.character_id);
  return {
    kill: { ...km, zkb: { hash: data.hash, totalValue: data.value, droppedValue: data.dropped, destroyedValue: data.destroyed, solo: players.length === 1, npc: !players.length, awox: false, locationID: null, valueLabel: `${IS_TQ ? '吉他' : HUB.hub.name + ' '}${data.price_mode === 'sell' ? '卖价' : '中间价'}估值` } },
    prices: new Map(Object.entries(data.prices).map(([k, v]) => [Number(k), v]))
  };
}

// ---------- 击杀位置：最近的天体 ----------
// 击杀记录服务按击杀邮件里的坐标找星系内最近的星门 / 空间站 / 行星 / 卫星 / 小行星带 / 恒星（玩家建筑 ESI 查不到）
const nearCache = new Map();
function fmtDistance(m) {
  if (m < 1e3) return Math.round(m) + ' m';
  if (m < 1e9) return app.formatNumber(Math.round(m / 1e3)) + ' km';
  return (m / 1.495978707e11).toFixed(2) + ' AU';
}
function nearestLabel(n, sysName) {
  const rest = (n.rest || '').replace(/Moon/g, '卫星').replace(/Asteroid Belt/g, '小行星带');
  if (n.kind === 'stargate') return `星门（${n.dest ? systemLabel(n.dest).name : n.name}）`;
  if (n.kind === 'station') return app.officialName(n.id) || n.name;
  if (n.kind === 'sun') return '恒星';
  return rest ? `${sysName} ${rest}` : n.name;
}
export function nearestOf(kill) {
  const p = kill.victim.position;
  if (!p) return Promise.resolve(null);
  const id = kill.killmail_id;
  if (!nearCache.has(id)) {
    const q = new URLSearchParams({ system: kill.solar_system_id, x: p.x, y: p.y, z: p.z });
    if (!IS_TQ) q.set('server', SERVER.id);
    nearCache.set(id, fetch('/api/kb/locate?' + q).then((r) => (r.ok ? r.json() : null)).then((d) => {
      const n = d?.nearest;
      if (!n) return null;
      const label = nearestLabel(n, systemLabel(kill.solar_system_id).name);
      return { label, kind: n.kind, rest: n.rest || '', distance: fmtDistance(n.distance), text: `距 ${label}：${fmtDistance(n.distance)}` };
    }).catch(() => null));
  }
  return nearCache.get(id);
}

// ---------- 分享图片 ----------
// 装配槽位全部列出；无人机、货舱等其他舱室按价值取前 6 种
// full（「完整长图」）：全部物品（含集装箱里的东西）、全部攻击者、全部攻击方势力与舰船，图片按内容变长
const FIT_SLOTS = new Set(['high', 'mid', 'low', 'rig', 'sub']);
function killImageModel(k, val, near, full = false) {
  const v = k.victim, z = k.zkb, sys = systemLabel(k.solar_system_id);
  const mid = (t) => { const p = val.price(t) || {}; return p.sell && p.buy ? (p.sell + p.buy) / 2 : p.sell || p.buy || 0; };
  const groups = new Map(SLOT_GROUPS.map(([key, label]) => [key, { key, label, items: new Map(), count: 0 }]));
  const add = (gr, it) => {
    const qty = (it.quantity_dropped || 0) + (it.quantity_destroyed || 0);
    const key = it.item_type_id + (it.singleton === 2 ? ':bpc' : '');
    const row = gr.items.get(key) || gr.items.set(key, { type: it.item_type_id, qty: 0, dropped: 0, value: 0 }).get(key);
    row.qty += qty;
    row.dropped += it.quantity_dropped || 0;
    row.value += it.singleton === 2 ? 0 : mid(it.item_type_id) * qty;
    gr.count += qty;
    if (full) for (const sub of it.items || []) add(gr, sub);   // 集装箱里的东西算进同一个舱室
  };
  for (const it of v.items || []) add(groups.get(slotGroup(it.flag)), it);
  const total = k.attackers.reduce((s, a) => s + (a.damage_done || 0), 0) || 1;
  const atk = [...k.attackers].sort((a, b) => (b.damage_done || 0) - (a.damage_done || 0));
  const top = full ? atk : atk.slice(0, 10);
  const final = atk.find((a) => a.final_blow);
  if (final && !top.includes(final)) top[top.length - 1] = final;   // 最后一击总要列出
  const now = Math.floor(Date.now() / 1000);
  return {
    ship: typeName(v.ship_type_id), render: img(`types/${v.ship_type_id}/render`, 512),
    victim: {
      name: partyName(v.character_id || v.corporation_id), avatar: v.character_id ? img(`characters/${v.character_id}/portrait`, 128) : img(`corporations/${v.corporation_id}/logo`, 128),
      party: [v.character_id ? partyName(v.corporation_id) : '', partyName(v.alliance_id)].filter(Boolean).join(' · '),
      corpLogo: v.corporation_id ? img(`corporations/${v.corporation_id}/logo`, 128) : '',
      allianceLogo: v.alliance_id ? img(`alliances/${v.alliance_id}/logo`, 128) : ''
    },
    system: { name: sys.name, sec: sys.secText, level: sys.sec, region: sys.region },
    near: near?.text || '', station: k.zkb.locationID ? app.officialName(k.zkb.locationID) || '' : '',
    time: fullIn(Math.floor(Date.parse(k.killmail_time) / 1000), 'cn') + ' UTC+8',
    eveTime: fullIn(Math.floor(Date.parse(k.killmail_time) / 1000), 'eve') + ' UTC',
    attackerCount: k.attackers.length, damage: app.formatNumber(v.damage_taken || 0),
    tags: [z.solo && '单刷', z.npc && 'NPC', z.awox && '误伤'].filter(Boolean),
    value: app.formatISK(z.totalValue), dropped: app.formatISK(z.droppedValue), destroyed: app.formatISK(z.destroyedValue),
    dropShare: z.droppedValue + z.destroyedValue ? z.droppedValue / (z.droppedValue + z.destroyedValue) : 0,
    valueNote: z.valueLabel || '',
    // 船体单独一组放最前面（总价值里含船体，列表里也列出来）
    groups: [{ label: '船体', count: '', more: 0, items: [{ icon: img(`types/${v.ship_type_id}/icon`, 64), name: typeName(v.ship_type_id), qty: '1',
      value: mid(v.ship_type_id) ? app.formatISK(mid(v.ship_type_id)) : '', dropped: false, part: '' }] },
    ...[...groups.values()].filter((gr) => gr.items.size).map((gr) => {
      let rows = [...gr.items.values()];
      let more = 0;
      if (!FIT_SLOTS.has(gr.key)) { rows.sort((a, b) => b.value - a.value); if (!full) { more = Math.max(0, rows.length - 6); rows = rows.slice(0, 6); } }
      return {
        label: gr.label, count: app.formatNumber(gr.count), more,
        items: rows.map((r) => ({
          icon: img(`types/${r.type}/icon`, 64), name: typeName(r.type), qty: app.formatNumber(r.qty), value: r.value ? app.formatISK(r.value) : '',
          dropped: r.dropped && r.dropped === r.qty, part: r.dropped && r.dropped < r.qty ? '掉落 ' + app.formatNumber(r.dropped) : ''
        }))
      };
    })],
    attackers: top.map((a) => ({
      name: partyName(a.character_id) || (a.ship_type_id ? typeName(a.ship_type_id) : partyName(a.corporation_id || a.faction_id)),
      party: [a.corporation_id ? partyName(a.corporation_id) : partyName(a.faction_id), a.alliance_id ? partyName(a.alliance_id) : ''].filter(Boolean).join(' · '),
      avatar: a.character_id ? img(`characters/${a.character_id}/portrait`, 64) : a.corporation_id ? img(`corporations/${a.corporation_id}/logo`, 64)
        : a.faction_id ? img(`corporations/${a.faction_id}/logo`, 64) : img(`types/${a.ship_type_id}/icon`, 64),
      round: !!a.character_id, gear: attackerGear(a),
      final: !!a.final_blow, damage: app.formatNumber(a.damage_done || 0), pct: ((a.damage_done || 0) / total * 100).toFixed(1) + '%', share: (a.damage_done || 0) / total
    })),
    moreAttackers: Math.max(0, k.attackers.length - top.length),
    parties: attackerParties(k.attackers, total, full),
    ships: [...k.attackers.reduce((m, a) => (a.ship_type_id ? m.set(a.ship_type_id, (m.get(a.ship_type_id) || 0) + 1) : m), new Map())]
      .sort((a, b) => b[1] - a[1]).slice(0, full ? Infinity : 8).map(([t, n]) => ({ icon: img(`types/${t}/icon`, 64), name: typeName(t), count: n })),
    full,
    footer: `击杀 #${k.killmail_id}`,
    generated: '生成于 ' + fullIn(now, 'cn') + ' UTC+8'
  };
}

// 攻击者开的船和用的武器（武器和船相同时是 NPC / 建筑本身，不重复列；NPC 的名字就是船名，船也不重复列）
function attackerGear(a) {
  const out = [];
  if (a.ship_type_id && a.character_id) out.push({ icon: img(`types/${a.ship_type_id}/icon`, 64), name: typeName(a.ship_type_id) });
  if (a.weapon_type_id && a.weapon_type_id !== a.ship_type_id) out.push({ icon: img(`types/${a.weapon_type_id}/icon`, 64), name: typeName(a.weapon_type_id) });
  return out;
}

// 攻击方势力：按联盟（没有联盟按军团 / NPC 势力）合并，取伤害最多的 6 个（完整长图全部列出）
function attackerParties(list, total, full = false) {
  const m = new Map();
  for (const a of list) {
    const id = a.alliance_id || a.corporation_id || a.faction_id;
    if (!id) continue;
    const p = m.get(id) || m.set(id, { id, kind: a.alliance_id ? 'alliances' : 'corporations', pilots: 0, dmg: 0 }).get(id);
    p.pilots += 1;
    p.dmg += a.damage_done || 0;
  }
  return [...m.values()].sort((a, b) => b.dmg - a.dmg || b.pilots - a.pilots).slice(0, full ? Infinity : 6).map((p) => ({
    name: partyName(p.id), logo: img(`${p.kind}/${p.id}/logo`, 64), pilots: p.pilots + ' 名飞行员', share: p.dmg / total, pct: (p.dmg / total * 100).toFixed(1) + '%'
  }));
}

let shareModules = null;
function shareKill() {
  const args = shownArgs;
  if (!args) return;
  if (!shareModules) shareModules = Promise.all([import('./kb-card-image.js?v=13'), import('./share-image.js?v=11')]);
  shareModules.then(async ([{ renderKillImage }, { openShareModal, shareUrl }]) => {
    const [val, near] = await Promise.all([killValuation(args.kill), nearestOf(args.kill)]);
    const k = args.kill;
    // 二维码：有本站击杀记录服务的服务器扫码打开本站这条击杀
    const url = SERVER.kb ? shareUrl('#kb/kill/' + k.killmail_id) : null;
    const model = { ...killImageModel(k, val, near), url };
    let long = null;   // 完整长图的数据：第一次切过去时再整理
    openShareModal({
      title: '分享击杀图片', app,
      fileName: `击杀-${typeName(k.victim.ship_type_id)}-${k.killmail_id}.png`,
      // 默认精简（装配全列、其他舱室前 6 种、攻击者前 10 名）；切到「完整长图」列出全部掉落物、攻击者和他们的军团联盟
      toggle: { label: '完整长图', off: '精简', title: '列出全部物品、攻击者和攻击方军团联盟，图片会变长', suffix: '-完整' },
      render: (theme, opt) => renderKillImage(opt?.full ? (long ||= { ...killImageModel(k, val, near, true), url }) : model, theme),
      link: SERVER.kb ? () => `https://zkillboard.com/kill/${k.killmail_id}/` : SERVER.kbSite ? () => kbSiteLink('kill', k.killmail_id) : null
    });
  }).catch((error) => {
    shareModules = null;
    app.showToast('生成图片失败：' + error.message, 'error', 4000);
  });
}

// 在游戏里打开：ESI 在游戏客户端里新建一封邮件，正文是这条击杀的链接（点开就是游戏里的击杀报告），收件人是自己，不会发送。
// 链接写法和游戏里的一样：<a href="killReport:击杀ID:hash">；角色要在线、要有「游戏内操作」权限（modern-app 的 game.mail 里检查）
const mailEsc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function openInGame() {
  const k = shownKill, hash = k?.zkb?.hash;
  if (!hash || !app.game?.mail) return;
  const en = window.I18N?.lang === 'en';
  const v = k.victim;
  const who = names.get(v.character_id) || names.get(v.corporation_id) || '';
  const ship = typeName(v.ship_type_id);
  const sys = systemLabel(k.solar_system_id);
  const when = String(k.killmail_time || '').slice(0, 16).replace('T', ' ');
  const label = en ? `Kill: ${who ? who + ' ' : ''}(${ship})` : `击杀：${who}（${ship}）`;
  app.game.mail({
    subject: (en ? 'Kill report: ' : '击杀报告：') + ship + (who ? ' · ' + who : ''),
    body: `<font size="12" color="#bfffffff"><a href="killReport:${k.killmail_id}:${hash}">${mailEsc(label)}</a><br>${mailEsc(`${sys.name} ${sys.secText} · ${when} EVE`)}</font>`,
    okText: '已在游戏里打开新邮件：收件人是你自己，正文是这条击杀，没有发送'
  });
}

function closeKill() {
  $('killModal').hidden = true;
  currentKill = null;
  shownKill = null;
}

export function isKillOpen() {
  return !$('killModal').hidden;
}

export function closeKillModal() {
  closeKill();
}

// 舰船分组名 + 圆盘装配（装配数据约 480 KB，第一次打开击杀详情时加载，之后有缓存）
const radialCache = new Map();   // killmail_id -> { group, svg }
function mountKillRadial(kill) {
  if (!app.killRadial) return;
  const id = kill.killmail_id;
  const apply = (r) => {
    if (shownKill?.killmail_id !== id || !r) return;
    const g = $('killBody').querySelector('[data-kill-group]');
    if (g && r.group) { g.textContent = r.group; g.hidden = false; }
    const box = $('killBody').querySelector('[data-kill-radial]');
    if (box && r.svg) { box.innerHTML = `<div class="fit-radial kb-radial-svg">${r.svg}</div>`; box.hidden = false; box.closest('.kb-fit-wrap')?.classList.add('has-radial'); }
  };
  if (radialCache.has(id)) { apply(radialCache.get(id)); return; }
  app.killRadial(kill).then((r) => { radialCache.set(id, r); if (radialCache.size > 30) radialCache.delete(radialCache.keys().next().value); apply(r); }).catch(() => {});
}

function switchKillTab(tab) {
  $$('#killBody [data-kill-tab]').forEach((b) => b.classList.toggle('active', b.dataset.killTab === tab));
  $$('#killBody .kb-pane').forEach((p) => { p.hidden = p.dataset.pane !== tab; });
  if (tab === 'related' && shownKill) showRelated(shownKill);
}
const $$ = (sel) => document.querySelectorAll(sel);

// ---------- 相关击杀：同一星系前后 1 小时（和 zKillboard 的 Related 一样），一键生成现场还原报告（战场统计 + 战局复盘）----------
// 数据：击杀记录服务 /feed?system=，游标从这条击杀后 1 小时开始往前翻，翻到前 1 小时为止；
// 超出本站保存期的宁静服击杀由服务端转查 zKillboard（保存期内的不往下翻，免得白查 zKillboard）。
// 报告的时间段：从这条击杀往前后找，相邻两次击杀间隔不超过 15 分钟算同一场，前后各留 5 分钟
const REL_SPAN = 3600, REL_GAP = 900, REL_PAD = 300, REL_PAGES = 5, REL_KEEP_DAYS = 29;
const relatedCache = new Map();   // 击杀 ID -> Promise<{ t, kills, start, end }>
function loadRelated(kill) {
  const id = kill.killmail_id;
  if (relatedCache.has(id)) return relatedCache.get(id);
  const job = (async () => {
    const t = Math.floor(Date.parse(kill.killmail_time) / 1000), from = t - REL_SPAN;
    const old = from < Date.now() / 1000 - REL_KEEP_DAYS * 86400;
    const kills = [];
    let cursor = `${t + REL_SPAN + 1}:0`;
    for (let n = 0; n < REL_PAGES && cursor; n++) {
      const q = new URLSearchParams({ system: kill.solar_system_id, limit: 200, cursor });
      if (!IS_TQ) q.set('server', SERVER.id);
      if (window.__kbPriceSell) q.set('price', 'sell');
      const res = await fetch('/api/kb/feed?' + q);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error((typeof data.error === 'string' ? data.error : data.error?.message) || '击杀记录服务 ' + res.status);
      for (const [k, v] of Object.entries(data.names || {})) if (v) names.set(Number(k), v);
      const inside = data.kills.filter((k) => Date.parse(k.time) / 1000 >= from);
      kills.push(...inside);
      if (inside.length < data.kills.length || (String(data.cursor).startsWith('z:') && !old)) break;
      cursor = data.cursor;
    }
    kills.sort((a, b) => Date.parse(a.time) - Date.parse(b.time) || a.id - b.id);
    // 战场统计只算玩家击杀：时间段按玩家击杀（和这一条）连起来算，前后的 NPC 击杀不把时间段拉长
    const times = [...new Set([t, ...kills.filter((k) => !k.npc).map((k) => Date.parse(k.time) / 1000)])].sort((a, b) => a - b);
    let i = times.indexOf(t), j = i;
    while (i > 0 && times[i] - times[i - 1] <= REL_GAP) i--;
    while (j < times.length - 1 && times[j + 1] - times[j] <= REL_GAP) j++;
    const ships = [...new Set(kills.map((k) => k.ship_type_id))].filter((x) => x && !typeNames.has(x));
    if (ships.length) for (const [k, v] of await app.resolveTypeNames(ships)) typeNames.set(k, v);
    return { t, kills, start: times[i] - REL_PAD, end: times[j] + REL_PAD };
  })();
  relatedCache.set(id, job);
  job.catch(() => relatedCache.delete(id));
  if (relatedCache.size > 30) relatedCache.delete(relatedCache.keys().next().value);
  return job;
}

function showRelated(kill) {
  const box = $('killBody').querySelector('[data-kill-related]');
  if (!box || box.dataset.loaded === String(kill.killmail_id)) return;
  box.dataset.loaded = kill.killmail_id;
  box.innerHTML = '<p class="text-muted kb-empty">正在读取相关击杀…</p>';
  loadRelated(kill).then((r) => {
    if (shownKill !== kill) return;
    box.innerHTML = relatedHtml(kill, r);
    const tab = $('killBody').querySelector('[data-kill-tab="related"]');
    if (tab) tab.textContent = `相关击杀（${r.kills.length}）`;
  }, (error) => {
    if (shownKill !== kill) return;
    box.dataset.loaded = '';
    box.innerHTML = `<p class="text-muted kb-empty">相关击杀读取失败：${app.esc(error.message)}</p>`;
  });
}

function relatedHtml(kill, r) {
  const total = r.kills.reduce((s, k) => s + (k.value || 0), 0);
  const rows = r.kills.map((k) => {
    const sec = Date.parse(k.time) / 1000, d = Math.round(Math.abs(sec - r.t) / 60), cur = k.id === kill.killmail_id;
    const v = k.victim || {};
    const who = partyName(v.character_id || v.corporation_id);
    const org = v.character_id ? partyName(v.alliance_id || v.corporation_id) : partyName(v.alliance_id);
    return `<button type="button" class="kb-rel-row${cur ? ' is-current' : ''}" data-related-kill="${k.id}">
        <span class="kb-rel-time">${fullIn(sec, 'cn').slice(11, 16)}<small>${cur ? '当前' : `${sec < r.t ? '−' : '+'}${d} 分钟`}</small></span>
        <img src="${img(`types/${k.ship_type_id}/icon`, 32)}" alt="" width="28" height="28" loading="lazy">
        <span class="kb-rel-main"><b>${app.esc(typeName(k.ship_type_id))}${k.npc ? '<span class="kb-tag npc">NPC</span>' : ''}</b><small translate="no">${app.esc(who)}${org ? ' · ' + app.esc(org) : ''}</small></span>
        <span class="kb-rel-val">${app.formatISK(k.value)}</span>
      </button>`;
  }).join('');
  return `<div class="kb-rel-head">
      <div class="kb-rel-sum"><span>同星系前后 1 小时</span><span><b>${r.kills.length}</b> 次击杀</span><span><b>${app.formatISK(total)}</b> ISK</span></div>
      <a class="btn btn-primary btn-sm" href="#kb/br/${kill.solar_system_id}/${r.start}-${r.end}" data-kill-br title="按这场战斗的时间段打开战场统计：双方阵营、损失明细、战局复盘">生成现场还原报告</a>
    </div>
    ${rows ? `<div class="kb-rel-list">${rows}</div>` : '<p class="text-muted kb-empty">没有读到相关击杀</p>'}`;
}

function itemRows(items, val, depth = 0) {
  return items.map((it) => {
    const qty = (it.quantity_dropped || 0) + (it.quantity_destroyed || 0);
    const p = it.singleton === 2 ? {} : val.price(it.item_type_id);
    const cell = (x) => (x == null ? '—' : app.formatISK(x * qty));
    const dropped = it.quantity_dropped ? `<span class="kb-dropped">掉落 ${app.formatNumber(it.quantity_dropped)}</span>` : '';
    const destroyed = it.quantity_destroyed ? `<span class="kb-destroyed">摧毁 ${app.formatNumber(it.quantity_destroyed)}</span>` : '';
    return `<div class="kb-fit-item${it.quantity_dropped ? ' is-dropped' : ''}" style="padding-left:${8 + depth * 18}px">
        <img src="${img(`types/${it.item_type_id}/icon`, 32)}" alt="" width="24" height="24" loading="lazy">
        <span class="kb-fit-name">${app.esc(typeName(it.item_type_id))}</span>
        <span class="kb-fit-qty">${dropped}${destroyed}</span>
        <span class="kb-fit-value" title="最低卖价">${cell(p.sell)}</span><span class="kb-fit-value is-buy" title="最高收购价">${cell(p.buy)}</span>
      </div>` + (it.items ? itemRows(it.items, val, depth + 1) : '');
  }).join('');
}

// 装配分组
function fitGroups(v, val) {
  const groups = new Map(SLOT_GROUPS.map(([key, label]) => [key, { label, items: [] }]));
  for (const it of v.items || []) groups.get(slotGroup(it.flag)).items.push(it);
  return [...groups.values()].filter((g) => g.items.length).map((g) =>
    `<section class="kb-fit-group"><h5>${g.label}<span>${g.items.length}</span></h5>${itemRows(g.items, val)}</section>`).join('')
    || '<p class="text-muted">没有物品</p>';
}

// 悬浮窗里的击杀详情（窄窗口）：头部压成几行，先看攻击者——哪些军团 / 联盟、开什么船、每个人的伤害；装配与物品放第二个标签。
// tab：先显示哪个标签（换估值来源是在装配标签里换的，重新生成后还停在装配）
function renderKillFloat(k, val, priceNote, tab = 'attackers') {
  const v = k.victim, z = k.zkb, sys = systemLabel(k.solar_system_id);
  const n = k.attackers.length;
  const count = (key) => {
    const m = new Map();
    for (const a of k.attackers) { const x = key(a); if (x) m.set(x, (m.get(x) || 0) + 1); }
    return [...m].sort((a, b) => b[1] - a[1]);
  };
  const orgs = count((a) => (a.alliance_id ? 'alliance:' + a.alliance_id : a.corporation_id ? 'corporation:' + a.corporation_id : a.faction_id ? 'faction:' + a.faction_id : ''));
  const ships = count((a) => a.ship_type_id || 0);
  const more = (list, max) => (list.length > max ? `<span class="kbf-more">+${list.length - max}</span>` : '');
  const orgChip = ([key, c]) => {
    const [kind, id] = key.split(':');
    const logo = `<img src="${img(`${kind === 'alliance' ? 'alliances' : 'corporations'}/${id}/logo`, 32)}" alt="" width="16" height="16" loading="lazy">`;
    return `<span class="kbf-chip">${logo}${kind === 'faction' ? app.esc(partyName(Number(id))) : partyLink(kind, Number(id))}<b>×${c}</b></span>`;
  };
  const shipChip = ([t, c]) => `<span class="kbf-chip"><img src="${img(`types/${t}/icon`, 32)}" alt="" width="18" height="18" loading="lazy"><span translate="no">${app.esc(typeName(t))}</span><b>×${c}</b></span>`;
  const sec = Math.floor(Date.parse(k.killmail_time) / 1000);
  const link = SERVER.kb ? `<a class="btn btn-ghost btn-sm" href="https://zkillboard.com/kill/${k.killmail_id}/" target="_blank" rel="noopener">在 zKillboard 查看 ↗</a>`
    : SERVER.kbSite ? `<a class="btn btn-ghost btn-sm" href="${kbSiteLink('kill', k.killmail_id)}" target="_blank" rel="noopener">在${app.esc(SERVER.kbSite.name)}查看 ↗</a>` : '';
  const on = (t) => (t === tab ? ' class="active"' : '');
  return `<div class="kbf">
    <div class="kbf-head">
      <img class="kbf-ship" src="${img(`types/${v.ship_type_id}/icon`, 64)}" alt="" width="44" height="44">
      <div class="kbf-who">
        <b>${stOf(v)}${v.character_id ? partyLink('character', v.character_id) : partyLink('corporation', v.corporation_id)}</b>
        <small>${v.character_id && v.corporation_id ? partyLink('corporation', v.corporation_id) : ''}${v.alliance_id ? `${v.character_id ? ' · ' : ''}${partyLink('alliance', v.alliance_id)}` : ''}</small>
      </div>
      <div class="kbf-val"><b>${app.formatISK(z.totalValue)}</b><small>ISK</small></div>
    </div>
    <div class="kbf-facts">
      <span>${app.esc(sys.name)} <b style="color:${sys.color}">${sys.secText}</b>${sys.region ? ' · ' + app.esc(sys.region) : ''}</span>
      <span>${timeAgo(k.killmail_time)}${Number.isFinite(sec) ? ` · ${fullIn(sec, 'cn')} <small class="kb-tz">UTC+8</small>` : ''}</span>
      ${killTags(z) ? `<span class="kb-tags">${killTags(z)}</span>` : ''}
    </div>
    <div class="kbf-sum">
      <div class="kbf-row"><em>攻击者 ${n}</em>${orgs.slice(0, 4).map(orgChip).join('')}${more(orgs, 4)}</div>
      ${ships.length ? `<div class="kbf-row"><em>舰船</em>${ships.slice(0, 5).map(shipChip).join('')}${more(ships, 5)}</div>` : ''}
    </div>
    <div class="segmented kb-tabs">
      <button data-kill-tab="attackers"${on('attackers')}>攻击者（${n}）</button>
      <button data-kill-tab="fit"${on('fit')}>装配与物品</button>
    </div>
    <div class="kb-pane" data-pane="attackers"${tab === 'attackers' ? '' : ' hidden'}>${attackerRows(k)}</div>
    <div class="kb-pane" data-pane="fit"${tab === 'fit' ? '' : ' hidden'}>
      <div class="kbf-values">
        <div class="kb-split"><span class="kb-dropped">掉落 ${app.formatISK(z.droppedValue)}</span><span class="kb-destroyed">摧毁 ${app.formatISK(z.destroyedValue)}</span></div>
        <div class="kb-hubval">${app.valuation.select('data-val-src', val.region)}
          <span class="kb-hubval-row"><span>最低卖价 <b>${app.formatISK(val.sell)}</b></span><span>最高收价 <b>${app.formatISK(val.buy)}</b></span></span></div>
        ${z.valueLabel ? `<span class="kb-value-note">${app.esc(z.valueLabel)}</span>` : ''}
      </div>
      <div class="kb-fit-list"><div class="kb-fit-cols"><span>最低卖价</span><span>最高收价</span></div>${fitGroups(v, val)}<p class="valuation-note" title="${app.esc(priceNote || (SERVER.kb ? '总价值为 zKillboard 估值' : '总价值按 ESI 全服均价估算'))}">按${app.esc(val.region.hub.name)}估值</p></div>
      <div class="kbf-actions">${link}${app.openKillFit ? '<button class="btn btn-primary btn-sm" data-kill-fit title="在模拟装配中打开这艘船与击杀时的装配">去装配页查看</button>' : ''}</div>
    </div>
  </div>`;
}

// 攻击者列表（最后一击在前，其余按伤害）
function attackerRows(k, isFocus = () => false) {
  const total = k.attackers.reduce((s, a) => s + (a.damage_done || 0), 0) || 1;
  return [...k.attackers].sort((a, b) => (b.final_blow - a.final_blow) || (b.damage_done - a.damage_done)).map((a) => {
    const avatar = a.character_id ? img(`characters/${a.character_id}/portrait`, 64)
      : a.corporation_id ? img(`corporations/${a.corporation_id}/logo`, 64)
        : a.faction_id ? img(`corporations/${a.faction_id}/logo`, 64) : img(`types/${a.ship_type_id}/icon`, 64);
    const who = partyName(a.character_id) || (a.ship_type_id ? typeName(a.ship_type_id) : partyName(a.corporation_id || a.faction_id));
    const pct = (a.damage_done || 0) / total * 100;
    const logo = (kind, id) => `<img class="kb-party-logo" src="${img(`${kind}/${id}/logo`, 32)}" alt="" width="16" height="16" loading="lazy">`;
    const mine = isFocus(a);
    return `<div class="kb-attacker${a.final_blow ? ' final' : ''}${mine ? ' is-focus' : ''}">
        <img class="kb-avatar" src="${avatar}" alt="" width="36" height="36" loading="lazy">
        <div class="kb-attacker-main">
          <strong>${stOf(a)}${a.character_id ? partyLink('character', a.character_id, who) : app.esc(who)}${a.final_blow ? '<span class="kb-tag final">最后一击</span>' : ''}${mine ? '<span class="kb-tag focus">当前查看</span>' : ''}</strong>
          <small class="kb-attacker-party">${a.corporation_id ? `<span>${logo('corporations', a.corporation_id)}${partyLink('corporation', a.corporation_id)}</span>` : a.faction_id ? `<span>${logo('corporations', a.faction_id)}${app.esc(partyName(a.faction_id))}</span>` : ''}${a.alliance_id ? `<span>${logo('alliances', a.alliance_id)}${partyLink('alliance', a.alliance_id)}</span>` : ''}</small>
          <div class="kb-dmg"><i style="width:${pct.toFixed(1)}%"></i></div>
        </div>
        <div class="kb-attacker-gear">
          ${a.ship_type_id ? `<img src="${img(`types/${a.ship_type_id}/icon`, 32)}" title="${app.esc(typeName(a.ship_type_id))}" alt="" width="26" height="26" loading="lazy">` : ''}
          ${a.weapon_type_id && a.weapon_type_id !== a.ship_type_id ? `<img src="${img(`types/${a.weapon_type_id}/icon`, 32)}" title="${app.esc(typeName(a.weapon_type_id))}" alt="" width="26" height="26" loading="lazy">` : ''}
        </div>
        <div class="kb-attacker-dmg"><b>${app.formatNumber(a.damage_done)}</b><small>${pct.toFixed(1)}%</small></div>
      </div>`;
  }).join('');
}

function renderKill(k, val, priceNote, focus = null) {
  const isFocus = (a) => Boolean(focus?.id && (focus.id instanceof Set ? focus.id.has(a[focus.kind + '_id']) : a[focus.kind + '_id'] === focus.id));
  const v = k.victim;
  const z = k.zkb;
  const sys = systemLabel(k.solar_system_id);
  const station = z.locationID && app.officialName(z.locationID);

  const fit = fitGroups(v, val);
  const attackers = attackerRows(k, isFocus);

  return `
    <div class="kb-head">
      <div class="kb-ship-col">
        <div class="kb-ship-render"><img src="${img(`types/${v.ship_type_id}/render`, 256)}" alt="" width="128" height="128"></div>
        <div class="kb-ship-actions">
          ${SERVER.kb ? `<a class="btn btn-ghost" href="https://zkillboard.com/kill/${k.killmail_id}/" target="_blank" rel="noopener">在 zKillboard 查看 ↗</a>`
            : SERVER.kbSite ? `<a class="btn btn-ghost" href="${kbSiteLink('kill', k.killmail_id)}" target="_blank" rel="noopener">在${app.esc(SERVER.kbSite.name)}查看 ↗</a>` : ''}
        </div>
      </div>
      <div class="kb-victim">
        <div class="kb-victim-line">
          ${v.character_id ? `<img class="kb-avatar lg" src="${img(`characters/${v.character_id}/portrait`, 128)}" alt="" width="56" height="56">` : ''}
          <div>
            <h4>${stOf(v)}${v.character_id ? partyLink('character', v.character_id) : partyLink('corporation', v.corporation_id)}</h4>
            <p>${v.corporation_id ? `<img src="${img(`corporations/${v.corporation_id}/logo`, 32)}" alt="" width="16" height="16">${partyLink('corporation', v.corporation_id)}` : ''}
               ${v.alliance_id ? ` · <img src="${img(`alliances/${v.alliance_id}/logo`, 32)}" alt="" width="16" height="16">${partyLink('alliance', v.alliance_id)}` : ''}</p>
          </div>
        </div>
        <div class="kb-facts">
          <span><em>舰船</em>${app.esc(typeName(v.ship_type_id))}<small class="kb-ship-group" data-kill-group hidden></small></span>
          <span><em>地点</em>${app.esc(sys.name)} <b style="color:${sys.color}">${sys.secText}</b>${sys.region ? ' · ' + app.esc(sys.region) : ''}${station ? '<br><small>' + app.esc(station) + '</small>' : ''}<small class="kb-near" data-kill-near hidden></small></span>
          <span><em>时间</em>${killTime(k.killmail_time)}</span>
          <span><em>伤害</em>${app.formatNumber(v.damage_taken)} · ${k.attackers.length} 名攻击者</span>
        </div>
        <div class="kb-tags">${killTags(z)}</div>
      </div>
      <div class="kb-values">
        <div class="kb-total"><span>总价值</span><strong>${app.formatISK(z.totalValue)}<small>ISK</small></strong></div>
        <div class="kb-split"><span class="kb-dropped">掉落 ${app.formatISK(z.droppedValue)}</span><span class="kb-destroyed">摧毁 ${app.formatISK(z.destroyedValue)}</span></div>
        <div class="kb-hubval">${app.valuation.select('data-val-src', val.region)}
          <span class="kb-hubval-row"><span>最低卖价 <b>${app.formatISK(val.sell)}</b></span><span>最高收价 <b>${app.formatISK(val.buy)}</b></span></span></div>
        ${k.zkb.valueLabel ? `<span class="kb-value-note">${app.esc(k.zkb.valueLabel)}</span>` : ''}
        ${app.openKillFit ? '<div class="kb-fit-cta"><button class="btn btn-primary" data-kill-fit title="在模拟装配中打开这艘船与击杀时的装配">去装配页查看</button></div>' : ''}
      </div>
    </div>
    <div class="segmented kb-tabs">
      <button data-kill-tab="fit" class="active">装配与物品</button>
      <button data-kill-tab="attackers">攻击者（${k.attackers.length}）${focus && k.attackers.some(isFocus) ? '<span class="kb-tab-dot" title="当前查看的在攻击者里"></span>' : ''}</button>
      <button data-kill-tab="related" title="同一星系前后 1 小时内的击杀，可生成现场还原报告">相关击杀</button>
    </div>
    <div class="kb-pane" data-pane="fit"><div class="kb-fit-wrap"><div class="kb-radial" data-kill-radial hidden></div><div class="kb-fit-list"><div class="kb-fit-cols"><span>最低卖价</span><span>最高收价</span></div>${fit}<p class="valuation-note" title="${app.esc(priceNote || (SERVER.kb ? '总价值为 zKillboard 估值' : '总价值按 ESI 全服均价估算'))}">按${app.esc(val.region.hub.name)}估值</p></div></div></div>
    <div class="kb-pane" data-pane="attackers" hidden>${attackers}</div>
    <div class="kb-pane" data-pane="related" hidden><div class="kb-rel" data-kill-related></div></div>`;
}

// ---------- 常用装配（舰船近期损失统计）----------
// 返回每个槽位分组中出现频率最高的模块及其使用比例
export function commonFit(kills, top = 6) {
  const result = [];
  for (const [key, label] of SLOT_GROUPS.filter(([k]) => ['high', 'mid', 'low', 'rig', 'sub', 'drone'].includes(k))) {
    const counts = new Map();
    for (const k of kills) {
      const seen = new Set();
      for (const it of k.victim.items || []) if (slotGroup(it.flag) === key) seen.add(it.item_type_id);
      for (const t of seen) counts.set(t, (counts.get(t) || 0) + 1);
    }
    if (!counts.size) continue;
    const list = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, top);
    result.push({ key, label, list: list.map(([type, n]) => ({ type, share: n / kills.length })) });
  }
  return result;
}

export async function prepareFitNames(kills) {
  const types = new Set();
  for (const k of kills) collectItems(k.victim.items || [], types);
  const missing = [...types].filter((t) => !typeNames.has(t));
  if (missing.length) {
    const resolved = await app.resolveTypeNames(missing);
    for (const [k, v] of resolved) typeNames.set(k, v);
  }
}

export function commonFitHtml(groups) {
  if (!groups.length) return '';
  return '<div class="kb-common">' + groups.map((g) => `<section><h5>${g.label}</h5>` + g.list.map(({ type, share }) =>
    `<div class="kb-common-row"><img src="${img(`types/${type}/icon`, 32)}" alt="" width="22" height="22" loading="lazy">
      <span>${app.esc(typeName(type))}</span><i style="--w:${(share * 100).toFixed(0)}%"></i><b>${(share * 100).toFixed(0)}%</b></div>`).join('') +
    '</section>').join('') + '</div>';
}
