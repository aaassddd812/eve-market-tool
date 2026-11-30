// ===== 击杀记录装配 =====
// 列出当前舰船最近 N 天阵亡时的装配（击杀记录服务 /api/kb/shipfits，最多分析最近 300 次损失），
// 只看装备时相同的装配合并为一组（弹药、无人机数量不同不影响），按出现次数排序，点「套用」载入装配页。
import { SERVER, IS_TQ, kbSiteLink } from './server.js?v=s4';
let ctx;   // data, FE, getFit, applyFit, esc, formatNumber, formatISK, showToast, store
const $ = (id) => document.getElementById(id);
const KEY = 'eve-fit-kb-days';
const IMG = (id) => `https://images.evetech.net/types/${id}/icon?size=32`;
const DAYS = [1, 3, 7, 14, 30];
const K = { days: 7, groups: [], ship: 0, loading: 0 };

export function initKbFits(context) {
  ctx = context;
  K.days = Number(ctx.store.get(KEY)) || 7;
}

export function openKbFits() {
  let modal = $('fitKbModal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'fitKbModal';
    modal.className = 'modal fa-modal';
    modal.setAttribute('role', 'dialog');
    modal.innerHTML = `<div class="modal-backdrop"></div><div class="modal-content fk-content">
      <div class="modal-header"><h3 id="fkTitle">击杀记录装配</h3><button class="modal-close" data-fk-close aria-label="关闭"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button></div>
      <div class="modal-body"><div class="fk-bar" id="fkBar"></div><div class="fk-list" id="fkList"></div></div></div>`;
    document.body.appendChild(modal);
    modal.addEventListener('click', onClick);
  }
  modal.hidden = false;
  load();
}

function close() { const m = $('fitKbModal'); if (m) m.hidden = true; }

function renderBar(extra = '') {
  $('fkBar').innerHTML = `<div class="segmented">${DAYS.map((d) => `<button type="button" data-fk-days="${d}" class="${K.days === d ? 'active' : ''}">${d} 天</button>`).join('')}</div><span class="text-muted">${extra}</span>`;
}

async function load() {
  const ship = ctx.getFit().ship;
  const shipType = ctx.data.types.get(ship);
  $('fkTitle').textContent = `${shipType?.name || ''} · 击杀记录装配`;
  renderBar();
  const token = ++K.loading;
  $('fkList').innerHTML = '<div class="fa-empty">读取阵亡记录…（首次较慢）</div>';
  try {
    const r = await fetch(`/api/kb/shipfits?ship=${ship}&days=${K.days}` + (IS_TQ ? '' : '&server=' + SERVER.id));
    if (!r.ok) throw new Error(r.status === 404 ? '需要击杀记录服务' : 'HTTP ' + r.status);
    const j = await r.json();
    if (token !== K.loading) return;
    K.groups = merge(j.fits || []);
    K.ship = ship;
    renderBar(j.total ? `${j.total} 次阵亡${j.scanned < j.total ? `，分析最近 ${j.scanned} 次` : ''} · ${K.groups.length} 种装配` : '');
    render();
  } catch (err) {
    if (token === K.loading) $('fkList').innerHTML = `<div class="fa-empty">读取失败：${ctx.esc(err.message)}</div>`;
  }
}

// 服务端按物品原样分组；这里拆出装备 / 弹药 / 无人机，按「只看装备」合并
function merge(fits) {
  const { data, FE } = ctx;
  const out = new Map();
  for (const g of fits) {
    const modules = {}, charges = {}, drones = new Map();
    for (const [slot, items] of Object.entries(g.fit)) {
      for (const [id, qty] of items) {
        const t = data.types.get(id);
        if (!t) continue;
        if (slot === 'drone' || slot === 'fighter') { if (t.category === FE.CAT.drone || t.category === 87) drones.set(id, (drones.get(id) || 0) + qty); continue; }
        if (t.slot) (modules[t.slot] ||= new Map()).set(id, (modules[t.slot].get(id) || 0) + qty);
        else if (t.category === FE.CAT.charge) (charges[slot] ||= new Map()).set(id, (charges[slot].get(id) || 0) + qty);
      }
    }
    const key = FE.SLOTS.map((s) => s + ':' + [...(modules[s] || new Map())].sort((a, b) => a[0] - b[0]).map((x) => x.join('x')).join(',')).join('|');
    if (!FE.SLOTS.some((s) => modules[s]?.size)) continue;
    let m = out.get(key);
    if (!m) { m = { modules, charges: {}, drones: new Map(), n: 0, last: 0, value: 0, ids: [] }; out.set(key, m); }
    m.value = (m.value * m.n + g.value * g.n) / (m.n + g.n);
    m.n += g.n;
    m.last = Math.max(m.last, g.last);
    if (m.ids.length < 5) m.ids.push(...g.ids.slice(0, 5 - m.ids.length));
    // 弹药与无人机：按出现次数累计，套用时取最常见的
    for (const [slot, map] of Object.entries(charges)) for (const [id] of map) { (m.charges[slot] ||= new Map()).set(id, (m.charges[slot].get(id) || 0) + g.n); }
    if (drones.size) { const k = [...drones].map((x) => x.join('x')).join(','); m.drones.set(k, { list: [...drones], n: (m.drones.get(k)?.n || 0) + g.n }); }
  }
  return [...out.values()].sort((a, b) => b.n - a.n || b.last - a.last);
}

function ago(sec) {
  const d = Date.now() / 1000 - sec;
  return d < 3600 ? Math.max(1, Math.round(d / 60)) + ' 分钟前' : d < 86400 ? Math.round(d / 3600) + ' 小时前' : Math.round(d / 86400) + ' 天前';
}

function render() {
  const { esc, formatISK: isk, data, FE } = ctx;
  const name = (id) => data.types.get(id)?.name || id;
  const total = K.groups.reduce((t, g) => t + g.n, 0);
  $('fkList').innerHTML = K.groups.slice(0, 60).map((g, i) => {
    const slots = FE.SLOTS.map((s) => {
      const map = g.modules[s];
      if (!map?.size) return '';
      return `<div class="fa-slot"><span>${FE.SLOT_NAME[s]}</span><div>${[...map].map(([id, n]) => `<em title="${esc(name(id))}"><img src="${IMG(id)}" alt="" width="20" height="20" loading="lazy">${esc(name(id))}${n > 1 ? ` <b>×${n}</b>` : ''}</em>`).join('')}</div></div>`;
    }).join('');
    const drones = topDrones(g);
    return `<div class="fa-result fk-item">
      <div class="fa-result-head"><b>×${g.n}</b><span class="text-muted">${(g.n / total * 100).toFixed(0)}% · ${ago(g.last)} · 平均损失 ${isk(g.value)}</span>
        ${killLink(g.ids[0])}
        <button type="button" class="btn btn-primary" data-fk-apply="${i}">套用</button></div>
      ${slots}
      ${drones.length ? `<div class="fa-slot"><span>无人机</span><div>${drones.map(([id, n]) => `<em><img src="${IMG(id)}" alt="" width="20" height="20" loading="lazy">${esc(name(id))} <b>×${n}</b></em>`).join('')}</div></div>` : ''}
    </div>`;
  }).join('') || '<div class="fa-empty">没有阵亡记录</div>';
}

// 国服没有 zKillboard，链到国服击坠榜
const killLink = (id) => {
  const url = IS_TQ ? `https://zkillboard.com/kill/${id}/` : kbSiteLink('kill', id);
  return url ? `<a class="link-btn" href="${url}" target="_blank" rel="noopener">查看击杀</a>` : '';
};

const topDrones = (g) => [...g.drones.values()].sort((a, b) => b.n - a.n)[0]?.list || [];

// 对战模拟（fit-sim.js）用：某型舰船最近 N 天（最近 limit 次损失里）最常见的装配（没有记录时为 null）
// kills：只看这些击杀（一场会战里这型船的实际损失）
// ammo：武器没装弹药时补上（战场 / 驾驶模拟用，见 fillAmmo）；tq：国服也读宁静服的记录（国服没有这型船的损失时退回用）
export async function commonFit(ship, { days = 7, limit = 20, kills = null, top = 12, ammo = false, tq = false } = {}) {
  const r = await fetch(`/api/kb/shipfits?ship=${ship}&days=${days}&limit=${limit}${kills?.length ? '&kills=' + kills.slice(0, 60).join(',') : ''}` + (IS_TQ || tq ? '' : '&server=' + SERVER.id));
  if (!r.ok) throw new Error(r.status === 404 ? '需要击杀记录服务' : 'HTTP ' + r.status);
  const groups = merge((await r.json()).fits || []);
  if (!groups.length) return null;
  const pool = ammo ? chargePool(groups) : null;
  // list：全部装配分组（按出现次数），第一套即最常见的
  const list = groups.slice(0, top).map((g) => ({ fit: pool ? fillAmmo(toFit(g, ship, []), pool) : toFit(g, ship, []), n: g.n, last: g.last, value: g.value, kill: g.ids[0] }));
  return { ...list[0], list, total: groups.reduce((t, g) => t + g.n, 0), tq: !IS_TQ && tq };
}

// 击杀邮件里武器经常没装弹药（弹药打光了，或国服记录少、最常见的那套正好是空炮），模拟里这艘船就打不出伤害。
// 补一种：先用同型船其它损失里装过、能装上的弹药（按出现次数），没有就用市场上能装的一级弹药里伤害最高的。
const DAMAGE_ATTRS = [114, 116, 117, 118];
function chargePool(groups) {
  const n = new Map();
  for (const g of groups) for (const map of Object.values(g.charges)) for (const [id, k] of map) n.set(id, (n.get(id) || 0) + k);
  return [...n].sort((a, b) => b[1] - a[1]).map(([id]) => ctx.data.types.get(id)).filter(Boolean);
}
let marketCharges = null;
function fillAmmo(fit, pool) {
  const { data, FE } = ctx;
  const dmg = (c) => DAMAGE_ATTRS.reduce((t, a) => t + (c.attrs.get(a) || 0), 0);
  for (const s of FE.SLOTS) {
    for (const m of fit.slots[s]) {
      const t = data.types.get(m.type);
      if (m.charge || !t || !(t.turret || t.launcher)) continue;
      let c = pool.find((x) => FE.chargeFits(t, x));
      if (!c) {
        marketCharges ||= [...data.types.values()].filter((x) => x.category === FE.CAT.charge && x.market && dmg(x) > 0);
        c = marketCharges.filter((x) => FE.chargeFits(t, x)).sort((a, b) => (b.meta === 1) - (a.meta === 1) || dmg(b) - dmg(a) || a.id - b.id)[0];
      }
      if (c) m.charge = c.id;
    }
  }
  return fit;
}

function toFit(g, ship = K.ship, implants = ctx.getFit()?.implants || []) {
  const { data, FE } = ctx;
  const fit = { id: null, name: '', ship, slots: { high: [], mid: [], low: [], rig: [], sub: [] }, drones: [], implants: [...implants] };
  for (const s of FE.SLOTS) {
    const charges = [...(g.charges[s] || new Map())].sort((a, b) => b[1] - a[1]).map(([id]) => data.types.get(id)).filter(Boolean);
    for (const [id, n] of g.modules[s] || []) {
      const t = data.types.get(id);
      const charge = charges.find((c) => FE.chargeFits(t, c));
      for (let k = 0; k < n; k++) fit.slots[s].push({ type: id, state: t.activatable ? 'active' : 'online', charge: charge ? charge.id : null });
    }
  }
  fit.drones = topDrones(g).map(([id, n]) => ({ type: id, count: n, active: 0 }));
  return fit;
}

function onClick(e) {
  if (e.target.closest('[data-fk-close]') || e.target.classList.contains('modal-backdrop')) { close(); return; }
  const d = e.target.closest('[data-fk-days]');
  if (d) { K.days = Number(d.dataset.fkDays); ctx.store.set(KEY, String(K.days)); load(); return; }
  const a = e.target.closest('[data-fk-apply]');
  if (a) {
    const g = K.groups[Number(a.dataset.fkApply)];
    const fit = toFit(g);
    fit.name = `击杀记录 ×${g.n}`;
    ctx.applyFit(fit, true);
    close();
    ctx.showToast('已套用击杀记录装配', 'success');
  }
}

// ===== 广场装配 =====
// 其他玩家在广场「装配」分类分享的当前舰船装配（/api/kb/plaza?kind=fit&ship=），按发布 / 更新时间排序，点「套用」载入装配页；
// 顶部可以把当前装配发到广场（跳到广场发帖页，分类选好「装配」）
const PZ = { posts: [], loading: 0 };
const PORTRAIT = (id) => `https://images.evetech.net/characters/${id}/portrait?size=32`;

export function openPlazaFits() {
  let modal = $('fitPzModal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'fitPzModal';
    modal.className = 'modal fa-modal';
    modal.setAttribute('role', 'dialog');
    modal.innerHTML = `<div class="modal-backdrop"></div><div class="modal-content fk-content">
      <div class="modal-header"><h3 id="fpTitle">广场装配</h3><button class="modal-close" data-fp-close aria-label="关闭"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button></div>
      <div class="modal-body"><div class="fk-bar" id="fpBar"></div><div class="fk-list" id="fpList"></div></div></div>`;
    document.body.appendChild(modal);
    modal.addEventListener('click', onPzClick);
  }
  modal.hidden = false;
  loadPz();
}
const closePz = () => { const m = $('fitPzModal'); if (m) m.hidden = true; };

async function loadPz() {
  const ship = ctx.getFit().ship;
  $('fpTitle').textContent = `${ctx.data.types.get(ship)?.name || ''} · 广场装配`;
  $('fpBar').innerHTML = '<span class="text-muted">其他玩家分享的这艘船的装配</span><span class="toolbar-spacer"></span><button type="button" class="btn btn-ghost" data-fp-share>把当前装配发到广场</button>';
  const token = ++PZ.loading;
  $('fpList').innerHTML = '<div class="fa-empty">读取广场…</div>';
  try {
    const r = await fetch(`/api/kb/plaza?server=${SERVER.id}&kind=fit&ship=${ship}`);
    if (!r.ok) throw new Error(r.status === 404 ? '需要击杀记录服务' : 'HTTP ' + r.status);
    const j = await r.json();
    if (token !== PZ.loading) return;
    PZ.posts = (j.items || []).filter((p) => p.data?.fit);
    renderPz();
  } catch (err) {
    if (token === PZ.loading) $('fpList').innerHTML = `<div class="fa-empty">读取失败：${ctx.esc(err.message)}</div>`;
  }
}

function renderPz() {
  const { esc, data, FE } = ctx;
  const name = (id) => data.types.get(id)?.name || id;
  $('fpList').innerHTML = PZ.posts.map((p, i) => {
    const fit = ctx.fromCompact(p.data.fit);
    let dps = '';
    try { const c = FE.computeFit(data, fit); if (c) dps = FE.fitStats(c).weapon.total.toFixed(0) + ' DPS'; } catch { /* 算不出来就不显示 */ }
    const slots = FE.SLOTS.map((s) => {
      const map = new Map();
      for (const m of fit.slots[s]) if (m) map.set(m.type, (map.get(m.type) || 0) + 1);
      if (!map.size) return '';
      return `<div class="fa-slot"><span>${FE.SLOT_NAME[s]}</span><div>${[...map].map(([id, n]) => `<em title="${esc(name(id))}"><img src="${IMG(id)}" alt="" width="20" height="20" loading="lazy">${esc(name(id))}${n > 1 ? ` <b>×${n}</b>` : ''}</em>`).join('')}</div></div>`;
    }).join('');
    const drones = fit.drones.length ? `<div class="fa-slot"><span>无人机</span><div>${fit.drones.map((d) => `<em><img src="${IMG(d.type)}" alt="" width="20" height="20" loading="lazy">${esc(name(d.type))} <b>×${d.count}</b></em>`).join('')}</div></div>` : '';
    const tags = (p.tags || []).map((t) => `<span class="pz-tag">${esc(t)}</span>`).join('');
    return `<div class="fa-result fk-item">
      <div class="fa-result-head"><b class="notranslate">${esc(p.title || p.data.fit.n || '')}</b>${dps ? `<span class="text-muted">${dps}</span>` : ''}${tags}
        <span class="fp-author"><img src="${PORTRAIT(p.char_id)}" alt="" width="18" height="18" loading="lazy"><span class="notranslate">${esc(p.name)}</span></span>
        <a class="link-btn" href="#plaza/p/${p.id}" data-fp-post>查看帖子</a>
        <button type="button" class="btn btn-primary" data-fp-apply="${i}">套用</button></div>
      ${p.text ? `<p class="fp-text notranslate">${esc(p.text)}</p>` : ''}
      ${slots}${drones}
    </div>`;
  }).join('') || '<div class="fa-empty">还没有人分享这艘船的装配，可以把你的装配发到广场</div>';
}

function onPzClick(e) {
  if (e.target.closest('[data-fp-close]') || e.target.classList.contains('modal-backdrop')) { closePz(); return; }
  if (e.target.closest('[data-fp-post]')) { closePz(); return; }
  if (e.target.closest('[data-fp-share]')) { closePz(); ctx.sharePlaza(); return; }
  const a = e.target.closest('[data-fp-apply]');
  if (a) {
    const p = PZ.posts[Number(a.dataset.fpApply)];
    const fit = ctx.fromCompact(p.data.fit);
    if (!fit.name) fit.name = p.title || '';
    ctx.applyFit(fit, true);
    closePz();
    ctx.showToast('已套用广场装配', 'success');
  }
}
