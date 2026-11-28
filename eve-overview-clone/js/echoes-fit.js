// ===== 手游装配（EVE Echoes / 无烬星河）=====
// 计算在 echoes-engine.js（照开源装配工具 SWEET 的规则移植），这里只管界面：选船、装备进槽、开关状态、技能等级、保存 / 分享。
// 当前装配记在本机 eve-echoes-fit，保存的装配在 eve-echoes-fits（最多 100 套），分享链接 #echoes/fit/<编码>。

import * as EE from './echoes-engine.js?v=v1';

const FIT_KEY = 'eve-echoes-fit';
const LIST_KEY = 'eve-echoes-fits';
const SLOT_NAMES = {
  high: '高槽', mid: '中槽', low: '低槽', combatRig: '战斗改装件', engineeringRig: '工程改装件', drone: '无人机',
  lightFFSlot: '轻型护卫舰', lightDDSlot: '轻型驱逐舰', lightCASlot: '轻型巡洋舰', lightBCSlot: '轻型战列巡洋舰',
  hangarRigSlots: '机库改装件', defenceRigSlots: '防御改装件'
};
const STATES = ['inactive', 'active', 'overload'];
const STATE_NAMES = { inactive: '关闭', active: '开启', overload: '超载' };
const SKILL_LEVELS = [5, 4, 3, 0];
const ROOTS = [1000, 1010, 1020, 1030, 1040, 1050];   // 侧栏：舰船、高 / 中 / 低槽、战斗 / 工程改装件

let ctx = null;   // echoes.js 传来的：esc, D(), pick, itemName, fmtAttr, attrName, store, showToast, copyText, go, renderSide
let F = null;     // 当前装配 { ship, slots, mode, skill, name }
let T = null;     // 选中的空槽 { slot, i }：侧栏只列能装进去的
let prepared = null;

const esc = (s) => ctx.esc(s);
const D = () => ctx.D();
const name = (id) => ctx.itemName(id);
const catOf = (id) => Math.floor(id / 1e9);

function emptyFit() { return { ship: 0, slots: {}, mode: false, skill: 5, name: '' }; }
function load() {
  const f = ctx.store.getJSON(FIT_KEY, null);
  F = f && typeof f === 'object' ? { ...emptyFit(), ...f } : emptyFit();
  if (F.ship && !D().it[F.ship]) F = emptyFit();
}
function save() { ctx.store.setJSON(FIT_KEY, F); }

export function init(context) {
  ctx = context;
  load();
}

function engineData() {
  if (!prepared) prepared = EE.prepare ? EE.prepare(D()) : D();
  return prepared;
}
const skillsOpt = () => (F.skill === 5 ? 'max' : F.skill);   // 引擎接受 'max' 或 0–5（全部技能同一等级）
const engFit = () => ({ ship: F.ship, slots: F.slots, mode: Boolean(F.mode) });

// 侧栏：选了空槽时只列能装进去的（按名称），否则列舰船与各槽位的市场分组
export function sideRoots() { return ROOTS; }
const SLOT_ROOT = { high: 1010, mid: 1020, low: 1030, combatRig: 1040, engineeringRig: 1050, drone: 1020020 };
export function sideFilter() {
  if (!T || !F.ship) return null;
  return { title: `能装进${SLOT_NAMES[T.slot] || T.slot}`, root: SLOT_ROOT[T.slot] || 0, ok: (id) => EE.slotTypeOf(engineData(), id) === T.slot };
}

// 侧栏搜索：选了空槽只列能装进去的，否则只列舰船和能装到船上的
export function searchOk() {
  const f = sideFilter();
  if (f) return f.ok;
  return (id) => catOf(id) === 10 || EE.SLOT_TYPES.includes(EE.slotTypeOf(engineData(), id));
}

// 侧栏点了物品
export function pick(id) {
  if (catOf(id) === 10) { setShip(id); return; }
  if (!F.ship) { ctx.showToast('先在左侧选一艘船', 'info'); return; }
  const slot = EE.slotTypeOf(engineData(), id);
  if (!slot) { ctx.showToast('这件物品不能装到船上', 'info'); return; }
  const counts = EE.slotCounts(engineData(), F.ship);
  const n = counts[slot] || 0;
  if (!n) { ctx.showToast(`这艘船没有${SLOT_NAMES[slot] || slot}`, 'info'); return; }
  const arr = (F.slots[slot] ||= []);
  let i = T && T.slot === slot ? T.i : -1;
  if (i < 0) { i = 0; while (i < n && arr[i]) i++; }
  if (i >= n) { ctx.showToast(`${SLOT_NAMES[slot] || slot}已经装满`, 'info'); return; }
  const chk = EE.canFit(engineData(), engFit(), slot, id, i, { skills: skillsOpt() });
  if (chk && chk.ok === false) { ctx.showToast(chk.reason || '装不上', 'error'); return; }
  arr[i] = { id, state: 'active' };
  T = null;
  save();
  render();
  ctx.renderSide();
}

function setShip(id) {
  F = { ...emptyFit(), skill: F.skill, ship: id };
  T = null;
  save();
  render();
  ctx.renderSide();
}

// ---------- 渲染 ----------
// 单位：英文界面直接写英文（页面翻译只认整句，数字 + 中文单位会被拆坏）
const EN = () => window.I18N?.lang === 'en';
const U = (zh, en) => (EN() ? en : zh);
const fmt = (v, d = 0) => (Number.isFinite(v) ? Number(v.toFixed(d)).toLocaleString('zh-CN', { maximumFractionDigits: d }) : '—');
const pct = (v) => (Number.isFinite(v) ? `${(v * 100).toFixed(1).replace(/\.0$/, '')}%` : '—');
const secs = (v) => (!Number.isFinite(v) ? '—' : v >= 3600 ? `${Math.floor(v / 3600)} ${U('小时', 'h')} ${Math.round((v % 3600) / 60)} ${U('分', 'min')}` : v >= 60 ? `${Math.floor(v / 60)} ${U('分', 'min')} ${Math.round(v % 60)} ${U('秒', 's')}` : `${fmt(v, 1)} ${U('秒', 's')}`);
const dist = (m) => (!Number.isFinite(m) ? '—' : m >= 1000 ? `${fmt(m / 1000, m >= 100000 ? 0 : 1)} ${U('千米', 'km')}` : `${fmt(m)} ${U('米', 'm')}`);

export function html() {
  if (!F.ship) return `<div class="ech-fit-empty"><p>在左侧「舰船」里选一艘船开始装配</p>${savedHtml()}</div>`;
  let r = null;
  let err = '';
  try { r = EE.compute(engineData(), engFit(), { skills: skillsOpt() }); } catch (e) { err = e.message; console.error(e); }
  const counts = r?.slots || EE.slotCounts(engineData(), F.ship);
  const slots = EE.SLOT_TYPES.filter((k) => counts[k] > 0).map((k) => slotGroupHtml(k, counts[k], r)).join('');
  return `<div class="ech-fit">
    <div class="ech-fit-bar">
      <a class="ech-fit-ship notranslate" translate="no" href="#echoes/item/${F.ship}">${esc(name(F.ship))}</a>
      <label class="ech-fit-skill">技能 <select data-ech-fit-skill>${SKILL_LEVELS.map((l) => `<option value="${l}"${F.skill === l ? ' selected' : ''}>全部 ${l} 级</option>`).join('')}</select></label>
      ${D().modes?.[F.ship] ? `<label class="ech-fit-mode"><input type="checkbox" data-ech-fit-mode${F.mode ? ' checked' : ''}> 舰船模式</label>` : ''}
      <span class="ech-fit-acts">
        <button type="button" class="btn btn-ghost" data-ech-fit-save>保存</button>
        <button type="button" class="btn btn-ghost" data-ech-fit-share>复制分享链接</button>
        <button type="button" class="btn btn-ghost" data-ech-fit-clear>清空装备</button>
      </span>
    </div>
    ${err ? `<div class="ech-fit-err">计算出错：${esc(err)}</div>` : ''}
    <div class="ech-fit-cols">
      <div class="ech-fit-slots">${slots}</div>
      <div class="ech-fit-stats">${r ? statsHtml(r) : ''}</div>
    </div>
    ${savedHtml()}
  </div>`;
}

function slotGroupHtml(slot, n, r) {
  const arr = F.slots[slot] || [];
  const rows = [];
  for (let i = 0; i < n; i++) {
    const m = arr[i];
    const errRow = r?.errors?.find((e) => e.slot === slot && e.index === i);
    if (!m) {
      const on = T && T.slot === slot && T.i === i;
      rows.push(`<button type="button" class="ech-slot empty${on ? ' on' : ''}" data-ech-fit-target="${slot}:${i}">${on ? '在左侧选择要装的' : '空'}</button>`);
      continue;
    }
    const mv = r?.modules?.[slot]?.[i];
    const info = mv ? [mv.dps ? `${fmt(mv.dps, 1)} DPS` : '', mv.optimal ? dist(mv.optimal) + (mv.falloff ? ` + ${dist(mv.falloff)}` : '') : ''].filter(Boolean).join(' · ') : '';
    rows.push(`<div class="ech-slot${errRow ? ' bad' : ''}"${errRow ? ` title="${esc(errRow.reason)}"` : ''}>
      <button type="button" class="ech-state s-${m.state}" data-ech-fit-state="${slot}:${i}" title="${STATE_NAMES[m.state] || m.state}（点击切换）" aria-label="${STATE_NAMES[m.state] || m.state}"></button>
      <a class="notranslate" translate="no" href="#echoes/item/${m.id}">${esc(name(m.id))}</a>
      ${errRow ? `<small class="bad">${esc(errRow.reason)}</small>` : info ? `<small class="notranslate" translate="no">${esc(info)}</small>` : ''}
      <button type="button" class="ech-slot-x" data-ech-fit-del="${slot}:${i}" title="卸下" aria-label="卸下">×</button>
    </div>`);
  }
  return `<div class="ech-slot-group"><h4>${SLOT_NAMES[slot] || slot}<small>${arr.filter(Boolean).length} / ${n}</small></h4>${rows.join('')}</div>`;
}

function card(title, rows) {
  return `<div class="ech-card"><h3>${title}</h3><table class="pi-table ech-attrs"><tbody>${rows.filter(Boolean).map(([k, v]) => `<tr><td>${k}</td><td class="num notranslate" translate="no">${v}</td></tr>`).join('')}</tbody></table></div>`;
}
function resistTable(r) {
  const row = (label, arr, hp) => `<tr><td>${label}</td><td class="num">${fmt(hp)}</td>${(arr || []).map((v) => `<td class="num">${pct(v)}</td>`).join('')}</tr>`;
  return `<div class="ech-card"><h3>防御 <small>有效 HP ${fmt(r.ehp?.total)}</small></h3>
    <table class="pi-table ech-res"><thead><tr><th></th><th class="num">HP</th><th class="num">电磁</th><th class="num">热能</th><th class="num">动能</th><th class="num">爆炸</th></tr></thead>
    <tbody>${row('护盾', r.resist?.shield, r.hp?.shield)}${row('装甲', r.resist?.armor, r.hp?.armor)}${row('结构', r.resist?.hull, r.hp?.hull)}</tbody></table></div>`;
}
function statsHtml(r) {
  const pgUsed = r.pg?.used || 0, pgOut = r.pg?.output || 0;
  const over = pgUsed > pgOut + 1e-9;
  const cap = r.cap || {};
  return `<div class="stats-grid ech-fit-cards">
      <div class="stat-card tone-amber"><div class="stat-label">每秒伤害</div><div class="stat-value">${fmt(r.dps?.total, 1)}</div><div class="stat-meta">齐射 ${fmt(r.alpha?.total)}</div></div>
      <div class="stat-card"><div class="stat-label">有效 HP</div><div class="stat-value">${fmt(r.ehp?.total)}</div><div class="stat-meta">最弱伤害类型 ${fmt(r.ehp?.weakest)}</div></div>
      <div class="stat-card ${over ? 'sell' : ''}"><div class="stat-label">能量栅格</div><div class="stat-value">${fmt(pgUsed, 1)}</div><div class="stat-meta">输出 ${fmt(pgOut, 1)} · ${over ? '超出' : '剩余'} ${fmt(Math.abs(pgOut - pgUsed), 1)}</div></div>
      <div class="stat-card tone-violet"><div class="stat-label">电容</div><div class="stat-value">${cap.stable ? '稳定' : cap.lastsSeconds ? secs(cap.lastsSeconds) : '—'}</div><div class="stat-meta">${cap.stable && Number.isFinite(cap.stableFraction) ? `稳定在 ${pct(cap.stableFraction)}` : cap.stable ? '' : '耗尽时间'}</div></div>
    </div>
    <div class="ech-grid ech-fit-grid">
      ${resistTable(r)}
      ${card('电容', [['容量', `${fmt(cap.capacity)} ${U('吉焦', 'GJ')}`], ['回充时间', secs(cap.rechargeTime)], Number.isFinite(cap.peakRechargeRate) && ['峰值回充', `${fmt(cap.peakRechargeRate, 1)} ${U('吉焦/秒', 'GJ/s')}`], Number.isFinite(cap.totalNeed) && cap.totalNeed > 0 && ['装备耗电', `${fmt(cap.totalNeed, 1)} ${U('吉焦/秒', 'GJ/s')}`]])}
      ${card('伤害', [['炮台', fmt(r.dps?.turret, 1)], ['导弹', fmt(r.dps?.missile, 1)], ['无人机', fmt(r.dps?.drone, 1)], ['齐射伤害', fmt(r.alpha?.total)]])}
      ${card('维修', [r.tank?.passiveShield != null && ['护盾自然回充', `${fmt(r.tank.passiveShield, 1)} ${U('HP/秒', 'HP/s')}`], r.tank?.shieldBooster > 0 && ['护盾回充增量器', `${fmt(r.tank.shieldBooster, 1)} ${U('HP/秒', 'HP/s')}`], r.tank?.armorRepair > 0 && ['装甲维修器', `${fmt(r.tank.armorRepair, 1)} ${U('HP/秒', 'HP/s')}`]])}
      ${card('导航', [['飞行速度', `${fmt(r.nav?.maxVelocity, 1)} ${U('米/秒', 'm/s')}`], ['跃迁速度', `${fmt(r.nav?.warpSpeed, 2)} ${U('天文单位/秒', 'AU/s')}`], ['跃迁准备时间', secs(r.nav?.warpPrepTime)], ['惯性系数', fmt(r.nav?.agility, 3)], ['质量', `${fmt(r.nav?.mass)} ${U('千克', 'kg')}`], ['信号半径', `${fmt(r.nav?.signatureRadius, 1)} ${U('米', 'm')}`]])}
      ${card('锁定', [['扫描分辨率', fmt(r.target?.scanResolution)], ['锁定上限', fmt(r.target?.maxTargets)], ['感应强度', fmt(r.target?.sensorStrength, 1)]])}
      ${r.mining?.total ? card('采矿', [['每次开采', `${fmt(r.mining.total, 1)} ${U('立方米', 'm³')}`], ['每分钟', `${fmt(r.mining.perMinute, 1)} ${U('立方米', 'm³')}`], r.mining.timeToFill && ['装满矿舱', secs(r.mining.timeToFill)]]) : ''}
    </div>`;
}

function savedHtml() {
  const list = ctx.store.getJSON(LIST_KEY, []) || [];
  if (!list.length) return '';
  return `<div class="ech-card ech-saved"><h3>我保存的装配</h3><div class="ech-saved-list">${list.map((s, i) => `<div class="ech-saved-row">
      <button type="button" class="ech-li" data-ech-fit-load="${i}"><span class="notranslate" translate="no">${esc(s.name || name(s.fit.ship))}</span><small class="notranslate" translate="no">${esc(name(s.fit.ship))}</small></button>
      <button type="button" class="ech-slot-x" data-ech-fit-remove="${i}" title="删除" aria-label="删除">×</button></div>`).join('')}</div></div>`;
}

// ---------- 交互 ----------
function slotRef(v) { const [slot, i] = String(v).split(':'); return [slot, Number(i)]; }
export function onClick(e) {
  const tg = e.target.closest('[data-ech-fit-target]');
  if (tg) { const [slot, i] = slotRef(tg.dataset.echFitTarget); T = T && T.slot === slot && T.i === i ? null : { slot, i }; rerender(); ctx.renderSide(); ctx.openDrawer?.(); return true; }
  const st = e.target.closest('[data-ech-fit-state]');
  if (st) {
    const [slot, i] = slotRef(st.dataset.echFitState);
    const m = F.slots[slot]?.[i];
    if (m) { m.state = STATES[(STATES.indexOf(m.state) + 1) % STATES.length]; save(); rerender(); }
    return true;
  }
  const del = e.target.closest('[data-ech-fit-del]');
  if (del) { const [slot, i] = slotRef(del.dataset.echFitDel); if (F.slots[slot]) F.slots[slot][i] = null; save(); rerender(); return true; }
  if (e.target.closest('[data-ech-fit-clear]')) { F.slots = {}; T = null; save(); rerender(); ctx.renderSide(); return true; }
  if (e.target.closest('[data-ech-fit-save]')) {
    const nm = prompt('装配名称', F.name || name(F.ship));
    if (nm == null) return true;
    F.name = nm.trim();
    const list = ctx.store.getJSON(LIST_KEY, []) || [];
    list.unshift({ name: F.name, fit: JSON.parse(JSON.stringify(F)), t: Date.now() });
    ctx.store.setJSON(LIST_KEY, list.slice(0, 100));
    save(); rerender(); ctx.showToast('已保存', 'success');
    return true;
  }
  if (e.target.closest('[data-ech-fit-share]')) { ctx.copyText(location.origin + location.pathname + '#echoes/fit/' + encodeFit(F), '分享链接已复制'); return true; }
  const ld = e.target.closest('[data-ech-fit-load]');
  if (ld) { const s = (ctx.store.getJSON(LIST_KEY, []) || [])[Number(ld.dataset.echFitLoad)]; if (s) { F = { ...emptyFit(), ...JSON.parse(JSON.stringify(s.fit)) }; T = null; save(); rerender(); ctx.renderSide(); } return true; }
  const rm = e.target.closest('[data-ech-fit-remove]');
  if (rm) { const list = ctx.store.getJSON(LIST_KEY, []) || []; list.splice(Number(rm.dataset.echFitRemove), 1); ctx.store.setJSON(LIST_KEY, list); rerender(); return true; }
  return false;
}
export function onChange(e) {
  if (e.target.matches('[data-ech-fit-skill]')) { F.skill = Number(e.target.value); save(); rerender(); return true; }
  if (e.target.matches('[data-ech-fit-mode]')) { F.mode = e.target.checked; save(); rerender(); return true; }
  return false;
}
function rerender() {
  const box = document.getElementById('echoesBody');
  if (box) box.innerHTML = html();
}
const render = rerender;

// 分享：{ s: 舰船, m: 模式, k: 技能, l: { 槽: [[ID, 状态序号] | 0 …] } } → base64url
function encodeFit(f) {
  const l = {};
  for (const [k, arr] of Object.entries(f.slots || {})) if (arr?.some(Boolean)) l[k] = arr.map((m) => (m ? [m.id, STATES.indexOf(m.state)] : 0));
  const json = JSON.stringify({ s: f.ship, m: f.mode ? 1 : 0, k: f.skill, l });
  return btoa(unescape(encodeURIComponent(json))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function importShared(code) {
  try {
    const json = decodeURIComponent(escape(atob(code.replace(/-/g, '+').replace(/_/g, '/'))));
    const o = JSON.parse(json);
    if (!D().it[o.s]) return false;
    const slots = {};
    for (const [k, arr] of Object.entries(o.l || {})) slots[k] = (arr || []).map((x) => (Array.isArray(x) && D().it[x[0]] ? { id: x[0], state: STATES[x[1]] || 'active' } : null));
    F = { ...emptyFit(), ship: o.s, mode: Boolean(o.m), skill: SKILL_LEVELS.includes(o.k) ? o.k : 5, slots };
    T = null;
    save();
    return true;
  } catch { return false; }
}
export const target = () => T;
