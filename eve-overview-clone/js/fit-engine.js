// ===== 模拟装配：属性计算引擎（dogma）=====
// 数据来自 fit-data.json（server/build_fit_data.py 由 CCP 官方 SDE 生成）。
// 计算方式与游戏一致：每个属性 = 基础值，依次应用各效果的修改（预赋值、预乘、预除、加、减、后乘 / 后除 / 百分比、后赋值），
// 不可叠加的属性对装备来源的乘法修改施加叠加惩罚（舰船、技能、植入体、子系统、弹药来源不受惩罚）。
// 绝大多数加成来自效果的 modifierInfo；推进器提速、子系统槽位等少数效果在这里单独实现。

import { serverExtra } from './server-extra.js?v=3';

// ---------- 常用属性 ----------
export const AT = {
  mass: 4, capacity: 38, volume: 161, radius: 162,
  cpu: 50, power: 30, cpuOutput: 48, powerOutput: 11, upgradeCost: 1153, upgradeCapacity: 1132,
  hiSlots: 14, medSlots: 13, lowSlots: 12, rigSlots: 1137, maxSubSystems: 1367, turretSlots: 102, launcherSlots: 101,
  rigSize: 1547, droneCapacity: 283, droneBandwidth: 1271, droneBandwidthUsed: 1272,
  chargeSize: 128, chargeGroups: [604, 605, 606, 609], chargeRate: 56,
  speed: 51, damageMultiplier: 64, duration: 73, capNeed: 6, capacitorBonus: 67, reactivationDelay: 669, colossusSpringboard: 5550,
  em: 114, explosive: 116, kinetic: 117, thermal: 118, missileDamageMultiplier: 212,
  shieldCapacity: 263, armorHP: 265, hp: 9, shieldRecharge: 479, capCapacity: 482, capRecharge: 55,
  maxVelocity: 37, agility: 70, warpSpeedMultiplier: 600, baseWarpSpeed: 1281, signatureRadius: 552,
  maxTargetRange: 76, scanResolution: 564, maxLockedTargets: 192, sensors: [208, 209, 210, 211],
  shieldBonus: 68, armorDamageAmount: 84, structureDamageAmount: 83, chargedArmorDamageMultiplier: 1886, powerTransferAmount: 90,
  spoolMax: 2734,
  miningAmount: 77, miningWastedVolumeMultiplier: 3153, miningWasteProbability: 3154, miningCritChance: 5967, miningCritBonusYield: 5969,
  speedFactor: 20, speedBoostFactor: 567, massAddition: 796, signatureRadiusBonus: 554,
  maxRange: 54, falloff: 158, trackingSpeed: 160, explosionDelay: 281,
  maxGroupFitted: 1544, maxTypeFitted: 2431, maxGroupActive: 763, maxActiveDrones: 352, droneControlDistance: 458,
  skillLevel: 280, subSystemSlot: 1366, fitsToShipType: 1380,
  hiSlotModifier: 1374, medSlotModifier: 1375, lowSlotModifier: 1376, turretHardPointModifier: 1368, launcherHardPointModifier: 1369,
  fighterCapacity: 2055, fighterTubes: 2216, fighterLightSlots: 2217, fighterSupportSlots: 2218, fighterHeavySlots: 2219,
  fighterIsLight: 2212, fighterIsSupport: 2213, fighterIsHeavy: 2214, fighterSquadronSize: 2215,
  fighterAttackDmg: [2227, 2228, 2229, 2230], fighterAttackMult: 2226, fighterAttackDuration: 2233,
  fighterMissileDmg: [2131, 2132, 2133, 2134], fighterMissileMult: 2130, fighterMissileDuration: 2182,
  canFitShipGroup: [1298, 1299, 1300, 1301, 1872, 1879, 1880, 1881, 2065, 2396, 2476, 2477, 2478, 2479, 2480, 2481, 2482, 2483, 2484, 2485],
  canFitShipType: [1302, 1303, 1304, 1305, 1944, 2103, 2463, 2486, 2487, 2488, 2758, 5948],
  reqSkills: [[182, 277], [183, 278], [184, 279], [1285, 1286], [1289, 1287], [1290, 1288]]
};
// 抗性：电磁、热能、动能、爆炸
export const RESIST = {
  shield: [271, 274, 273, 272],
  armor: [267, 270, 269, 268],
  hull: [113, 110, 109, 111]
};
export const DAMAGE = [AT.em, AT.thermal, AT.kinetic, AT.explosive];

export const CAT = { ship: 6, module: 7, charge: 8, skill: 16, drone: 18, implant: 20, subsystem: 32, fighter: 87 };
export const GROUP_SHIP_MODE = 1306;   // 舰船模式切换器
// 装配实际处在的舰船模式：fit.mode 是这条船的模式就用它，否则第一个；这条船没有模式时为 0
// 模式的通用名（不带舰船名）：防御 / 狙击 / 高速，蛇鹈号是主 / 次级 / 三级
export function modeLabel(data, id) {
  const en = data.types.get(id)?.en || '';
  const k = ['Defense', 'Sharpshooter', 'Propulsion', 'Primary', 'Secondary', 'Tertiary'].findIndex((w) => en.includes(` ${w} Mode`));
  return k >= 0 ? ['防御模式', '狙击模式', '高速模式', '主模式', '次级模式', '三级模式'][k] : data.types.get(id)?.name || '';
}
export function modeOf(data, fit) {
  const list = data.modes?.get(fit?.ship) || [];
  return list.includes(fit?.mode) ? fit.mode : list[0] || 0;
}
const EXEMPT = new Set([CAT.ship, CAT.charge, CAT.skill, CAT.implant, CAT.subsystem]);   // 不受叠加惩罚的来源
const EFFECT = { passive: 0, active: 1, target: 2, online: 4, overload: 5 };
const STATE_RANK = { offline: 0, online: 1, active: 2, overload: 3 };
const OP = { preAssign: -1, preMul: 0, preDiv: 1, modAdd: 2, modSub: 3, postMul: 4, postDiv: 5, postPercent: 6, postAssign: 7 };
// 装备周期：取这些持续时间属性里最长的（同 pyfa rawCycleTime）：射速、持续时间、durationHighisGood、四种脉冲投射器
const CYCLE_ATTRS = [51, 73, 3115, 2397, 2398, 2399, 2400];
const PENALTY = (i) => Math.exp(-((i / 2.67) ** 2));
const SLOT_EFFECT = { 12: 'high', 13: 'mid', 11: 'low', 2663: 'rig', 3772: 'sub' };
export const SLOTS = ['high', 'mid', 'low', 'rig', 'sub'];
// 增效剂副作用：SDE dogmaEffects 里带 fittingUsageChanceAttributeID 的 12 个效果（效果 → 几率属性 boosterEffectChance1..5）。
// 游戏里注射时按几率各自掷一次，没中的不生效；装配里默认都不算，fit.sideFx = ['增效剂类型:效果', ...] 列出中了的
export const SIDE_FX = new Map([[2735, 1091], [2736, 1091], [2737, 1089], [2739, 1092], [2741, 1093], [2745, 1090], [2746, 1090], [2747, 1092], [2748, 1093], [2749, 1093], [2791, 1093], [4970, 1089]]);

// ---------- 数据 ----------
let DATA = null;

export function loadFitData(url) {
  if (!DATA) {
    DATA = Promise.all([fetch(url).then((r) => {
      if (!r.ok) throw new Error('装配数据加载失败 HTTP ' + r.status);
      return r.json();
    }), serverExtra()]).then(([raw, extra]) => parse(mergeExtra(raw, extra?.fit))).catch((error) => { DATA = null; throw error; });
  }
  return DATA;
}

// 国服独有的舰船、装备、技能（cn-extra-<服>.json，只含 fit-data.json 里没有的条目）；
// patch：国服平衡改动过的已有舰船 { typeId: [改动的属性, 新效果列表|null] }；adapt：曙光的舰船适性 / 云计算技能
function mergeExtra(raw, extra) {
  if (!extra) return raw;
  for (const k of ['attrs', 'effects', 'groups', 'markets', 'types']) Object.assign(raw[k], extra[k]);
  for (const [id, [attrs, effs]] of Object.entries(extra.patch || {})) {
    const t = raw.types[id];
    if (!t) continue;
    t[5] = { ...t[5], ...attrs };
    if (effs) t[6] = effs;
  }
  if (extra.adapt) raw.adapt = extra.adapt;
  return raw;
}

function parse(raw) {
  const attrs = new Map(Object.entries(raw.attrs).map(([id, [def, stackable, highIsGood, name]]) => [Number(id), { def, stackable: !!stackable, highIsGood: !!highIsGood, name }]));
  const effects = new Map(Object.entries(raw.effects).map(([id, [name, category, mods]]) => [Number(id), { id: Number(id), name, category, mods }]));
  const groups = new Map(Object.entries(raw.groups).map(([id, [name, category]]) => [Number(id), { id: Number(id), name, category }]));
  const markets = new Map(Object.entries(raw.markets).map(([id, [name, parent]]) => [Number(id), { id: Number(id), name, parent, children: [], types: [] }]));
  const types = new Map();
  const byName = new Map();
  for (const [key, [name, en, group, market, meta, attrMap, effs, dflt]] of Object.entries(raw.types)) {
    const id = Number(key);
    const g = groups.get(group);
    const a = new Map(Object.entries(attrMap).map(([k, v]) => [Number(k), v]));
    const t = { id, name, en, group, category: g?.category, market, meta, attrs: a, effects: effs, dflt };
    t.slot = slotOf(t);
    t.turret = effs.includes(42);
    t.launcher = effs.includes(40);
    const def = effects.get(dflt);
    t.activatable = Boolean(def && (def.category === EFFECT.active || def.category === EFFECT.target) && def.name !== 'online');
    t.overloadable = effs.some((e) => effects.get(e)?.category === EFFECT.overload);
    t.skills = AT.reqSkills.map(([s, l]) => [a.get(s), a.get(l) || 0]).filter(([s]) => s);
    types.set(id, t);
    byName.set(name.toLowerCase(), t);
    if (en) byName.set(en.toLowerCase(), t);
  }
  // 舰船模式（战术驱逐舰、贼鸥号、蛇鹈号）：舰船 -> [防御 / 主, 狙击 / 次级, 高速 / 三级]，按模式英文名前缀对上舰船英文名
  const modes = new Map();
  const MODE_ORDER = [/ (Defense|Primary) Mode$/, / (Sharpshooter|Secondary) Mode$/, / (Propulsion|Tertiary) Mode$/];
  for (const t of types.values()) {
    if (t.group !== GROUP_SHIP_MODE || !t.en) continue;
    const k = MODE_ORDER.findIndex((re) => re.test(t.en));
    const ship = k >= 0 && byName.get(t.en.replace(MODE_ORDER[k], '').toLowerCase());
    if (!ship || ship.category !== CAT.ship) continue;
    if (!modes.has(ship.id)) modes.set(ship.id, []);
    modes.get(ship.id)[k] = t.id;
  }
  for (const m of markets.values()) if (m.parent && markets.has(m.parent)) markets.get(m.parent).children.push(m);
  for (const t of types.values()) if (t.market && markets.has(t.market)) markets.get(t.market).types.push(t);
  const skills = [...types.values()].filter((t) => t.category === CAT.skill);
  const char = new Map(Object.entries(raw.char || {}).map(([k, v]) => [Number(k), v]));
  const adapt = raw.adapt;
  // 云计算：来源舰船 -> { bw 带宽, skills: [{ id, every 是否不限种族, cls 生效船级（列表或 '*' 全部舰船，没有时按同船级） }] }
  const cloud = new Map();
  for (const id of adapt?.max1 || []) if (types.has(id)) types.get(id).maxLevel = 1;
  for (const [id, [src, every, bw, cls]] of Object.entries(adapt?.cloud || {})) {
    const t = types.get(Number(id));
    if (!t || !types.has(src)) continue;
    t.cloud = { src, every: !!every, cls };
    if (!cloud.has(src)) cloud.set(src, { bw, skills: [] });
    const c = cloud.get(src);
    c.bw = Math.max(c.bw, bw);
    c.skills.push({ id: t.id, every: !!every, cls });
  }
  const hulls = new Map(Object.entries(adapt?.hulls || {}).map(([k, v]) => [Number(k), v]));
  // 天象：id -> { name, en, cat, mods: [[func, domain, 被修改属性, 运算, 数值, 分组或技能, 适用名单]], desc: [[中文, 英文]] }
  const env = new Map(Object.entries(raw.env?.items || {}).map(([id, [name, en, cat, mods, desc]]) => [Number(id), { id: Number(id), name, en, cat, mods, desc }]));
  const envLists = new Map(Object.entries(raw.env?.lists || {}).map(([id, [inc, exc]]) => [Number(id), { inc: inc && new Set(inc), exc: new Set(exc) }]));
  // 舰队加成（dbuff）：id -> { name, en, op, max 取最大 / 最小, mods: [[func, 被修改属性, 分组或技能]] }
  const dbuffs = new Map(Object.entries(raw.dbuffs || {}).map(([id, [name, en, op, max, mods]]) => [Number(id), { id: Number(id), name, en, op, max: !!max, mods }]));
  // 限定可装配舰船的属性：除了固定编号，再按属性名认（国服有宁静服没有的编号，如 5405 canFitShipType20，大型压缩装置靠它允许抹香鲸级装配）
  const fitAttrs = (re, list) => [...new Set([...list, ...[...attrs].filter(([, a]) => re.test(a.name || '')).map(([id]) => id)])];
  const canFit = { groups: fitAttrs(/^canFitShipGroup\d+$/, AT.canFitShipGroup), types: fitAttrs(/^canFitShipType\d+$/, AT.canFitShipType) };
  return { attrs, effects, groups, markets, types, byName, skills, char, cloud, hulls, env, envLists, dbuffs, modes, canFit };
}

function slotOf(t) {
  for (const e of t.effects) if (SLOT_EFFECT[e]) return SLOT_EFFECT[e];
  return null;
}

// ---------- 物品与属性计算 ----------
class Item {
  constructor(data, type, kind, base = null) {
    this.data = data;
    this.type = type;
    this.kind = kind;                 // ship / mode / module / charge / drone / skill / implant / char
    this.base = base || type?.attrs || new Map();
    this.mods = new Map();            // 属性 -> [{ op, src, srcAttr, value, fn }]
    this.memo = new Map();
  }
  get category() { return this.kind === 'char' ? 0 : this.type.category; }
  baseValue(id) {
    if (this.base.has(id)) return this.base.get(id);
    return this.data.attrs.get(id)?.def ?? 0;
  }
  requiresSkill(skill) {
    return Boolean(this.type?.skills.some(([s]) => s === skill));
  }
  addMod(attr, mod) {
    if (!this.mods.has(attr)) this.mods.set(attr, []);
    this.mods.get(attr).push(mod);
  }
  attr(id) {
    if (this.memo.has(id)) return this.memo.get(id);
    const base = this.baseValue(id);
    this.memo.set(id, base);          // 防止循环依赖
    const list = this.mods.get(id);
    const value = list ? applyMods(this.data, id, base, list) : base;
    this.memo.set(id, value);
    return value;
  }
}

// 某个属性上参与叠加惩罚的百分比加成（后百分比链、非豁免），按小数返回（+30% → 0.3）；属性本身不受惩罚返回 null。
// 驾驶模拟用：深渊气云 / 塔的加成要和这些排进同一条链重新算
export function penFracs(item, attrId) {
  if (!item) return [];
  const meta = item.data.attrs.get(attrId);
  if (!meta || meta.stackable) return null;
  return (item.mods.get(attrId) || []).filter((m) => m.op === OP.postPercent && !m.exempt).map((m) => modValue(m) / 100).filter((x) => x);
}

function modValue(m) {
  return m.fn ? m.fn() : m.src.attr(m.srcAttr);
}

function applyMods(data, attrId, base, list) {
  const meta = data.attrs.get(attrId);
  const stackable = meta ? meta.stackable : true;
  const byOp = new Map();
  for (const m of list) {
    if (!byOp.has(m.op)) byOp.set(m.op, []);
    byOp.get(m.op).push(m);
  }
  const vals = (op) => (byOp.get(op) || []).map((m) => ({ v: modValue(m), m }));
  let v = base;
  const pre = vals(OP.preAssign);
  if (pre.length) v = pre[pre.length - 1].v;
  v = multiply(v, vals(OP.preMul).map(({ v: x, m }) => ({ x, m })), stackable);
  v = multiply(v, vals(OP.preDiv).map(({ v: x, m }) => ({ x: x ? 1 / x : 1, m })), stackable);
  for (const { v: x } of vals(OP.modAdd)) v += x;
  for (const { v: x } of vals(OP.modSub)) v -= x;
  // 后乘、后除、百分比各自一条叠加惩罚链（跟游戏一致：堡垒 / 会战模块的射速百分比不跟伤害插件的后乘互相惩罚）
  v = multiply(v, vals(OP.postMul).map(({ v: x, m }) => ({ x, m })), stackable);
  v = multiply(v, vals(OP.postDiv).map(({ v: x, m }) => ({ x: x ? 1 / x : 1, m })), stackable);
  v = multiply(v, vals(OP.postPercent).map(({ v: x, m }) => ({ x: 1 + x / 100, m })), stackable);
  const assign = vals(OP.postAssign);
  if (assign.length) v = assign[assign.length - 1].v;
  return v;
}

function multiply(v, list, stackable) {
  if (!list.length) return v;
  const penalized = [];
  for (const { x, m } of list) {
    if (stackable || m.exempt) v *= x;
    else penalized.push(x);
  }
  if (penalized.length) {
    const up = penalized.filter((x) => x > 1).sort((a, b) => b - a);
    const down = penalized.filter((x) => x < 1).sort((a, b) => a - b);
    up.forEach((x, i) => { v *= 1 + (x - 1) * PENALTY(i); });
    down.forEach((x, i) => { v *= 1 + (x - 1) * PENALTY(i); });
  }
  return v;
}

// ---------- 云计算（曙光）----------
// 云计算技能的加成只在「云」里放了来源舰船、且当前舰船与来源同船级（T1 / T2 / 海军型还要求同种族）时生效；
// 技能写明了对象的（「所有战列舰」「所有舰船」等）按写明的船级，不分种族
let CLOUD = new Set();
export function setCloud(ids) { CLOUD = new Set(ids || []); }

// 舰船的 [种族, 船级]：取其所需技能里的船体技能
export function hullOf(data, type) {
  for (const [s] of type?.skills || []) if (data.hulls.has(s)) return data.hulls.get(s);
  return null;
}

function cloudApplies(data, { src, every, cls }, shipType) {
  if (!CLOUD.has(src)) return false;
  if (cls === '*') return true;
  const b = hullOf(data, shipType);
  if (cls) return Boolean(b && cls.includes(b[1]));
  const a = hullOf(data, data.types.get(src));
  return Boolean(a && b && a[1] === b[1] && (every || a[0] === b[0]));
}

// 给界面用：云里每艘舰船的带宽、加成技能以及对当前舰船是否生效
export function cloudInfo(data, shipId) {
  const ship = data.types.get(shipId);
  return [...CLOUD].filter((id) => data.cloud.has(id)).map((id) => {
    const c = data.cloud.get(id);
    return {
      ship: data.types.get(id), bw: c.bw,
      skills: c.skills.map((s) => ({ type: data.types.get(s.id), every: s.every, cls: s.cls, active: Boolean(ship && cloudApplies(data, { src: id, every: s.every, cls: s.cls }, ship)) }))
    };
  });
}

// ---------- 天象 ----------
// 虫洞 / 超阈限风暴 / 三神裔入侵等星系环境、泰坦天象发生器、主权稳定发生器、活动效果：选中的对所有装配生效（战场模拟里双方都受影响）
// 不在叠加惩罚的豁免范围内（与游戏一致：和装备的同类加成一起受惩罚）；部分条目只对名单里的舰船生效
let ENV = [];
export function setEnv(ids) { ENV = ids || []; }
export const getEnv = () => ENV;
const envFor = (data, list, shipType) => {
  if (!list) return true;
  const l = data.envLists?.get(list);
  return !l || ((!l.inc || l.inc.has(shipType.id)) && !l.exc.has(shipType.id));
};
// 给界面用：选中的天象与对当前舰船是否生效
export function envInfo(data, shipId) {
  const ship = data.types.get(shipId);
  return ENV.map((id) => data.env?.get(id)).filter(Boolean).map((e) => ({ ...e, active: Boolean(ship && e.mods.some((m) => envFor(data, m[6], ship))) }));
}

// ---------- 舰队加成（指挥脉冲波 / 泰坦天象发生器）----------
// 弹药把加成编号与倍率写到脉冲波上，技能、舰船加成、心灵链接再提高数值；开启后对舰队（含自己）生效。
// 同一种加成多个来源时只取最强的一个（按 dbuff 的取最大 / 最小）；与装备的同类加成一起受叠加惩罚
export const SUPERWEAPON_GROUP = 588;   // 末日武器（泰坦 / 干扰长枪等）：伤害在装备自身，不装弹药
export const BURST_GROUP = 1770, BURST_CHARGES = [1769, 1771, 1772, 1773, 1774, 4905];
const BUFF_ATTRS = [[2468, 2469], [2470, 2471], [2472, 2473], [2536, 2537]];
const BUFF_EFFECTS = new Set(['moduleBonusWarfareLinkArmor', 'moduleBonusWarfareLinkShield', 'moduleBonusWarfareLinkInfo', 'moduleBonusWarfareLinkSkirmish',
  'moduleBonusWarfareLinkMining', 'moduleBonusWarfareLinkExpedition', 'moduleTitanEffectGenerator']);
const buffsOf = (m) => BUFF_ATTRS.map(([i, v]) => [Math.round(m.attr(i)), m.attr(v)]).filter(([id, v]) => id && v);
// 来源：'ship:<舰船ID>' 或 'ship:<舰船ID>:<工业核心ID>'（这艘船 + 同类最好的心灵链接，满技能）；'basic' 普通船（无舰船加成、无心灵链接）。
// 旧存档的 'cs'（指挥舰，给不了的按不开核心的船里最强）/ 'max'（全部里最强）照旧能算，界面上显示成对应的具体船
let FLEET = [];   // [[弹药, 来源]]
export function setFleet(list) { FLEET = list || []; }
export const getFleet = () => FLEET;
const boostCache = new WeakMap();
export const COMMAND_SHIP = 540;
const BASIC_SHIP_GROUP = 419;   // 普通船：不带加成的战列巡洋舰
const powerOf = (buffs) => buffs.reduce((t, [, v]) => t + Math.abs(v), 0);
function boostCtx(data, chargeId) {
  if (!boostCache.has(data)) boostCache.set(data, new Map());
  const cache = boostCache.get(data);
  if (cache.has(chargeId)) return cache.get(chargeId);
  const charge = data.types.get(chargeId);
  let ctx = null;
  if (charge && data.dbuffs?.size) {
    const bursts = [...data.types.values()].filter((t) => t.group === BURST_GROUP && t.market && AT.chargeGroups.some((a) => t.attrs.get(a) === charge.group));
    const burst = bursts.find((t) => t.meta === 2) || bursts[0];
    if (burst) {
      const skills = new Set(burst.skills.map(([id]) => id));
      // 会提高这类脉冲波数值的舰船 / 植入体 / 工业核心：效果里对需要该技能的物品修改加成数值
      const boosts = (t) => t.effects.some((e) => data.effects.get(e)?.mods.some(([f, , mod, , , extra]) => f === 3 && skills.has(extra) && mod === 2469));
      const all = [...data.types.values()].filter((t) => t.market);
      ctx = { burst, links: [null, ...all.filter((t) => t.category === CAT.implant && boosts(t))], basic: all.find((t) => t.category === CAT.ship && t.group === BASIC_SHIP_GROUP && !boosts(t)),
        ships: all.filter((t) => t.category === CAT.ship && boosts(t)), cores: all.filter((t) => t.category === CAT.module && t.slot && t.group !== BURST_GROUP && boosts(t)), memo: new Map() };
    }
  }
  cache.set(chargeId, ctx);
  return ctx;
}
// 某艘船（可带工业核心）开这种脉冲波：心灵链接取最好的；noLink 时不带
function boostWith(data, chargeId, ctx, ship, core, noLink) {
  const key = `${ship.id}:${core?.id || 0}:${noLink ? 0 : 1}`;
  if (ctx.memo.has(key)) return ctx.memo.get(key);
  let best = null;
  for (const link of noLink ? [null] : ctx.links) {
    const high = [{ type: ctx.burst.id, state: 'active', charge: chargeId }];
    if (core) high.push({ type: core.id, state: 'active', charge: null });
    const m = computeFit(data, { ship: ship.id, slots: { high }, implants: link ? [link.id] : [] }, 'max', { alone: true })?.modules[0];
    if (!m) continue;
    const buffs = buffsOf(m), power = powerOf(buffs);
    if (!best || power > best.power) best = { power, buffs, ship: ship.id, link: link?.id || 0, core: core?.id || 0, burst: ctx.burst.id, src: core ? `ship:${ship.id}:${core.id}` : `ship:${ship.id}` };
  }
  ctx.memo.set(key, best);
  return best;
}
// 给界面用：能给这种加成的舰船（及能装的工业核心）逐个算出数值，强的在前
export function fleetSources(data, chargeId) {
  const ctx = boostCtx(data, chargeId);
  if (!ctx) return [];
  if (!ctx.sources) {
    ctx.sources = ctx.ships.flatMap((ship) => [null, ...ctx.cores.filter((c) => !cannotFit(data, ship, c))].map((core) => boostWith(data, chargeId, ctx, ship, core)))
      .filter(Boolean).sort((a, b) => b.power - a.power);
  }
  return ctx.sources;
}
// 新加一行时默认的来源：有指挥舰加成的用最强的指挥舰，否则用不开核心的船里最强的
export function defaultFleetSource(data, chargeId) {
  const list = fleetSources(data, chargeId);
  return (list.find((b) => data.types.get(b.ship)?.group === COMMAND_SHIP) || list.find((b) => !b.core) || list[0])?.src || 'basic';
}
export function fleetBoost(data, chargeId, src = 'cs') {
  const ctx = boostCtx(data, chargeId);
  if (!ctx) return null;
  if (src === 'basic') { const b = ctx.basic && boostWith(data, chargeId, ctx, ctx.basic, null, true); return b && { ...b, src: 'basic' }; }
  if (src === 'max') return fleetSources(data, chargeId)[0] || null;
  if (src === 'cs') { const s = defaultFleetSource(data, chargeId); return s === 'basic' ? null : fleetBoost(data, chargeId, s); }
  const [, shipId, coreId] = String(src).split(':').map(Number);
  const ship = data.types.get(shipId), core = coreId ? data.types.get(coreId) : null;
  return ship ? boostWith(data, chargeId, ctx, ship, core) : null;
}
// 给界面用：每种加成的名称与数值（抗性类按抗性的变化写正负）
export function buffText(data, buffs) {
  const resist = new Set(Object.values(RESIST).flat());
  const en = typeof window !== 'undefined' && window.I18N?.lang === 'en';
  return buffs.map(([id, v]) => {
    const b = data.dbuffs?.get(id);
    if (!b) return '';
    const flip = b.mods.every(([, a]) => resist.has(a));
    const val = b.op === 6 ? `${flip ? -v >= 0 ? '+' : '' : v >= 0 ? '+' : ''}${+(flip ? -v : v).toFixed(2)}%` : `${v >= 0 ? '+' : ''}${+v.toFixed(2)}`;
    return `${en ? b.en : b.name} ${val}`;
  }).filter(Boolean);
}

// ---------- 装配计算 ----------
/**
 * fit: { ship: typeId, slots: { high: [mod|null], mid, low, rig, sub }, drones: [{ type, count, active }], implants: [typeId] }
 * mod: { type, state: 'offline'|'online'|'active'|'overload', charge: typeId|null }
 * skills: 'max'（全部 5 级）或 Map(skillId -> 等级)
 */
export function computeFit(data, fit, skills = 'max', { alone = false } = {}) {
  const shipType = data.types.get(fit.ship);
  if (!shipType) return null;
  const char = new Item(data, null, 'char', data.char);
  const ship = new Item(data, shipType, 'ship');
  const skillItems = [];
  for (const t of data.skills) {
    // 云计算加成由云里的舰船提供，不看角色有没有这个技能
    const level = Math.min(skills === 'max' || t.cloud ? 5 : (skills.get(t.id) || 0), t.maxLevel || 5);
    if (!level || (t.cloud && !cloudApplies(data, t.cloud, shipType))) continue;
    const base = new Map(t.attrs);
    base.set(AT.skillLevel, level);
    skillItems.push(new Item(data, t, 'skill', base));
  }
  const implants = (fit.implants || []).map((id) => data.types.get(id)).filter(Boolean).map((t) => new Item(data, t, 'implant'));
  // 舰船模式：只认这条船自己的模式，没指定时和游戏里一样处在第一个模式（防御 / 主模式）；效果都是被动的，按普通物品施加
  const modeT = data.types.get(modeOf(data, fit)) || null;
  const modeItems = modeT ? [new Item(data, modeT, 'mode')] : [];
  const modules = [];
  const charges = [];
  for (const slot of SLOTS) {
    (fit.slots?.[slot] || []).forEach((m, index) => {
      const t = m && data.types.get(m.type);
      if (!t) return;
      // 突变（深渊）装备：属性取原装备，再用自定义值覆盖；效果与槽位仍按深渊装备类型
      let base = null;
      if (m.mut) {
        const src = data.types.get(m.mut.base);
        base = new Map(src ? src.attrs : t.attrs);
        for (const [k, v] of Object.entries(m.mut.attrs || {})) if (Number.isFinite(v)) base.set(Number(k), v);
      } else if (data.abyssalBase?.has(t.id)) {
        // 没有突变属性的深渊装备（游戏装配 / 击杀邮件）：深渊类型本身几乎没有属性，按原装备的属性计算
        const src = data.types.get(data.abyssalBase.get(t.id));
        if (src) base = new Map([...src.attrs, ...t.attrs]);
      }
      const item = new Item(data, t, 'module', base);
      // 改装件、子系统始终在线
      item.state = slot === 'rig' || slot === 'sub' ? 'online' : (m.state || 'online');
      item.slot = slot;
      item.index = index;
      item.ref = m;
      modules.push(item);
      const ct = m.charge && data.types.get(m.charge);
      if (ct) {
        const charge = new Item(data, ct, 'charge');
        charge.module = item;
        item.charge = charge;
        charges.push(charge);
      }
    });
  }
  const drones = (fit.drones || []).map((d) => {
    const t = data.types.get(d.type);
    if (!t) return null;
    const item = new Item(data, t, 'drone');
    item.count = d.count || 1;
    item.active = Math.min(d.active || 0, item.count);
    item.ref = d;
    return item;
  }).filter(Boolean);

  const shipItems = [...modules, ...charges];       // 位于舰船上的物品
  const charItems = [...implants, ...skillItems];    // 位于角色上的物品
  const ownedItems = [...charges, ...drones];        // 「角色拥有、需要某技能」修改的对象

  const targets = (func, domain, src, extra) => {
    if (func === 0) {
      if (domain === 0) return [src];
      if (domain === 1) return [ship];
      if (domain === 2) return [char];
      if (domain === 3) return src.kind === 'module' ? (src.charge ? [src.charge] : []) : src.module ? [src.module] : [];
      return [];
    }
    const pool = func === 4 ? ownedItems : domain === 1 ? shipItems : domain === 2 ? charItems : [];
    if (func === 1) return pool;
    if (func === 2) return pool.filter((it) => it.type.group === extra);
    const skill = extra === -1 ? src.type.id : extra;
    return pool.filter((it) => it.requiresSkill(skill));
  };

  const active = (item, effect) => {
    if (item.kind === 'module') {
      const rank = STATE_RANK[item.state] || 0;
      if (effect.category === EFFECT.passive || effect.category === EFFECT.online) return rank >= 1;
      if (effect.category === EFFECT.active) return rank >= 2;
      if (effect.category === EFFECT.overload) return rank >= 3;
      return false;
    }
    if (item.kind === 'charge') {
      if (effect.category === EFFECT.passive) return (STATE_RANK[item.module.state] || 0) >= 1;
      return false;
    }
    if (item.kind === 'drone') return effect.category === EFFECT.passive;
    return effect.category === EFFECT.passive;
  };

  const all = [ship, ...modeItems, ...modules, ...charges, ...drones, ...implants, ...skillItems];
  const sideOn = new Set(fit.sideFx || []);
  const bursts = [];   // 开着的指挥脉冲波 / 天象发生器：最后统一施加加成
  for (const item of all) {
    const exempt = EXEMPT.has(item.category);
    for (const eid of item.type.effects) {
      const effect = data.effects.get(eid);
      if (!effect || !active(item, effect)) continue;
      if (item.kind === 'implant' && SIDE_FX.has(eid) && !sideOn.has(`${item.type.id}:${eid}`)) continue;
      if (BUFF_EFFECTS.has(effect.name)) { bursts.push(item); continue; }
      if (special(effect, item, { ship, exempt, shipItems, ownedItems })) continue;
      // 损伤控制（damageControl）的抗性加成不参与叠加惩罚（独立组）
      const ex = exempt || effect.name === 'damageControl';
      for (const [func, domain, modified, modifying, op, extra] of effect.mods) {
        if (op === 9) continue;
        for (const t of targets(func, domain, item, extra)) t.addMod(modified, { op, src: item, srcAttr: modifying, exempt: ex });
      }
    }
  }
  // 舰队加成：自己开着的脉冲波 + 选中的别人给的；同一种加成取最强
  if (!alone) {
    const buffs = new Map();
    const add = (id, v) => {
      const b = data.dbuffs?.get(id);
      if (!b) return;
      const old = buffs.get(id);
      if (old === undefined || (b.max ? v > old : v < old)) buffs.set(id, v);
    };
    for (const m of bursts) for (const [id, v] of buffsOf(m)) add(id, v);
    for (const [c, mode] of FLEET) for (const [id, v] of fleetBoost(data, c, mode)?.buffs || []) add(id, v);
    const src = { kind: 'buff', type: { id: 0, skills: [] } };
    for (const [id, v] of buffs) {
      const b = data.dbuffs.get(id);
      for (const [func, modified, extra] of b.mods) for (const t of targets(func, 1, src, extra)) t.addMod(modified, { op: b.op, src, exempt: false, fn: () => v });
    }
  }
  for (const id of ENV) {
    const e = data.env?.get(id);
    if (!e) continue;
    const src = { kind: 'env', type: { id, skills: [] } };
    for (const [func, domain, modified, op, value, extra, list] of e.mods) {
      if (!envFor(data, list, shipType)) continue;
      for (const t of targets(func, domain, src, extra)) t.addMod(modified, { op, src, exempt: false, fn: () => value });
    }
  }
  return { data, fit, char, ship, modules, charges, drones, implants, skills: skillItems };
}

// 没有 modifierInfo 的少数效果
// 国服巨像的旗舰武器能量栅格加成：效果名 -> 哪些装备（旗舰炮台按炮台技能，快速鱼雷按装备分组）
const CAPITAL_TURRET_SKILLS = [20327, 21666, 21667];   // 旗舰级能量 / 混合 / 射弹炮台研究
const SPRINGBOARD = {
  ColossusXLTurretPGNeedLowerSpringboard1: (m) => m.type.turret && CAPITAL_TURRET_SKILLS.some((s) => m.requiresSkill(s)),
  ColossusXLEnergyTurretPGNeedLowerSpringboard1: (m) => m.type.turret && m.requiresSkill(20327),
  ColossusRapidTorpedoPGNeedLowerSpringboard1: (m) => m.type.group === 1673   // 快速鱼雷发射器
};
const MISSILE_DAMAGE_BONUS = { missileEMDmgBonus: AT.em, missileExplosiveDmgBonus: AT.explosive, missileThermalDmgBonus: AT.thermal, missileKineticDmgBonus2: AT.kinetic };

function special(effect, item, { ship, exempt, shipItems, ownedItems }) {
  const self = item.type?.id;
  switch (effect.name) {
    case 'skillEffect':
      return true;
    case 'resistanceKillerShieldArmorAll':
    case 'resistanceKillerHullAll':
      // 极化武器：抗性归零。resistanceKiller 以百分比记（100 = 抗性系数 1.0），直接赋值会得到 −9900%
      for (const [, , modified, modifying] of effect.mods) {
        ship.addMod(modified, { op: OP.postAssign, src: item, srcAttr: modifying, exempt, fn: () => { const v = item.attr(modifying); return v > 1 ? v / 100 : v; } });
      }
      return true;
    case 'missileEMDmgBonus':
    case 'missileExplosiveDmgBonus':
    case 'missileThermalDmgBonus':
    case 'missileKineticDmgBonus2':
      // 导弹技能：需要该技能的导弹伤害 +x%/级（damageMultiplierBonus 已按等级相乘）
      for (const c of ownedItems) if (c.kind === 'charge' && c.requiresSkill(self)) c.addMod(MISSILE_DAMAGE_BONUS[effect.name], { op: OP.postPercent, src: item, srcAttr: 292, exempt });
      return true;
    case 'droneDmgBonus':
      for (const d of ownedItems) if (d.kind === 'drone' && d.requiresSkill(self)) d.addMod(AT.damageMultiplier, { op: OP.postPercent, src: item, srcAttr: 292, exempt });
      return true;
    case 'selfRof':
      // 专业化技能：需要该技能的武器射速 −x%/级
      for (const m of shipItems) if (m.kind === 'module' && m.requiresSkill(self)) m.addMod(AT.speed, { op: OP.postPercent, src: item, srcAttr: 293, exempt });
      return true;
    case 'moduleBonusAfterburner':
    case 'moduleBonusMicrowarpdrive': {
      // 推进器：先加质量，再按 速度系数 × 推力 ÷ 质量 提升最大速度；微跃推进器另有信号半径膨胀
      // 速度提升走「后乘」那条链（pyfa penaltyGroup='postMul'），不和超载喷射器、纳米纤维这些百分比加成互相惩罚；信号膨胀在百分比链里
      ship.addMod(AT.mass, { op: OP.modAdd, src: item, srcAttr: AT.massAddition, exempt });
      ship.addMod(AT.maxVelocity, { op: OP.postMul, src: item, exempt, fn: () => 1 + item.attr(AT.speedFactor) * item.attr(AT.speedBoostFactor) / ship.attr(AT.mass) / 100 });
      if (effect.name === 'moduleBonusMicrowarpdrive') ship.addMod(AT.signatureRadius, { op: OP.postPercent, src: item, srcAttr: AT.signatureRadiusBonus, exempt });
      return true;
    }
    case 'slotModifier':
      ship.addMod(AT.hiSlots, { op: OP.modAdd, src: item, srcAttr: AT.hiSlotModifier, exempt: true });
      ship.addMod(AT.medSlots, { op: OP.modAdd, src: item, srcAttr: AT.medSlotModifier, exempt: true });
      ship.addMod(AT.lowSlots, { op: OP.modAdd, src: item, srcAttr: AT.lowSlotModifier, exempt: true });
      return true;
    case 'hardPointModifierEffect':
      ship.addMod(AT.turretSlots, { op: OP.modAdd, src: item, srcAttr: AT.turretHardPointModifier, exempt: true });
      ship.addMod(AT.launcherSlots, { op: OP.modAdd, src: item, srcAttr: AT.launcherHardPointModifier, exempt: true });
      return true;
    case 'ColossusXLTurretPGNeedLowerSpringboard1':
    case 'ColossusXLEnergyTurretPGNeedLowerSpringboard1':
    case 'ColossusRapidTorpedoPGNeedLowerSpringboard1': {
      // 国服巨像（加百列级、血月级、索洛托尔级）：能装旗舰炮台 / 快速鱼雷，能量栅格需求按舰船的 ColossusRoleBonus1Springboard（−99%）降低。
      // 效果数据里只有一条自己改自己的占位修改（客户端硬编码），按效果名对相应武器施加
      const hit = SPRINGBOARD[effect.name];
      for (const m of shipItems) if (m.kind === 'module' && hit(m)) m.addMod(AT.power, { op: OP.postPercent, src: item, srcAttr: AT.colossusSpringboard, exempt: true });
      return true;
    }
    case 'emergencyHullEnergizer':
      // 紧急船体激能器（effects.Invulnerability）：效果数据里没有修改器（服务器脚本）。开着时按装备自己的
      // hullEmDamageResonance 974 / hullThermal 977 / hullKinetic 976 / hullExplosive 975 乘到船的结构抗性上
      [974, 977, 976, 975].forEach((src, k) => ship.addMod(RESIST.hull[k], { op: OP.postMul, src: item, srcAttr: src, exempt }));
      return true;
    case 'adaptiveArmorHardener':
      // 反应式装甲增强器：按初始的平均分配计算
      for (const a of RESIST.armor) ship.addMod(a, { op: OP.postMul, src: item, srcAttr: a, exempt });
      return true;
    default:
      return false;
  }
}

// ---------- 统计 ----------
const rank = (m) => STATE_RANK[m.state] || 0;
const sum = (list, fn) => list.reduce((s, x) => s + fn(x), 0);
const avg = (list) => list.reduce((s, x) => s + x, 0) / list.length;

export function fitStats(calc, { profile = [0.25, 0.25, 0.25, 0.25] } = {}) {
  const { ship, modules, char, data } = calc;
  // 舰载机与无人机同在装配的无人机列表里，按类别分开计算；舰载机以中队计（count 中队、active 出击中队）
  const fighters = calc.drones.filter((d) => d.type.category === CAT.fighter);
  const drones = calc.drones.filter((d) => d.type.category !== CAT.fighter);
  const squad = (f) => f.attr(AT.fighterSquadronSize) || 1;
  const online = modules.filter((m) => rank(m) >= 1);
  const activeMods = modules.filter((m) => rank(m) >= 2);

  // 资源
  const slotCount = {
    high: ship.attr(AT.hiSlots), mid: ship.attr(AT.medSlots), low: ship.attr(AT.lowSlots),
    rig: ship.attr(AT.rigSlots), sub: ship.attr(AT.maxSubSystems)
  };
  const used = Object.fromEntries(SLOTS.map((s) => [s, modules.filter((m) => m.slot === s).length]));
  const resources = {
    cpu: { used: sum(online, (m) => m.attr(AT.cpu)), total: ship.attr(AT.cpuOutput) },
    power: { used: sum(online, (m) => m.attr(AT.power)), total: ship.attr(AT.powerOutput) },
    calibration: { used: sum(modules.filter((m) => m.slot === 'rig'), (m) => m.attr(AT.upgradeCost)), total: ship.attr(AT.upgradeCapacity) },
    turrets: { used: modules.filter((m) => m.type.turret).length, total: ship.attr(AT.turretSlots) },
    launchers: { used: modules.filter((m) => m.type.launcher).length, total: ship.attr(AT.launcherSlots) },
    droneBay: { used: sum(drones, (d) => d.attr(AT.volume) * d.count), total: ship.attr(AT.droneCapacity) },
    bandwidth: { used: sum(drones, (d) => d.attr(AT.droneBandwidthUsed) * d.active), total: ship.attr(AT.droneBandwidth) },
    activeDrones: { used: sum(drones, (d) => d.active), total: char.attr(AT.maxActiveDrones) },
    fighterBay: { used: sum(fighters, (f) => f.attr(AT.volume) * squad(f) * f.count), total: ship.attr(AT.fighterCapacity) },
    fighterTubes: { used: sum(fighters, (f) => f.active), total: ship.attr(AT.fighterTubes) },
    fighterLight: { used: sum(fighters.filter((f) => f.attr(AT.fighterIsLight)), (f) => f.active), total: ship.attr(AT.fighterLightSlots) },
    fighterSupport: { used: sum(fighters.filter((f) => f.attr(AT.fighterIsSupport)), (f) => f.active), total: ship.attr(AT.fighterSupportSlots) },
    fighterHeavy: { used: sum(fighters.filter((f) => f.attr(AT.fighterIsHeavy)), (f) => f.active), total: ship.attr(AT.fighterHeavySlots) }
  };

  // 火力
  const missileMult = char.attr(AT.missileDamageMultiplier);
  const weapon = { turret: 0, missile: 0, doomsday: 0, drone: 0, fighter: 0, volley: 0, types: [0, 0, 0, 0] };
  const weapons = [];
  const droneDps = [];
  for (const m of activeMods) {
    if (!(m.type.turret || m.type.launcher) || !m.charge) continue;
    // 三神裔分解者：持续射击伤害递增，按递增满（与 Pyfa 默认一致）
    // 只看自带这个属性的武器：属性表里它的默认值是 0.5，直接取会让所有武器都多算 50%
    const spool = 1 + (m.type.attrs.has(AT.spoolMax) ? m.attr(AT.spoolMax) || 0 : 0);
    const mult = (m.type.turret ? m.attr(AT.damageMultiplier) : missileMult) * spool;
    const dmg = DAMAGE.map((a) => m.charge.attr(a) * mult);
    const volley = dmg.reduce((s, x) => s + x, 0);
    const cycle = m.attr(AT.speed) / 1000;
    if (!cycle || !volley) continue;
    const dps = volley / cycle;
    weapon[m.type.turret ? 'turret' : 'missile'] += dps;
    weapon.volley += volley;
    dmg.forEach((x, i) => { weapon.types[i] += x / cycle; });
    weapons.push({
      module: m, dps, volley, dmg, spool,
      range: m.type.turret ? m.attr(AT.maxRange) : m.charge.attr(AT.maxVelocity) * m.charge.attr(AT.explosionDelay) / 1000,
      falloff: m.type.turret ? m.attr(AT.falloff) : 0
    });
  }
  // 末日武器：长枪 / 收割者 / 玻色等持续伤害每跳 × 跳数（持续时间 / 跳伤周期）为一发的总伤害（与 Pyfa 一致）；
  // 循环 = 持续时间 + 重新激活延迟。射程没有 maxRange 的（老式单体末日）按锁定距离
  for (const m of activeMods) {
    if (m.type.group !== SUPERWEAPON_GROUP || m.charge) continue;
    const ticks = m.attr(2264) && m.attr(2265) ? Math.max(1, Math.round(m.attr(2264) / m.attr(2265))) : 1;
    const dmg = DAMAGE.map((a) => (m.attr(a) || 0) * ticks);
    const volley = dmg.reduce((s, x) => s + x, 0);
    const cycle = ((m.attr(AT.duration) || 0) + (m.attr(AT.reactivationDelay) || 0)) / 1000;
    if (!cycle || !volley) continue;
    const dps = volley / cycle;
    weapon.doomsday += dps;
    weapon.volley += volley;
    dmg.forEach((x, i) => { weapon.types[i] += x / cycle; });
    weapons.push({ module: m, dps, volley, spool: 1, doomsday: true, range: m.attr(AT.maxRange) || ship.attr(AT.maxTargetRange), falloff: 0 });
  }
  for (const d of drones) {
    if (!d.active) continue;
    const dmg = DAMAGE.map((a) => d.attr(a) * d.attr(AT.damageMultiplier));
    const volley = dmg.reduce((s, x) => s + x, 0);
    const cycle = d.attr(AT.speed) / 1000;
    if (!cycle || !volley) continue;
    weapon.drone += volley / cycle * d.active;
    droneDps.push({ drone: d, dps: volley / cycle * d.active });
    dmg.forEach((x, i) => { weapon.types[i] += x / cycle * d.active; });
  }
  // 舰载机：普通攻击 + 导弹技能，按中队规模与出击中队数计
  for (const f of fighters) {
    if (!f.active) continue;
    const n = squad(f) * f.active;
    for (const [dmgAttrs, multAttr, durAttr] of [[AT.fighterAttackDmg, AT.fighterAttackMult, AT.fighterAttackDuration], [AT.fighterMissileDmg, AT.fighterMissileMult, AT.fighterMissileDuration]]) {
      const cycle = f.attr(durAttr) / 1000;
      if (!cycle) continue;
      const mult = f.attr(multAttr) || 1;
      const dmg = dmgAttrs.map((a) => f.attr(a) * mult);
      if (!dmg.some(Boolean)) continue;
      weapon.fighter += dmg.reduce((t, x) => t + x, 0) / cycle * n;
      dmg.forEach((x, i) => { weapon.types[i] += x / cycle * n; });
    }
  }
  weapon.total = weapon.turret + weapon.missile + weapon.doomsday + weapon.drone + weapon.fighter;

  // 采矿：照 pyfa，每秒产量 = 单次开采量 ÷ 循环，再按暴击期望（几率 × 额外倍数）加成；残渣 = 产量 × 残渣几率 × 残渣倍数
  // 开采量、循环已含晶体、技能、船体、舰队脉冲；冰矿、气云同样按 m³ 计
  const mining = { modules: 0, drones: 0, waste: 0, miners: [] };
  const mine = (it, n) => {
    const amount = it.attr(AT.miningAmount), cycle = it.attr(AT.duration) / 1000;
    if (!amount || !cycle) return null;
    const crit = it.attr(AT.miningCritChance) || 0, critBonus = it.attr(AT.miningCritBonusYield) || 0;
    const wasteChance = Math.max(0, Math.min(1, (it.attr(AT.miningWasteProbability) || 0) / 100));
    const yps = amount / cycle * (1 + crit * critBonus) * n;
    const waste = amount / cycle * wasteChance * (it.attr(AT.miningWastedVolumeMultiplier) || 0) * n;
    mining.waste += waste;
    return { amount, cycle, crit, critBonus, wasteChance, yps, waste };
  };
  // 按物品实际用的属性判断：突变 / 深渊采矿器的类型本身不带开采量，开采量在原装备属性里（见上面 Item 的 base）
  for (const m of activeMods) {
    if (!m.base.has(AT.miningAmount)) continue;
    const r = mine(m, 1);
    if (r) { mining.modules += r.yps; mining.miners.push({ module: m, ...r }); }
  }
  for (const d of drones) {
    if (!d.active || !d.base.has(AT.miningAmount)) continue;
    const r = mine(d, d.active);
    if (r) mining.drones += r.yps;
  }
  mining.total = mining.modules + mining.drones;

  // 防御
  const layer = (hpAttr, res) => {
    const hp = ship.attr(hpAttr);
    const resonance = res.map((a) => ship.attr(a));
    const mean = resonance.reduce((s, r, i) => s + r * profile[i], 0);
    return { hp, resist: resonance.map((r) => 1 - r), ehp: mean > 0 ? hp / mean : hp, mean };
  };
  const shield = layer(AT.shieldCapacity, RESIST.shield);
  const armor = layer(AT.armorHP, RESIST.armor);
  const hull = layer(AT.hp, RESIST.hull);
  const shieldRechargeSec = ship.attr(AT.shieldRecharge) / 1000;
  const passiveRegen = shieldRechargeSec ? 2.5 * shield.hp / shieldRechargeSec : 0;
  const reps = { shield: 0, armor: 0, hull: 0 };
  for (const m of activeMods) {
    const dur = m.attr(AT.duration) / 1000;
    if (!dur) continue;
    const names = m.type.effects.map((e) => data.effects.get(e)?.name);
    if (names.includes('shieldBoosting') || names.includes('fueledShieldBoosting')) reps.shield += m.attr(AT.shieldBonus) / dur;
    if (names.includes('armorRepair')) reps.armor += m.attr(AT.armorDamageAmount) / dur;
    if (names.includes('fueledArmorRepair')) reps.armor += m.attr(AT.armorDamageAmount) * (m.charge ? m.attr(AT.chargedArmorDamageMultiplier) || 1 : 1) / dur;
    if (names.includes('structureRepair')) reps.hull += m.attr(AT.structureDamageAmount) / dur;
  }
  // 只挨一种伤害时的 EHP（电磁、热能、动能、爆炸）：各层 HP ÷ 该伤害的抗性系数
  const ehpBy = [0, 1, 2, 3].map((i) => [shield, armor, hull].reduce((s, l) => s + (l.resist[i] < 1 ? l.hp / (1 - l.resist[i]) : 0), 0));
  const defense = {
    shield, armor, hull,
    ehp: shield.ehp + armor.ehp + hull.ehp, ehpBy,
    passiveRegen, passiveRegenEhp: shield.mean ? passiveRegen / shield.mean : passiveRegen,
    reps, repsEhp: {
      shield: shield.mean ? reps.shield / shield.mean : 0,
      armor: armor.mean ? reps.armor / armor.mean : 0,
      hull: hull.mean ? reps.hull / hull.mean : 0
    }
  };

  // 给别人的：遥修（护盾 / 装甲 / 结构）与传电，按开着的装备和出击的后勤无人机算，HP（GJ）/秒和每轮；
  // 辅助遥修装了纳米修复浆按装甲维修量倍数算，突变遥修按第一轮（不算越修越多）
  const remote = { shield: [], armor: [], hull: [], cap: [] };
  const give = (kind, src, amt, cycle, n = 1) => { if (amt > 0 && cycle > 0) remote[kind].push({ type: src.type.id, amt: amt * n, cycle, n }); };
  for (const m of activeMods) {
    const dur = m.attr(AT.duration) / 1000;
    const names = m.type.effects.map((e) => data.effects.get(e)?.name);
    if (names.includes('shipModuleRemoteShieldBooster') || names.includes('shipModuleAncillaryRemoteShieldBooster')) give('shield', m, m.attr(AT.shieldBonus), dur);
    else if (names.includes('shipModuleRemoteArmorRepairer') || names.includes('ShipModuleRemoteArmorMutadaptiveRepairer')) give('armor', m, m.attr(AT.armorDamageAmount), dur);
    else if (names.includes('shipModuleAncillaryRemoteArmorRepairer')) give('armor', m, m.attr(AT.armorDamageAmount) * (m.charge ? m.attr(AT.chargedArmorDamageMultiplier) || 1 : 1), dur);
    else if (names.includes('shipModuleRemoteHullRepairer')) give('hull', m, m.attr(AT.structureDamageAmount), dur);
    else if (names.includes('shipModuleRemoteCapacitorTransmitter')) give('cap', m, m.attr(AT.powerTransferAmount), dur);
  }
  for (const d of drones) {
    if (!d.active) continue;
    const dur = d.attr(AT.duration) / 1000;
    const names = d.type.effects.map((e) => data.effects.get(e)?.name);
    if (names.includes('npcEntityRemoteShieldBooster')) give('shield', d, d.attr(AT.shieldBonus), dur, d.active);
    if (names.includes('npcEntityRemoteArmorRepairer')) give('armor', d, d.attr(AT.armorDamageAmount), dur, d.active);
    if (names.includes('npcEntityRemoteHullRepairer')) give('hull', d, d.attr(AT.structureDamageAmount), dur, d.active);
  }
  for (const k of Object.keys(remote)) {
    const list = remote[k];
    remote[k] = { rate: sum(list, (x) => x.amt / x.cycle), list,
      perCycle: list.length && list.every((x) => x.cycle === list[0].cycle) ? sum(list, (x) => x.amt) : null, cycle: list[0]?.cycle || 0 };
  }

  // 电容：照 pyfa 的电容模拟（逐次激活，每个周期开始时扣电容；周期 = 最长的持续时间属性 + 重新激活延迟）
  const capacity = ship.attr(AT.capCapacity);
  const tau = ship.attr(AT.capRecharge) / 1000;
  const drains = [];
  let usage = 0;
  for (const m of activeMods) {
    const cycle = Math.max(...CYCLE_ATTRS.map((a) => m.attr(a) || 0)) + (m.attr(AT.reactivationDelay) || 0);
    if (!(cycle > 0)) continue;
    // 电容注入器：装填后每个周期注入 capacitorBonus；弹舱打空要装填 10 秒
    if (m.type.effects.some((e) => data.effects.get(e)?.name === 'powerBooster')) {
      const bonus = m.charge ? m.charge.attr(AT.capacitorBonus) : 0;
      if (!bonus) continue;
      const vol = m.charge.type.attrs.get(AT.volume), room = m.type.attrs.get(AT.capacity);
      const clip = vol && room ? Math.floor(room / vol + 1e-9) : 0;
      drains.push({ cycle: Math.trunc(cycle), need: -bonus, clip, reload: INJECTOR_RELOAD, injector: true });
      usage -= clip ? bonus * clip / (cycle * clip + INJECTOR_RELOAD) * 1000 : bonus / cycle * 1000;
      continue;
    }
    const need = m.attr(AT.capNeed);
    if (!need) continue;
    drains.push({ cycle: Math.trunc(cycle), need, turret: m.type.turret });
    usage += need / cycle * 1000;
  }
  const capacitor = { capacity, recharge: tau, peak: tau ? 2.5 * capacity / tau : 0, usage, ...capSim(capacity, tau * 1000, drains) };

  // 机动与锁定
  const mass = ship.attr(AT.mass), agility = ship.attr(AT.agility);
  const navigation = {
    velocity: ship.attr(AT.maxVelocity), mass, agility,
    align: Math.log(4) * agility * mass / 1e6,
    warp: ship.attr(AT.warpSpeedMultiplier) * (ship.attr(AT.baseWarpSpeed) || 1),
    signature: ship.attr(AT.signatureRadius)
  };
  const sensorValues = AT.sensors.map((a) => ship.attr(a));
  const sensorIdx = sensorValues.indexOf(Math.max(...sensorValues));
  const targeting = {
    range: ship.attr(AT.maxTargetRange), scanRes: ship.attr(AT.scanResolution),
    maxTargets: Math.min(ship.attr(AT.maxLockedTargets), char.attr(AT.maxLockedTargets)),
    sensor: sensorValues[sensorIdx], sensorType: ['雷达', '光雷达', '磁力', '引力'][sensorIdx],
    droneControl: char.attr(AT.droneControlDistance)   // 无人机控制距离（角色属性：基础 20 km + 技能 + 无人机链接增效器 + 船体加成）
  };

  return {
    slots: slotCount, used, resources, weapon, weapons, droneDps, mining, defense, remote, capacitor, navigation, targeting,
    cargo: ship.attr(AT.capacity), problems: problems(calc, slotCount, used, resources)
  };
}

// ---------- 对目标的有效 DPS ----------
// 典型目标：信号半径（m）与环绕速度（m/s，按全部为横向速度计）
export const TARGETS = {
  frigate: { name: '护卫舰 / 驱逐舰', sig: 40, vel: 400 },
  cruiser: { name: '巡洋舰 / 战列巡洋舰', sig: 140, vel: 230 },
  battleship: { name: '战列舰', sig: 400, vel: 110 },
  capital: { name: '旗舰 / 建筑', sig: 3000, vel: 40 }
};
// 炮台命中后的平均伤害倍数（含 1% 的 3 倍暴击）
function turretMult(chance) {
  const wreck = Math.min(chance, 0.01);
  const normal = chance - wreck;
  return wreck * 3 + (normal > 0 ? normal * ((0.01 + chance) / 2 + 0.49) : 0);
}
// 炮台：命中率 = 0.5^((角速度 × 信号分辨率 / (跟踪 × 目标信号))² + (max(0, 距离 − 最佳射程) / 失准范围)²)
// 导弹：伤害比例 = min(1, 目标信号 / 爆炸半径, (目标信号 / 爆炸半径 × 爆炸速度 / 目标速度)^爆炸衰减系数)，飞行距离不到则为 0
// target 为 null 表示不看体型；distance 为 0 表示不看距离（炮台按在最佳射程处算跟踪）。舰载机按满伤害计
export function appliedDps(stats, target = null, distance = 0) {
  let total = stats.weapon.fighter;
  // 无人机：会飞的按信号比例（目标信号 / 无人机信号分辨率）和追不追得上算；岗哨（不会动）按炮台公式算
  for (const { drone: d, dps } of stats.droneDps || []) {
    let f = 1;
    const sigRes = d.attr(620) || 0, vel = d.attr(AT.maxVelocity);
    if (vel < 1) {
      const optimal = d.attr(AT.maxRange), falloff = Math.max(1, d.attr(AT.falloff));
      const dist = distance || optimal;
      let exp = (Math.max(0, dist - optimal) / falloff) ** 2;
      if (target && d.attr(AT.trackingSpeed) > 0) exp += ((target.vel / dist) * sigRes / (d.attr(AT.trackingSpeed) * target.sig)) ** 2;
      f = Math.min(1, turretMult(0.5 ** exp));
    } else if (target) {
      f = Math.min(1, sigRes ? target.sig / sigRes : 1) * Math.min(1, vel / Math.max(1, target.vel));
    }
    total += dps * f;
  }
  for (const w of stats.weapons) {
    const m = w.module;
    let f = 1;
    if (m.type.turret) {
      const optimal = m.attr(AT.maxRange), falloff = Math.max(1, m.attr(AT.falloff));
      let exp = distance ? (Math.max(0, distance - optimal) / falloff) ** 2 : 0;
      if (target) {
        const d = distance || Math.max(optimal, 1000);
        const tracking = m.attr(AT.trackingSpeed);
        exp += tracking > 0 ? ((target.vel / d) * (m.attr(620) || 40000) / (tracking * target.sig)) ** 2 : 0;
      }
      f = Math.min(1, turretMult(0.5 ** exp));   // 暴击带来的 1.5% 不计，避免有效 DPS 高于纸面
    } else {
      if (distance && w.range < distance) f = 0;
      else if (target && m.charge && !w.doomsday) {
        const er = m.charge.attr(654), ev = m.charge.attr(653), drf = m.charge.attr(1353) || 1;
        if (er > 0) f = Math.min(1, target.sig / er, target.vel > 0 && ev > 0 ? ((target.sig / er) * (ev / target.vel)) ** drf : 1);
      }
    }
    total += w.dps * f;
  }
  return total;
}

// 电容模拟：移植自 pyfa（eos/capSim.py，Entity 的电容模拟器）。从满电容开始，按激活时刻逐个扣电容，电容按游戏公式回充：
//   同种非炮台装备错开激活（炮台齐射不错开）；电容注入器在扣完电容后、电容有空位时才注入，弹舱打空装填 10 秒。
//   到某次激活电容不够（扣成负数）就是撑不住，可维持时间 = 那一刻；6 小时内都没扣空算稳定，稳定值 = 最低点（激活前后取平均）。
const CAP_SIM_MAX = 6 * 3600 * 1000;
const INJECTOR_RELOAD = 10000;
const CAP_MEMO = new Map();   // 自动配装会反复算同样的电容组合：按输入缓存结果
function capSim(C, rechargeMs, drains) {
  if (!drains.length || !C) return { stable: true, level: 1 };
  if (!rechargeMs) return { stable: false, lasts: 0 };
  const key = C + '/' + rechargeMs + '/' + drains.map((d) => [d.cycle, d.need, d.clip || 0, d.turret ? 1 : 0, d.injector ? 1 : 0].join()).sort().join(';');
  let r = CAP_MEMO.get(key);
  if (!r) {
    r = runCapSim(C, rechargeMs, drains);
    if (CAP_MEMO.size > 500) CAP_MEMO.clear();
    CAP_MEMO.set(key, r);
  }
  return { ...r };
}
function runCapSim(C, rechargeMs, drains) {
  // 事件：[时刻, 周期, 每次电容, 已打发数, 弹舱发数, 装填时间, 是否注入器]，按数组字典序出堆（同 Python heapq）
  const heap = [];
  const less = (a, b) => { for (let i = 0; i < 7; i++) if (a[i] !== b[i]) return a[i] < b[i]; return false; };
  const push = (e) => {
    heap.push(e);
    for (let i = heap.length - 1; i > 0;) { const p = (i - 1) >> 1; if (!less(heap[i], heap[p])) break; [heap[i], heap[p]] = [heap[p], heap[i]]; i = p; }
  };
  const pop = () => {
    const top = heap[0], last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      for (let i = 0; ;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < heap.length && less(heap[l], heap[m])) m = l;
        if (r < heap.length && less(heap[r], heap[m])) m = r;
        if (m === i) break;
        [heap[i], heap[m]] = [heap[m], heap[i]];
        i = m;
      }
    }
    return top;
  };
  const gcd = (a, b) => { while (b) [a, b] = [b, a % b]; return a; };
  const groups = new Map();
  for (const d of drains) {
    const key = [d.cycle, d.need, d.clip || 0, d.turret ? 1 : 0, d.injector ? 1 : 0].join();
    const g = groups.get(key);
    if (g) g.n++;
    else groups.set(key, { ...d, n: 1 });
  }
  let period = 1, noPeriod = false;
  for (const g of groups.values()) {
    if (g.injector) {
      noPeriod = true;
      for (let i = 0; i < g.n; i++) push([0, g.cycle, g.need, 0, g.clip, g.reload, 1]);
      continue;
    }
    let { cycle, need } = g;
    if (g.turret) need *= g.n;
    else cycle = Math.trunc(cycle / g.n);
    if (cycle <= 0) continue;
    period = period * cycle / gcd(period, cycle);
    push([0, cycle, need, 0, 0, 0, 0]);
  }
  if (noPeriod || !Number.isFinite(period)) period = CAP_SIM_MAX;
  const tau = rechargeMs / 5;
  let cap = C, capWrap = C, lowest = C, lowestPre = C, tLast = 0, tWrap = period;
  let waiting = [], waitingKey = '', wrapKey = '';
  const inject = (inj, t) => {
    cap = Math.min(C, cap - inj[2]);
    let next = t + inj[1], shot = inj[3] + 1;
    if (inj[4] && shot % inj[4] === 0) { shot = 0; next += inj[5]; }
    push([next, inj[1], inj[2], shot, inj[4], inj[5], 1]);
  };
  while (heap.length) {
    const a = pop();
    const tNow = a[0];
    if (tNow >= CAP_SIM_MAX) { push(a); break; }
    if (tNow > tLast) cap = (1 + (Math.sqrt(cap / C) - 1) * Math.exp((tLast - tNow) / tau)) ** 2 * C;
    if (tNow !== tLast) {
      if (cap < lowestPre) lowestPre = cap;
      if (tNow === tWrap) {
        waitingKey = waiting.map((w) => w.join()).sort().join('|');
        if (cap >= capWrap && waitingKey === wrapKey) { push(a); break; }
        capWrap = Math.round(cap * 10) / 10;
        wrapKey = waitingKey;
        tWrap += period;
      }
    }
    tLast = tNow;
    const need = a[2];
    if (a[6] && cap - need > C) { waiting.push(a); continue; }
    // 电容不够这次激活：先用等着的注入器补
    while (need > cap && cap < C && waiting.length) {
      const gap = Math.min(need - cap, C - cap);
      const good = waiting.filter((w) => -w[2] >= gap);
      const pick = good.length ? good.reduce((x, y) => (-y[2] < -x[2] ? y : x)) : waiting.reduce((x, y) => (-y[2] > -x[2] ? y : x));
      waiting = waiting.filter((w) => w !== pick);
      inject(pick, tNow);
    }
    cap = Math.min(C, cap - need);
    if (cap < lowest) {
      if (cap < 0) break;
      lowest = cap;
    }
    // 扣完有空位：放得下的注入器里挑注入最多的
    while (waiting.length && cap < C) {
      const good = waiting.filter((w) => -w[2] <= C - cap);
      if (!good.length) break;
      const pick = good.reduce((x, y) => (-y[2] > -x[2] ? y : x));
      waiting = waiting.filter((w) => w !== pick);
      inject(pick, tNow);
    }
    let shot = a[3] + 1, next = tNow + a[1];
    if (a[4] && shot % a[4] === 0) { shot = 0; next += a[5]; }
    a[0] = next;
    a[3] = shot;
    push(a);
  }
  if (cap <= 0) return { stable: false, lasts: tLast / 1000 };
  return { stable: true, level: Math.min(1, (lowest + lowestPre) / (2 * C)) };
}

// ---------- 装配检查 ----------
function problems(calc, slotCount, used, res) {
  const { ship, modules, data } = calc;
  const out = [];
  const shipType = ship.type;
  for (const s of SLOTS) if (used[s] > slotCount[s]) out.push({ level: 'error', text: `${SLOT_NAME[s]}超出 ${used[s] - slotCount[s]} 个` });
  if (res.cpu.used > res.cpu.total + 1e-6) out.push({ level: 'error', text: `CPU 超出 ${(res.cpu.used - res.cpu.total).toFixed(1)} tf` });
  if (res.power.used > res.power.total + 1e-6) out.push({ level: 'error', text: `能量栅格超出 ${(res.power.used - res.power.total).toFixed(1)} MW` });
  if (res.calibration.used > res.calibration.total) out.push({ level: 'error', text: `校准值超出 ${res.calibration.used - res.calibration.total}` });
  if (res.turrets.used > res.turrets.total) out.push({ level: 'error', text: `炮台安装座不足（${res.turrets.used} / ${res.turrets.total}）` });
  if (res.launchers.used > res.launchers.total) out.push({ level: 'error', text: `发射器安装座不足（${res.launchers.used} / ${res.launchers.total}）` });
  if (res.droneBay.used > res.droneBay.total) out.push({ level: 'error', text: '无人机挂舱容量不足' });
  if (res.bandwidth.used > res.bandwidth.total) out.push({ level: 'error', text: '无人机带宽不足' });
  if (res.activeDrones.used > res.activeDrones.total) out.push({ level: 'warn', text: `同时操作的无人机超过上限 ${res.activeDrones.total} 架` });
  if (res.fighterBay.used > res.fighterBay.total + 1e-6) out.push({ level: 'error', text: '舰载机机库容量不足' });
  if (res.fighterTubes.used > res.fighterTubes.total) out.push({ level: 'error', text: `出击中队超过发射管数 ${res.fighterTubes.total}` });
  for (const [k, label] of [['fighterLight', '轻型'], ['fighterSupport', '支援'], ['fighterHeavy', '重型']]) {
    if (res[k].used > res[k].total) out.push({ level: 'error', text: `${label}舰载机中队超过上限 ${res[k].total}` });
  }
  const groupCount = new Map(), typeCount = new Map(), activeGroup = new Map();
  for (const m of modules) {
    const t = m.type;
    groupCount.set(t.group, (groupCount.get(t.group) || 0) + 1);
    typeCount.set(t.id, (typeCount.get(t.id) || 0) + 1);
    if (rank(m) >= 2) activeGroup.set(t.group, (activeGroup.get(t.group) || 0) + 1);
    const why = cannotFit(data, shipType, t, ship);
    if (why) out.push({ level: 'error', text: `${t.name}：${why}`, module: m });
  }
  const seen = new Set();
  for (const m of modules) {
    const t = m.type;
    if (seen.has(t.id)) continue;
    seen.add(t.id);
    // 用计算后的值：指挥舰等会提高同组可激活数量
    const maxGroup = m.attr(AT.maxGroupFitted), maxType = m.attr(AT.maxTypeFitted), maxActive = m.attr(AT.maxGroupActive);
    if (maxGroup && groupCount.get(t.group) > maxGroup) out.push({ level: 'error', text: `${data.groups.get(t.group)?.name || t.name} 最多装配 ${maxGroup} 个` });
    if (maxType && typeCount.get(t.id) > maxType) out.push({ level: 'error', text: `${t.name} 最多装配 ${maxType} 个` });
    if (maxActive && activeGroup.get(t.group) > maxActive) out.push({ level: 'warn', text: `${data.groups.get(t.group)?.name || t.name} 同时只能激活 ${maxActive} 个` });
  }
  return out;
}

export const SLOT_NAME = { high: '高槽', mid: '中槽', low: '低槽', rig: '改装件', sub: '子系统' };

// 装备能否装到这艘船上（不检查资源）；返回原因或 null
export function cannotFit(data, shipType, t, ship = null) {
  if (!t.slot) return '不是可装配的装备';
  if (t.slot === 'rig') {
    const need = t.attrs.get(AT.rigSize), have = ship ? ship.attr(AT.rigSize) : shipType.attrs.get(AT.rigSize);
    if (need && have && need !== have) return '改装件尺寸与舰船不符';
  }
  if (t.slot === 'sub') {
    const fits = t.attrs.get(AT.fitsToShipType);
    if (fits && fits !== shipType.id) return '只能装配在 ' + (data.types.get(fits)?.name || '指定舰船') + ' 上';
  }
  const groups = (data.canFit?.groups || AT.canFitShipGroup).map((a) => t.attrs.get(a)).filter(Boolean);
  const types = (data.canFit?.types || AT.canFitShipType).map((a) => t.attrs.get(a)).filter(Boolean);
  if ((groups.length || types.length) && !groups.includes(shipType.group) && !types.includes(shipType.id)) return '不能装配在这类舰船上';
  return null;
}

// 弹药能否装进装备
export function chargeFits(module, charge) {
  const groups = AT.chargeGroups.map((a) => module.attrs.get(a)).filter(Boolean);
  if (!groups.includes(charge.group)) return false;
  // 装备有尺寸要求时弹药尺寸必须相同（弹药没有尺寸属性也不行，如超大型辅助护盾回充增量器只能装 400 / 800 电池）
  const size = module.attrs.get(AT.chargeSize);
  if (size && charge.attrs.get(AT.chargeSize) !== size) return false;
  // 弹药体积不能超过装备容量（如中型电容注电器装不下 3200 电池）
  const cap = module.attrs.get(AT.capacity), vol = charge.attrs.get(AT.volume) || 0;
  return !cap || vol <= cap + 1e-9;
}

// 装备当前能装的弹药数量
export function chargeCount(moduleType, chargeType) {
  const cap = moduleType.attrs.get(AT.capacity) || 0, vol = chargeType.attrs.get(AT.volume) || 0;
  return vol ? Math.max(1, Math.floor(cap / vol + 1e-9)) : 1;
}

// 装配用到的技能是否满足（返回 [{ type, need, have }]）；
// all5（会影响属性的技能 Set）时按「全部 5 级」比：影响属性的技能要 5 级，只是最低要求 / 前置的技能按要求等级
export function missingSkills(data, fit, levels, all5 = null) {
  const need = new Map();
  const visit = (t) => {
    for (const [s, l] of t.skills) {
      if ((need.get(s) || 0) < l) need.set(s, l);
      const st = data.types.get(s);
      if (st && !visit.seen.has(s)) { visit.seen.add(s); visit(st); }
    }
  };
  visit.seen = new Set();
  const ids = [fit.ship, ...SLOTS.flatMap((s) => (fit.slots?.[s] || []).flatMap((m) => (m ? [m.type, m.charge] : []))),
    ...(fit.drones || []).map((d) => d.type), ...(fit.implants || [])].filter(Boolean);
  for (const id of ids) { const t = data.types.get(id); if (t) visit(t); }
  // 要练到 5 级的技能，它们的前置也得满足
  if (all5) for (const s of all5) { need.set(s, 5); const st = data.types.get(s); if (st && !visit.seen.has(s)) { visit.seen.add(s); visit(st); } }
  return [...need].filter(([s, l]) => (levels.get(s) || 0) < l).map(([s, l]) => ({ type: data.types.get(s), need: l, have: levels.get(s) || 0 }));
}

// 哪些技能会影响这套装配的属性：全部 5 级算一遍，再把某个技能降到 0 级重算，舰船 / 装备 / 弹药 / 无人机自身有的属性或面板数值有变化就算
// （只是前置、自身不加成任何东西的技能不算）。一次算一批 ids（每个技能约 2–3 毫秒，调用方分批让出主线程）；ctx 在多批之间复用
export function skillImpactCtx(data, fit) {
  const all5 = new Map(data.skills.map((s) => [s.id, 5]));
  const sig = (c) => {
    const items = [c.ship, ...c.modules, ...c.charges, ...c.drones];
    const own = items.map((it) => [...it.base.keys()].map((a) => +it.attr(a).toPrecision(7)).join(',')).join('|');
    const st = JSON.stringify(fitStats(c), (k, v) => (v && typeof v === 'object' && 'mods' in v ? undefined : typeof v === 'number' ? +v.toPrecision(7) : v instanceof Map ? [...v] : v));
    return own + '#' + st;
  };
  const base = computeFit(data, fit, all5);
  return { data, fit, all5, sig, base: base && sig(base) };
}
export function skillAffects(ctx, ids) {
  if (!ctx.base) return [];
  return ids.filter((id) => {
    const t = ctx.data.types.get(id);
    if (!t?.effects?.length) return false;
    const m = new Map(ctx.all5);
    m.set(id, 0);
    const c = computeFit(ctx.data, ctx.fit, m);
    return c && ctx.sig(c) !== ctx.base;
  });
}

export { STATE_RANK };
