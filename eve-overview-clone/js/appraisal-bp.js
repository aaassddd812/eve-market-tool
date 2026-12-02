// ===== 估价页「蓝图」卡片：粘贴内容里的蓝图按公开合同估价（和深渊装备卡片一样单独列出、单独合计，只在宁静服）=====
// 识别：按名称认蓝图（industry-data.json 里全部蓝图和反应配方，含市场上没有的 T2、势力蓝图，中英文名都认），
//   游戏里拖进聊天框的物品链接（showinfo:类型//物品）按类型认。
//   原图 / 拷贝：行里带「BLUEPRINT COPY」「蓝图副本」「蓝图拷贝」「(Copy)」等算拷贝，带「BLUEPRINT ORIGINAL」「原图」等算原图；
//   中文客户端合同窗口复制出来是「名称 \t 数量 \t 分组 \t 类别 \t 蓝图副本 - 运行：1 - 材料效率：0 - 时间效率：0」。
//   「Runs: N」「运行：N」「流程: N」取流程数，「Material Efficiency / Material Level / 材料效率」「Time Efficiency / Productivity Level / 时间效率」取 ME / TE。
//   认不出的：市场上有卖的 T1 蓝图默认原图，其余（T2、势力等，基本都是拷贝）默认 1 流程的拷贝；每行都能切换原图 / 拷贝、改流程数（只在本次估价有效）。
// 估价：原图在市场有卖的用所选交易中心最低卖价，其余用公开合同里最便宜的原图；拷贝 = 合同里同种拷贝每流程最低价 × 流程数。
//   合同价来自击杀记录服务 /api/kb/bpprices（EVE Ref 公开合同快照，每 30 分钟刷新，每种蓝图各取最便宜 5 份）。
// 认出来的蓝图行不再进上面的市场估价。
import { SERVER } from './server.js?v=s4';

let ctx;   // esc, formatISK, formatNumber, copyText
let data = null, loading = null;   // { names: 名称 → 蓝图 ID, name: ID → [中文, 英文], market: 市场上有卖的蓝图, orig: 其中 T1 的（默认算原图）}
const prices = new Map();   // 蓝图 ID → { o: 原图合同, c: 拷贝合同, at }
const PRICE_TTL = 10 * 60e3;
let updated = null;   // 合同快照时间
let seq = 0;

export function initBp(context) { ctx = context; }
export const supported = () => Boolean(SERVER.kb);

// 横线统一：名称里是「—」，手打的常是「-」「－」
const norm = (s) => String(s).replace(/\*+$/, '').replace(/\s*[-‐‑‒–—―－]\s*/g, '-').replace(/\s+/g, ' ').trim().toLowerCase();
const num = (s) => { const t = String(s).replace(/[,\s '’]/g, ''); return /^\d+$/.test(t) ? Number(t) : null; };
const HINT = /蓝图|配方|blueprint|formula|showinfo:/i;
const COPY = /BLUEPRINT COPY|蓝图副本|蓝图拷贝|拷贝蓝图|[(（]\s*(?:copy|拷贝|副本)\s*[)）]/i;
const ORIG = /BLUEPRINT ORIGINAL|蓝图原件|原始蓝图|蓝图原图|[(（]\s*(?:original|原图)\s*[)）]/i;
const RUNS = /(?:runs|剩余流程数?|流程数?|剩余运行次数|运行次数|运行)\s*[:：]\s*(\d+)/i;
const ME_RE = /(?:material (?:efficiency|level)|材料效率)\s*[:：]\s*(\d+)/i;
const TE_RE = /(?:time efficiency|productivity level|时间效率)\s*[:：]\s*(\d+)/i;
const LINK = /showinfo:(\d+)\/\/(\d+)/g;
const ICON = (id, copy) => `https://images.evetech.net/types/${id}/${copy ? 'bpc' : 'bp'}?size=32`;

function load() {
  if (!loading) {
    loading = fetch('industry-data.json?v=4')
      .then((r) => { if (!r.ok) throw new Error('industry-data.json ' + r.status); return r.json(); })
      .then((d) => {
        const names = new Map(), name = new Map(), market = new Set(), orig = new Set();
        for (const v of Object.values(d.bp)) {
          const id = v[0], t = d.types[id];
          if (!t || name.has(id)) continue;
          name.set(id, [t[0], t[1]]);
          for (const n of [t[0], t[1]]) if (n && !names.has(norm(n))) names.set(norm(n), id);
          if (v[7]) market.add(id);
          if (v[7] && !t[4]) orig.add(id);   // t[4]：元组，0 = T1
        }
        data = { names, name, market, orig };
        return data;
      })
      .catch((e) => { loading = null; throw e; });
  }
  return loading;
}

// 从粘贴内容里分出蓝图：{ list: [{ id, qty, kind: 'o' | 'c', runs, me, te, sure }], rest: 其余内容 }
export async function split(text) {
  if (!supported() || !HINT.test(text)) return { list: [], rest: text };
  const d = await load();
  const list = [], rest = [], seenItem = new Set();
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) { rest.push(raw); continue; }
    // 物品链接：蓝图类型的拿出来，同一行其它链接（深渊装备等）照旧
    if (/showinfo:\d+\/\/\d+/.test(line)) {
      let other = false;
      const keep = raw.replace(LINK, (m, type, item) => {
        if (!d.name.has(Number(type))) { other = true; return m; }
        if (!seenItem.has(item)) { seenItem.add(item); list.push(entry(d, Number(type), 1, line)); }
        return '';
      });
      if (other) rest.push(keep);
      continue;
    }
    const hit = byName(d, line);
    if (hit) list.push(entry(d, hit.id, hit.qty, line)); else rest.push(raw);
  }
  // 同一种、同样设置的合并数量
  const merged = new Map();
  for (const x of list) {
    const k = [x.id, x.kind, x.runs, x.me, x.te, x.sure].join(':');
    if (merged.has(k)) merged.get(k).qty += x.qty; else merged.set(k, x);
  }
  return { list: [...merged.values()], rest: rest.join('\n') };
}

// 「名称 \t 数量 \t 分组…」「2 x 名称」「名称 x 2」和单独一行名称；都不是时找行首最长的蓝图名（名称后面只隔一个空格跟着说明的）
function byName(d, line) {
  let s = line, qty = null;
  let m = /^([\d,]+)\s*[x×]\s+(.+)$/i.exec(s);
  if (m) { qty = num(m[1]); s = m[2]; }
  const cols = s.split(/\t| {2,}/).map((c) => c.trim());
  let id = d.names.get(norm(cols[0]));
  // 第二列是数量（第三列不是数字，免得把 ME / TE 当成数量）
  if (id && qty == null && cols.length > 1 && num(cols[1]) != null && !(cols.length > 2 && num(cols[2]) != null)) qty = num(cols[1]);
  if (!id) {
    m = /^(.+?)\s*[x×*]\s*([\d,]+)$/i.exec(s);
    if (m && (id = d.names.get(norm(m[1])))) qty = num(m[2]);
  }
  if (!id) {
    for (let i = s.length; i > 1 && !id; i--) if (i === s.length || /[\s(（*]/.test(s[i])) id = d.names.get(norm(s.slice(0, i))) || null;
  }
  return id ? { id, qty: qty || 1 } : null;
}

function entry(d, id, qty, line) {
  const copy = COPY.test(line), orig = !copy && ORIG.test(line);
  const runs = Number(RUNS.exec(line)?.[1]) || 0;
  const me = ME_RE.exec(line), te = TE_RE.exec(line);
  const sure = copy || orig || runs > 0;
  const kind = copy || runs > 0 ? 'c' : orig ? 'o' : d.orig.has(id) ? 'o' : 'c';
  return { id, qty, kind, runs: runs || 1, me: me ? Number(me[1]) : null, te: te ? Number(te[1]) : null, sure };
}

async function loadPrices(ids) {
  const now = Date.now();
  const need = ids.filter((id) => !(prices.get(id)?.at > now - PRICE_TTL));
  for (let i = 0; i < need.length; i += 300) {
    const part = need.slice(i, i + 300);
    const r = await fetch('/api/kb/bpprices?types=' + part.join(','));
    if (!r.ok) throw new Error(r.status === 404 ? '合同价格服务暂不可用' : 'HTTP ' + r.status);
    const j = await r.json();
    updated = j.updated || updated;
    for (const id of part) prices.set(id, { ...(j.types?.[id] || { o: [], c: [] }), at: now });
  }
}

const nameOf = (id) => { const n = data?.name.get(id); return n ? (window.I18N?.lang === 'en' && n[1] ? n[1] : n[0]) : 'Type ' + id; };
const meTe = (me, te) => (me == null && te == null ? '' : `ME ${me ?? '?'} · TE ${te ?? '?'}`);

// 每行的估价：{ v: 金额或 null, how: 依据 }
function valueOf(r, sells, hubName) {
  const fmt = ctx.formatISK;
  const p = prices.get(r.id);
  if (!p) return { v: null, how: '' };
  if (r.kind === 'o') {
    const sell = data.market.has(r.id) ? sells.get(r.id) : null;
    if (sell != null) return { v: sell * r.qty, how: `${hubName}最低卖价` };
    const x = p.o[0];
    if (x) return { v: x[0] * r.qty, how: `合同最低原图（${meTe(x[1], x[2])}）` };
    return { v: null, how: '合同里没有在卖的原图' };
  }
  const x = p.c[0];
  if (x) return { v: x[0] * r.runs * r.qty, how: `合同拷贝每流程最低 ${fmt(x[0])} × ${r.runs} 流程（${meTe(x[3], x[4])}）` };
  return { v: null, how: '合同里没有在卖的拷贝' };
}

// 画卡片。opts.sells(ids) → Map(ID → 交易中心最低卖价)；opts.hubName 交易中心名称
export function mount(el, list, opts) {
  const my = ++seq;
  if (!el) return;
  if (!list.length) { el.innerHTML = ''; el.onclick = el.onchange = null; return; }
  const rows = list.map((x) => ({ ...x }));
  let sells = new Map(), state = 'loading', error = '';
  const esc = ctx.esc;
  const draw = () => {
    if (my !== seq || !el.isConnected) return;
    let total = 0, priced = 0;
    const body = rows.map((r, i) => {
      const { v, how } = state === 'ok' ? valueOf(r, sells, opts.hubName) : { v: null, how: '' };
      if (v != null) { total += v; priced++; }
      const value = state === 'loading' ? '<span class="text-muted">查询中…</span>'
        : state === 'error' ? `<span class="down" title="${esc(error)}">查询失败</span>`
          : v != null ? `<b class="ap-cp" data-bp-cp="${Math.round(v * 100) / 100}" title="点击复制">${ctx.formatISK(v)}</b>` : '<span class="text-muted">—</span>';
      const sub = [r.qty > 1 ? `×${ctx.formatNumber(r.qty)}` : '', meTe(r.me, r.te)].filter(Boolean).join(' · ');
      return `<tr><td><div class="aby-name"><img src="${ICON(r.id, r.kind === 'c')}" alt="" width="28" height="28" loading="lazy"><div><span class="bp-nm" translate="no">${esc(nameOf(r.id))}</span>${sub ? `<small>${sub}</small>` : ''}</div></div></td>
        <td class="num">${value}</td>
        <td><div class="bp-kind"><div class="segmented" role="group"><button type="button" data-bp-kind="${i}:o" class="${r.kind === 'o' ? 'active' : ''}">原图</button><button type="button" data-bp-kind="${i}:c" class="${r.kind === 'c' ? 'active' : ''}">拷贝</button></div>
          ${r.kind === 'c' ? `<label class="bp-runs"><input type="number" class="cr-input" data-bp-runs="${i}" value="${r.runs}" min="1" max="9999" step="1" aria-label="流程数"><span>流程</span></label>` : ''}</div></td>
        <td class="aby-meta-cell">${esc(how)}</td></tr>`;
    }).join('');
    const when = updated ? new Date(updated) : null;
    el.innerHTML = `<div class="ap-card aby-card bp-card"><div class="aby-card-head"><h3>蓝图 ${rows.reduce((t, r) => t + r.qty, 0)} 件</h3>
        <span class="aby-total">参考估价合计 <b>${ctx.formatISK(total)}</b>${state === 'ok' && priced < rows.length ? `<small>（${rows.length - priced} 种未计入）</small>` : ''}</span>
        ${when && !isNaN(when) ? `<span class="aby-total"><small>合同价 ${String(when.getHours()).padStart(2, '0')}:${String(when.getMinutes()).padStart(2, '0')}</small></span>` : ''}</div>
      <div class="table-scroll"><table class="ap-table aby-table bp-table"><thead><tr><th>蓝图</th><th class="num">参考估价</th><th>原图 / 拷贝</th><th>依据</th></tr></thead><tbody>${body}</tbody></table></div></div>`;
  };
  el.onclick = (e) => {
    const k = e.target.closest('[data-bp-kind]');
    if (k) {
      const [i, kind] = k.dataset.bpKind.split(':');
      rows[Number(i)].kind = kind;
      draw();
      return;
    }
    const c = e.target.closest('[data-bp-cp]');
    if (c) ctx.copyText(c.dataset.bpCp);
  };
  el.onchange = (e) => {
    const t = e.target.closest('[data-bp-runs]');
    if (!t) return;
    const r = rows[Number(t.dataset.bpRuns)];
    r.runs = Math.min(9999, Math.max(1, Math.round(Number(t.value)) || 1));
    draw();
  };
  draw();
  const ids = [...new Set(rows.map((r) => r.id))];
  const onMarket = ids.filter((id) => data.market.has(id));
  Promise.all([loadPrices(ids), onMarket.length ? opts.sells(onMarket).catch(() => new Map()) : new Map()])
    .then(([, s]) => { sells = s; state = 'ok'; })
    .catch((e) => { state = 'error'; error = e.message; })
    .finally(draw);
}
