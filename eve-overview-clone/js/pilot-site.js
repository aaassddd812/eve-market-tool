// ===== 驾驶模拟 · 场景（死亡空间复合体、深渊）=====
// 场景定义在 pilot-sites.js（房间、建筑、加速门 / 导管、每波刷怪和触发条件，按社区攻略整理），
// NPC 属性在 npc-data.json（tools/build-npc-data.mjs 从 SDE 抽），NPC → 战斗单位在 sim-npc.js。
// 房间（口袋）：各在一个远处的独立网格上（死亡空间沿 +y 每隔 ROOM_GAP 一个；深渊每个房间离得更远、没有天体）。
//   进房间 = 落地（死亡空间：加速门跃迁；深渊：导管瞬移）。房间里的建筑也是 NPC 单位（不动），加速门 / 导管是天体（cel）。
// 触发（wave.on）：'enter' 进房间就刷；{ clear: 波次 } 那一波全灭；{ kill: 建筑 } 某个建筑被打掉；{ near: 建筑或门, d: 米 } 靠近；
//   { t: 秒 } 进房间后多久；{ after: 波次, t: 秒 } 某一波刷出后多久。门可以带 lock（同样的条件，满足前激活不了）。
// 加速门：2,500 m 内右键「激活加速门」，不用对准、直接跃迁到下一个房间（客户端 Activate Gate；距离限制是游戏里的 2,500 m）。
//   门可限制舰船（ships：允许的舰船分组 ID），不合规的船激活失败（客户端提示「你的舰船不能使用这个加速门」）。
// 深渊：计时 20 分钟（到点舰船被摧毁）、每个房间有边界（出界受伤）、天气（玩家和 NPC 都受影响）、导管 2,500 m 内激活；
//   最后一个房间的起源导管把你送回普通空间 = 完成。
import { SITES } from './pilot-sites.js?v=7';
import { npcUnit } from './sim-npc.js?v=7';
import { GRID } from './sim-engine.js?v=v52';

let H = null;   // 钩子：{ S, ctx, esc, tr, log(text, kind), msg(text), finish(won, text), FE }
export function initSite(hooks) { H = hooks; }
export const siteList = () => SITES;
export const siteById = (id) => SITES.find((s) => s.id === id) || null;

const AU = 149597870700;
const ROOM_GAP = 2 * AU;        // 死亡空间：房间间距
const ABYSS_GAP = 1e10;         // 深渊：房间间距（瞬移过去，远一点免得互相在一个网格里）
const GATE_RANGE = 2500;        // 激活加速门 / 导管的距离
const ACCEL_GATE = 366;         // 加速轨道组
const KM = 1000;

// ---------- NPC 数据 ----------
let ND = null, ndP = null;
export const loadNpcData = () => (ndP ||= fetch('npc-data.json?v=5').then((r) => (r.ok ? r.json() : null)).catch(() => null).then((d) => {
  ND = d;
  // NPC 类型挂进装配数据的类型表：名字、总览图标（按组）、过滤、选中物体窗口都照舰船那套走
  const types = H.ctx.data?.types;
  if (d && types) for (const [k, n] of Object.entries(d.npc)) {
    const id = Number(k);
    if (types.has(id)) continue;
    types.set(id, { id, name: n.n[0], en: n.n[1], group: n.g, category: 11, market: 0, meta: 0, attrs: new Map(Object.entries(n.a).map(([a, v]) => [Number(a), v])), effects: [], dflt: 0, slot: null, turret: false, launcher: false, activatable: false, overloadable: false, skills: [], npc: true });
  }
  return d;
}));
// ---------- 深渊战利品（abyss-loot.json：Abyssal.Space 实跑，每趟各房间的贮藏 / 节点 + 整趟拿到的东西）----------
let LD = null, ldLoad = null;
export const loadLoot = () => (ldLoad ||= fetch('abyss-loot.json?v=2').then((r) => (r.ok ? r.json() : null)).catch(() => null).then((d) => (LD = d)));
export const lootItem = (t) => LD?.items?.[t] || null;   // [中文名, 英文名, 体积, 组中文, 组英文]
// 抽一趟：同等级同天气的实跑；这个天气记录太少（< 5 趟）就用同等级全部天气
const LOOT_MIN = 5;
function lootRun(tier, wx) {
  const all = LD?.tiers?.[tier];
  if (!all?.length) return null;
  const same = all.filter((r) => r.w === wx);
  return { run: pick(same.length >= LOOT_MIN ? same : all), anyWx: same.length < LOOT_MIN, n: same.length >= LOOT_MIN ? same.length : all.length };
}
export const lootStat = (tier, wx) => { const all = LD?.tiers?.[tier] || []; const same = all.filter((r) => r.w === wx).length; return { all: all.length, same }; };
export const lootReady = () => Boolean(LD);
const EN = () => window.I18N?.lang === 'en';
const L = (o, k = 'name') => (EN() && o[k + 'En'] != null ? o[k + 'En'] : EN() && k === 'name' && o.en ? o.en : o[k]);   // 场景、门的英文名
// 层：死亡空间第 0 层是入口（只有入口加速轨道），进去是第 1 层、第 2 层…；深渊从第 1 层开始（客户端「空间层」）
const layerNo = (st, k) => (st.abyss ? k + 1 : k);
const roomName = (st, k) => (!st.abyss && st.rooms[k]?.def.entry ? (EN() ? 'Entrance' : '入口') : EN() ? `Pocket ${layerNo(st, k)}` : `第 ${layerNo(st, k)} 层`);
const layerCount = (def) => def.rooms.filter((r) => !r.entry).length;
const npcTypeName = (id) => H.ctx.data.types.get(id)?.name || npcName(id);
const npcName = (id) => { const n = ND?.npc?.[id]; return n ? (window.I18N?.lang === 'en' ? n.n[1] : n.n[0]) : String(id); };
export const dungeonInfo = (id) => ND?.dun?.[id] || null;

// 天气对 NPC：天气的加成（PostPercent）直接改 NPC 自己的属性（炮台射程在 NPC 身上，所以模块上的加成也算到它自己）
function withEnv(n, envIds) {
  if (!envIds?.length) return n;
  const a = { ...n.a };
  for (const id of envIds) {
    const e = H.ctx.data.env?.get(id), seen = new Set();
    // 同一个属性可能既作用在船上又作用在模块上（比如暗物质的射程：船 + 炮台），NPC 只有一份属性，只算一次
    for (const [, , attr, op, value] of e?.mods || []) if (op === 6 && attr in a && !seen.has(attr)) { seen.add(attr); a[attr] = a[attr] * (1 + value / 100); }
  }
  return { ...n, a };
}
const rowCache = new Map();
function npcRow(type, envIds) {
  const k = type + '|' + (envIds || []).join(',');
  if (!rowCache.has(k)) {
    const n = ND?.npc?.[type];
    if (!n) return null;
    const unit = npcUnit({ id: type, ...withEnv(n, envIds) }, ND.msl);
    rowCache.set(k, { id: 'n' + type, ship: type, label: npcName(type), unit, npc: true });
  }
  return rowCache.get(k);
}

// 刷 NPC：自由无人机护卫舰（深渊 Tessella / Vila Swarmer）记下来，异常自动装置抑制器会打它们（EVE Uni：打导弹、无人机和自由无人机护卫舰）
function deployNpc(side, row, count, pos) {
  const { S } = H;
  const n0 = S.b.units.length;
  S.b.deploy(side, { rows: [{ row, count }], pos, mode: 'here', name: row.label });
  const units = S.b.units.slice(n0), n = ND?.npc?.[row.ship];
  if (n?.g === 1997 && /Tessella|Swarmer/.test(n.n[1])) for (const u of units) u.droneFrig = true;
  return units;
}

// ---------- 进场 ----------
// 场景状态 S.site：{ def, room（当前房间序号）, rooms: [{ pos, entered, t0, waves: Map(key → { units, at }), objs: Map(key → 单位或天体序号), done }], t0（开始时间）, end }
// 深渊：每个等级一个场景（pool = 这个等级的刷怪池），开纤维时随机出这一趟的 3 个房间、天气强度、星空、气云 / 塔
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const randInt = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
// 按权重抽：w[k] = 第 k 项的权重
const pickW = (w) => { let r = Math.random() * w.reduce((a, b) => a + b, 0); for (let k = 0; k < w.length; k++) if ((r -= w[k]) < 0) return k; return w.length - 1; };
// 实测统计的房间（T6，parts）：主体每个 NPC 按实测数量频率抽，总数要落在实测范围里、并且有这类房间的标志舰；护卫按实测概率整组出现
function rollParts(sp) {
  const out = [];
  // 实测主体数量下限可以是 0（那些房间只有护卫）：主体抽到 0、护卫也没出现就是空房间，真实口袋不会这样，重抽
  for (let tries = 0; tries < 30 && !out.length; tries++) sp.parts.forEach((pt, pi) => {
    if (pi && Math.random() >= pt.p) return;
    let n = null;
    for (let k = 0; k < 60; k++) {
      const c = pt.g.map(([, h]) => pickW(h));
      const tot = c.reduce((a, b) => a + b, 0);
      if (tot >= pt.tot[0] && tot <= pt.tot[1] && (!pt.need?.length || pt.g.some(([t], i) => c[i] && pt.need.includes(t)))) { n = c; break; }
      if (!n && tot) n = c;   // 一直不满足就用最后一次有船的
    }
    pt.g.forEach(([t], i) => { if (n?.[i]) out.push([t, n[i]]); });
  });
  return layout(out.map(([t, c]) => [[[t, c]]]));
}
// 一组一波，绕导管一圈摆开：list = [[npcs, opt?]]；pre = 波次 key 前缀（作弊追加的波次用别的前缀，免得和原来的重名）
function layout(list, pre = 'w') {
  return list.map(([npcs, opt], gi) => {
    const a = 2 * Math.PI * gi / list.length + 0.4;
    return { key: pre + gi, on: 'enter', at: [Math.round(Math.sin(a) * 40) / 10, 0, 25 + Math.round(Math.cos(a) * 40) / 10], npcs, ...(opt ? { opt: true } : {}) };
  });
}
// 作弊自选数量：fix = { NPC 类型: 艘数 }，写了的照写的（0 = 不要），没写的照抽到的
function fixWaves(waves, fix) {
  const set = Object.entries(fix || {}).map(([t, c]) => [Number(t), Math.max(0, Math.min(50, Math.round(Number(c)) || 0))]).filter(([t]) => t);
  if (!set.length) return waves;
  const has = new Set(set.map(([t]) => t));
  const list = waves.map((w) => [w.npcs.filter(([t]) => !has.has(t)), w.opt]).filter(([n]) => n.length);
  for (const [t, c] of set) if (c > 0) list.push([[[t, c]]]);
  return layout(list);
}
function rollRoom(sp) {
  if (sp.parts) return rollParts(sp);
  const n = sp.g.map(([a, b]) => randInt(a, b));
  // 资料写了「每房最多几艘」的：超了就从能减的组里随机减
  const cap = sp.max || Infinity;
  for (let tot = n.reduce((x, y, i) => x + (sp.g[i][3] ? 0 : y), 0); tot > cap; tot--) {
    const can = n.map((c, i) => (c > sp.g[i][0] && !sp.g[i][3] ? i : -1)).filter((i) => i >= 0);
    if (!can.length) break;
    n[pick(can)]--;
  }
  // 一艘都没抽到：随便一组给 1 艘
  if (!n.some((c, i) => c && !sp.g[i][3])) { const i = pick(sp.g.map((g, i) => (g[3] ? -1 : i)).filter((i) => i >= 0)); n[i] = 1; }
  const waves = [];
  sp.g.forEach(([, , ids, opt], gi) => {
    if (!n[gi]) return;
    const m = new Map();
    for (let k = 0; k < n[gi]; k++) { const t = pick(ids); m.set(t, (m.get(t) || 0) + 1); }
    const a = 2 * Math.PI * gi / sp.g.length + 0.4;
    waves.push({ key: 'w' + gi, on: 'enter', at: [Math.round(Math.sin(a) * 40) / 10, 0, 25 + Math.round(Math.cos(a) * 40) / 10], npcs: [...m], ...(opt ? { opt: true } : {}) });
  });
  return waves;
}
// 组合里所有 NPC（设置页作弊列数量用）：[[类型, 实测数量范围文字]]
function spTypes(sp) {
  const out = new Map();
  const txt = (lo, hi) => (lo === hi ? String(hi) : `${lo}-${hi}`);
  // 护卫整组按概率出现，主体里的 NPC 实测有 0 艘的时候：下限都是 0
  if (sp.parts) sp.parts.forEach((pt, pi) => pt.g.forEach(([t, h]) => { const ks = h.map((v, k) => (v ? k : -1)).filter((k) => k > 0); if (!out.has(t) && ks.length) out.set(t, txt(pi || h[0] ? 0 : ks[0], ks[ks.length - 1])); }));
  else sp.g.forEach(([a, b, ids]) => { for (const t of new Set(ids)) if (!out.has(t)) out.set(t, `0-${b}`); });
  return [...out];
}
// gm（开了作弊才有）：{ lv: 天气强度序号（-1 随机）, rooms: [{ sp: 组合 id（空 = 随机）, n: { NPC 类型: 艘数 } }] }
export function siteInstance(def, wxName, gm = null) {
  if (!def?.pool) return def;
  // 没选过天气时用设置卡上默认高亮的那个（第一个），别随机（以前卡上亮电子、进去却随机成别的）
  const wx = def.wx[wxName] || def.wx[Object.keys(def.wx)[0]];
  const li = gm?.lv >= 0 && gm.lv < wx.b.length ? gm.lv : randInt(0, wx.b.length - 1);
  const types = Object.entries(def.objs);
  const wxKey = Object.keys(def.wx).find((k) => def.wx[k] === wx);
  // 战利品：抽一趟同等级同天气的实跑 —— 每层的贮藏 / 节点照那趟的（第 N 层 = 那趟的第 N 个房间），
  // 整趟拿到的东西一堆一堆随机分进这些容器（怎么分是模拟自己定的，实跑数据只有整趟总数）
  const lr = def.tier ? lootRun(def.tier, wxKey) : null;
  const conts = def.rooms.map((_, ri) => (lr ? lr.run.c[ri] || [] : [47951]).map((type) => ({ type, loot: [] })));
  const flat = conts.flat();
  if (lr && flat.length) for (const [t, q] of lr.run.g) pick(flat).loot.push([t, q]);
  const rooms = def.rooms.map((_, ri) => {
    // 有实测出现次数（n）的按次数加权；作弊选了组合的用选的
    const gp = gm?.rooms?.[ri], chosen = gp?.sp ? def.pool.find((x) => x.id === gp.sp) : null;
    const sp = chosen || (def.pool[0].n ? def.pool[pickW(def.pool.map((x) => x.n))] : pick(def.pool));
    const last = ri === def.rooms.length - 1;
    const objs = [
      { key: 'c', kind: 'conduit', type: last ? 47686 : 47685, at: [0, 0, 25], lock: 'room', exit: last },
      // 贮藏 / 节点：位置是自己定的（实跑数据没有坐标），散在口袋中间一带
      ...conts[ri].map((c, n) => ({ key: 'L' + n, kind: 'struct', type: c.type, at: [randInt(-15, 15), randInt(-3, 3), randInt(-8, 18)], ...(lr ? { loot: c.loot } : {}) })),
    ];
    const want = [];
    if (Math.random() < 0.6) want.push('cloud');
    if (Math.random() < 0.3) want.push('cloud');
    // 塔：有实测分布（towers：每房几座、各类型出现次数）就照实测，没有就按等级概率出 0-1 座
    if (def.towers) { const tt = Object.keys(def.towers.types); for (let k = pickW(def.towers.hist); k > 0; k--) want.push(['tower', tt[pickW(tt.map((t) => def.towers.types[t]))]]); }
    else if (Math.random() < def.tower) want.push('tower');
    want.forEach((w, oi) => {
      const kind = Array.isArray(w) ? w[0] : w;
      const [t, o] = Array.isArray(w) ? [w[1], def.objs[w[1]]] : pick(types.filter(([, o]) => o.kind === kind));
      // 塔放在导管附近（敌人那边），气云在口袋中间一带
      const p = kind === 'tower' ? [randInt(-12, 12), 0, randInt(12, 26)] : [randInt(-10, 10), 0, randInt(-8, 12)];
      objs.push({ key: 'z' + oi, kind, type: Number(t), at: p, r: o.r, zone: o.zone, slot: o.slot });
    });
    return { spawn: [0, 0, -25], waves: chosen ? fixWaves(rollRoom(sp), gp.n) : rollRoom(sp), objs, clearMsg: '导管已开启', spawnId: sp.id, f: sp.f, room: sp.name, note: sp.note, inf: sp.inf };
  });
  return { ...def, weather: wx.b[li], wxLv: def.lv[li], cover: wx.cover, sky: pick(def.skies), rooms, loot: lr ? { anyWx: lr.anyWx, n: lr.n, total: lr.run.g.length } : null };
}

// Read the already-selected recipes without drawing additional spawn or loot rolls.
export function siteFlightAssets(def) {
  const types = new Set(), gates = new Map(), clouds = new Map();
  const abyss = def.kind === 'abyss';
  const envIds = abyss && def.weather ? [def.weather] : [];
  for (const room of def.rooms) {
    for (const wave of room.waves || []) for (const [type, count] of wave.npcs || []) {
      if (count > 0) types.add(type);
    }
    for (const o of room.objs || []) {
      if (o.kind === 'gate' || o.kind === 'conduit') {
        gates.set(`${o.kind}:${o.type}`, { kind: o.kind, type: o.type, radius: o.r || ND?.npc?.[o.type]?.r });
      } else if (o.kind === 'cloud') {
        if (abyss) clouds.set(o.type, { kind: 'cloud', type: o.type, slot: o.slot, pos: [0, 0, 0], r: o.r });
      } else if (o.type) types.add(o.type);
    }
  }
  const environment = abyss ? [{ kind: 'boundary', pos: [0, 0, 0], r: def.bound || 75000 }, ...clouds.values()] : [];
  if (abyss && def.cover) environment.push({ kind: 'cover', weather: def.cover });
  const units = [...types].map((type) => npcRow(type, envIds)).filter(Boolean).map((row) => ({ ship: row.ship, unit: row.unit, me: false }));
  return { units, gates: [...gates.values()], skies: [def.sky].filter(Boolean), environment };
}

export function siteStart(def, originSky, changeWeather) {
  const { S } = H;
  const abyss = def.kind === 'abyss';
  const gap = abyss ? ABYSS_GAP : ROOM_GAP;
  // 房间在交战点上方（避开行星轨道面）一个个排开
  const rooms = def.rooms.map((r, k) => ({ def: r, pos: [0, (k + 1) * gap, 0], entered: false, t0: 0, waves: new Map(), objs: new Map(), done: false }));
  const st = S.site = { def, abyss, rooms, room: -1, t0: abyss ? null : S.b.t, env: [], end: 0, out: 0, bounty: 0 };
  if (abyss) {
    st.origin = { sky: originSky, position: S.me.pos.slice() };
    st.changeWeather = changeWeather;
    st.entrance = S.b.cel.length;
    S.b.cel.push({ name: EN() ? 'Training Entrance' : '训练入口', group: ACCEL_GATE, type: 0, radius: 200, land: 0,
      pos: S.me.pos.map((x, i) => x + (S.me.t.radius + 1800) * S.me.face[i]), site: { kind: 'entry' } });
  } else {
    addRoomMarkers();
    enterRoom(0, true);
  }
  S.b.syncInitialFrame();
}

function addRoomMarkers() {
  const { S } = H;
  // 门 / 导管放进天体表（总览、右键、选中物体窗口都按天体处理）
  S.site.rooms.forEach((R, k) => {
    for (const o of R.def.objs || []) {
      if (o.kind === 'cloud') {
        // 深渊气云：总览里是「深渊危险效果」组的物体（不能打、不能激活），在这里当天体
        const n = ND?.npc?.[o.type];
        R.objs.set(o.key, { cel: S.b.cel.length });
        S.b.cel.push({ name: n ? (EN() ? n.n[1] : n.n[0]) : String(o.type), group: n?.g || 1971, type: o.type, typeName: n ? (EN() ? n.n[1] : n.n[0]) : '', pos: at(R, o.at), radius: o.r, land: 0, site: { room: k, key: o.key, kind: 'cloud' } });
        continue;
      }
      if (o.loot) {
        // 残骸（客户端：容器被打掉后换成残骸类型，组 186 Wreck，「打开货柜」拿东西）：建筑不会动，位置先定好；打掉前不显示
        const wt = Number(LD?.wreck?.[o.type]) || 0, wn = lootItem(wt);
        R.wreck ||= new Map();
        R.wreck.set(o.key, S.b.cel.length);
        S.b.cel.push({ name: wn ? (EN() ? wn[1] : wn[0]) : String(wt), group: 186, type: wt, typeName: wn ? (EN() ? wn[1] : wn[0]) : '', pos: at(R, o.at), radius: 0, land: 0,
          site: { room: k, key: o.key, kind: 'wreck', dead: false, loot: o.loot.map(([t, q]) => ({ t, q })) } });
        continue;
      }
      if (o.kind !== 'gate' && o.kind !== 'conduit') continue;
      const n = ND?.npc?.[o.type];
      const isGate = o.kind === 'gate';
      const fallbackName = EN() ? 'Acceleration Gate' : '加速轨道';
      const typeName = n ? n.n[EN() ? 1 : 0] : isGate ? fallbackName : '';
      const c = { name: o.name ? L(o) : typeName || fallbackName, group: isGate ? ACCEL_GATE : (n?.g || ACCEL_GATE), type: o.type || 0, typeName, pos: at(R, o.at), radius: o.r || n?.r || 2000, land: 0, site: { room: k, key: o.key, kind: o.kind, to: o.to ?? k + 1, ships: o.ships || null, lock: o.lock || null, deny: o.deny || null, needKey: o.needKey || 0, exit: Boolean(o.exit) } };
      if (o.kind === 'gate') {
        // 模型的前方为局部 −Z。室内轨道沿房间落点通向轨道的水平路线摆放。
        const x = c.pos[0] - R.pos[0], z = c.pos[2] - R.pos[2];
        c.yaw = x || z ? Math.atan2(-x, -z) : Math.PI;
      }
      R.objs.set(o.key, { cel: S.b.cel.length });
      S.b.cel.push(c);
    }
  });
}
const at = (R, km) => [R.pos[0] + (km?.[0] || 0) * KM, R.pos[1] + (km?.[1] || 0) * KM, R.pos[2] + (km?.[2] || 0) * KM];
const inPocket = (room, position) => Boolean(room && position)
  && Math.hypot(position[0] - room.pos[0], position[1] - room.pos[1], position[2] - room.pos[2]) <= GRID;

function pocketLanding(room, battle, me) {
  const gate = room.def.spawn === 'gate' ? battle.cel[room.objs.get('g')?.cel] : null;
  return gate ? [gate.pos[0], gate.pos[1], gate.pos[2] - (gate.radius || 0) - me.t.radius - 300] : at(room, room.def.spawn);
}

function enterRoom(k, first = false) {
  const { S } = H;
  const st = S.site, R = st.rooms[k];
  if (!R) return;
  // 每层计时：上一层在这里结束
  const previous = st.room, P = st.rooms[previous];
  if (P && !P.t1) P.t1 = S.b.t;
  if (!st.abyss && R.entered && R.t1 != null) {
    R.elapsed = (R.elapsed || 0) + (R.t1 - R.t0);
    R.t1 = null;
  }
  st.room = k;
  R.entered = true;
  R.t0 = S.b.t;
  // 进场：第一个房间直接放到落点；之后由加速门跃迁 / 导管瞬移过来
  if (first || st.abyss) {
    // 入口：落在入口加速轨道旁（总览距离 0 km 左右）
    const p = pocketLanding(R, S.b, S.me);
    for (const u of S.b.units) if (u.side === S.me.side && u.alive && !u.isDrone) S.b.teleport(u, [p[0] + (u === S.me ? 0 : (Math.random() - 0.5) * 3000), p[1], p[2] + (u === S.me ? 0 : (Math.random() - 0.5) * 3000)]);
  } else {
    // 加速门：队友跟着一起过门（游戏里每个人自己激活；AI 队友这里直接落到你旁边）
    for (const u of S.b.units) if (u.side === S.me.side && u !== S.me && u.alive && !u.isDrone) S.b.teleport(u, [S.me.pos[0] + (Math.random() - 0.5) * 3000, S.me.pos[1], S.me.pos[2] + (Math.random() - 0.5) * 3000]);
  }
  if (P && P !== R) {
    // 未随舰船过门的物体已离开当前口袋，不能继续留在选中物体窗口。
    if (S.b.cel[S.selC]?.site?.room === previous) S.selC = -1;
    const selected = S.b.units[S.sel];
    if (selected && selected !== S.me && inPocket(P, selected.pos) && !inPocket(R, selected.pos)) S.sel = -1;
  }
  // 建筑（会被打的 NPC 单位）
  for (const o of R.def.objs || []) {
    if (o.kind === 'gate' || o.kind === 'conduit' || o.kind === 'cloud' || R.objs.has(o.key)) continue;
    const row = npcRow(o.type, st.env);
    if (!row) continue;
    const [u] = deployNpc(S.me.side === 'A' ? 'B' : 'A', row, 1, at(R, o.at));
    if (u) { u.siteObj = o.key; if (o.loot) u.lootBox = true; R.objs.set(o.key, { unit: u }); }
  }
  // 气云 / 塔的作用范围（引擎 B.zones：范围内所有舰船，敌我都算；塔被打掉就失效）
  S.b.zones.length = 0;
  for (const o of R.def.objs || []) {
    if (!o.zone) continue;
    const { buffs, dmg, cycle, ...mods } = o.zone;
    S.b.zones.push({ pos: at(R, o.at), r: o.r, mods, dmg, cycle, buffs, slot: o.slot, unit: R.objs.get(o.key)?.unit || null });
  }
  for (const wave of R.def.waves || []) if (wave.on === 'enter' && (st.abyss || !R.waves.has(wave.key))) spawnWave(st, R, wave);
  H.envFx?.(roomFx(R));
  if (!R.def.entry) H.log(`进入第 ${layerNo(st, k)} 层${R.def.room || R.def.f ? ` · ${R.def.room || R.def.f}` : ''}`, 'sys');
}

// 条件
function cond(R, c) {
  const { S } = H;
  if (!c) return true;
  if (c === 'enter') return R.entered;
  if (c === 'room') return roomClear(R);
  // { hp: 建筑或波次里的 Boss, layer: 0 护盾 / 1 装甲 / 2 结构, below: 比例 }：打到某一层以下
  if (c.hp) {
    const o = R.objs.get(c.hp), u = o?.unit || R.waves.get(c.hp)?.units[0];
    return Boolean(u) && (!u.alive || u.hp[c.layer || 0] < (c.below ?? 1) * u.t.max[c.layer || 0]);
  }
  if (c.t != null && c.after == null) return S.b.t - R.t0 >= c.t;
  if (c.after) { const w = R.waves.get(c.after); return Boolean(w) && S.b.t - w.at >= (c.t || 0); }
  if (c.clear) { const keys = [].concat(c.clear); return keys.every((x) => { const w = R.waves.get(x); return w && w.units.every((u) => !u.alive); }); }
  if (c.kill) { const o = R.objs.get(c.kill); return Boolean(o?.unit) && !o.unit.alive; }
  if (c.near) {
    const o = R.objs.get(c.near), me = S.me;
    const p = o?.unit ? o.unit.pos : o?.cel != null ? S.b.cel[o.cel].pos : null;
    return Boolean(p) && Math.hypot(p[0] - me.pos[0], p[1] - me.pos[1], p[2] - me.pos[2]) <= (c.d || 20000);
  }
  if (c.all) return c.all.every((x) => cond(R, x));
  if (c.any) return c.any.some((x) => cond(R, x));
  return false;
}
// 房间清完：刷出来的波次全灭（opt 的不算，比如深渊的 Vila Swarmer）；还没刷的波次只看开局就在的（'enter'）
const roomClear = (R) => (R.def.waves || []).every((w) => w.opt || (R.waves.has(w.key) ? R.waves.get(w.key).units.every((u) => !u.alive) : w.on !== 'enter'));

function spawnWave(st, room, wave) {
  const { S } = H;
  const side = S.me.side === 'A' ? 'B' : 'A', units = [];
  for (const [type, count] of wave.npcs) {
    const row = npcRow(type, st.env);
    if (row) units.push(...deployNpc(side, row, count, at(room, wave.at || [0, 0, 30])));
  }
  room.waves.set(wave.key, { units, at: S.b.t });
  if (wave.msg) H.msg(wave.msg);
  if (wave.boss) for (const unit of units) unit.siteBoss = true;
}

// 每步（afterStep）：刷怪、深渊计时 / 边界、完成判定
export function siteTick() {
  const { S } = H;
  const st = S.site;
  if (!st || S.ended || st.returning) return;
  // 先飞到门边再激活
  if (st.nav) {
    const c = S.b.cel[st.nav.i];
    if (!c || !S.me.alive || S.me.warp || S.me.pilot?.cmd !== 'point' || (st.nav.point && st.nav.point !== S.me.pilot.pt)) st.nav = null;
    else if (c && gateDist(c, S.me) <= GATE_RANGE) { const { i, loot } = st.nav; if (loot) { st.nav = null; H.openLoot?.(i); } else activate(i); }
  }
  if (st.abyss && st.t0 === null) return;
  // 对准期间仍留在原房间。实际起跳才播放轨道；落地才进入目标房间。
  if (st.pend) {
    const transit = st.pend, me = S.me;
    if (!me.alive) st.pend = null;
    else if (transit.launched) {
      if (!me.warp) {
        st.pend = null;
        if (inPocket(st.rooms[transit.destination], me.pos)) enterRoom(transit.destination);
      }
    } else if (me.warp?.gateId === transit.gate) {
      transit.launched = true;
      H.gateFx?.(transit.gate);
      H.msg('加速轨道正在启动。');
    } else if (me.pilot?.wp?.gate?.id !== transit.gate) st.pend = null;
  }
  // 普通跃迁可以离开复合体，从外面回来只落入口；原房间保留已触发的波次和计时。
  if (!st.abyss && !S.me.warp && st.pend == null) {
    const current = st.rooms[st.room];
    if (!inPocket(current, S.me.pos)) {
      if (inPocket(st.rooms[0], S.me.pos)) enterRoom(0);
      else if (current && current.t1 == null) current.t1 = S.b.t;
    } else if (current?.t1 != null) enterRoom(st.room);
  }
  const current = st.rooms[st.room];
  const R = st.abyss || inPocket(current, S.me.pos) ? current : null;
  if (R && R.entered) {
    for (const w of R.def.waves || []) {
      if (R.waves.has(w.key) || !cond(R, w.on)) continue;
      spawnWave(st, R, w);
    }
    if (R.wreck) for (const [key, ci] of R.wreck) {
      const u = R.objs.get(key)?.unit, c = S.b.cel[ci];
      if (u && !u.alive && !c.site.dead) { c.site.dead = true; c.radius = u.t.radius || 0; c.pos = u.pos.slice(); c.brk = wreckBrk(c.site); H.wreck?.(ci); }
    }
    if (!R.done && roomClear(R)) {
      R.done = true;
      R.tDone = S.b.t;
      if (!st.abyss) R.clearTime = (R.elapsed || 0) + (R.tDone - R.t0);
      if (R.def.clearMsg) H.msg(R.def.clearMsg);
    }
  }
  // 赏金
  for (const k of S.b.kills.slice(st.killN || 0)) { const u = S.b.units[k.unit]; if (u?.t.npc) st.bounty += u.t.bounty || 0; }
  st.killN = S.b.kills.length;
  // 最终击毁的赏金也要计入结算。
  if (!st.abyss && R?.entered && R.def.final && !st.end && (R.def.win ? cond(R, R.def.win) : R.done)) { finish(true); return; }
  if (st.abyss) {
    // 深渊计时：到点舰船被摧毁
    const left = (st.def.time || 1200) - (S.b.t - st.t0);
    if (left <= 0 && S.me.alive && !S.me.god) {
      st.collapseAt = S.b.t;
      st.jumping = false;
      H.log('跃迁力场崩塌，你的舰船被摧毁了', 'bad');
      S.b.hurt(S.me, Infinity);
      return;
    }
    // 崩塌警告（客户端 UI/Abyss/AbyssalCollapseWarning*）：剩 60 / 30 / 10 秒时各提示一次（提示的时间点是自己定的）
    for (const w of [60, 30, 10]) if (left <= w && !(st.warned ||= new Set()).has(w)) { st.warned.add(w); H.msg(`跃迁力场崩塌警告：距灾难性的跃迁力场崩塌还有${w}秒`); }
    // 边界：出了房间半径，每秒按结构比例受伤（客户端只说「出界会受到伤害」，数值拿不准）
    const r = st.def.bound || 75000;
    if (R && Math.hypot(S.me.pos[0] - R.pos[0], S.me.pos[1] - R.pos[1], S.me.pos[2] - R.pos[2]) > r) {
      if (!st.out) { st.out = S.b.t; H.msg('你已离开深渊口袋的安全范围，舰船正在受到伤害'); }
      S.b.hurt(S.me, (S.me.t.max[0] + S.me.t.max[1] + S.me.t.max[2]) * 0.02 * 0.5);   // 每秒总血量的 2%（自己定的）
    } else st.out = 0;
  }
}

// ---------- 加速门 / 导管 ----------
export function gateOf(i) { return H.S.b?.cel?.[i]?.site || null; }
// 残骸：打掉前不显示（总览、画面图标）
export function celHidden(c) {
  const g = c?.site;
  if (!g) return false;
  if (g.hidden || (g.kind === 'wreck' && !g.dead)) return true;
  if (g.kind !== 'gate') return false;
  const { S } = H;
  const room = S.site?.rooms?.[g.room];
  const position = S.me?.pos;
  if (inPocket(room, position)) return false;
  return !(room?.def.entry && !S.site.rooms.some((r) => inPocket(r, position)));
}

// 死亡空间内，普通跃迁无法在口袋之间或口袋内移动。从外面跃迁到复合体，先到入口轨道。
export function dedWarpTarget(tgt) {
  const { S } = H;
  const st = S.site;
  if (!tgt || st?.def?.kind !== 'ded') return tgt;
  const cel = S.b.cel[tgt.cel];
  if (!st.rooms.some((room) => inPocket(room, cel?.pos || tgt.pos))) return tgt;
  if (st.rooms.some((room) => inPocket(room, S.me.pos))) return null;
  const entrance = st.rooms[0].objs.get('g')?.cel;
  return entrance == null ? tgt : { cel: entrance };
}
const wreckBrk = (w) => `shared/brackets/${w.loot.length ? 'wrecknpc' : 'wrecklootednpc'}.png`;
export function wreckEmptied(i) { const c = H.S.b?.cel[i]; if (c?.site?.kind === 'wreck') c.brk = wreckBrk(c.site); }
export const wreckOf = (i) => { const g = gateOf(i); return g?.kind === 'wreck' && g.dead ? g : null; };
// 打开货柜（客户端 menusvc.OpenCargo → GetCloseAndTryCommand：不在 2,500 m 内先飞过去，到了再打开）
export function openCargo(i) {
  const { S } = H;
  const c = S.b?.cel[i], me = S.me;
  if (!wreckOf(i) || !me?.alive) return;
  if (gateDist(c, me) > GATE_RANGE) { H.approach(i); S.site.nav = { i, loot: true }; return; }
  S.site.nav = null;
  H.openLoot?.(i);
}
export const lootRange = (i) => { const c = H.S.b?.cel[i]; return Boolean(c && H.S.me && gateDist(c, H.S.me) <= GATE_RANGE); };
// 右键天体菜单的额外项
export function gateItems(i) {
  const g = gateOf(i);
  if (g?.kind === 'entry') return g.hidden ? [] : [['进入深渊', () => activate(i)]];
  if (g?.kind === 'wreck') return g.dead ? [['打开货柜', () => openCargo(i)]] : [];   // UI/Commands/OpenCargo
  if (!g || (g.kind !== 'gate' && g.kind !== 'conduit')) return [];
  // 客户端 menusvc：加速轨道和深渊导管都是 UI/Inflight/ActivateGate「激活加速轨道」
  return [['激活加速轨道', () => activate(i)]];
}
const gateDist = (c, me) => Math.max(0, Math.hypot(c.pos[0] - me.pos[0], c.pos[1] - me.pos[1], c.pos[2] - me.pos[2]) - (c.radius || 0) - me.t.radius);
// 客户端 GetCloseAndTryCommand → autoPilot.NavigateSystemTo：不在 2,500 m 内就先飞过去，到了再激活（中途下别的移动命令就取消）
export function activate(i) {
  const { S } = H;
  const c = S.b.cel[i], g = c?.site, me = S.me;
  if (g?.kind === 'entry') { activateEntrance(i, c); return; }
  if (!g || (g.kind !== 'gate' && g.kind !== 'conduit') || !me?.alive) return;
  const st = S.site;
  if (S.ended || st.jumping) return;
  if (g.kind === 'gate') {
    st.nav = null;
    if (me.warp || st.pend != null) return;
    if (g.room !== st.room || !inPocket(st.rooms[g.room], me.pos)) { H.msg('只能激活当前房间的加速轨道。'); return; }
  }
  if (gateDist(c, me) > GATE_RANGE) {
    H.approach(i);
    st.nav = g.kind === 'gate' ? { i, point: me.pilot.pt } : { i };
    return;
  }
  st.nav = null;
  const R = st.rooms[g.room];
  // 锁住：清怪才开的门 = 客户端 DunGateNPCsAround；要钥匙的门 = DunGateLocked_OneKey
  if (g.lock && !cond(R, g.lock)) { H.msg(g.kind === 'gate' ? '该加速轨道被锁！这个地区的所有敌对分子都有同步轨道扰频器。除非你能直接进入一艘敌舰内部来解除干扰信号，否则必须清除附近的所有敌舰。快拿起武器吧！' : '该加速轨道被锁！'); return; }
  if (g.needKey) { H.msg(`该加速轨道被锁！若要激活加速轨道，你必须拿到${npcTypeName(g.needKey)}，并把它放在货柜舱内，这样才能解锁。剩下的问题是，负责看守轨道的是谁(或者什么)？`); return; }
  const grp = H.ctx.data.types.get(me.r.row.ship)?.group;
  if ((g.ships && !g.ships.includes(grp)) || g.deny?.includes(grp)) { H.msg(`这条加速轨道的配置不支持你的${H.ctx.data.types.get(me.r.row.ship)?.name || ''}。`); return; }
  if (g.exit) { leaveAbyss(i); return; }
  const T = st.rooms[g.to];
  if (!T) return;
  if (st.abyss) {
    // 客户端 JumpOutAbyssalBetween：看导管 → 进隧道 → 3.7 秒换到下一层（ApplyDestinationScene）→ 5 秒船重新出现
    st.jumping = true;
    const to = g.to, go = () => { if (S.site === st && S.me?.alive && !S.ended) enterRoom(to); };
    if (!H.jumpFx?.(i, { onMid: go, onEnd: () => { st.jumping = false; } })) { st.jumping = false; H.fade?.(); go(); }
    return;
  }
  const r = S.b.gateWarp(me, i, pocketLanding(T, S.b, me), roomName(st, g.to));
  if (r === true) {
    st.pend = { gate: i, destination: g.to, launched: false };
  }
  else if (r === 'scram') H.msg('你的舰船被跃迁扰断，无法激活加速轨道');
  else if (r === 'cloak') H.msg('隐形时无法激活加速轨道。');
}

function activateEntrance(i, marker) {
  const { S } = H;
  const st = S.site, me = S.me;
  if (!st?.abyss || st.entrance !== i || st.t0 !== null || st.jumping || S.ended || !me?.alive) return;
  if (me.warp || me.pilot?.cmd === 'warp' || me.cloak) {
    H.msg('舰船须先结束跃迁或解除隐形，才能进入深渊');
    return;
  }
  if (gateDist(marker, me) > GATE_RANGE) {
    H.approach(i);
    st.nav = { i };
    return;
  }
  st.nav = null;
  st.jumping = true;
  H.stopForSite?.();
  const active = () => S.site === st && !S.ended && S.me?.alive && st.t0 === null;
  const showDestination = () => { if (active()) H.changeSiteSky?.(st.def.sky); };
  const arrival = () => {
    if (!active()) return;
    marker.site.hidden = true;
    st.t0 = S.b.t;
    st.env = st.def.weather ? [st.def.weather] : [];
    st.changeWeather?.(true);
    addRoomMarkers();
    enterRoom(0, true);
    st.jumping = false;
  };
  if (!H.jumpFx?.(i, { kind: 'entry', onMid: showDestination, onEnd: arrival })) {
    H.fade?.();
    showDestination();
    arrival();
  }
}

function leaveAbyss(ci) {
  const { S } = H;
  const st = S.site;
  st.jumping = st.returning = true;
  const active = () => S.site === st && S.me?.alive && !S.ended;
  const onMid = () => {
    if (!active()) return;
    const room = st.rooms[st.room];
    if (room && !room.t1) room.t1 = S.b.t;
    H.envFx?.([]);
    st.env = [];
    st.changeWeather?.(false);
    S.b.teleport(S.me, st.origin.position);
    H.changeSiteSky?.(st.origin.sky);
  };
  const onComplete = () => {
    if (!active()) return;
    st.jumping = st.returning = false;
    H.log('通过起源导管返回普通空间', 'good');
    finish(true);
  };
  if (ci == null || !H.jumpFx?.(ci, { kind: 'origin', onMid, onComplete })) {
    H.fade?.();
    onMid();
    onComplete();
  }
}

// ---------- 作弊（GM 工具）----------
// 直接去下一层：深渊照过导管的过场（不管锁没锁、离多远）；死亡空间直接落到下一个房间；已经是最后一层就算完成
export function gmNext() {
  const { S } = H;
  const st = S.site;
  if (!st?.rooms || st.end || st.jumping || !S.me?.alive) return false;
  if (st.abyss && st.t0 === null) { activate(st.entrance); return st.jumping || st.room >= 0; }
  const k = st.room + 1;
  if (!st.rooms[k]) {
    if (st.abyss) leaveAbyss(st.rooms[st.room]?.objs.get('c')?.cel);
    else { H.log('复合体已完成', 'good'); finish(true); }
    return true;
  }
  st.nav = null;
  st.pend = null;
  if (st.abyss) {
    const ci = st.rooms[st.room].objs.get('c')?.cel;
    st.jumping = true;
    const go = () => { if (S.site === st && S.me?.alive && !S.ended) enterRoom(k); };
    if (ci == null || !H.jumpFx?.(ci, { onMid: go, onEnd: () => { st.jumping = false; } })) { st.jumping = false; H.fade?.(); go(); }
  } else { H.fade?.(); enterRoom(k, true); }
  return true;
}
// 深渊计时加减（秒）
export function gmTime(sec) { const st = H.S.site; if (st?.abyss && st.t0 !== null && !st.end) { st.t0 += sec; st.warned?.clear(); } }
// 这一层的刷怪池（深渊）：[{ id, f, name }]
export const gmPool = () => { const st = H.S.site; return st?.abyss ? st.def.pool.map((sp) => ({ id: sp.id, f: sp.f, name: sp.name || brief0(sp) })) : []; };
const brief0 = (sp) => [...new Set(sp.g?.[0]?.[2] || [])].slice(0, 2).map(npcName).join(' / ');
// 在当前这一层追加一组刷怪（照实测随机抽数量）：作为这一层的新波次，要清掉才开导管
export function gmAddWaves(id) {
  const { S } = H;
  const st = S.site, R = st?.rooms?.[st.room], sp = st?.def.pool?.find((x) => x.id === id);
  if (!R || !sp || st.end) return 0;
  st.gmN = (st.gmN || 0) + 1;
  const waves = layout(rollRoom(sp).map((w) => [w.npcs, w.opt]), `g${st.gmN}w`);
  R.def.waves.push(...waves);
  R.done = false;
  return waves.reduce((n, w) => n + w.npcs.reduce((a, [, c]) => a + c, 0), 0);
}
// 刷 NPC（GM 工具搜到的 NPC）：环境效果跟着当前场景的天气
export function gmDeployNpc(side, type, count, pos) {
  const row = npcRow(type, H.S.site?.env || []);
  return row ? deployNpc(side, row, count, pos) : [];
}
// 按名字搜 NPC（中英文都行）
export function npcSearch(q) {
  if (!ND || !q) return [];
  const s = q.toLowerCase(), out = [];
  for (const [k, n] of Object.entries(ND.npc)) {
    if (n.n[0].toLowerCase().includes(s) || n.n[1].toLowerCase().includes(s)) out.push({ id: Number(k), name: npcName(Number(k)) });
    if (out.length >= 12) break;
  }
  return out;
}
export const npcReady = () => Boolean(ND);

// 增益栏（客户端 buffBarConst）：深渊天气一直在；气云 / 塔在范围里才有。返回 [[槽位, 提示里的数值行]]
const WX_SLOT = { electricstorm: 'wxElec', darkness: 'wxDark', caustictoxin: 'wxCaustic', xenongas: 'wxXenon', infernal: 'wxInfernal' };
export function siteBuffs(u) {
  const { S } = H;
  const st = S.site, out = new Map();
  if (!st || !u?.alive || u.warp) return out;
  if (st.abyss && st.env.length && st.def.cover && WX_SLOT[st.def.cover]) {
    const e = H.ctx.data.env?.get(st.def.weather);
    out.set(WX_SLOT[st.def.cover], (e?.desc || []).map((d) => d[EN() ? 1 : 0]));
  }
  // 几团同类气云 / 塔重叠：同一种加成只取一个值（dbuff 取最大 / 最小），和引擎一致
  const bySlot = new Map();
  for (const z of S.b.zones) {
    if (!z.slot || (z.unit && !z.unit.alive) || Math.hypot(u.pos[0] - z.pos[0], u.pos[1] - z.pos[1], u.pos[2] - z.pos[2]) > z.r) continue;
    let m = bySlot.get(z.slot);
    if (!m) bySlot.set(z.slot, (m = new Map()));
    for (const [id, v] of z.buffs || []) {
      const b = H.ctx.data.dbuffs?.get(id), old = m.get(id);
      if (old === undefined || (b?.max ? v > old : v < old)) m.set(id, v);
    }
  }
  for (const [slot, m] of bySlot) out.set(slot, H.ctx.FE.buffText(H.ctx.data, [...m]));
  return out;
}
// 房间的环境特效（sim-env.js）：深渊边界泡、气云、天气云层
function roomFx(R) {
  const st = H.S.site;
  if (!st.abyss) return [];
  const list = [{ kind: 'boundary', pos: R.pos, r: st.def.bound || 75000 }];
  for (const o of R.def.objs || []) if (o.kind === 'cloud') list.push({ kind: 'cloud', type: o.type, slot: o.slot, pos: at(R, o.at), r: o.r });
  if (st.def.cover) list.push({ kind: 'cover', weather: st.def.cover });
  return list;
}

function finish(won) {
  const { S } = H;
  const st = S.site;
  if (st.end) return;
  st.end = S.b.t;
  const C = st.rooms[st.room];
  if (C && !C.t1) C.t1 = S.b.t;
  H.finish(won, won ? (st.abyss ? '已返回普通空间' : '复合体已完成') : '');
}
// 结算框里的额外一行
export function siteSummary() {
  const result = nativeSiteSummary();
  if (!result) return '';
  return result.summary + (result.history.length ? '<br>' + result.history.join(EN() ? '; ' : '；') : '');
}
export function nativeSiteSummary() {
  const st = H.S.site;
  if (!st) return null;
  const reached = st.rooms.filter((r) => r.entered && !r.def.entry).length;
  const total = layerCount(st.def);
  const bounty = st.bounty ? H.ctx.formatNumber(Math.round(st.bounty)) : '';
  const progress = EN() ? `Reached pocket ${reached} of ${total}` : `到达第 ${reached} 层 / 共 ${total} 层`;
  return {
    name: L(st.def),
    summary: progress + (bounty ? ` · ${EN() ? 'Bounty' : '赏金'} ${bounty} ISK` : ''),
    history: layerTimes(st).map(layerTimeText),
  };
}
// 每层计时：在这层待了多久（进层 → 离开；还在这层就算到现在），清完敌人用了多久
const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
function layerTimes(st) {
  const now = H.S.b.t;
  return st.rooms.map((R, k) => (R.entered && !R.def.entry
    ? { n: layerNo(st, k), t: (R.elapsed || 0) + (R.t1 ?? (st.end || now)) - R.t0, clr: R.clearTime ?? (R.tDone ? R.tDone - R.t0 : null), cur: k === st.room && !R.t1 }
    : null)).filter(Boolean);
}
const layerTimeText = (l) => `${EN() ? `Pocket ${l.n}` : `第 ${l.n} 层`} ${mmss(l.t)}${l.clr != null ? ` · ${EN() ? 'cleared in' : '清完'} ${mmss(l.clr)}` : ''}`;
function siteStatus() {
  const { S } = H;
  const st = S.site;
  if (!st?.rooms) return null;
  const room = st.rooms[st.room];
  const entering = st.abyss && st.t0 === null;
  const outside = !st.abyss && Boolean(room?.entered && S.me?.alive && !S.me.warp && !inPocket(room, S.me.pos));
  const inside = Boolean(room?.entered && !room.def.entry && !st.returning && (st.abyss ? S.sky === st.def.sky : inPocket(room, S.me?.pos)));
  const remaining = st.abyss && inside ? Math.max(0, (st.def.time || 1200) - (S.b.t - st.t0)) : null;
  const hostiles = inside ? [...room.waves.values()].reduce((n, w) => n + w.units.filter((u) => u.alive).length, 0) : 0;
  const weather = inside ? st.env.map((id) => H.ctx.data.env?.get(id)).filter(Boolean).map((e) => EN() ? e.en : e.name) : [];
  return { st, room, entering, inside, outside, remaining, hostiles, weather };
}
const ingressStatus = (st) => st.jumping
  ? (EN() ? 'Entering Abyssal space' : '正在进入深渊')
  : (EN() ? 'Overview → Training Entrance → Enter Abyss' : '在总览选择「训练入口」，点击「进入深渊」');

function canUseSiteGate({ st, entering, inside, room }) {
  const { S } = H, me = S.me;
  if (!me?.alive || S.ended || st.end || st.jumping || st.returning) return false;
  if (entering) {
    const marker = S.b.cel[st.entrance];
    return Boolean(marker && !me.warp && me.pilot?.cmd !== 'warp' && !me.cloak && gateDist(marker, me) <= GATE_RANGE);
  }
  if (!room || (st.abyss && !inside)) return false;
  if (!st.abyss && (me.warp || me.cloak || me.pointed > me.t.stab || st.pend != null || !inPocket(room, me.pos))) return false;
  const group = H.ctx.data.types.get(me.r.row.ship)?.group;
  for (const { cel } of room.objs.values()) {
    const marker = S.b.cel[cel], gate = marker?.site;
    if (!gate || (gate.kind !== 'gate' && gate.kind !== 'conduit') || gateDist(marker, me) > GATE_RANGE) continue;
    if (gate.needKey || (gate.lock && !cond(room, gate.lock)) || (gate.ships && !gate.ships.includes(group)) || gate.deny?.includes(group)) continue;
    if (gate.exit || st.rooms[gate.to]) return true;
  }
  return false;
}

function siteDisplayName(st, entering, inside) {
  if (st.abyss && !inside) {
    if (st.jumping || st.returning) return EN() ? 'Abyssal Transit' : '深渊过场';
    if (entering || st.end) return EN() ? 'Known Space' : '普通空间';
  }
  return L(st.def);
}

function siteLocation(st, entering, inside, outside) {
  if (entering) return ingressStatus(st);
  if (st.returning) return EN() ? 'Returning to known space' : '正在返回普通空间';
  if (st.abyss && !inside && st.end) return EN() ? 'Returned to known space' : '已返回普通空间';
  if (outside) return EN() ? 'Outside the complex' : '复合体外';
  return roomName(st, st.room);
}

export function nativeSiteStatus() {
  const state = siteStatus();
  if (!state) return null;
  const { st, room, entering, inside, outside, remaining, hostiles, weather } = state;
  const total = layerCount(st.def), en = EN();
  const ingress = entering ? ingressStatus(st) : (!outside && room?.def.entry ? (en ? 'Complex entrance' : '复合体入口') : null);
  const totalLabel = inside || (!st.abyss && !outside) ? ` · ${en ? `${total} pockets` : `共 ${total} 层`}` : '';
  const lines = [siteLocation(st, entering, inside, outside) + totalLabel];
  if (weather.length) lines.push(`${en ? 'Weather' : '天气'} · ${weather.join(en ? ', ' : '、')}`);
  if (!st.returning && hostiles) lines.push(en ? `Hostiles ${hostiles}` : `敌人 ${hostiles}`);
  else if (inside && room.done) lines.push(en ? 'Pocket cleared' : '房间已清理');
  return {
    name: siteDisplayName(st, entering, inside), lines, urgent: remaining !== null && remaining < 120,
    timer: remaining === null ? null : `${en ? 'Time remaining' : '剩余时间'} ${mmss(remaining)}`,
    subtype: st.abyss ? 'abyss' : 'ded', destinationName: L(st.def), inside, ingress,
    room: inside ? st.rooms.slice(0, st.room + 1).filter((r) => !r.def.entry).length : null,
    rooms: total, weather, remainingSeconds: remaining, hostiles, canUse: canUseSiteGate(state),
  };
}
// 地点窗口（客户端信息面板的「当前地点」）：房间进度、深渊计时、天气
export function siteInfoHtml() {
  const { esc } = H, state = siteStatus();
  if (!state) return '';
  const { st, room, entering, inside, outside, remaining, hostiles, weather } = state;
  return `<div class="pl-site"><b>${esc(siteDisplayName(st, entering, inside))}</b>
    <span>${esc(siteLocation(st, entering, inside, outside))}</span>${inside || (!st.abyss && !outside) ? `<span>共 ${layerCount(st.def)} 层</span>` : ''}
    ${remaining !== null ? `<span class="pl-site-t${remaining < 120 ? ' bad' : ''}">剩余时间 ${mmss(remaining)}</span>` : ''}
    ${(() => { const lt = layerTimes(st); return lt.length ? `<span class="pl-site-lt">${lt.map((l) => `<i${l.cur ? ' class="on"' : ''}>${layerTimeText(l)}</i>`).join('')}</span>` : ''; })()}
    ${weather.length ? `<span>天气：${weather.map(esc).join('、')}</span>` : ''}
    <span>${hostiles ? `敌人 ${hostiles}` : inside && room?.done ? '房间已清理' : ''}</span></div>`;
}
// 设置页：场景卡片 + 详情
// gm：开了作弊时传 { 场景 id: 自选刷怪 }（深渊设置页多一块「自选刷怪」）
export function siteSetupHtml(kind, sel, wxSel, gm = null) {
  const { esc } = H;
  const list = SITES.filter((s) => s.kind === kind);
  const cur = list.find((s) => s.id === sel) || list[0];
  if (!cur) return '<p class="text-muted">还没有场景</p>';
  if (cur.pool) return abyssSetupHtml(list, cur, wxSel, gm);
  const info = dungeonInfo(cur.dungeon);
  const npcs = new Map();
  for (const r of cur.rooms) for (const w of r.waves || []) for (const [t, n] of w.npcs) npcs.set(t, (npcs.get(t) || 0) + n);
  return `<div class="pl-sites">${list.map((s) => `<button type="button" class="pl-site-card${s === cur ? ' on' : ''}" data-pl-site="${esc(s.id)}"><b>${esc(L(s))}</b><span>${esc(L(s, 'sub') || '')}</span></button>`).join('')}</div>
    <div class="pl-site-detail">
      ${info ? `<p>${esc(EN() ? info.d[1] : info.d[0]).replace(/\n+/g, '<br>')}</p>` : ''}
      ${cur.ships ? `<p><b>舰船限制：</b>${esc(L(cur, 'ships'))}</p>` : ''}
      ${cur.req ? `<p><b>进入要求：</b>${esc(L(cur, 'req'))}</p>` : ''}
      ${cur.weather ? (() => { const e = H.ctx.data.env?.get(cur.weather); return e ? `<p><b>天气：</b>${esc(EN() ? e.en : e.name)}<span>（玩家和 NPC 都受影响）</span></p>` : ''; })() : ''}
      ${cur.time ? `<p><b>时限：</b>${Math.round(cur.time / 60)} 分钟</p><p><b>导管：</b>清完房间里的敌人后开启</p>` : ''}
      <p><b>层数：</b>${layerCount(cur)}${cur.kind === 'ded' ? '（另有入口）' : ''} · <b>敌人：</b>${[...npcs].map(([t, n]) => `${esc(npcName(t))} ×${n}`).join('、') || '—'}</p>
      ${cur.src ? `<p class="text-muted">刷怪资料：${cur.src.map((u) => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(new URL(u).hostname)}</a>`).join('、')}</p>` : ''}
    </div>`;
}
// 深渊设置页：等级卡片 + 天气选择 + 这个等级的刷怪池（每层从里面随机抽）
// 刷怪池默认只列每种组合的短名，点「展开」才列全部船名和数量（换等级、换天气都保持）
let abyOpen = false;
export const toggleAbyssPool = () => { abyOpen = !abyOpen; };
// 战利品：先读实跑数据；这一级还没有数据时提示暂不掉落（有数据时不再写说明）
function lootLine(cur) {
  if (!LD) { loadLoot().then(() => H.rerender?.()); return ''; }
  const n = LD.tiers?.[cur.tier]?.length || 0;
  return n ? ''
    : '<p class="text-muted"><b>战利品：</b>这一级还没有实跑数据，暂不掉落。</p>';
}
// 作弊自选：天气强度、每层的组合（按阵营分组），选了组合再列它的 NPC 填数量（空着照实测随机，0 = 不要）
function gmPickHtml(cur, g) {
  const { esc } = H;
  const totalN = cur.pool.reduce((a, sp) => a + (sp.n || 0), 0);
  const fac = new Map();
  for (const sp of cur.pool) { if (!fac.has(sp.f)) fac.set(sp.f, []); fac.get(sp.f).push(sp); }
  const room = (ri) => {
    const gp = g.rooms?.[ri] || {}, sp = gp.sp ? cur.pool.find((x) => x.id === gp.sp) : null;
    const opts = [...fac].map(([f, sps]) => `<optgroup label="${esc(f)}">${sps.map((x) => `<option value="${esc(x.id)}"${x === sp ? ' selected' : ''}>${esc(x.name || brief0(x))}${x.n && totalN ? `（${Math.round(x.n / totalN * 100)}%）` : ''}</option>`).join('')}</optgroup>`).join('');
    const ns = sp ? spTypes(sp).map(([t, r]) => `<label class="pl-gm-n"><span>${esc(npcName(t))}</span><input type="number" class="pi-input" min="0" max="50" placeholder="${esc(r)}" value="${gp.n?.[t] ?? ''}" data-pl-gm-n="${ri}:${t}"></label>`).join('') : '';
    return `<div class="pl-gm-room"><div class="pl-gm-rh"><b>${EN() ? `Pocket ${ri + 1}` : `第 ${ri + 1} 层`}</b><select class="plain-select" data-pl-gm-sp="${ri}"><option value="">随机</option>${opts}</select></div>${ns ? `<div class="pl-gm-ns">${ns}</div>` : ''}</div>`;
  };
  return `<div class="pl-gm-pick"><p><b>自选刷怪（作弊）</b></p>
    <div class="pl-gm-rh"><span>天气强度</span><select class="plain-select" data-pl-gm-lv><option value="-1">随机</option>${cur.lv.map((v, i) => `<option value="${i}"${g.lv === i ? ' selected' : ''}>${v}%</option>`).join('')}</select></div>
    ${cur.rooms.map((_, ri) => room(ri)).join('')}</div>`;
}
function abyssSetupHtml(list, cur, wxSel, gm) {
  const { esc } = H;
  const wxKeys = Object.keys(cur.wx);
  const wk = cur.wx[wxSel] ? wxSel : wxKeys[0];
  const w = cur.wx[wk];
  const env = H.ctx.data.env?.get(w.b[w.b.length - 1]);
  const groups = (sp) => sp.g.map(([a, b, ids, opt]) => `${[...new Set(ids)].map((t) => esc(npcName(t))).join(' / ')} ×${a === b ? a : `${a}-${b}`}${opt ? '<em>（不用清）</em>' : ''}`).join(EN() ? ', ' : '、');
  // 实测统计（parts）：每个 NPC 写实测出现过的数量范围；护卫写出现概率
  const sep = EN() ? ', ' : '、';
  const range = (h) => { const ks = h.map((v, k) => (v ? k : -1)).filter((k) => k > 0); return ks.length ? (ks[0] === ks[ks.length - 1] ? ks[0] : `${ks[0]}-${ks[ks.length - 1]}`) : 0; };
  const pct = (x) => (x > 0 && x < 0.005 ? '<1%' : `${Math.round(x * 100)}%`);
  const partHtml = (pt) => pt.g.map(([t, h]) => `${esc(npcName(t))} ×${range(h)}`).join(sep);
  const totalN = cur.pool.reduce((a, sp) => a + (sp.n || 0), 0);
  const spHtml = (sp) => (sp.parts
    ? `<p><b>${esc(sp.name)}</b><em>（${pct(sp.n / totalN)}，每房 ${sp.parts[0].tot[0]}-${sp.parts[0].tot[1]} 艘）</em>${partHtml(sp.parts[0])}${sp.parts.slice(1).map((pt) => `<span><em>${pct(pt.p)} 带${esc(pt.esc)}护卫（${pt.tot[0]}-${pt.tot[1]} 艘）：</em>${partHtml(pt)}</span>`).join('')}</p>`
    : `<p>${groups(sp)}${sp.max ? `<em>（每房最多 ${sp.max} 艘）</em>` : ''}${sp.inf ? ' <i>推断</i>' : ''}${sp.note ? `<span>${esc(sp.note)}</span>` : ''}</p>`);
  // 收起时每种组合只写一个短名：实测房间类型写名字和占比；资料表写第一组的船名（多组加「等」）
  const brief = (sp) => (sp.parts
    ? `<span class="pl-aby-chip">${esc(sp.name)}<em>${pct(sp.n / totalN)}</em></span>`
    : `<span class="pl-aby-chip">${[...new Set(sp.g[0][2])].slice(0, 2).map((t) => esc(npcName(t))).join(' / ')}${sp.g.length > 1 ? '<em>等</em>' : ''}</span>`);
  const fac = new Map();
  for (const sp of cur.pool) { if (!fac.has(sp.f)) fac.set(sp.f, []); fac.get(sp.f).push(sp); }
  return `<div class="pl-sites">${list.map((s) => `<button type="button" class="pl-site-card${s === cur ? ' on' : ''}" data-pl-site="${esc(s.id)}"><b>${esc(L(s))}</b><span>${esc(L(s, 'sub') || '')}</span></button>`).join('')}</div>
    <div class="pl-sites pl-aby-wx">${wxKeys.map((k) => `<button type="button" class="pl-site-card${k === wk ? ' on' : ''}" data-pl-aby-wx="${esc(k)}"><b>${esc(EN() ? cur.wx[k].en : cur.wx[k].name)}</b></button>`).join('')}</div>
    <div class="pl-site-detail">
      <p><b>舰船限制：</b>${esc(L(cur, 'ships'))}</p>
      <p><b>天气：</b>${esc(EN() ? w.en : w.name)}，强度 ${cur.lv.join('% 或 ')}%（随机）<span>（玩家和 NPC 都受影响）</span></p>
      ${env?.desc?.length ? `<p class="text-muted">最强一档：${env.desc.map((d) => esc(d[EN() ? 1 : 0])).join('；')}</p>` : ''}
      <p><b>时限：</b>${Math.round(cur.time / 60)} 分钟 · <b>层数：</b>${layerCount(cur)} · <b>导管：</b>清完房间里的敌人后开启</p>
      ${lootLine(cur)}
      ${gm ? gmPickHtml(cur, gm[cur.id] || {}) : ''}
      ${abyOpen
        ? `<div class="pl-aby-pool">${[...fac].map(([f, sps]) => `<div><b>${esc(f)}</b>${sps.map(spHtml).join('')}</div>`).join('')}</div>
      ${cur.pool.some((sp) => sp.inf) ? '<p class="text-muted">标「推断」的组合资料里没有：照 T5 同类组合换成 T6 版本的 NPC（数量没改）</p>' : ''}
      <p class="text-muted">星空：客户端深渊场景 ad0${cur.tier}（编号对应等级是推断）</p>`
        : `<div class="pl-aby-pool pl-aby-brief">${[...fac].map(([f, sps]) => `<div><b>${esc(f)}</b><p>${sps.map(brief).join('')}</p></div>`).join('')}</div>`}
      <button type="button" class="btn btn-ghost btn-sm pl-aby-more" data-pl-aby-more>${abyOpen ? '收起' : `展开全部 ${cur.pool.length} 种组合（船名和数量）`}</button>
      ${abyOpen && cur.src ? `<p class="text-muted">刷怪资料：${cur.src.map((u) => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(new URL(u).hostname)}${new URL(u).pathname.length > 1 ? ` · ${esc(decodeURIComponent(new URL(u).pathname.split('/').pop()).replace(/_/g, ' '))}` : ''}</a>`).join('、')}</p>` : ''}
    </div>`;
}
export const siteDefault = (kind) => SITES.find((s) => s.kind === kind)?.id || '';
