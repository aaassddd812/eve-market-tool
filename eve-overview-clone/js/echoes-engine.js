/**
 * echoes-engine.js — EVE Echoes（手游：国际服 / 国服「星战前夜：无烬星河」）装配计算引擎
 *
 * 纯 ES 模块：不碰 DOM、不 fetch、不 import，浏览器和 Node 都能直接用。
 * 读 server/build_echoes.py 导出的 echoes-data.json（必需）和 echoes-nano.json（用纳米核心时才要）。
 *
 * 这是开源装配工具 SWEET 装配模拟器的移植（MIT License，© Danni Silk，© Blaumeise03）：
 *   https://github.com/sweet-org/sweet
 * 各部分对应的 Dart 源文件（lib/ 下）：
 *   常量 / 属性编号 ......... model/ship/eve_echoes_attribute.dart、util/constants.dart（kNurfDenominators、kSec 等）、
 *                             model/items/eve_echoes_categories.dart（分组号）、model/modifier_change_type.dart
 *   修正引擎（Calc） ........ service/attribute_calculator_service.dart（_updateModifiers / processModifier /
 *                             _getValueForItemWithAttributeId / _applyOperation）、model/ship/dogma_operators.dart
 *   物品 / 装配数据 ......... repository/item_repository_fitting.dart、item_repository_db_functions.dart、item_repository.dart、
 *                             item_repository_implant.dart、model/fitting/*（fitting_item / module / ship / drone / skill /
 *                             rig_integrator / nanocore / nanocore_affix / nanocore_attribute / implant / implant_module）
 *   槽位与能否安装 .......... bloc/item_repository_bloc/market_group_filters.dart、pages/ship_fitting/bloc/ship_fitting_bloc/bloc.dart
 *                             （各槽位的市场分组）、service/fitting_simulator.dart（canFitModule / _canActivateModule /
 *                             numSlotsForType）
 *   派生数值（Sim） ......... service/fitting_simulator.dart（伤害、承伤、维修、采矿、速度、电网等）
 *   电容模拟 ................ service/capacitor_simulator.dart
 *
 * 只移植 SWEET 已有的算法；SWEET 的怪处 / TODO 保持原样，在注释里用「SWEET 原样」标出。
 *
 * ───────────────────────── 用法 ─────────────────────────
 *   import * as EE from './echoes-engine.js';
 *   const P = EE.prepare(data, nano);            // 可选：建索引（compute 也会自动做并缓存）
 *   const r = EE.compute(P, fit, { skills: 'max' });
 *
 * fit（装配）：
 *   {
 *     ship: 舰船物品 ID,
 *     slots: {                                    // 键见 SLOT_TYPES；每格 {id, state} 或 null（也可直接写物品 ID）
 *       high: [{id, state: 'inactive'|'active'|'overload'}, null, …],
 *       mid: […], low: […],
 *       combatRig: [{id} | {id, rigs: [改装件ID, …]}  ← 集成改装件（组 11720/11721）在 rigs 里列被集成的改装件],
 *       engineeringRig: […], drone: [{id, state}], lightFFSlot: […], …, hangarRigSlots: […], defenceRigSlots: […],
 *     },
 *     mode: false,                                // 有舰船模式的船（ship_modes）是否开启模式
 *     nanocore: {                                 // 纳米核心（需 opts.nano = echoes-nano.json）
 *       id: 纳米核心物品 ID（分类 81）,
 *       main: 主词条物品 ID（nano[id].sel 里的一个）, main2: 金核第二主词条 ID,
 *       trainable: [{id: 词条 ID, level: 0–10 档位}, …]（按 trained 每一档列表一一对应，没选写 null）,
 *       active: [词条 ID|null ×4]（纳米核心库·激活词条，可写任意档位的词条 ID）,
 *       passive: [词条 ID, …]（纳米核心库·被动词条）,
 *     },
 *     implants: [                                 // 植入体（最多一个主植入体 + 若干副植入体）
 *       { id: 植入体物品 ID, level: 植入体等级（默认 1）, modules: {槽位号: 单元物品 ID}, active: [激活的槽位号],
 *         primary: 主技能是否激活（SWEET 里主技能 activeCalCode 通常为空，基本无影响） },
 *     ],
 *   }
 *   state 缺省为 'active'（SWEET 新装上的装备默认激活）；'overload' 在 SWEET 里与 'active' 完全相同。
 *   改装件（combatRig / engineeringRig）与纳米核心的状态由 SWEET 固定（普通改装件 active、集成改装件 / 纳米核心 inactive），忽略传入值。
 *
 * opts：
 *   skills: 'max'（默认，全部技能 5 级，同 SWEET Max Skills）| 'none' | 0–5（全部技能统一等级）|
 *           Map(技能ID → 等级) | {技能ID: 等级}（没列的技能视为未学，等级 0–5）
 *   damagePattern: [电磁, 热能, 动能, 爆炸]（占比，和应为 1；默认各 0.25）
 *   nano: echoes-nano.json 对象（用纳米核心时）
 *   shieldPercent: 被动回盾按的护盾百分比（默认 0.25，SWEET 默认值）
 *   implantLevels: 角色植入体总等级（全局护盾 / 装甲加成用，默认 0，同 SWEET 默认）
 *
 * compute 返回（全是普通数字；单位：秒、米、米/秒、HP；属性原值单位不确定的按原值给出）：
 *   ship {id, size, mode, bonusSkills:[{id, level}]}
 *   slots {high, mid, …, nanocore}             修正后的可用槽位数（SWEET numSlotsForType）
 *   pg {used, output}                           电网（手游没有 CPU）
 *   dps {total, turret, missile, drone}, alpha {total, turret, missile, drone}, damage {em, thermal, kinetic, explosive}（齐射）
 *   hp {shield, armor, hull}, resonance {shield:[4], armor:[4], hull:[4]}, resist {shield:[4], …}（= 1 − 共振）
 *   ehp {total, weakest, shield, armor, hull}
 *   tank {passiveShield, passiveShieldEhp, shieldBooster, shieldBoosterEhp, armorRepair, armorRepairEhp, shieldPercent}（HP/秒）
 *   cap {capacity, rechargeTime, rechargeRate, peakRechargeRate, totalNeed, delta, deltaPercent, stable, stableFraction?, lastsSeconds?}
 *   nav {maxVelocity, flightVelocity, warpSpeed, warpPrepTime, agility, mass, signatureRadius, warpStability}
 *   target {range, scanResolution, maxTargets, sensorStrength, sourceRadius}
 *   hold {cargo, oreHold, mineralHold, droneCapacity}, drones {bandwidth, controlRange, fighterControlRange}
 *   mining {total, perMinute, timeToFill?, turret, drone, turretPerMinute, dronePerMinute}
 *   implantBonus {shield, armor}               植入体全局护盾 / 装甲加成（小数）
 *   modules {high: [模块信息|null, …], …, nanocore: [..], implants: [..]}
 *   errors [{slot, index, id, reason}]          没装上的（被排除、不参与计算）
 *   warnings [{slot, index, id, reason}]        装上了但被调整（例如同组激活上限 → 改为未激活）
 *
 * 其他导出：SLOT_TYPES、ATTR、prepare、slotCounts、slotTypeOf、slotTypesOf、canFit、requiredSkills、
 *   simulate（返回可反复取值的会话）、valueFor、displayValue、STACKING_PENALTY。
 */

// ═══════════════════════════ 常量 ═══════════════════════════

/** 与 SWEET SlotType 同序同义（去掉 implantSlots / nanocore，这两个单独处理） */
export const SLOT_TYPES = ['high', 'mid', 'low', 'combatRig', 'engineeringRig', 'drone', 'lightFFSlot', 'lightDDSlot',
  'lightCASlot', 'lightBCSlot', 'hangarRigSlots', 'defenceRigSlots'];

/** SWEET Fitting._fittingData 的遍历顺序（setFromLoadout 的插入顺序）：修正处理顺序、allFittedModules 顺序都按它 */
const FIT_ORDER = ['high', 'mid', 'low', 'combatRig', 'engineeringRig', 'drone', 'nanocore', 'hangarRigSlots',
  'defenceRigSlots', 'lightFFSlot', 'lightDDSlot', 'lightCASlot', 'lightBCSlot'];

/** 属性编号（eve_echoes_attribute.dart 的 attributeId） */
export const ATTR = {
  techLevel: 1, shipSize: 2, metaLevel: 4, moduleSize: 13, entityEquipmentID: 48,
  mass: 100, qualityBonus: 101, speedBoostFactor: 103, volume: 106, agility: 120, maxVelocity: 130, speedBoost: 131,
  warpSpeed: 150, highSlots: 164, midSlots: 166, lowSlots: 168, combatRigSlots: 170, engineeringRigSlots: 172,
  maxGroupActive: 174, maxGroupFitted: 177, nanocoreSlots: 178, pgOutput: 180, pgNeed: 184,
  integrationEfficiency: 190, integrationSlotNumber: 191, excludeFusion: 193,
  shieldCapacity: 200, shieldBoost: 204, shieldRecharge: 228, armorHp: 230, armorRepair: 234, hullHp: 260,
  shieldRes: [211, 212, 213, 214], armorRes: [241, 242, 243, 244], hullRes: [271, 272, 273, 274],
  capCapacity: 300, capRecharge: 304, activationCost: 310, powerTransfer: 320, warpScrambleStatus: 330,
  sensorStrength: 334, maxTargetRange: 350, scanResolution: 352, maxLockedTargets: 354, signatureRadius: 360,
  damageMultiplier: 410, em: 413, thermal: 414, kinetic: 415, explosive: 416,
  activationTime: 430, reactivationDelay: 433, optimal: 450, falloff: 453, tracking: 456,
  explosionVelocity: 470, explosionRadius: 473, flightTime: 476, droneBandwidth: 480, droneCapacity: 481,
  droneControlRange: 483, fighterNumberLimit: 489, reloadTime: 490, fighterControlDistance: 531,
  miningAmount: 580, cargo: 620, oreHold: 622, mineralHold: 623, fuelNeed: 650, sourceRadius: 702,
  lightFFSlot: 820, lightDDSlot: 822, lightCASlot: 824, lightBCSlot: 826, isFleetOnly: 905,
  moduleCanFitAttributeID: 3000, implantGlobalShield: 8705, implantGlobalArmor: 8706,
  droneBay: 10104, hangarRigSlots: 10128, defenceRigSlots: 10137,
  missileRange: -1, // SWEET 特殊属性：flightTime × flightVelocity
};
const A = ATTR;
const DAMAGE_ATTRS = [A.em, A.thermal, A.kinetic, A.explosive];
/** kFittingAttributes：SWEET 总是缓存这些属性定义（影响「物品没有该属性时是否按 0 参与修正」） */
const K_FITTING_ATTRS = [330, 3005, 3007, 3009, 3011, 3019, 3023, 3025];
/** kIgnoreAttributes（集成改装件不继承这些属性 / 修正） */
const K_IGNORE_ATTRS = new Set([4, 1, 13, 100, 106, 101, 177, 174]);

const SLOT_COUNT_ATTR = {
  high: A.highSlots, mid: A.midSlots, low: A.lowSlots, combatRig: A.combatRigSlots, engineeringRig: A.engineeringRigSlots,
  drone: A.droneBay, lightFFSlot: A.lightFFSlot, lightDDSlot: A.lightDDSlot, lightCASlot: A.lightCASlot,
  lightBCSlot: A.lightBCSlot, hangarRigSlots: A.hangarRigSlots, defenceRigSlots: A.defenceRigSlots,
};
const DRONE_SLOTS = new Set(['drone', 'lightFFSlot', 'lightDDSlot', 'lightCASlot', 'lightBCSlot']);
/** FittingModule.canActivate == false 的槽位（界面不能切换状态） */
const NO_TOGGLE_SLOTS = new Set(['combatRig', 'engineeringRig', 'nanocore']);

const GROUP = {
  propulsion: 11304, rigIntegrators: [11720, 11721], salvagerDrone: 11131, salvager: 11117,
  capacitorBooster: 11312, energyNosferatu: 11031,
};
const CAT_DRONE = 14;
const CHARACTER_ID = 93000000000;
const SHIP_MODE_NONE = 11900000000;
const IMPLANT_SA_CODE = '/implant/global/shieldarmor';

/** 市场分组（market_group_filters.dart） */
const MG = {
  high: 1010, mid: 1020, low: 1030, combatRigs: 1040, engineeringRigs: 1050, drones: 1020020, fighters: 1020030,
  lightFF: 102003021, lightDD: 102003022, lightCA: 102003023, lightBC: 102003024, lightweightShips: 300001022,
  hangarRigs: 1050080, defenceRigs: 1040080, nanocores: 3950, implants: 2000,
  pos: 110000010, structureWeapons: 110001000, structureModules: 110001010, structureServices: 110001020,
};

/** 叠加惩罚系数 kNurfDenominators：(π/2 − 1)^((i/2)²)，最多 8 个（kMaxNurfSequenceLength） */
export const STACKING_PENALTY = Array.from({ length: 8 }, (_, i) => Math.pow(Math.PI / 2 - 1, Math.pow(i / 2, 2)));

const K_SEC = 1000;
const K_MINUTE = 60 * K_SEC;
const K_CAP_STABLE_TIME = 60 * 60 * K_SEC;   // kCapStableTime = 1 小时（毫秒）
const K_NANOCORE_WEIGHTS = [5, 5, 5, 4, 4, 4, 3, 3, 2, 2, 1];
const EMPTY_OBJ = Object.freeze({});
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const trunc = (x) => (Number.isFinite(x) ? Math.trunc(x) : x);   // Dart double.toInt()

// ═══════════════════════════ 公式（属性显示公式、植入体等级公式） ═══════════════════════════
// 数据里只有简单四则运算：'A/1000'、'(1-A)*100'、'(5 + lv)'、'bool(A)' 等。自己写个小解析器，不用 eval。

function compileFormula(src) {
  const s = String(src || 'A');
  let i = 0;
  const skip = () => { while (i < s.length && /\s/.test(s[i])) i++; };
  const expr = () => {
    let l = term();
    for (;;) {
      skip();
      const c = s[i];
      if (c === '+' || c === '-') { i++; const r = term(); const a = l; l = c === '+' ? (v) => a(v) + r(v) : (v) => a(v) - r(v); } else return l;
    }
  };
  const term = () => {
    let l = unary();
    for (;;) {
      skip();
      const c = s[i];
      if (c === '*' || c === '/') { i++; const r = unary(); const a = l; l = c === '*' ? (v) => a(v) * r(v) : (v) => a(v) / r(v); } else return l;
    }
  };
  const unary = () => {
    skip();
    if (s[i] === '-') { i++; const u = unary(); return (v) => -u(v); }
    if (s[i] === '+') { i++; return unary(); }
    return primary();
  };
  const primary = () => {
    skip();
    if (s[i] === '(') { i++; const e = expr(); skip(); if (s[i] !== ')') throw new Error('公式缺右括号: ' + s); i++; return e; }
    let m = /^(\d+\.?\d*(?:[eE][-+]?\d+)?|\.\d+)/.exec(s.slice(i));
    if (m) { i += m[0].length; const n = parseFloat(m[0]); return () => n; }
    m = /^[A-Za-z_]\w*/.exec(s.slice(i));
    if (m) {
      i += m[0].length;
      const name = m[0];
      skip();
      if (s[i] === '(') {
        i++;
        const arg = expr();
        skip();
        if (s[i] !== ')') throw new Error('公式缺右括号: ' + s);
        i++;
        if (name === 'bool') return (v) => (arg(v) ? 1 : 0);
        if (name === 'abs') return (v) => Math.abs(arg(v));
        throw new Error('公式里有未知函数: ' + name);
      }
      return (v) => (hasOwn(v, name) ? v[name] : 0);
    }
    throw new Error('无法解析公式: ' + s);
  };
  try {
    const f = expr();
    skip();
    if (i < s.length) throw new Error('公式有多余字符: ' + s);
    return f;
  } catch (e) {
    return (v) => v.A;   // 解析不了就原样显示
  }
}

// ═══════════════════════════ 数据索引（prepare） ═══════════════════════════

const prepCache = new WeakMap();

class Prepared {
  constructor(data) {
    if (!data || !data.it || !data.mod || !data.attr) throw new Error('echoes-data.json 格式不对（缺 it / mod / attr）');
    this.data = data;
    this.nano = null;
    this.__echoesPrepared = true;
    this._rows = new Map();          // code → 修正行对象
    this._itemRows = new Map();      // itemId → 修正行（main/onl/act 三个 code）
    this._formula = new Map();       // attrId → 显示公式
    this._lvl = new Map();           // attrId → 等级公式
    this._mgChain = new Map();       // marketGroupId → 祖先链
    this._tokens = [];               // 出现过的 changeRange 片段（按出现顺序追加）
    this._tokenSet = new Set();
    this._codeTok = new Map();       // calCode → {n: 已测到第几个片段, list: 命中的片段}
    this._rx = new Map();
    this._skills = null;
  }
  attachNano(nano) {
    if (nano && nano !== this.nano) {
      if (!nano.it || !nano.nano) throw new Error('echoes-nano.json 格式不对');
      this.nano = nano;
      this._rows.clear();
      this._itemRows.clear();
    }
  }
  item(id) {
    const d = this.data.it[id];
    if (d) return d;
    return this.nano ? this.nano.it[id] || null : null;
  }
  attr(id) { return this.data.attr[id] || null; }
  rows(code) {
    if (!code) return [];
    let r = this._rows.get(code);
    if (r) return r;
    const src = this.data.mod[code] || (this.nano && this.nano.mod && this.nano.mod[code]) || [];
    r = src.map((x) => ({ code, type: x[0], range: x[1], attr: x[2], value: x[3] == null ? 0 : x[3], only: x[4], rn: x[5] }));
    this._rows.set(code, r);
    return r;
  }
  /** getModifiersForItemId：items.mainCalCode / onlineCalCode / activeCalCode = item_modifiers.code */
  itemRows(id) {
    let r = this._itemRows.get(id);
    if (r) return r;
    const it = this.item(id);
    r = [];
    if (it) {
      const seen = new Set();
      for (const c of [it.main, it.onl, it.act]) {
        if (c && !seen.has(c)) { seen.add(c); r.push(...this.rows(c)); }
      }
    }
    this._itemRows.set(id, r);
    return r;
  }
  formula(attrId) {
    let f = this._formula.get(attrId);
    if (!f) {
      const a = this.attr(attrId);
      const g = compileFormula(a && a.f ? a.f : 'A');
      f = (x) => g({ A: x });
      this._formula.set(attrId, f);
    }
    return f;
  }
  isLevelFn(attrId) { return !!(this.data.lvl && this.data.lvl[attrId]); }
  levelFn(attrId, lv) {
    let f = this._lvl.get(attrId);
    if (!f) { f = compileFormula(this.data.lvl[attrId]); this._lvl.set(attrId, f); }
    return f({ lv });
  }
  mgChain(mg) {
    let c = this._mgChain.get(mg);
    if (c) return c;
    c = [];
    let g = mg;
    const seen = new Set();
    while (g && !seen.has(g)) {
      seen.add(g);
      c.push(+g);
      const m = this.data.mg[g];
      if (!m) break;
      g = m.p;
    }
    this._mgChain.set(mg, c);
    return c;
  }
  /** 全部技能（分类 49），按 ID 升序（SWEET selectWithCategory 的顺序） */
  skillIds() {
    if (!this._skills) {
      this._skills = Object.keys(this.data.it).filter((k) => Math.floor(+k / 1e9) === 49).map(Number).sort((a, b) => a - b);
    }
    return this._skills;
  }
  registerToken(t) {
    if (!this._tokenSet.has(t)) { this._tokenSet.add(t); this._tokens.push(t); }
  }
  /** calCode 命中的 changeRange 片段：SWEET 用 e.contains(RegExp(range))，'/Ship/' 另外也命中含 '/Fort/' 的代码 */
  tokensFor(code) {
    let e = this._codeTok.get(code);
    if (!e) { e = { n: 0, list: [] }; this._codeTok.set(code, e); }
    const toks = this._tokens;
    for (; e.n < toks.length; e.n++) {
      const t = toks[e.n];
      let rx = this._rx.get(t);
      if (rx === undefined) {
        try { rx = new RegExp(t); } catch (_) { rx = null; }
        this._rx.set(t, rx);
      }
      const hit = rx ? rx.test(code) : code.includes(t);
      if (hit || (t === '/Ship/' && code.includes('/Fort/'))) e.list.push(t);
    }
    return e.list;
  }
}

/** 建索引（可选，compute 会自动调用并按 data 对象缓存）。nano = echoes-nano.json，可后补。 */
export function prepare(data, nano) {
  let P;
  if (data && data.__echoesPrepared) P = data;
  else {
    P = prepCache.get(data);
    if (!P) { P = new Prepared(data); prepCache.set(data, P); }
  }
  if (nano) P.attachNano(nano);
  return P;
}

// ═══════════════════════════ 物品（FittingItem 等） ═══════════════════════════

function newItem(P, id, kind) {
  const raw = id ? P.item(id) : null;
  return {
    id: id || 0, raw, kind,
    groupId: Math.floor((id || 0) / 1e6), catId: Math.floor((id || 0) / 1e9),
    mg: (raw && raw.mg) || 0,
    base: (raw && raw.a) || EMPTY_OBJ,
    // FittingItem.mainCalCode = [mainCalCode ?? '']；activeCalCode = [activeCalCode ?? onlineCalCode ?? '']
    // （库里 activeCalCode 从不为 NULL，空串即无，所以 onlineCalCode 实际用不到）
    main: [(raw && raw.main) || ''],
    act: [(raw && raw.act) || ''],
    mods: null,            // 修正行（getModifiersForItemId），按需取
    self: [],              // selfModifiers
    state: 'inactive', slot: null, index: 0,
    isDroneModule: false, isImplant: false, trainedLevel: 0,
    _memo: null, _memoB: null, _mods: [null, null],
  };
}
const itemMods = (P, it) => (it.mods || (it.mods = P.itemRows(it.id)));
const EMPTY_ITEM_P = { item: () => null, itemRows: () => [] };
/** FittingItem.empty（无属性、无代码）：Nihilus / 植入体全局修正的来源 */
const makeEmptyItem = () => newItem(EMPTY_ITEM_P, 0, 'empty');

function mergeBase(list) {
  const out = {};
  for (const b of list) for (const k in b) if (!hasOwn(out, k)) out[k] = b[k];
  return out;
}

// ═══════════════════════════ 修正引擎（AttributeCalculatorService） ═══════════════════════════

const OPS = 9;   // DogmaOperators: PreAdd, PreMul, PreAssignment, ModPercent, ModAdd, ModSub, PostPercent, PostMul, PostAssignment
function performOperation(op, ret, v) {
  switch (op) {
    case 0: return ret + v;
    case 1: return ret * v;
    case 2: return v;
    case 3: return ret * (1 + v);
    case 4: return ret + v;
    case 5: return ret - v;
    case 6: return ret * (1 + v);
    case 7: return ret * v;
    case 8: return v;
    default: return ret;
  }
}
function performAggregation(op, a, b) {
  switch (op) {
    case 0: case 3: case 4: case 5: return a + b;   // ModSub 也是相加（SWEET 原样）
    case 1: case 7: return a * b;
    case 2: case 8: return Math.max(a, b);
    case 6: return (1 + a) * (1 + b) - 1;
    default: return a;
  }
}
/** Dart List.sort（≤32 个元素时是插入排序）配 SWEET 的比较器 (a,b) => |a|>|b| ? -1 : 1：绝对值相等的会倒序 */
function dartSortByAbsDesc(arr) {
  for (let i = 1; i < arr.length; i++) {
    const el = arr[i];
    let j = i;
    while (j > 0 && (Math.abs(arr[j - 1].v) > Math.abs(el.v) ? -1 : 1) > 0) { arr[j] = arr[j - 1]; j--; }
    arr[j] = el;
  }
  return arr;
}

class Calc {
  constructor(P) {
    this.P = P;
    this.ranges = new Map();     // changeRange 片段 → [Modifier]（插入顺序 = SWEET _modifiers 的顺序）
    this.order = null;
    this.modAttrs = new Set();
    this.defs = null;
    this.depth = 0;
  }

  /** processModifier */
  process(row, src, multiplier = 1) {
    const t = row.type;
    // TARGET_MODULE 只有来源带 isFleetOnly 属性时才生效；TARGET / STRUCTURE 跳过（SWEET 原样）
    if (((t === 'targetModule' || t === 'target_module') && !hasOwn(src.base, A.isFleetOnly)) || t === 'target' || t === 'structure') return;
    const m = { value: row.value * multiplier, attr: row.attr, scope: t, range: row.range, src };
    if (t === 'self') src.self.push(m);
    else {
      for (const r of String(row.range).split('|')) {
        let l = this.ranges.get(r);
        if (!l) { l = []; this.ranges.set(r, l); this.P.registerToken(r); }
        l.push(m);
      }
    }
    this.modAttrs.add(row.attr);
  }

  /** _updateModifiers 末尾：缓存用到的属性定义（kFittingAttributes + 修正属性 + 它们 toAttrId 的一层） */
  finalize() {
    const P = this.P;
    const defs = new Set();
    for (const a of K_FITTING_ATTRS) if (P.attr(a)) defs.add(a);
    for (const a of this.modAttrs) if (P.attr(a)) defs.add(a);
    const more = [];
    for (const a of defs) { const d = P.attr(a); if (d && d.to) more.push(...d.to); }
    for (const a of more) if (P.attr(a)) defs.add(a);
    this.defs = defs;
    this.order = new Map();
    let i = 0;
    for (const k of this.ranges.keys()) this.order.set(k, i++);
  }

  /** 作用到 item 上的修正，按目标属性分好：[...selfModifiers, ...按 calCode 命中的范围修正（经无人机过滤）] */
  modsFor(item, isDrone) {
    const k = isDrone ? 1 : 0;
    const cached = item._mods[k];
    if (cached) return cached;
    const P = this.P;
    const list = item.self.slice();
    const toks = new Set();
    for (const code of item.main) for (const t of P.tokensFor(code)) if (this.ranges.has(t)) toks.add(t);
    const sorted = [...toks].sort((a, b) => this.order.get(a) - this.order.get(b));
    const g = item.groupId;
    for (const t of sorted) {
      for (const m of this.ranges.get(t)) {
        const isDroneModifier = m.scope === 'drone' || m.scope === 'dronemodule';
        // 打捞器（11131 无人机版 / 11117 舰船版）共用同一个 changeRange，只能按分组区分（SWEET 原样）
        if (g === GROUP.salvagerDrone || g === GROUP.salvager) {
          if ((g === GROUP.salvagerDrone && isDroneModifier) || (g === GROUP.salvager && !isDroneModifier)) list.push(m);
          continue;
        }
        // SWEET 的 TODO：「也许应该是 isDrone == isDroneModifier」，保持原判断：
        // 非无人机物品也吃 DRONEMODULE；无人机物品只吃 DRONE / DRONEMODULE
        const onlyDroneModule = m.scope === 'dronemodule';
        const onlyDrone = m.scope === 'drone' || m.scope === 'self';
        if (isDrone === (onlyDrone || onlyDroneModule) || (!isDrone && !onlyDrone)) list.push(m);
      }
    }
    const byTarget = new Map();
    for (const m of list) {
      const d = P.attr(m.attr);
      // SWEET：只作用到修正属性定义 toAttrId 里列出的属性；toAttrId 为空的修正（如舰船模式「工业模式」的 960）不作用到任何属性（原样保留）
      if (!d || !d.to || !this.defs.has(m.attr)) continue;
      const seen = d.to.length > 1 ? new Set() : null;
      for (const t of d.to) {
        if (seen) { if (seen.has(t)) continue; seen.add(t); }
        let l = byTarget.get(t);
        if (!l) { l = []; byTarget.set(t, l); }
        l.push(m);
      }
    }
    item._mods[k] = byTarget;
    return byTarget;
  }

  /** _getValueForItemWithAttributeId（带缓存）。baseValue 给定时用于计算「修正值本身」被其他修正加成后的值 */
  value(item, attrId, isDrone = false, baseValue) {
    if (!attrId) return 0;
    let memo, key;
    if (baseValue === undefined) {
      memo = item._memoB || (item._memoB = new Map());
      key = isDrone ? -attrId : attrId;
    } else {
      memo = item._memo || (item._memo = new Map());
      key = attrId + (isDrone ? '|d|' : '|') + baseValue;
    }
    const hit = memo.get(key);
    if (hit !== undefined) return hit;
    const v = this._value(item, attrId, isDrone, baseValue);
    memo.set(key, v);
    return v;
  }

  _value(item, attrId, isDrone, baseValue) {
    const P = this.P;
    const hasBase = hasOwn(item.base, attrId);
    // itemAttribute = 物品自身属性 ?? 已缓存的属性定义；都没有就直接返回（SWEET 原样）
    if (!hasBase && !this.defs.has(attrId)) return baseValue === undefined ? 0 : baseValue;
    // 属性定义的 baseValue 是 0（不是 defaultValue）
    let value = baseValue !== undefined ? baseValue : hasBase ? (item.base[attrId] == null ? 0 : item.base[attrId]) : 0;
    if (item.isImplant && P.isLevelFn(attrId)) value = P.levelFn(attrId, item.trainedLevel);
    if (++this.depth > 60) { this.depth--; return value; }   // 防环（SWEET 没有，会栈溢出）
    try {
      const mods = this.modsFor(item, isDrone).get(attrId);
      if (mods && mods.length) {
        // 按运算符分组，再按修正属性分组（都保持插入顺序），运算符按枚举顺序依次作用
        const byOp = [];
        for (const m of mods) {
          const d = P.attr(m.attr);
          const op = d && d.op && d.op.length ? d.op[0] : -1;
          if (op < 0 || op >= OPS) continue;   // Dart 这里会抛异常；数据里不会出现
          let g = byOp[op];
          if (!g) { g = new Map(); byOp[op] = g; }
          let l = g.get(m.attr);
          if (!l) { l = []; g.set(m.attr, l); }
          l.push(m);
        }
        for (let op = 0; op < OPS; op++) {
          const g = byOp[op];
          if (!g) continue;
          let opModValue = null;
          for (const [mattr, list] of g) {
            const stackable = !!P.attr(mattr).st;
            const vals = list.map((m) => ({
              // 修正值先按来源物品算一遍（来源物品身上的修正可以加成这个修正值）
              v: this.value(m.src, m.attr, !!m.src.isDroneModule, m.value),
            }));
            if (!stackable) dartSortByAbsDesc(vals);
            let modValue = null;
            for (let i = 0; i < vals.length; i++) {
              let mv = vals[i].v;
              if (!stackable) {
                if (i >= STACKING_PENALTY.length) break;   // 超过 8 个的忽略
                mv *= STACKING_PENALTY[i];                  // 叠加惩罚直接乘在修正值上（PreMul 也一样，SWEET 原样）
              }
              modValue = modValue === null ? mv : performAggregation(op, modValue, mv);
            }
            opModValue = opModValue === null ? modValue : performAggregation(op, opModValue, modValue === null ? 0 : modValue);
          }
          if (opModValue !== null) value = performOperation(op, value, opModValue);
        }
      }
      // 伤害属性还要乘伤害倍率
      if (attrId >= A.em && attrId <= A.explosive) value *= this.value(item, A.damageMultiplier, isDrone);
    } finally {
      this.depth--;
    }
    return value;
  }
}

// ═══════════════════════════ 装配组装 ═══════════════════════════

function normOpts(opts) {
  const o = opts || {};
  const dp = Array.isArray(o.damagePattern) && o.damagePattern.length === 4 ? o.damagePattern.map(Number) : [0.25, 0.25, 0.25, 0.25];
  return {
    skills: o.skills === undefined ? 'max' : o.skills,
    damagePattern: dp,
    nano: o.nano || null,
    shieldPercent: o.shieldPercent == null ? 0.25 : +o.shieldPercent,
    implantLevels: o.implantLevels == null ? 0 : +o.implantLevels,
  };
}

/** 学会的技能 → Map(id → level)（等级夹在 0–5，同 LearnedSkill.setSkillLevel） */
function resolveSkills(P, s) {
  const out = new Map();
  const clamp = (v) => Math.min(5, Math.max(0, Math.trunc(+v || 0)));
  if (s === 'max' || s === true) { for (const id of P.skillIds()) out.set(id, 5); return out; }
  if (s === 'none' || s === null || s === false) return out;
  if (typeof s === 'number') { for (const id of P.skillIds()) out.set(id, clamp(s)); return out; }
  const entries = s instanceof Map ? [...s.entries()] : Object.entries(s || {});
  const ids = [];
  for (const [k, v] of entries) {
    const id = +k;
    if (P.data.it[id] && Math.floor(id / 1e9) === 49) { ids.push(id); out.set(id, clamp(v)); }
  }
  // 按 ID 排序，跟 'max' 一致（顺序只影响浮点累加和并列排序）
  return new Map(ids.sort((a, b) => a - b).map((id) => [id, out.get(id)]));
}

function normEntry(e) {
  if (e == null || e === 0 || e === '') return null;
  if (typeof e === 'number' || typeof e === 'string') return { id: +e };
  if (!e.id) return null;
  return e;
}
const normState = (s) => (s === 'inactive' || s === 'overload' ? s : 'active');

/** 物品属于哪些槽位（SWEET 各槽位抽屉用的市场分组）。nanocore / implant 也会返回。 */
export function slotTypesOf(data, itemId, shipId) {
  const P = prepare(data);
  const it = P.item(itemId);
  if (!it) return [];
  const id = +itemId;
  const cat = Math.floor(id / 1e9);
  if (cat === 81) return ['nanocore'];
  if (!it.mg) return [];
  const chain = P.mgChain(it.mg);
  const has = (g) => chain.includes(g);
  const out = [];
  const ship = shipId ? P.item(shipId) : null;
  if (ship && ship.mg === MG.pos) {
    // 建筑（POS）：高 / 中 / 低槽分别对应建筑武器 / 建筑装备 / 建筑服务
    if (has(MG.structureWeapons)) out.push('high');
    if (has(MG.structureModules)) out.push('mid');
    if (has(MG.structureServices)) out.push('low');
    return out;
  }
  if (has(MG.high)) out.push('high');
  if (has(MG.mid) && !has(MG.drones) && !has(MG.fighters) && !has(MG.lightweightShips) && !has(MG.defenceRigs)) out.push('mid');
  if (has(MG.low)) out.push('low');
  if (has(MG.combatRigs) && !has(MG.drones) && !has(MG.fighters) && !has(MG.lightweightShips) && !has(MG.defenceRigs)) out.push('combatRig');
  // SWEET 的机械改装件抽屉没有排除机库改造系统（1050080），原样保留
  if (has(MG.engineeringRigs)) out.push('engineeringRig');
  // 无人机槽：中槽下的「无人机」+「舰载机」（舰载机下面也含轻量化战舰，SWEET 原样）
  if (has(MG.drones) || has(MG.fighters)) out.push('drone');
  // 轻量化舰船：小的可以放进大的槽位
  if (has(MG.lightFF)) out.push('lightFFSlot', 'lightDDSlot', 'lightCASlot', 'lightBCSlot');
  else if (has(MG.lightDD)) out.push('lightDDSlot', 'lightCASlot', 'lightBCSlot');
  else if (has(MG.lightCA)) out.push('lightCASlot', 'lightBCSlot');
  else if (has(MG.lightBC)) out.push('lightBCSlot');
  if (has(MG.hangarRigs)) out.push('hangarRigSlots');
  if (has(MG.defenceRigs)) out.push('defenceRigSlots');
  if (has(MG.implants) && cat === 16) out.push('implant');
  return out;
}

/** 物品最该放的槽位（最具体的那个），装不了返回 null；纳米核心返回 'nanocore'，植入体返回 'implant' */
export function slotTypeOf(data, itemId, shipId) {
  const t = slotTypesOf(data, itemId, shipId);
  if (!t.length) return null;
  const pri = ['lightFFSlot', 'lightDDSlot', 'lightCASlot', 'lightBCSlot', 'hangarRigSlots', 'defenceRigSlots', 'drone',
    'high', 'mid', 'low', 'combatRig', 'engineeringRig', 'nanocore', 'implant'];
  for (const p of pri) if (t.includes(p)) return p;
  return t[0];
}

/** 普通装备 FittingModule（ItemRepository.module） */
function makeModule(P, id, slot, index, state) {
  const it = newItem(P, id, 'module');
  it.slot = slot; it.index = index; it.state = state;
  return it;
}

/** 无人机 / 舰载机 FittingDrone：自身是装配里的一个模块，另带一个独立的「无人机舰船」子模拟 */
function makeDrone(P, id, slot, index, state) {
  const d = newItem(P, id, 'drone');
  d.slot = slot; d.index = index; d.state = state;
  // droneShip 是另一个 FittingShip 对象：它的 selfModifiers 从不被处理（只有装配里的 FittingDrone 被处理），SWEET 原样
  const dship = newItem(P, id, 'droneShip');
  dship.mods = [];
  const eqId = trunc(d.base[A.entityEquipmentID] || 0);
  const eq = (P.data.npc && P.data.npc[eqId]) || [[], [], []];
  const sub = { high: [], mid: [], low: [] };
  ['high', 'mid', 'low'].forEach((s, si) => {
    (eq[si] || []).forEach((mid, i) => {
      // NPC 装备：状态 active、isDroneModule = true；它们从不进 _updateModifiers，所以自身的 self 修正也不生效（SWEET 原样）
      const m = makeModule(P, mid, s, i, 'active');
      m.isDroneModule = true;
      sub[s].push(m);
    });
  });
  d.droneShip = dship;
  d.droneFit = sub;
  return d;
}

/** 集成改装件 FittingRigIntegrator */
function makeIntegrator(P, id, rigIds, slot, index, errs) {
  const it = newItem(P, id, 'integrator');
  it.slot = slot; it.index = index; it.state = 'inactive';   // 构造函数固定 inactive
  const own = it.base;
  const eff = hasOwn(own, A.integrationEfficiency) ? own[A.integrationEfficiency] : 1.0;
  const n = trunc(own[A.integrationSlotNumber] || 0);
  const rigs = [];
  let first = null;
  (rigIds || []).forEach((rid, ri) => {
    const e = normEntry(rid);
    if (!e) return;
    const raw = P.item(e.id);
    const bad = (reason) => errs.push({ slot, index, id: e.id, rig: ri, reason });
    if (!raw) return bad('物品不存在');
    if (ri >= n) return bad(`集成改装件只有 ${n} 个集成位`);
    if (raw.a && raw.a[A.excludeFusion]) return bad('该改装件不能被集成');
    const rgroup = Math.floor(e.id / 1e6);
    // FittingRigIntegrator.canFit：已有改装件时须同组且不同型号；第一个须同一大类市场分组
    if (first) {
      if (rgroup !== first.groupId || e.id === first.id) return bad('集成的改装件须同一分组、不同型号');
    } else if (Math.floor((raw.mg || -1) / 100000) !== Math.floor((it.mg || -1) / 100000)) {
      return bad('改装件类别与集成改装件不符');
    }
    if (rigs.some((r) => r.id === e.id)) return bad('同一改装件不能集成两次');
    const r = makeModule(P, e.id, slot, ri, 'active');
    if (!first) first = r;
    rigs.push(r);
  });
  // modifiers：自身修正 + 被集成改装件的修正 × 集成效率（忽略 kIgnoreAttributes）
  const mods = [...P.itemRows(id)];
  for (const r of rigs) for (const m of P.itemRows(r.id)) {
    if (!K_IGNORE_ATTRS.has(m.attr)) mods.push({ ...m, value: m.value * eff });
  }
  it.mods = mods;
  // baseAttributes：自身属性 + 改装件里自身没有的属性 × 集成效率（moduleCanFitAttributeID 不乘）
  const base = { ...own };
  for (const r of rigs) for (const k in r.base) {
    const a = +k;
    if (hasOwn(base, k) || K_IGNORE_ATTRS.has(a)) continue;
    base[k] = a === A.moduleCanFitAttributeID ? r.base[k] : r.base[k] * eff;
  }
  it.base = base;
  it.main = [it.main[0], ...rigs.map((r) => r.main[0])];
  it.act = [''];
  it.rigs = rigs;
  return it;
}

/** FittingNanocoreAttribute：词条按首、末两条修正（Min / Max）在 11 档之间插值，保留 4 位小数 */
function nanoAttrLevels(P, aid) {
  const rows = P.itemRows(aid);
  if (!rows.length) return [];
  const first = rows[0];
  const min = first.value;
  const max = rows[rows.length - 1].value;
  if (max === min) return [first];
  const step = (max - min) / (K_NANOCORE_WEIGHTS.length - 1);
  return K_NANOCORE_WEIGHTS.map((_, i) => {
    const v = min + i * step;
    const t = parseFloat(v.toFixed(4));
    return { ...first, value: Number.isNaN(t) ? v : t };
  });
}
const firstAttr = (raw) => {
  // FittingNanocoreAffix.baseAttributes = [item.baseAttributes.first]（JSON 里整数键按升序，可能与库里行序不同；只影响核心自身属性展示）
  const a = (raw && raw.a) || {};
  const k = Object.keys(a)[0];
  return k === undefined ? {} : { [k]: a[k] };
};

/** FittingNanocore */
function makeNanocore(P, spec, shipId, errs, warns) {
  const slot = 'nanocore';
  const id = +spec.id;
  const it = newItem(P, id, 'nanocore');
  it.slot = slot; it.index = 0; it.state = 'inactive';
  const err = (reason, extra) => errs.push({ slot, index: 0, id, reason, ...extra });
  if (!P.nano) {
    warns.push({ slot, index: 0, id, reason: '未加载 echoes-nano.json，纳米核心词条不计算' });
    it.base = {}; it.main = []; it.mods = [];
    return it;
  }
  const det = P.nano.nano[id];
  if (!det) { err('纳米核心数据不存在'); return null; }
  if (det.ships && det.ships.length && !det.ships.includes(+shipId)) { err('这艘船不能装这个纳米核心'); return null; }
  const purple = det.gold ? P.nano.nano[det.other] || det : det;
  const bases = [];
  const main = [];
  const mods = [];
  const addAttr = (aid, levelIdx, what) => {
    if (!aid) return;
    const raw = P.item(aid);
    if (!raw) return err('词条不存在', { affix: aid, what });
    const lv = nanoAttrLevels(P, aid);
    const sel = lv[Math.max(0, Math.min(lv.length - 1, levelIdx || 0))];
    if ((levelIdx || 0) >= lv.length || levelIdx < 0) warns.push({ slot, index: 0, id, affix: aid, reason: `词条档位超出范围（0–${lv.length - 1}）` });
    bases.push(raw.a || {});
    main.push(raw.main || '');
    if (sel) mods.push(sel);
  };
  // 主词条（只有一档，SWEET 固定选第 0 档）
  if (spec.main) {
    if ((det.sel || []).includes(+spec.main)) addAttr(+spec.main, 0, 'main');
    else err('主词条不属于这个纳米核心', { affix: +spec.main });
  }
  if (spec.main2) {
    if (!det.gold) warns.push({ slot, index: 0, id, reason: '只有金核才有第二主词条' });
    else if ((det.sel || []).includes(+spec.main2)) addAttr(+spec.main2, 0, 'main2');
    else err('第二主词条不属于这个纳米核心', { affix: +spec.main2 });
  }
  // 可训练词条：按 purple 核心的 trainableModifierItems 每一档
  (spec.trainable || []).forEach((t, i) => {
    if (!t || !t.id) return;
    const lst = (purple.trained || [])[i] || [];
    if (!lst.includes(+t.id)) return err(`第 ${i + 1} 个可训练词条不在可选列表里`, { affix: +t.id });
    addAttr(+t.id, t.level == null ? 0 : +t.level, 'trainable');
  });
  // 纳米核心库词条（FittingNanocoreAffix）
  const groups = new Set();
  const affix = (aid, active) => {
    const raw = P.item(aid);
    const info = P.nano.affix && P.nano.affix[aid];
    if (!raw || !info) return err('纳米核心库词条不存在', { affix: aid });
    if (groups.has(info.attrGroup)) return err('同一类纳米核心库词条只能装一个', { affix: aid });
    groups.add(info.attrGroup);
    const rows = P.itemRows(aid);
    if (!rows.length) return err('词条没有修正数据', { affix: aid });
    const pcode = rows[0].code.replace(/\/\d+\/$/, (m) => '/被动' + m);   // getPassiveCalCode
    const prow = P.rows(pcode)[0];
    bases.push(firstAttr(raw));
    if (active) { main.push(raw.main || ''); mods.push(rows[0]); }
    if (prow) { main.push(prow.code); mods.push(prow); }
  };
  (spec.active || []).slice(0, 4).forEach((a) => { if (a) affix(+a, true); });
  if ((spec.active || []).length > 4) warns.push({ slot, index: 0, id, reason: '激活词条最多 4 个，多的忽略' });
  (spec.passive || []).forEach((a) => { if (a) affix(+a, false); });
  it.base = mergeBase(bases);   // FittingNanocore 的 baseAttributes 只来自选中的词条
  it.main = main;
  it.mods = mods;
  return it;
}

/** ImplantFitting（ItemRepository.implantDataFromLoadout） */
function makeImplant(P, spec, idx, errs) {
  const id = +spec.id;
  const raw = P.item(id);
  const info = P.data.imp && P.data.imp[id];
  const slot = 'implant';
  if (!raw || !info || ![0, 4].includes(info.t)) { errs.push({ slot, index: idx, id, reason: '不是植入体' }); return null; }
  const it = newItem(P, id, 'implant');
  it.slot = slot; it.index = idx; it.state = 'inactive';
  it.isImplant = true;
  it.isPassive = info.t === 4;   // implantType 4 = slave（副植入体）
  it.trainedLevel = spec.level == null ? 1 : +spec.level;
  const fw = info.fw || {};
  const slotIds = Object.keys(fw).map(Number).filter((s) => fw[s] && fw[s][0] !== -1).sort((a, b) => a - b);
  const want = spec.modules || {};
  const active = new Set((spec.active || []).map(Number));
  const units = [];
  for (const sid of slotIds) {
    const uid = +(want[sid] || 0);
    if (!uid) continue;
    const def = fw[sid];
    const restricted = def[0] !== 2 && def[0] !== 5;   // 通用槽（2）/ 副植入体通用槽（5）不限物品
    if (!P.item(uid)) { errs.push({ slot, index: idx, id, unitSlot: sid, unit: uid, reason: '单元物品不存在' }); continue; }
    if (restricted && !def.slice(1).includes(uid)) { errs.push({ slot, index: idx, id, unitSlot: sid, unit: uid, reason: '该单元不能装在这个植入体槽位' }); continue; }
    const u = newItem(P, uid, 'implantModule');
    u.state = active.has(sid) ? 'active' : 'inactive';
    u.level = sid;
    units.push(u);
  }
  for (const k of Object.keys(want)) if (!slotIds.includes(+k) && want[k]) errs.push({ slot, index: idx, id, unitSlot: +k, unit: +want[k], reason: '植入体没有这个槽位' });
  it.units = units;
  it.base = mergeBase([raw.a || {}, ...units.map((u) => u.base)]);
  it.main = [raw.main || '', ...units.map((u) => u.main[0])];
  // activeCalCode：主技能激活时用自身的，再加上激活的单元；去掉空串
  it.act = [...(spec.primary ? [raw.act || ''] : ['']), ...units.filter((u) => u.state === 'active').map((u) => u.act[0])].filter((c) => c !== '');
  it.mods = [...P.itemRows(id), ...units.flatMap((u) => P.itemRows(u.id))];
  return it;
}

/** 按 fit 组装出所有物品，做不依赖数值的检查（市场分组、同组上限、尺寸许可、激活上限） */
function assemble(P, fit, o, excluded) {
  const shipId = +fit.ship;
  const shipRaw = P.item(shipId);
  if (!shipRaw) throw new Error('舰船不存在: ' + fit.ship);
  const errors = [];
  const warnings = [];
  const ship = newItem(P, shipId, 'ship');
  // 舰船的修正只有 shipBonusCodeList 那几条（attributeBonusesForItemId）；舰船自己的 mainCalCode 修正不处理
  ship.mods = [];
  ship.size = hasOwn(ship.base, A.shipSize) ? trunc(ship.base[A.shipSize]) : -1;
  // 舰船模式（shipModeForShip：modeId != 11900000000 的第一个）
  let mode = null;
  const modeId = ((P.data.modes && P.data.modes[shipId]) || []).find((m) => m !== SHIP_MODE_NONE);
  if (modeId && P.item(modeId)) {
    mode = makeModule(P, modeId, 'high', 0, fit.mode ? 'active' : 'inactive');
    mode.kind = 'mode';
  }
  const bySlot = {};
  const list = [];
  const slots = fit.slots || {};
  const groupFitted = new Map();
  const groupActive = new Map();
  for (const slot of FIT_ORDER) {
    bySlot[slot] = [];
    if (slot === 'nanocore') {
      const spec = fit.nanocore && fit.nanocore.id ? fit.nanocore : null;
      if (spec) {
        const key = 'nanocore#0';
        if (excluded.has(key)) errors.push({ slot, index: 0, id: +spec.id, reason: excluded.get(key) });
        else {
          const raw = P.item(spec.id);
          if (!raw || Math.floor(+spec.id / 1e9) !== 81) errors.push({ slot, index: 0, id: +spec.id, reason: '不是纳米核心' });
          else {
            const nc = makeNanocore(P, spec, shipId, errors, warnings);
            if (nc) { bySlot.nanocore[0] = nc; list.push(nc); }
          }
        }
      }
      continue;
    }
    const arr = slots[slot] || [];
    for (let index = 0; index < arr.length; index++) {
      const e = normEntry(arr[index]);
      if (!e) { bySlot[slot][index] = null; continue; }
      const id = +e.id;
      const err = (reason) => { errors.push({ slot, index, id, reason }); bySlot[slot][index] = null; };
      const key = slot + '#' + index;
      if (excluded.has(key)) { err(excluded.get(key)); continue; }
      const raw = P.item(id);
      if (!raw) { err('物品不存在'); continue; }
      if (!slotTypesOf(P, id, shipId).includes(slot)) { err('该物品不能装在这个槽位'); continue; }
      let m;
      const isIntegrator = GROUP.rigIntegrators.includes(Math.floor(id / 1e6));
      if (DRONE_SLOTS.has(slot)) m = makeDrone(P, id, slot, index, normState(e.state));
      else if (isIntegrator) m = makeIntegrator(P, id, e.rigs, slot, index, errors);
      else m = makeModule(P, id, slot, index, NO_TOGGLE_SLOTS.has(slot) ? 'active' : normState(e.state));
      if (m.kind !== 'drone') {
        // canFitModule：maxGroupFitted（看的是物品自身属性），sizeLicense
        const maxFit = hasOwn(m.base, A.maxGroupFitted) ? trunc(m.base[A.maxGroupFitted]) : Infinity;
        const n = groupFitted.get(m.groupId) || 0;
        if (n >= maxFit) { err(`同类装备最多装 ${maxFit} 个`); continue; }
        if (raw.lic && !raw.lic.includes(ship.size)) { err('舰船尺寸不符（该装备的尺寸许可不含这艘船）'); continue; }
      }
      // _canActivateModule：同组非未激活的数量 < maxGroupActive，否则装上但设为未激活
      if (m.state !== 'inactive') {
        const maxAct = hasOwn(m.base, A.maxGroupActive) ? trunc(m.base[A.maxGroupActive]) : Infinity;
        const n = groupActive.get(m.groupId) || 0;
        if (n >= maxAct) {
          m.state = 'inactive';
          warnings.push({ slot, index, id, reason: `同组最多同时激活 ${maxAct} 个，已设为未激活` });
        }
      }
      groupFitted.set(m.groupId, (groupFitted.get(m.groupId) || 0) + 1);
      if (m.state !== 'inactive') groupActive.set(m.groupId, (groupActive.get(m.groupId) || 0) + 1);
      bySlot[slot][index] = m;
      list.push(m);
    }
  }
  // 植入体（FittingSimulator.setImplant：最多一个主植入体；同一个植入体不能装两次）
  const implants = [];
  let hasActive = false;
  (fit.implants || []).forEach((spec, i) => {
    if (!spec || !spec.id) return;
    const key = 'implant#' + i;
    if (excluded.has(key)) { errors.push({ slot: 'implant', index: i, id: +spec.id, reason: excluded.get(key) }); return; }
    if (implants.some((x) => x.id === +spec.id)) { errors.push({ slot: 'implant', index: i, id: +spec.id, reason: '同一个植入体不能装两次' }); return; }
    const imp = makeImplant(P, spec, i, errors);
    if (!imp) return;
    if (!imp.isPassive) {
      if (hasActive) { errors.push({ slot: 'implant', index: i, id: imp.id, reason: '只能装一个主植入体' }); return; }
      hasActive = true;
    }
    implants.push(imp);
  });
  return { ship, mode, bySlot, list, implants, errors, warnings, character: newItem(P, CHARACTER_ID, 'character') };
}

/** _updateModifiers：技能 → 舰船加成 → 已装物品（植入体、装备、舰船模式）→ 植入体全局护盾 / 装甲 */
function processAll(P, calc, st, skills, o) {
  // 技能：sprintf(mainCalCode, [等级]) 那一档的修正
  for (const [sid, lv] of skills) {
    const sk = newItem(P, sid, 'skill');
    sk.level = lv;
    const code = (sk.raw.main || '').replace('%d', String(lv));
    for (const row of P.rows(code)) calc.process(row, sk);
  }
  // 舰船加成：每条加成代码 × 对应技能等级（技能 ID 为 0 的是固定加成，× 1；没学的技能 × 0）
  const ship = st.ship;
  const bc = (ship.raw && ship.raw.bc) || [];
  const bs = (ship.raw && ship.raw.bs) || [];
  for (let i = 0; i < bc.length; i++) {
    const skillId = bs[i];
    const mult = skills.has(skillId) ? skills.get(skillId) : skillId === 0 ? 1 : 0;
    for (const row of P.rows(bc[i])) calc.process(row, ship, mult);
  }
  // 已装物品：mainCalCode 的修正；非未激活（植入体总是）再加 activeCalCode 的修正
  const active = [...st.implants, ...st.list];
  if (st.mode && st.mode.state !== 'inactive') active.push(st.mode);
  for (const m of active) {
    const codes = new Set(m.main);
    if (m.state !== 'inactive' || m.isImplant) for (const c of m.act) codes.add(c);
    for (const row of itemMods(P, m)) if (codes.has(row.code)) calc.process(row, m);
  }
  // 植入体全局护盾 / 装甲（/implant/global/shieldarmor，按角色植入体总等级套等级公式）
  const empty = makeEmptyItem();
  for (const row of P.rows(IMPLANT_SA_CODE)) {
    const r = P.isLevelFn(row.attr) ? { ...row, value: P.levelFn(row.attr, o.implantLevels) } : row;
    calc.process(r, empty);
  }
  st.implantSA = P.rows(IMPLANT_SA_CODE).map((row) => ({ attr: row.attr, value: P.isLevelFn(row.attr) ? P.levelFn(row.attr, o.implantLevels) : row.value }));
  calc.finalize();
}

// ═══════════════════════════ 派生数值（FittingSimulator） ═══════════════════════════

const isTurret = (id) => { const g = id / 1e6; return g >= 11000 && g <= 11005; };   // 浮点除法：11005 组（分解者）其实不算（SWEET 原样）
const isMissile = (id) => { const g = id / 1e6; return (g >= 11012 && g <= 11023) || (g >= 24000 && g <= 24999); };

class Sim {
  constructor(P, calc, ship, fitting, isDrone) {
    this.P = P; this.calc = calc; this.ship = ship; this.fitting = fitting; this.isDrone = isDrone;
  }
  slot(s) { return (this.fitting[s] || []).filter(Boolean); }
  all() { const out = []; for (const s of FIT_ORDER) if (this.fitting[s]) for (const m of this.fitting[s]) if (m) out.push(m); return out; }

  /** FittingSimulator.getValueForItem：无人机转到它自己的子模拟里取「无人机舰船」的值 */
  val(item, attrId) {
    if (item.kind === 'drone') return item.sub.val(item.droneShip, attrId);
    if (attrId < 0) {
      // calculateValueForAttribute（missileRange）：这里调用时不带 isDrone（SWEET 原样）
      return this.calc.value(item, A.flightTime, false) * this.calc.value(item, A.maxVelocity, false);
    }
    return this.calc.value(item, attrId, this.isDrone);
  }
  shipVal(attrId) { return this.val(this.ship, attrId); }

  // ---- 电网 ----
  pgOutput() { return this.shipVal(A.pgOutput); }
  pgUsed() { let t = 0; for (const m of this.all()) t += this.val(m, A.pgNeed); return t; }

  // ---- 伤害 ----
  alphaForItem(item, dmgAttr) {
    if (item.state === 'inactive') return 0;
    let t = 0;
    for (const a of DAMAGE_ATTRS) if (!dmgAttr || dmgAttr === a) t += this.val(item, a);
    return t;
  }
  dpsForItem(item) {
    // activationTime 要是物品自身属性；先按属性显示公式（A/1000）换成秒
    if (!hasOwn(item.base, A.activationTime)) return 0;
    const at = this.P.formula(A.activationTime)(this.val(item, A.activationTime));
    if (at === 0) return 0;
    return this.alphaForItem(item) / at;
  }
  modulesOfType(type) {
    return this.slot('high').filter((m) => (type === 'turret' ? isTurret(m.id) : type === 'missile' ? isMissile(m.id) : true));
  }
  totalDpsForModules(type = 'all') {
    if (type === 'drone') return this.totalDpsForDrones();
    let t = 0;
    for (const m of this.modulesOfType(type)) t += this.dpsForItem(m);
    return t;
  }
  totalAlphaForModules(type = 'all', dmgAttr) {
    if (type === 'drone') return this.totalAlphaForDrones(dmgAttr);
    let t = 0;
    for (const m of this.modulesOfType(type)) t += this.alphaForItem(m, dmgAttr);
    return t;
  }
  totalDps() { return this.totalDpsForModules() + this.totalDpsForDrones(); }
  totalAlpha(dmgAttr) { return this.totalAlphaForModules('all', dmgAttr) + this.totalAlphaForDrones(dmgAttr); }
  droneCount(d) { return Math.max(this.val(d, A.fighterNumberLimit), 1); }
  dpsForDrone(d) { return d.sub.totalDps() * this.droneCount(d); }
  alphaForDrone(d, dmgAttr) { return d.sub.totalAlpha(dmgAttr) * this.droneCount(d); }
  totalDpsForDrones() {
    let t = 0;
    for (const s of ['drone', 'lightDDSlot', 'lightFFSlot', 'lightCASlot', 'lightBCSlot']) for (const d of this.slot(s)) if (d.state !== 'inactive') t += this.dpsForDrone(d);
    return t;
  }
  totalAlphaForDrones(dmgAttr) {
    // 齐射只算无人机、轻量化驱逐 / 护卫槽，没有巡洋 / 战巡槽（SWEET 原样）
    let t = 0;
    for (const s of ['drone', 'lightDDSlot', 'lightFFSlot']) for (const d of this.slot(s)) if (d.state !== 'inactive') t += this.alphaForDrone(d, dmgAttr);
    return t;
  }

  // ---- 采矿（高槽里有 miningAmount 的，不看激活状态，SWEET 原样） ----
  miners() { return this.slot('high').filter((m) => hasOwn(m.base, A.miningAmount)); }
  miningYieldForModule(m) { return this.val(m, A.miningAmount); }
  miningPerMinuteForModule(m) { return this.miningYieldForModule(m) / (this.val(m, A.activationTime) / K_MINUTE); }
  totalMiningYield() { let t = 0; for (const m of this.miners()) t += this.miningYieldForModule(m); return t; }
  totalMiningPerMinute() { let t = 0; for (const m of this.miners()) t += this.miningPerMinuteForModule(m); return t; }
  totalMiningYieldForDrones() {
    let t = 0;
    for (const d of this.slot('drone')) if (d.state !== 'inactive') t += d.sub.totalMiningYield() * this.droneCount(d);
    return t;
  }
  totalMiningPerMinuteForDrones() {
    // 每分钟产量不乘无人机数量（SWEET 原样）
    let t = 0;
    for (const d of this.slot('drone')) if (d.state !== 'inactive') t += d.sub.totalMiningPerMinute();
    return t;
  }
  miningTimeToFill() {
    const ypm = this.totalMiningPerMinute() + this.totalMiningPerMinuteForDrones();
    const hold = this.shipVal(A.oreHold);
    return trunc((ypm > 0 ? hold / ypm : 0) * 60.0);   // Duration(seconds: ….toInt())
  }

  // ---- 防御 ----
  resonances(hpAttr) {
    const r = hpAttr === A.shieldCapacity ? A.shieldRes : hpAttr === A.armorHp ? A.armorRes : A.hullRes;
    return r.map((a) => this.shipVal(a));
  }
  ehpForValue(value, res, p) { return value / (res[0] * p[0] + res[1] * p[1] + res[2] * p[2] + res[3] * p[3]); }
  ehpForAttr(hpAttr, p) { return this.ehpForValue(this.shipVal(hpAttr), this.resonances(hpAttr), p); }
  totalEhp(p) { return this.ehpForAttr(A.shieldCapacity, p) + this.ehpForAttr(A.armorHp, p) + this.ehpForAttr(A.hullHp, p); }
  weakestEhp() {
    let t = 0;
    for (const h of [A.shieldCapacity, A.armorHp, A.hullHp]) t += this.shipVal(h) / Math.max(...this.resonances(h));
    return t;
  }
  passiveShieldRate(pct, p) {
    const hp = p ? this.ehpForAttr(A.shieldCapacity, p) : this.shipVal(A.shieldCapacity);
    const rate = this.shipVal(A.shieldRecharge);
    return (10 * hp / (rate / K_SEC)) * (Math.sqrt(pct) - pct);
  }
  /** 中 / 低槽、状态正好是 active（超载不算，SWEET 原样）、自身有该属性的模块 */
  repairers(attr) {
    return this.all().filter((m) => (m.slot === 'mid' || m.slot === 'low') && m.state === 'active' && hasOwn(m.base, attr));
  }
  repairRate(attr, p) {
    let t = 0;
    for (const m of this.repairers(attr)) {
      let amt = this.val(m, attr);
      if (p) amt = this.ehpForValue(amt, this.resonances(attr === A.shieldBoost ? A.shieldCapacity : A.armorHp), p);
      t += amt / (this.val(m, A.activationTime) / K_SEC);
    }
    return t;
  }

  // ---- 速度 ----
  warpPrepTimeMs() {
    const mass = this.shipVal(A.mass);
    const agility = this.shipVal(A.agility);
    return trunc((-mass * agility / 1000000 * Math.log(0.2)) * 1000);
  }
  maxFlightVelocity() {
    const prop = this.all().find((m) => m.state !== 'inactive' && m.groupId === GROUP.propulsion);
    const v = this.shipVal(A.maxVelocity);
    if (!prop) return v;
    const boost = this.val(prop, A.speedBoost);
    const factor = this.val(prop, A.speedBoostFactor);
    return (1 + boost * factor / this.shipVal(A.mass)) * v;
  }
}

/** 无人机子模拟（FittingSimulator.fromDrone，isDrone = true，与主装配共用同一个修正表） */
function attachDroneSims(P, calc, st) {
  for (const m of st.list) {
    if (m.kind !== 'drone') continue;
    m.sub = new Sim(P, calc, m.droneShip, m.droneFit, true);
  }
}

// ═══════════════════════════ 电容模拟（CapacitorSimulator） ═══════════════════════════

function defaultEffect(P, id) {
  const it = P.item(id);
  const e = it && it.e ? it.e.find((x) => x < 0) : undefined;
  return e === undefined ? null : (P.data.eff && P.data.eff[-e]) || null;
}

function capacitorSimulation(sim) {
  const P = sim.P, calc = sim.calc;
  // 直接用修正引擎取值（不经过 FittingSimulator，所以舰载机这类不会转到子模拟，isDrone = false）
  const capacity = calc.value(sim.ship, A.capCapacity, false);
  const rechargeTime = calc.value(sim.ship, A.capRecharge, false);
  const modules = [];
  let totalCapNeed = 0;
  for (const m of sim.all()) {
    if (m.state === 'inactive' || m.catId === CAT_DRONE) continue;   // excludeInCapacitorSimulation：只排除分类 14
    const eff = defaultEffect(P, m.id);
    if (!eff) continue;
    const duration = calc.value(m, eff.dur || 0, false);
    const reactivationDelay = calc.value(m, A.reactivationDelay, false);
    if (duration + reactivationDelay === 0) continue;
    let capNeed;
    if (m.groupId === GROUP.capacitorBooster) continue;
    else if (m.groupId === GROUP.energyNosferatu) capNeed = -calc.value(m, A.powerTransfer, false);
    else if (eff.dis === A.fuelNeed) capNeed = -calc.value(m, A.powerTransfer, false);   // kGroupRepairersHealSelf = true
    else capNeed = calc.value(m, eff.dis || 0, false);
    modules.push({ capNeeded: capNeed, durationValue: duration, reactivationDelay, nextRun: 0 });
    totalCapNeed += capNeed / (duration + reactivationDelay);
  }
  const rechargeRateAverage = capacity / rechargeTime;
  const peakRechargeRate = 2.5 * rechargeRateAverage;
  const tau = rechargeTime / 5;
  const totalPositive = Math.max(0, totalCapNeed);
  let capTTL = null;
  if (totalCapNeed > peakRechargeRate || totalCapNeed / peakRechargeRate > 0.95) {
    capTTL = runCapacitorSimulation(capacity, rechargeTime, modules);
    capTTL = capTTL >= K_CAP_STABLE_TIME ? null : capTTL;
  }
  let loadBalance;
  if (capTTL !== null) loadBalance = 0;
  else {
    const c = 2 * capacity / tau;
    const k = totalPositive / c;
    const fourK = Math.min(1, 4 * k);
    const exponent = (1 - Math.sqrt(1 - fourK)) / 2;
    if (exponent === 0) loadBalance = 1;
    else {
      const t = -Math.log(exponent) * tau;
      loadBalance = Math.pow(1 - Math.exp(-t / tau), 2);
    }
  }
  const ttlMs = trunc(capTTL === null ? K_CAP_STABLE_TIME : capTTL);
  return { capacity, rechargeTimeMs: rechargeTime, rechargeRate: rechargeRateAverage, ttlMs, peakRechargeRate, loadBalance, totalCapNeed, stable: capTTL === null };
}

function runCapacitorSimulation(capacity, rechargeRate, data) {
  let capacitor = capacity;
  const tau = rechargeRate / 5.0;
  let currentTime = 0.0;
  let nextTimeStep = 0.0;
  let guard = 0;
  while (capacitor > 0.0 && nextTimeStep < K_CAP_STABLE_TIME && guard++ < 5e6) {
    capacitor = Math.pow(1.0 + (Math.sqrt(capacitor / capacity) - 1.0) * Math.exp((currentTime - nextTimeStep) / tau), 2) * capacity;
    currentTime = nextTimeStep;
    nextTimeStep = K_CAP_STABLE_TIME;
    for (const d of data) {
      if (d.nextRun === currentTime) {
        capacitor -= d.capNeeded;
        if (d.reactivationDelay > 0.0) d.nextRun += d.reactivationDelay;
        d.nextRun += d.durationValue;
      }
      nextTimeStep = Math.min(nextTimeStep, d.nextRun);
    }
  }
  return capacitor > 0.0 ? K_CAP_STABLE_TIME : currentTime;
}

// ═══════════════════════════ 组装 + 动态检查（会话） ═══════════════════════════

function numSlotsFor(sim, slotType) {
  if (slotType === 'nanocore') {
    // SWEET HACK：纳米核心槽数取属性 178 的 defaultValue（数据里没有）
    const d = sim.P.attr(A.nanocoreSlots);
    return d && d.dv != null ? trunc(d.dv) : 1;
  }
  return trunc(sim.shipVal(SLOT_COUNT_ATTR[slotType]));
}

function build(P, fit, o) {
  const skills = resolveSkills(P, o.skills);
  const excluded = new Map();
  let st, calc, sim;
  for (let pass = 0; pass < 6; pass++) {
    st = assemble(P, fit, o, excluded);
    calc = new Calc(P);
    processAll(P, calc, st, skills, o);
    attachDroneSims(P, calc, st);
    sim = new Sim(P, calc, st.ship, st.bySlot, false);
    const newly = [];
    // 槽位数（修正后）：多出来的装备会被 SWEET 的 updateLoadout 截掉
    const counts = {};
    for (const s of [...SLOT_TYPES, 'nanocore']) counts[s] = numSlotsFor(sim, s);
    for (const s of FIT_ORDER) {
      const arr = st.bySlot[s];
      arr.forEach((m, i) => {
        if (!m) return;
        if (i >= counts[s]) { newly.push([s + '#' + i, `超出可用槽位（共 ${counts[s]} 个）`]); return; }
        // canFitModule：moduleCanFitAttributeID → 舰船上那个属性为 0 就不能装
        if (hasOwn(m.base, A.moduleCanFitAttributeID)) {
          const v = calc.value(st.ship, trunc(m.base[A.moduleCanFitAttributeID]), false);
          if (v === 0) { newly.push([s + '#' + i, '这艘船不能装这类装备']); return; }
        }
        // 无人机：单个无人机的 moduleSize（自身原值）≤ 舰船无人机带宽（不累加，SWEET 原样）
        if (m.kind === 'drone') {
          const size = hasOwn(m.base, A.moduleSize) ? m.base[A.moduleSize] : Number.MAX_VALUE;
          const bw = sim.shipVal(A.droneBandwidth);
          if (!(size <= bw)) newly.push([s + '#' + i, `无人机带宽不足（需要 ${size}，舰船 ${bw}）`]);
        }
      });
    }
    if (!newly.length) { sim.counts = counts; break; }
    for (const [k, r] of newly) excluded.set(k, r);
    sim.counts = counts;
  }
  sim.st = st;
  sim.opts = o;
  sim.skills = skills;
  return sim;
}

// ═══════════════════════════ 结果整理 ═══════════════════════════

function moduleInfo(sim, m) {
  const P = sim.P;
  const has = (a) => hasOwn(m.base, a);
  const v = (a) => sim.val(m, a);
  const info = { id: m.id, slot: m.slot, index: m.index, state: m.state, groupId: m.groupId, kind: m.kind };
  if (m.kind === 'drone') {
    const sub = m.sub;
    const weapon = sub.slot('high')[0] || null;
    info.count = sim.droneCount(m);
    info.dps = m.state === 'inactive' ? 0 : sim.dpsForDrone(m);
    info.alpha = m.state === 'inactive' ? 0 : sim.alphaForDrone(m);
    info.perDrone = { dps: sub.totalDps(), alpha: sub.totalAlpha() };
    info.damage = {};
    DAMAGE_ATTRS.forEach((a, i) => { info.damage[DMG_NAMES[i]] = sub.totalAlpha(a) * info.count; });
    info.bandwidth = has(A.moduleSize) ? m.base[A.moduleSize] : 0;
    info.hp = { shield: sub.shipVal(A.shieldCapacity), armor: sub.shipVal(A.armorHp), hull: sub.shipVal(A.hullHp) };
    info.maxVelocity = sub.shipVal(A.maxVelocity);
    info.pg = v(A.pgNeed);
    if (weapon) {
      info.weapon = { id: weapon.id, cycleTime: sub.val(weapon, A.activationTime) / K_SEC, optimal: sub.val(weapon, A.optimal), falloff: sub.val(weapon, A.falloff), tracking: sub.val(weapon, A.tracking) };
    }
    const miners = sub.miners();
    if (miners.length) { info.miningAmount = sub.totalMiningYield() * info.count; info.miningPerMinute = sub.totalMiningPerMinute(); }
    return info;
  }
  info.pg = v(A.pgNeed);
  if (has(A.activationCost)) info.capNeed = v(A.activationCost);
  if (has(A.activationTime)) info.cycleTime = v(A.activationTime) / K_SEC;
  if (has(A.reactivationDelay)) info.reactivationDelay = v(A.reactivationDelay) / K_SEC;
  if (m.slot === 'high') {
    info.dps = sim.dpsForItem(m);
    info.alpha = sim.alphaForItem(m);
    info.damage = {};
    DAMAGE_ATTRS.forEach((a, i) => { info.damage[DMG_NAMES[i]] = sim.alphaForItem(m, a); });
    info.weaponType = isTurret(m.id) ? 'turret' : isMissile(m.id) ? 'missile' : null;
  }
  if (has(A.optimal)) info.optimal = v(A.optimal);
  if (has(A.falloff)) info.falloff = v(A.falloff);
  if (has(A.tracking)) info.tracking = v(A.tracking);
  if (has(A.flightTime) && has(A.maxVelocity)) {
    info.flightTime = v(A.flightTime) / K_SEC;
    info.flightVelocity = v(A.maxVelocity);
    info.missileRange = sim.val(m, A.missileRange) / K_SEC;   // 毫秒 × 米/秒 → 米
    if (has(A.explosionRadius)) info.explosionRadius = v(A.explosionRadius);
    if (has(A.explosionVelocity)) info.explosionVelocity = v(A.explosionVelocity);
  }
  if (has(A.miningAmount)) { info.miningAmount = sim.miningYieldForModule(m); info.miningPerMinute = sim.miningPerMinuteForModule(m); }
  if (has(A.shieldBoost)) { info.shieldBoost = v(A.shieldBoost); if (info.cycleTime) info.shieldBoostPerSecond = info.shieldBoost / info.cycleTime; }
  if (has(A.armorRepair)) { info.armorRepair = v(A.armorRepair); if (info.cycleTime) info.armorRepairPerSecond = info.armorRepair / info.cycleTime; }
  if (m.groupId === GROUP.propulsion) { info.speedBoost = v(A.speedBoost); info.speedBoostFactor = v(A.speedBoostFactor); }
  if (m.kind === 'integrator') info.rigs = m.rigs.map((r) => r.id);
  return info;
}
const DMG_NAMES = ['em', 'thermal', 'kinetic', 'explosive'];

function buildResult(sim) {
  const P = sim.P, st = sim.st, o = sim.opts;
  const p = o.damagePattern;
  const sv = (a) => sim.shipVal(a);
  const res = {};
  const bs = (st.ship.raw.bs || []).map((id) => ({ id, level: sim.skills.has(id) ? sim.skills.get(id) : id === 0 ? 1 : 0 }));
  res.ship = { id: st.ship.id, size: st.ship.size, mode: st.mode ? st.mode.state !== 'inactive' : null, modeId: st.mode ? st.mode.id : null, bonusSkills: bs };
  res.slots = { ...sim.counts };
  res.pg = { used: sim.pgUsed(), output: sim.pgOutput() };
  res.dps = { total: sim.totalDps(), turret: sim.totalDpsForModules('turret'), missile: sim.totalDpsForModules('missile'), drone: sim.totalDpsForDrones() };
  res.alpha = { total: sim.totalAlpha(), turret: sim.totalAlphaForModules('turret'), missile: sim.totalAlphaForModules('missile'), drone: sim.totalAlphaForDrones() };
  res.damage = {};
  DAMAGE_ATTRS.forEach((a, i) => { res.damage[DMG_NAMES[i]] = sim.totalAlpha(a); });
  res.hp = { shield: sv(A.shieldCapacity), armor: sv(A.armorHp), hull: sv(A.hullHp) };
  const rs = { shield: sim.resonances(A.shieldCapacity), armor: sim.resonances(A.armorHp), hull: sim.resonances(A.hullHp) };
  res.resonance = rs;
  res.resist = { shield: rs.shield.map((x) => 1 - x), armor: rs.armor.map((x) => 1 - x), hull: rs.hull.map((x) => 1 - x) };
  res.damagePattern = p.slice();
  const ehpS = sim.ehpForAttr(A.shieldCapacity, p), ehpA = sim.ehpForAttr(A.armorHp, p), ehpH = sim.ehpForAttr(A.hullHp, p);
  res.ehp = { total: ehpS + ehpA + ehpH, weakest: sim.weakestEhp(), shield: ehpS, armor: ehpA, hull: ehpH };
  res.tank = {
    shieldPercent: o.shieldPercent,
    passiveShield: sim.passiveShieldRate(o.shieldPercent), passiveShieldEhp: sim.passiveShieldRate(o.shieldPercent, p),
    shieldBooster: sim.repairRate(A.shieldBoost), shieldBoosterEhp: sim.repairRate(A.shieldBoost, p),
    armorRepair: sim.repairRate(A.armorRepair), armorRepairEhp: sim.repairRate(A.armorRepair, p),
  };
  const cap = capacitorSimulation(sim);
  res.cap = {
    capacity: cap.capacity, rechargeTime: cap.rechargeTimeMs / K_SEC,
    rechargeRate: cap.rechargeRate * K_SEC, peakRechargeRate: cap.peakRechargeRate * K_SEC,
    totalNeed: cap.totalCapNeed * K_SEC, delta: (cap.peakRechargeRate - cap.totalCapNeed) * K_SEC,
    deltaPercent: cap.peakRechargeRate > 0 ? (cap.peakRechargeRate - cap.totalCapNeed) / cap.peakRechargeRate : 0,
    stable: cap.stable, loadBalance: cap.loadBalance,
  };
  if (cap.stable) res.cap.stableFraction = cap.loadBalance;
  else res.cap.lastsSeconds = cap.ttlMs / K_SEC;
  res.nav = {
    maxVelocity: sv(A.maxVelocity), flightVelocity: sim.maxFlightVelocity(), warpSpeed: sv(A.warpSpeed),
    warpPrepTime: sim.warpPrepTimeMs() / K_SEC, agility: sv(A.agility), mass: sv(A.mass),
    signatureRadius: sv(A.signatureRadius), warpStability: sv(A.warpScrambleStatus),
  };
  res.target = { range: sv(A.maxTargetRange), scanResolution: sv(A.scanResolution), maxTargets: sv(A.maxLockedTargets), sensorStrength: sv(A.sensorStrength), sourceRadius: sv(A.sourceRadius) };
  res.hold = { cargo: sv(A.cargo), oreHold: sv(A.oreHold), mineralHold: sv(A.mineralHold), droneCapacity: sv(A.droneCapacity) };
  const ch = st.character;
  res.drones = { bandwidth: sv(A.droneBandwidth), controlRange: sim.calc.value(ch, A.droneControlRange, false), fighterControlRange: sim.calc.value(ch, A.fighterControlDistance, false) };
  const mt = sim.totalMiningYield(), md = sim.totalMiningYieldForDrones();
  const mtp = sim.totalMiningPerMinute(), mdp = sim.totalMiningPerMinuteForDrones();
  res.mining = { total: mt + md, perMinute: mtp + mdp, turret: mt, drone: md, turretPerMinute: mtp, dronePerMinute: mdp };
  if (mtp + mdp > 0) res.mining.timeToFill = sim.miningTimeToFill();
  res.implantBonus = {
    shield: (st.implantSA.find((x) => x.attr === A.implantGlobalShield) || { value: 0 }).value,
    armor: (st.implantSA.find((x) => x.attr === A.implantGlobalArmor) || { value: 0 }).value,
  };
  res.modules = {};
  for (const s of [...SLOT_TYPES, 'nanocore']) {
    const arr = st.bySlot[s] || [];
    const len = Math.max(arr.length, sim.counts[s] || 0);   // 至少按可用槽位数补 null，方便界面画空槽
    const out = [];
    for (let i = 0; i < len; i++) out.push(arr[i] ? moduleInfo(sim, arr[i]) : null);
    res.modules[s] = out;
  }
  res.modules.implants = st.implants.map((im) => ({ id: im.id, index: im.index, level: im.trainedLevel, passive: im.isPassive, units: im.units.map((u) => ({ id: u.id, slot: u.level, state: u.state })) }));
  res.errors = st.errors.slice();
  res.warnings = st.warnings.slice();
  return res;
}

// ═══════════════════════════ 公开 API ═══════════════════════════

/**
 * 建一个装配会话：组装、处理修正只做一次，之后可反复取值。
 *   const s = simulate(data, fit, opts); s.result(); s.value('ship', 352); s.value({slot:'high', index:0}, 450);
 */
export function simulate(data, fit, opts) {
  const o = normOpts(opts);
  const P = prepare(data, o.nano);
  const sim = build(P, fit, o);
  let cached = null;
  return {
    result() { return cached || (cached = buildResult(sim)); },
    /** target：'ship' | 'character' | 'mode' | 'nanocore' | {slot, index} | {slot, index, sub: {slot, index}}（无人机自己的装备）| {implant: i} */
    value(target, attrId) { return valueOf(sim, target, attrId); },
    sim,
  };
}

function resolveTarget(sim, target) {
  const st = sim.st;
  if (target === 'ship' || target == null) return [sim, st.ship];
  if (target === 'character') return [sim, st.character];
  if (target === 'mode') return [sim, st.mode];
  if (target === 'nanocore') return [sim, st.bySlot.nanocore[0] || null];
  if (typeof target === 'object' && target.implant != null) return [sim, st.implants.find((x) => x.index === +target.implant) || null];
  if (typeof target === 'object' && target.slot) {
    const m = (st.bySlot[target.slot] || [])[target.index || 0] || null;
    if (m && target.sub && m.kind === 'drone') {
      if (target.sub === 'ship') return [m.sub, m.droneShip];
      return [m.sub, (m.droneFit[target.sub.slot] || [])[target.sub.index || 0] || null];
    }
    return [sim, m];
  }
  return [sim, null];
}

function valueOf(sim, target, attrId) {
  const [s, item] = resolveTarget(sim, target);
  if (!item) return NaN;
  if (target === 'character' || target === 'mode' || (target && target.implant != null)) return s.calc.value(item, +attrId, false);
  return s.val(item, +attrId);
}

/** 主入口：算整套装配（见文件头的结果说明） */
export function compute(data, fit, opts) {
  return simulate(data, fit, opts).result();
}

/** 任意属性修正后的值（target 见 simulate().value）。要取很多值请直接用 simulate() 会话，避免重复计算。 */
export function valueFor(data, fit, opts, target, attrId) {
  return simulate(data, fit, opts).value(target, attrId);
}

/** 舰船各槽位数（SWEET numSlotsForType：舰船属性经技能 / 舰船加成修正后取整；纳米核心固定 1） */
export function slotCounts(data, shipId, opts) {
  const s = simulate(data, { ship: shipId, slots: {} }, opts);
  return { ...s.sim.counts };
}

/**
 * 能不能把 itemId 装进 slotType（第 index 格，缺省按新装一个算）。
 * 规则同 SWEET：槽位对应的市场分组、moduleCanFitAttributeID、无人机带宽、maxGroupFitted、尺寸许可（sizeLicense）、
 * 纳米核心适用舰船、槽位数。opts 同 compute（影响修正后的舰船属性）。
 */
export function canFit(data, fit, slotType, itemId, index, opts) {
  const o = normOpts(opts);
  const P = prepare(data, o.nano);
  const id = +itemId;
  const raw = P.item(id);
  if (!raw) return { ok: false, reason: '物品不存在' };
  const shipId = +fit.ship;
  if (!P.item(shipId)) return { ok: false, reason: '舰船不存在' };
  if (slotType === 'implant') {
    const info = P.data.imp && P.data.imp[id];
    if (!info || ![0, 4].includes(info.t)) return { ok: false, reason: '不是植入体' };
    const others = (fit.implants || []).filter((x, i) => x && x.id && i !== index);
    if (others.some((x) => +x.id === id)) return { ok: false, reason: '同一个植入体不能装两次' };
    if (info.t === 0 && others.some((x) => P.data.imp[x.id] && P.data.imp[x.id].t === 0)) return { ok: false, reason: '只能装一个主植入体' };
    return { ok: true };
  }
  if (!slotTypesOf(P, id, shipId).includes(slotType)) return { ok: false, reason: '该物品不能装在这个槽位' };
  if (slotType === 'nanocore') {
    if (P.nano) {
      const det = P.nano.nano[id];
      if (!det) return { ok: false, reason: '纳米核心数据不存在' };
      if (det.ships && det.ships.length && !det.ships.includes(shipId)) return { ok: false, reason: '这艘船不能装这个纳米核心' };
    }
    return { ok: true };
  }
  // 用当前装配（去掉要替换的那一格）算舰船数值
  const slots = { ...(fit.slots || {}) };
  const arr = (slots[slotType] || []).slice();
  let idx = index;
  if (idx == null) { idx = arr.findIndex((e) => !normEntry(e)); if (idx < 0) idx = arr.length; }
  arr[idx] = null;
  slots[slotType] = arr;
  const sim = build(P, { ...fit, slots }, o);
  const count = sim.counts[slotType];
  if (idx >= count) return { ok: false, reason: count ? `没有空余槽位（共 ${count} 个）` : '这艘船没有这种槽位' };
  const base = raw.a || {};
  if (hasOwn(base, A.moduleCanFitAttributeID)) {
    if (sim.calc.value(sim.st.ship, trunc(base[A.moduleCanFitAttributeID]), false) === 0) return { ok: false, reason: '这艘船不能装这类装备' };
  }
  if (DRONE_SLOTS.has(slotType)) {
    const size = hasOwn(base, A.moduleSize) ? base[A.moduleSize] : Number.MAX_VALUE;
    const bw = sim.shipVal(A.droneBandwidth);
    return size <= bw ? { ok: true } : { ok: false, reason: `无人机带宽不足（需要 ${size}，舰船 ${bw}）` };
  }
  const gid = Math.floor(id / 1e6);
  const maxFit = hasOwn(base, A.maxGroupFitted) ? trunc(base[A.maxGroupFitted]) : Infinity;
  const n = sim.all().filter((m) => m.groupId === gid).length;
  if (n >= maxFit) return { ok: false, reason: `同类装备最多装 ${maxFit} 个` };
  if (raw.lic && !raw.lic.includes(sim.st.ship.size)) return { ok: false, reason: '舰船尺寸不符（该装备的尺寸许可不含这艘船）' };
  return { ok: true };
}

/**
 * 装配用到的物品（舰船、装备、无人机、被集成的改装件、植入体及单元、纳米核心）的前置技能（preSkill "技能ID|等级"），
 * 连同这些技能自己的前置技能一起展开，去重取最高等级。
 * 注：当前数据里只有技能本身带 preSkill，舰船 / 装备都没有，所以通常为空。
 */
export function requiredSkills(data, fit) {
  const P = prepare(data);
  const need = new Map();
  const add = (pre) => {
    for (const s of pre || []) {
      const [a, b] = String(s).split('|');
      const id = parseInt(a, 10) || 0;
      const lv = parseInt(b, 10) || 0;
      if (!id) continue;
      if (need.has(id) && need.get(id) >= lv) continue;
      const first = !need.has(id);
      need.set(id, lv);
      if (first) { const sk = P.item(id); if (sk) add(sk.pre); }
    }
  };
  const ids = [fit.ship];
  for (const s of Object.keys(fit.slots || {})) for (const e of fit.slots[s] || []) {
    const n = normEntry(e);
    if (n) { ids.push(n.id); for (const r of n.rigs || []) if (r) ids.push(normEntry(r) && normEntry(r).id); }
  }
  if (fit.nanocore && fit.nanocore.id) ids.push(fit.nanocore.id);
  for (const im of fit.implants || []) if (im && im.id) { ids.push(im.id); for (const u of Object.values(im.modules || {})) ids.push(u); }
  for (const id of ids) { const it = id && P.item(id); if (it) add(it.pre); }
  return [...need.entries()].map(([id, level]) => ({ id, level })).sort((a, b) => a.id - b.id);
}

/** 按属性显示公式换算（如 'A/1000' 毫秒→秒、'(1-A)*100' 共振→抗性%），与 SWEET Attribute.calculatedValue 相同 */
export function displayValue(data, attrId, value) {
  if (+attrId === A.missileRange) return value / 1000000;   // 毫秒 × 米/秒 → 千米
  return prepare(data).formula(+attrId)(value);
}
