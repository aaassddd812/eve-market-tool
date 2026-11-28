// ===== 手游装配适配层：让装配页（fitting.js）直接用手游数据 =====
// 手游模式（js/game.js）下 fitting.js 用这个模块代替 fit-engine.js：对外的函数、常量、返回结构和 fit-engine.js 一样，
// 里面换成 echoes-data.json（server/build_echoes.py 从开源装配工具 SWEET 的数据库导出）和 echoes-engine.js（SWEET 计算的移植）。
// 装配页的界面、保存、草稿、分享链接都照旧，只是数据和计算换了。
//
// 对应关系：
//   槽位  装配页 high / mid / low / rig / eng  ←→  引擎 high / mid / low / combatRig（战斗改装件）/ engineeringRig（工程改装件）
//   无人机  装配页 fit.drones [{type, count, active}]  ←→  引擎 drone 槽，一架一格（count 架就占 count 格，前 active 架开启）
//   状态  online（主动装备 = 关闭）→ inactive；active / overload 照传（SWEET 里超载和开启一样，手游装备都不显示超载）；
//         被动装备手游没有开关，按开启算；离线（offline）手游没有，当作没装
//   分类  物品分类按 fit-engine.js 的 CAT 编号给（舰船 6、装备 7、无人机 18、技能 16），装配页的标签页、拖放规则不用改
//   植入体  装配页 fit.implants [{id, level, units: {槽位等级: 元件}}]（一个主植入体 + 若干副植入体）←→ 引擎 implants [{id, level, modules}]
//   纳米核心  装配页 fit.nano {id, main}（核心 + 主词条）←→ 引擎 nanocore {id, main}；词条数据在 echoes-nano.json，用到时才加载（loadNano）
// 名称按界面语言取：英文界面英文名，国际服取 zh（国际服中文），国服取 zhcn（国服叫法），国服缺的退回国际服中文。
// 舰载机、旗舰的机库 / 防御改装件暂不在装配页里（引擎支持，界面以后再加）。
import * as EE from './echoes-engine.js?v=v1';
import { ECHOES_SERVER } from './game.js?v=1';

export const ECHOES = true;
const DATA_URL = './echoes-data.json?v=1';
const DESC_URL = './echoes-desc.json?v=1';
const NANO_URL = './echoes-nano.json?v=1';

export const SLOTS = ['high', 'mid', 'low', 'rig', 'eng'];
const ES = { high: 'high', mid: 'mid', low: 'low', rig: 'combatRig', eng: 'engineeringRig' };
const SE = Object.fromEntries(Object.entries(ES).map(([k, v]) => [v, k]));
export const SLOT_NAME = { high: '高槽', mid: '中槽', low: '低槽', rig: '战斗改装件', eng: '工程改装件' };
export const CAT = { ship: 6, module: 7, charge: 8, skill: 16, drone: 18, implant: 20, subsystem: 32, fighter: 87, unit: 1601 };   // unit：植入体元件（只在点了植入体的元件槽位后列出）
const A = EE.ATTR;
// 装配页按属性编号取的几样东西。手游没有的（CPU、校准值、舰载机、弹药组……）给一个物品上没有的负编号，取出来就是空
const NONE = -1001;
const DRONE_SLOT = -1002;   // 无人机每架占一格：给无人机物品加这个伪属性 = 1，装配页的「挂舱」就按格数算
const MAX_ACTIVE = -1003;   // 同时开启的无人机上限：手游没有单独的上限，按无人机格数
export const AT = {
  cpu: NONE, power: A.pgNeed, upgradeCost: NONE, volume: DRONE_SLOT, capacity: A.cargo, maxRange: A.optimal,
  speed: A.activationTime, damageMultiplier: A.damageMultiplier,
  droneBandwidth: A.droneBandwidth, droneBandwidthUsed: NONE, maxActiveDrones: MAX_ACTIVE,
  fighterSquadronSize: NONE, fighterTubes: NONE, fighterLightSlots: NONE, fighterSupportSlots: NONE, fighterHeavySlots: NONE,
  fighterIsSupport: NONE, fighterIsHeavy: NONE, fighterIsLight: NONE, subSystemSlot: NONE,
  chargeGroups: [], reqSkills: []
};
export const DAMAGE = [A.em, A.thermal, A.kinetic, A.explosive];
export const GROUP_SHIP_MODE = -1, BURST_GROUP = -1, BURST_CHARGES = [];

// ---------- 名称 ----------
const LANG = () => (window.I18N?.lang === 'en' ? 0 : ECHOES_SERVER === 'cn' ? 2 : 1);
export const pick = (n) => {
  if (!Array.isArray(n)) return n || '';
  const i = LANG();
  return n[i] || (i === 2 ? n[1] : '') || n[0] || '';
};

// ---------- 数值显示：属性自带的显示公式（A*100、(1-A)*100、A/1000、bool(A)…），自己解析、不用 eval ----------
export function evalFormula(f, x) {
  const src = String(f || 'A').replace(/\s+/g, '');
  let i = 0;
  const peek = () => src[i];
  const expr = () => { let v = term(); while (peek() === '+' || peek() === '-') { const op = src[i++]; const r = term(); v = op === '+' ? v + r : v - r; } return v; };
  const term = () => { let v = unary(); while (peek() === '*' || peek() === '/') { const op = src[i++]; const r = unary(); v = op === '*' ? v * r : v / r; } return v; };
  const unary = () => { if (peek() === '-') { i++; return -unary(); } if (peek() === '+') { i++; return unary(); } return atom(); };
  const atom = () => {
    if (src.startsWith('bool(', i)) { i += 5; const v = expr(); i++; return v ? 1 : 0; }
    if (peek() === '(') { i++; const v = expr(); i++; return v; }
    if (peek() === 'A') { i++; return x; }
    const m = /^\d+(\.\d+)?/.exec(src.slice(i));
    if (!m) throw new Error('bad formula');
    i += m[0].length;
    return Number(m[0]);
  };
  try { const v = expr(); return i === src.length ? v : x; } catch { return x; }
}
function fmtNum(v) {
  if (!Number.isFinite(v)) return '—';
  const a = Math.abs(v);
  const digits = a >= 1000 ? 0 : a >= 100 ? 1 : a >= 1 ? 2 : 4;
  return Number(v.toFixed(digits)).toLocaleString('zh-CN', { maximumFractionDigits: digits });
}
let D = null;   // echoes-data.json（loadFitData 之后）
export function attrName(id) { return pick(D?.attr[id]?.n) || D?.attr[id]?.k || String(id); }
// 属性值按显示公式换算、带单位（单位按界面语言取，去掉库里单位末尾的「.」「:」）
export function fmtAttr(id, raw) {
  const a = D?.attr[id] || {};
  if (/^bool\(/.test(a.f || '')) return raw ? '是' : '否';
  const v = evalFormula(a.f, raw);
  const unit = pick(a.un).replace(/[.:]$/, '');
  return `${fmtNum(v)}${unit ? (unit.startsWith('%') ? unit : ' ' + unit) : ''}`;
}
const highIsGood = (id) => D?.attr[id]?.hi !== 0;

// ---------- 数据 ----------
const catOf = (id) => Math.floor(id / 1e9);
const groupOf = (id) => Math.floor(id / 1e6);
const DRONE_ENGINE = new Set(['drone']);
// 植入体元件的市场分组：通用元件、进阶元件（通用槽可装）/ 反应植入体元件（副植入体的通用槽可装）
const MG_UNIT = { 2000050: 2, 2000051: 2, 2000052: 5 };
export async function loadFitData() {
  const r = await fetch(DATA_URL);
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return build(await r.json());
}
function build(raw) {
  D = raw;
  const P = EE.prepare(raw);
  const groups = new Map(Object.entries(raw.grp).map(([id, n]) => [Number(id), { id: Number(id), name: pick(n), category: null }]));
  const markets = new Map(Object.entries(raw.mg).map(([id, m]) => [Number(id), { id: Number(id), name: pick(m.n), parent: m.p || 0, children: [], types: [] }]));
  const types = new Map();
  const byName = new Map();
  // 分支 / 升级槽位指定的元件（不在市场分组里）
  const fixedUnits = new Set();
  for (const v of Object.values(raw.imp || {})) for (const f of Object.values(v.fw || {})) if (f[0] === 1 || f[0] === 3) for (const u of f.slice(1)) fixedUnits.add(u);
  for (const [key, it] of Object.entries(raw.it)) {
    const id = Number(key);
    const cat = catOf(id);
    const a = new Map(Object.entries(it.a || {}).map(([k, v]) => [Number(k), v]));
    const es = cat === 10 || cat === 49 ? null : EE.slotTypeOf(P, id);
    let category = null, slot = null;
    if (cat === 10) category = CAT.ship;
    else if (cat === 49) category = CAT.skill;
    else if (SE[es]) { category = CAT.module; slot = SE[es]; }
    else if (DRONE_ENGINE.has(es)) { category = CAT.drone; a.set(DRONE_SLOT, 1); }
    let pool = 0;   // 元件能装进哪种通用槽（2 通用 / 5 反应），分支 / 升级元件为 0
    if (cat === 16 && !category) {
      const k = raw.imp?.[id]?.t;
      if (k === 0 || k === 4) category = CAT.implant;
      else {
        pool = (it.mg && P.mgChain(it.mg).map((g) => MG_UNIT[g]).find(Boolean)) || 0;
        if (pool || fixedUnits.has(id)) category = CAT.unit;
      }
    }
    const name = pick(it.n) || String(id);
    const t = {
      id, name, en: it.n?.[0] || '', alt: [it.n?.[1], it.n?.[2]].filter((x) => x && x !== name), group: groupOf(id), category, market: it.mg || 0,
      meta: (it.a?.[A.techLevel] || 1) >= 2 ? 2 : 1, attrs: a,
      effects: it.main || it.onl || it.act ? [1] : [],   // 技能「影响装配」试算只看有加成代码的
      slot, turret: false, launcher: false,
      // 能开关的：有激活时间（武器、护盾回充增量器等，关了不算伤害、不耗电容）或有开启时的加成代码；改装件没有开关
      activatable: (Boolean(it.act) || (it.a?.[A.activationTime] || 0) > 0) && slot !== 'rig' && slot !== 'eng', overloadable: false,
      skills: (it.pre || []).map((s) => String(s).split('|').map(Number)).filter(([s]) => s).map(([s, l]) => [s, l || 1]),
      raw: it, ecat: cat, pool
    };
    types.set(id, t);
    byName.set(name.toLowerCase(), t);
    if (t.en) byName.set(t.en.toLowerCase(), t);
    const g = groups.get(t.group);
    if (g && g.category == null) g.category = category;
  }
  for (const m of markets.values()) if (m.parent && markets.has(m.parent)) markets.get(m.parent).children.push(m);
  for (const t of types.values()) if (t.market && markets.has(t.market)) markets.get(t.market).types.push(t);
  const skills = [...types.values()].filter((t) => t.category === CAT.skill);
  const modes = new Map(Object.entries(raw.modes || {}).map(([k, v]) => [Number(k), v.map(Number)]));
  return { echoes: true, P, raw, attrs: new Map(), effects: new Map(), groups, markets, types, byName, skills, char: new Map(), cloud: new Map(), hulls: new Map(), env: new Map(), envLists: new Map(), dbuffs: new Map(), modes, canFit: {} };
}

// 物品说明（echoes-desc.json：id → [英文, 国际服中文, 国服中文]（后两个相同时只有前两个），打开详情才加载）
let descP = null;
export function describe(id) {
  if (!descP) descP = fetch(DESC_URL).then((r) => (r.ok ? r.json() : {})).catch(() => { descP = null; return {}; });
  return descP.then((d) => String(pick(d[id]) || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').trim());
}

// ---------- 装配 → 引擎 ----------
function engineSkills(skills) {
  if (skills === 'max' || skills == null) return 'max';
  return skills instanceof Map ? skills : 'max';
}
function engineState(t, m) {
  if (!t.activatable) return 'active';
  return m.state === 'overload' ? 'overload' : m.state === 'active' ? 'active' : 'inactive';
}
// 返回 { fit: 引擎装配, droneAt: 第 i 组无人机在引擎 drone 槽的第一格 }
function toEngine(data, fit) {
  const slots = {};
  for (const s of SLOTS) {
    slots[ES[s]] = (fit.slots?.[s] || []).map((m) => {
      const t = m && data.types.get(m.type);
      return t && m.state !== 'offline' ? { id: t.id, state: engineState(t, m) } : null;
    });
  }
  const drones = [], droneAt = [];
  for (const d of fit.drones || []) {
    droneAt.push(drones.length);
    for (let k = 0; k < (d.count || 1); k++) drones.push({ id: d.type, state: k < (d.active || 0) ? 'active' : 'inactive' });
  }
  slots.drone = drones;
  const list = data.modes.get(fit.ship) || [];
  const mode = Boolean(fit.mode && list.length > 1 && fit.mode !== list[0]);
  const implants = (fit.implants || []).map((i) => ({ id: i.id, level: i.level || 1, modules: i.units || {} }));
  // 纳米核心：echoes-nano.json 到了才算（没到时引擎只会给「未加载」的提示）
  const nanocore = NANO && fit.nano?.id ? { id: fit.nano.id, main: fit.nano.main || 0 } : undefined;
  return { fit: { ship: fit.ship, slots, mode, implants, nanocore }, droneAt };
}

// 和 fit-engine.js 的 computeFit 一样返回 { data, fit, char, ship, modules, charges, drones, implants }，每项有 .attr(属性) 取修正后的值；
// 另带 r（引擎的完整结果）给 fitStats 用
export function computeFit(data, fit, skills = 'max') {
  const shipType = data.types.get(fit?.ship);
  if (!shipType || shipType.category !== CAT.ship) return null;
  const { fit: ef, droneAt } = toEngine(data, fit);
  const s = EE.simulate(data.P, ef, { skills: engineSkills(skills), implantLevels: IMP_TOTAL });
  const r = s.result();
  const val = (target, a) => { const v = s.value(target, a); return Number.isFinite(v) ? v : 0; };
  const errs = new Map(r.errors.map((e) => [e.slot + ':' + e.index, e.reason]));
  const ship = { type: shipType, base: shipType.attrs, attr: (a) => val('ship', a) };
  const char = { attr: (a) => (a === MAX_ACTIVE ? r.slots.drone || 0 : val('character', a)) };
  const modules = [];
  for (const sl of SLOTS) {
    (fit.slots?.[sl] || []).forEach((m, index) => {
      const t = m && data.types.get(m.type);
      if (!t || m.state === 'offline') return;
      const target = { slot: ES[sl], index };
      modules.push({ type: t, slot: sl, index, state: m.state, charge: null, base: t.attrs, info: r.modules[ES[sl]]?.[index] || null, error: errs.get(ES[sl] + ':' + index) || '', attr: (a) => val(target, a) });
    });
  }
  const drones = (fit.drones || []).map((d, i) => {
    const t = data.types.get(d.type);
    const target = { slot: 'drone', index: droneAt[i] };
    const infos = (r.modules.drone || []).slice(droneAt[i], droneAt[i] + (d.count || 1)).filter(Boolean);
    return { type: t, count: d.count, active: d.active, base: t?.attrs || new Map(), infos, error: errs.get('drone:' + droneAt[i]) || '', attr: (a) => val(target, a) };
  });
  return { data, fit, char, ship, modules, charges: [], drones, implants: [], skills: new Map(), r, session: s };
}

const sum = (list, f) => list.reduce((n, x) => n + (f(x) || 0), 0);
// 和 fit-engine.js 的 fitStats 同样的结构（手游没有的 CPU、校准值、安装座、舰载机都是 0），另带 echoes（引擎原始结果）
export function fitStats(calc) {
  const { r, fit, modules, drones, data } = calc;
  const slots = Object.fromEntries(SLOTS.map((s) => [s, r.slots[ES[s]] || 0]));
  const used = Object.fromEntries(SLOTS.map((s) => [s, (fit.slots?.[s] || []).filter(Boolean).length]));
  const zero = () => ({ used: 0, total: 0 });
  const droneCount = sum(fit.drones || [], (d) => d.count);
  const resources = {
    cpu: zero(), calibration: zero(), turrets: zero(), launchers: zero(),
    power: { used: r.pg.used, total: r.pg.output },
    droneBay: { used: droneCount, total: r.slots.drone || 0 },
    bandwidth: { used: Math.max(0, ...(fit.drones || []).map((d) => data.types.get(d.type)?.attrs.get(A.moduleSize) || 0)), total: r.drones.bandwidth || 0 },
    activeDrones: { used: sum(fit.drones || [], (d) => d.active), total: r.slots.drone || 0 },
    fighterBay: zero(), fighterTubes: zero(), fighterLight: zero(), fighterSupport: zero(), fighterHeavy: zero()
  };
  const dmg = [r.damage.em, r.damage.thermal, r.damage.kinetic, r.damage.explosive];
  const alpha = r.alpha.total || 0;
  const weapon = {
    total: r.dps.total, turret: r.dps.turret, missile: r.dps.missile, drone: r.dps.drone, fighter: 0, doomsday: 0,
    volley: alpha, types: dmg.map((x) => (alpha ? x / alpha * r.dps.total : 0))
  };
  const weapons = modules.filter((m) => m.info?.dps > 0).map((m) => ({
    module: m, dps: m.info.dps, volley: m.info.alpha || 0,
    dmg: m.info.damage ? [m.info.damage.em, m.info.damage.thermal, m.info.damage.kinetic, m.info.damage.explosive] : [0, 0, 0, 0],
    range: m.info.optimal || m.info.missileRange || 0, falloff: m.info.falloff || 0
  }));
  const miners = modules.filter((m) => m.info?.miningAmount).map((m) => ({
    module: m, amount: m.info.miningAmount, cycle: m.info.cycleTime || 0, yps: (m.info.miningPerMinute || 0) / 60
  }));
  const mining = {
    total: (r.mining.perMinute || 0) / 60, modules: (r.mining.turretPerMinute || 0) / 60, drones: (r.mining.dronePerMinute || 0) / 60,
    waste: 0, miners, perMinute: r.mining.perMinute || 0, timeToFill: r.mining.timeToFill
  };
  const layer = (k) => ({ hp: r.hp[k], resist: r.resist[k], ehp: r.ehp[k] });
  const defense = {
    ehp: r.ehp.total, weakest: r.ehp.weakest, shield: layer('shield'), armor: layer('armor'), hull: layer('hull'),
    passiveRegen: r.tank.passiveShield,
    reps: { shield: r.tank.shieldBooster, armor: r.tank.armorRepair, hull: 0 },
    repsEhp: { shield: r.tank.shieldBoosterEhp, armor: r.tank.armorRepairEhp, hull: 0 }
  };
  const capacitor = {
    capacity: r.cap.capacity, recharge: r.cap.rechargeTime, peak: r.cap.peakRechargeRate, usage: r.cap.totalNeed,
    stable: r.cap.stable, level: r.cap.stableFraction ?? 0, lasts: r.cap.lastsSeconds ?? 0
  };
  const navigation = {
    velocity: r.nav.maxVelocity, align: r.nav.warpPrepTime, warp: r.nav.warpSpeed, signature: r.nav.signatureRadius,
    mass: r.nav.mass, agility: r.nav.agility, flight: r.nav.flightVelocity
  };
  const targeting = {
    range: r.target.range, scanRes: r.target.scanResolution, maxTargets: r.target.maxTargets,
    sensor: r.target.sensorStrength, sensorType: '', droneControl: r.drones.controlRange
  };
  // 装不上的（引擎排除了，不参与计算）、被调整的（如同类开启数上限）、能量栅格超出
  const problems = [];
  for (const s of SLOTS) if (used[s] > slots[s]) problems.push({ level: 'error', text: `${SLOT_NAME[s]}超出 ${used[s] - slots[s]} 个` });
  if (resources.power.used > resources.power.total + 1e-6) problems.push({ level: 'error', text: `能量栅格超出 ${(resources.power.used - resources.power.total).toFixed(1)} MW` });
  if (droneCount > resources.droneBay.total) problems.push({ level: 'error', text: `无人机超出 ${droneCount - resources.droneBay.total} 架（共 ${resources.droneBay.total} 格）` });
  const find = (e) => (e.slot === 'drone' ? null : modules.find((m) => ES[m.slot] === e.slot && m.index === e.index) || null);
  const nameOf = (id) => data.types.get(id)?.name || String(id);
  for (const e of r.errors) problems.push({ level: 'error', text: `${nameOf(e.id)}：${e.reason}`, module: find(e) });
  for (const e of r.warnings) problems.push({ level: 'warn', text: `${nameOf(e.id)}：${e.reason}`, module: find(e) });
  return { slots, used, resources, weapon, weapons, droneDps: [], mining, defense, capacitor, navigation, targeting, cargo: r.hold.cargo, problems, echoes: r };
}

// ---------- 能否装上（只看物品和舰船，不看已装的；同类数量上限等在装上后的问题里提示） ----------
const SHIP = new Map();   // 舰船 → 空船会话（槽位数、尺寸、带宽、限定装配的属性），全部 5 级
function shipCtx(data, shipId) {
  if (!SHIP.has(shipId)) {
    const s = EE.simulate(data.P, { ship: shipId, slots: {} }, { skills: 'max' });
    SHIP.set(shipId, { s, counts: { ...s.sim.counts }, size: s.sim.st.ship.size, bw: s.sim.shipVal(A.droneBandwidth) });
  }
  return SHIP.get(shipId);
}
export function cannotFit(data, shipType, t) {
  if (!shipType || !t) return '不是可装配的装备';
  const es = t.category === CAT.drone ? 'drone' : ES[t.slot];
  if (!es) return '不是可装配的装备';
  if (!EE.slotTypesOf(data.P, t.id, shipType.id).includes(es)) return '该物品不能装在这个槽位';
  const c = shipCtx(data, shipType.id);
  if (!c.counts[es]) return '这艘船没有这种槽位';
  const base = t.raw?.a || {};
  if (base[A.moduleCanFitAttributeID] != null && c.s.sim.calc.value(c.s.sim.st.ship, Math.trunc(base[A.moduleCanFitAttributeID]), false) === 0) return '这艘船不能装这类装备';
  if (es === 'drone') {
    const size = base[A.moduleSize] ?? Number.MAX_VALUE;
    return size <= c.bw ? null : `无人机带宽不足（需要 ${size}，舰船 ${c.bw}）`;
  }
  if (t.raw?.lic && !t.raw.lic.includes(c.size)) return '舰船尺寸不符（该装备的尺寸许可不含这艘船）';
  return null;
}
export const chargeFits = () => false;
export const chargeCount = () => 0;

// ---------- 植入体 ----------
// 一个主植入体 + 若干副植入体（同一个不能装两次），等级 1–45；每 5 级一个元件槽位（SWEET 不按等级锁槽位，照搬）：
//   通用槽（2）装通用 / 进阶元件，反应槽（5，副植入体）装反应植入体元件，分支（1，15 / 30 级）和升级（3，45 级）只能装指定的两三个
export const IMPLANT_MAX_LEVEL = 45;
export const UNIT_KIND = { 1: '分支', 2: '通用元件', 3: '升级', 5: '反应元件' };
// 角色植入体总等级（全局护盾 / 装甲加成，SWEET 在角色资料里填，默认 0）
let IMP_TOTAL = 0;
export const setImplantTotal = (n) => { IMP_TOTAL = Math.max(0, Math.round(Number(n) || 0)); };
export function implantInfo(id) {
  const v = D?.imp?.[id];
  if (!v || (v.t !== 0 && v.t !== 4)) return null;
  const fw = v.fw || {};
  const slots = Object.keys(fw).map(Number).filter((k) => fw[k] && fw[k][0] !== -1).sort((a, b) => a - b)
    .map((k) => ({ slot: k, kind: fw[k][0], allowed: fw[k][0] === 2 || fw[k][0] === 5 ? null : fw[k].slice(1) }));
  return { slave: v.t === 4, slots };
}
// 某个元件槽位能装的元件
export function unitChoices(data, implantId, slot) {
  const def = implantInfo(implantId)?.slots.find((x) => x.slot === slot);
  if (!def) return [];
  if (def.allowed) return def.allowed.map((id) => data.types.get(id)).filter(Boolean);
  if (!POOL.has(def.kind)) POOL.set(def.kind, [...data.types.values()].filter((t) => t.category === CAT.unit && t.pool === def.kind));
  return POOL.get(def.kind).slice();
}
const POOL = new Map();   // 通用槽 / 反应槽 → 能装的元件

// ---------- 纳米核心 ----------
// echoes-nano.json（6.7 MB，压缩后约 440 KB）在装配页打开手游装配时才加载；加载完挂到引擎上，之后的计算都带纳米核心
let NANO = null, nanoP = null;
export const nanoReady = () => Boolean(NANO);
export function loadNano(data) {
  if (!nanoP) {
    nanoP = fetch(NANO_URL).then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then((n) => { data.P.attachNano(n); NANO = n; return n; })
      .catch((e) => { nanoP = null; throw e; });
  }
  return nanoP;
}
// 这艘船能装的纳米核心（库里列了但没有核心数据的不要）：[{ type, fg: 类型（攻击型 / 防御型…） }]
export function shipNanocores(data, shipId) {
  if (!NANO) return [];
  return (NANO.shipNano?.[shipId] || []).filter((id) => NANO.nano[id]).map((id) => ({ type: data.types.get(id), fg: NANO.nano[id].fg || '' })).filter((x) => x.type);
}
// 纳米核心的主词条（选一个）：[{ id, name, value: 数值文字 }]，数值取词条最低一档（SWEET 主词条固定第 0 档）
export function nanoMains(id) {
  const det = NANO?.nano[id];
  if (!det) return [];
  return (det.sel || []).map((aid) => {
    const it = NANO.it[aid];
    if (!it) return null;
    const [k, v] = Object.entries(it.a || {})[0] || [];
    const txt = k == null ? '' : fmtAttr(Number(k), v);
    return { id: aid, name: pick(it.n) || String(aid), value: txt && v > 0 && !txt.startsWith('-') ? '+' + txt : txt };
  }).filter(Boolean);
}

// ---------- 技能 ----------
// 技能要求（舰船、装备、无人机的前置技能，连同前置的前置）；手游数据里通常只有技能本身带前置
export function missingSkills(data, fit, levels, all5 = null) {
  const need = new Map(EE.requiredSkills(data.P, toEngine(data, fit).fit).map((x) => [x.id, x.level]));
  if (all5) for (const s of all5) need.set(s, 5);
  return [...need].filter(([s, l]) => (levels.get(s) || 0) < l).map(([s, l]) => ({ type: data.types.get(s), need: l, have: levels.get(s) || 0 }));
}
// 哪些技能影响这套装配：全部 5 级算一遍，再把某个技能降到 0 级重算，结果有变化就算（同 fit-engine.js）
export function skillImpactCtx(data, fit) {
  const all5 = new Map(data.skills.map((s) => [s.id, 5]));
  const sig = (c) => JSON.stringify(c.r, (k, v) => (typeof v === 'number' ? +v.toPrecision(7) : v));
  const base = computeFit(data, fit, all5);
  return { data, fit, all5, sig, base: base && sig(base) };
}
export function skillAffects(ctx, ids) {
  if (!ctx.base) return [];
  return ids.filter((id) => {
    if (!ctx.data.types.get(id)?.effects?.length) return false;
    const m = new Map(ctx.all5);
    m.set(id, 0);
    const c = computeFit(ctx.data, ctx.fit, m);
    return c && ctx.sig(c) !== ctx.base;
  });
}

// ---------- 舰船模式（手游：普通模式 / 工业模式等，第一个是不开模式） ----------
export function modeOf(data, fit) {
  const list = data.modes.get(fit.ship) || [];
  return list.includes(fit.mode) ? fit.mode : list[0];
}
export const modeLabel = (data, id) => data.types.get(id)?.name || String(id);

// ---------- 端游才有的：云计算、天象、舰队加成 ----------
export const setCloud = () => {}, setEnv = () => {}, setFleet = () => {};
export const getEnv = () => [], getFleet = () => [];
export const cloudInfo = () => [], envInfo = () => [], buffText = () => [];
export const fleetBoost = () => null;

// ---------- 物品详情用 ----------
// 属性按编号段分组（库里没有界面分组，按编号规律划分：100 段导航、160 段装配、200 段护盾……）
const SECTIONS = [
  [1, 99, '基本'], [160, 199, '装配'], [400, 482, '武器'], [489, 499, '武器'], [483, 488, '无人机'], [200, 229, '护盾'], [230, 259, '装甲'],
  [260, 299, '结构'], [300, 329, '电容'], [330, 399, '锁定'], [100, 159, '导航'], [580, 581, '采矿'], [619, 631, '货舱']
];
const SECTION_ORDER = [...new Set(SECTIONS.map((x) => x[2])), '其他'];
const sectionOf = (id) => SECTIONS.find(([a, b]) => id >= a && id <= b)?.[2] || '其他';
const shown = (id, v) => D.attr[id]?.n && D.attr[id]?.av !== 0 && v !== 0 && id > 0;
// [[分组名, [[属性名, 数值文字], …]], …]
export function infoSections(t) {
  const by = new Map(SECTION_ORDER.map((x) => [x, []]));
  for (const [id, v] of [...t.attrs].sort((a, b) => a[0] - b[0])) if (shown(id, v)) by.get(sectionOf(id)).push([attrName(id), fmtAttr(id, v)]);
  return [...by].filter(([, list]) => list.length);
}
// 舰船加成：和 fit-info.json 的 bonus 同样的结构 { s: [[技能, 行]], r: 行 }，每行 [数值文字, null, 说明, 说明]
export function bonusOf(t) {
  const it = t.raw;
  if (!it?.bc?.length) return null;
  const s = [], r = [];
  it.bc.forEach((code, i) => {
    const lines = (D.mod[code] || []).filter((m) => m[0] !== 'self').map(([, , attrId, val, , rn]) => {
      const v = fmtAttr(attrId, val);
      const text = [rn ? pick(D.rn[rn]) : '', attrName(attrId)].filter(Boolean).join(' ');
      return [(val > 0 && !v.startsWith('-') ? '+' : '') + v, null, text, text];
    });
    if (!lines.length) return;
    const sid = it.bs?.[i] || 0;
    if (sid) s.push([sid, lines]); else r.push(...lines);
  });
  return s.length || r.length ? { s, ...(r.length ? { r } : {}) } : null;
}
// 已装配的装备 / 无人机悬停时的属性（已算技能和舰船加成）：[名称, 数值, 变好 / 变差的 class]
const TIP_SKIP = new Set([A.mass, A.volume, A.cargo]);   // 装备自己的质量、体积、弹药容量，悬停时不看
export function tipRows(t, item, limit = 14) {
  const rows = [];
  for (const [id, base] of [...t.attrs].sort((a, b) => a[0] - b[0])) {
    if (!shown(id, base) || TIP_SKIP.has(id) || ['基本', '装配'].includes(sectionOf(id))) continue;
    const v = item.attr(id);
    if (!v) continue;
    const better = base < 0 ? Math.abs(v) > Math.abs(base) : highIsGood(id) ? v > base : v < base;
    const cls = Math.abs(v - base) <= Math.abs(base) * 1e-6 ? '' : better ? 'is-up' : 'is-down';
    rows.push([attrName(id), fmtAttr(id, v), cls]);
    if (rows.length >= limit) break;
  }
  return rows;
}
