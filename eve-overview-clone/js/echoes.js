// ===== 手游：EVE Echoes（国际服）/ 星战前夜：无烬星河（国服）=====
// 手游没有 ESI，只做静态数据能做的：资料库（物品属性、舰船加成、技能要求）与装配模拟。
// 数据：server/build_echoes.py 从开源装配工具 SWEET（MIT）发布的游戏数据库导出 echoes-data.json（核心）、
// echoes-desc.json（描述，打开详情才加载）、echoes-nano.json（纳米核心词条，装配用到才加载）。
// 两个服务器现在用同一份（国际服）数据，名称各用各的：国际服中文取 zh，国服取 zhcn（如「新纪元」「二型」），英文界面取 en。
// 地址：#echoes（资料库首页）、#echoes/item/<ID>、#echoes/group/<市场分组ID>、#echoes/fit（装配）。
// 选的服务器记在本机 eve-echoes-server（intl / cn），和端游的服务器（eve-server）互不影响。

let ctx = null;   // esc, formatNumber, showToast, store, copyText, closeDrawer
const $ = (id) => document.getElementById(id);
const DATA_URL = 'echoes-data.json?v=1';
const DESC_URL = 'echoes-desc.json?v=1';
const SERVER_KEY = 'eve-echoes-server';
const SERVERS = [['intl', '国际服', 'EVE Echoes'], ['cn', '国服', '无烬星河']];
const TABS = [['db', '资料库'], ['fit', '装配']];

let D = null;          // echoes-data.json
let dataP = null;
let DESC = null;
let descP = null;
const S = { server: 'intl', tab: 'db', item: 0, group: 0, q: '', open: new Set() };
let IDX = null;        // 由数据建的索引：市场分组的子分组 / 物品、搜索用的名称
let Fit = null;        // 装配页模块（echoes-fit.js），切到装配时才加载
let fitP = null;
let shared = '';       // #echoes/fit/<编码>：分享链接带来的装配，加载装配模块后导入

const esc = (s) => ctx.esc(s);
const LANG_IDX = () => (window.I18N?.lang === 'en' ? 0 : S.server === 'cn' ? 2 : 1);
const pick = (n) => { if (!Array.isArray(n)) return n || ''; const i = LANG_IDX(); return n[i] || (i === 2 ? n[1] : '') || n[0] || ''; };   // 国服缺的退回国际服中文
const itemName = (id) => pick(D.it[id]?.n) || String(id);
const catOf = (id) => Math.floor(id / 1e9);
const groupOf = (id) => Math.floor(id / 1e6);

function loadData() {
  if (!dataP) dataP = fetch(DATA_URL).then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then((d) => { D = d; buildIndex(); return d; })
    .catch((e) => { dataP = null; throw e; });
  return dataP;
}
function loadDesc() {
  if (!descP) descP = fetch(DESC_URL).then((r) => (r.ok ? r.json() : {})).then((d) => { DESC = d; return d; }).catch(() => { descP = null; return {}; });
  return descP;
}
export const preload = () => loadData();
export const data = () => D;

function buildIndex() {
  const kids = new Map();   // 市场分组 → 子分组
  const items = new Map();  // 市场分组 → 物品
  for (const [id, m] of Object.entries(D.mg)) {
    if (!kids.has(m.p)) kids.set(m.p, []);
    kids.get(m.p).push(Number(id));
  }
  for (const [id, it] of Object.entries(D.it)) {
    if (!it.mg) continue;
    if (!items.has(it.mg)) items.set(it.mg, []);
    items.get(it.mg).push(Number(id));
  }
  // 每个分组下（含子分组）的物品数，空分组不显示
  const count = new Map();
  const walk = (g) => {
    if (count.has(g)) return count.get(g);
    let n = items.get(g)?.length || 0;
    for (const k of kids.get(g) || []) n += walk(k);
    count.set(g, n);
    return n;
  };
  for (const id of Object.keys(D.mg)) walk(Number(id));
  // 技能没有市场分组：按物品分组（49 1xx …）挂一个「技能」根
  const skills = Object.keys(D.it).map(Number).filter((id) => catOf(id) === 49);
  const skillGroups = new Map();
  for (const id of skills) {
    const g = groupOf(id);
    if (!skillGroups.has(g)) skillGroups.set(g, []);
    skillGroups.get(g).push(id);
  }
  IDX = { kids, items, count, skillGroups, search: null };
}

// 搜索用：三种名称都能搜，小写
function searchIndex() {
  if (!IDX.search) IDX.search = Object.entries(D.it).filter(([id, it]) => it.mg || catOf(Number(id)) === 49)
    .map(([id, it]) => [Number(id), it.n.join('\n').toLowerCase()]);
  return IDX.search;
}

const sortByName = (ids) => ids.slice().sort((a, b) => itemName(a).localeCompare(itemName(b), 'zh'));
const mgName = (id) => pick(D.mg[id]?.n) || String(id);
const roots = () => (IDX.kids.get(0) || []).filter((g) => IDX.count.get(g)).sort((a, b) => a - b);

export function initEchoes(context) {
  ctx = context;
  const saved = ctx.store.get(SERVER_KEY);
  if (saved === 'cn' || saved === 'intl') S.server = saved;
}

function parseHash(hash) {
  const parts = String(hash || '').replace(/^#echoes\/?/, '').split('/');
  S.item = 0; S.group = 0;
  if (parts[0] === 'fit') { S.tab = 'fit'; if (parts[1]) shared = parts[1]; }
  else {
    S.tab = 'db';
    if (parts[0] === 'item' && /^\d+$/.test(parts[1] || '')) S.item = Number(parts[1]);
    if (parts[0] === 'group' && /^-?\d+$/.test(parts[1] || '')) S.group = Number(parts[1]);
  }
}
function setHash() {
  const h = S.tab === 'fit' ? '#echoes/fit' : S.item ? `#echoes/item/${S.item}` : S.group ? `#echoes/group/${S.group}` : '#echoes';
  if (location.hash !== h) history.replaceState(null, '', h);
}
function go(h) { if (location.hash !== h) location.hash = h; else { parseHash(h); render(); } }

let bound = false;
export async function showEchoes(hash) {
  parseHash(hash || location.hash);
  const main = $('echoesMain');
  if (!bound) {
    bound = true;
    main.addEventListener('click', onClick);
    main.addEventListener('change', (e) => { if (S.tab === 'fit' && Fit) Fit.onChange(e); });
    const side = $('echoesSide');
    side.addEventListener('click', onSideClick);
    side.addEventListener('toggle', (e) => {
      const d = e.target;
      if (!d.dataset?.echKey) return;
      if (d.open) { S.open.add(d.dataset.echKey); fillGroup(d); } else S.open.delete(d.dataset.echKey);
    }, true);
    let t = 0;
    $('echoesSearch').addEventListener('input', (e) => { clearTimeout(t); t = setTimeout(() => { S.q = e.target.value.trim(); renderSide(); }, 150); });
  }
  if (!D) {
    main.innerHTML = '<section class="pi-page"><div class="pi-loading"></div></section>';
    try { await loadData(); } catch (e) {
      main.innerHTML = `<section class="pi-page"><div class="empty-state"><p>读取手游数据失败：${esc(e.message)}</p></div></section>`;
      return;
    }
  }
  if (S.tab === 'fit') await loadFit();
  render();
}

function loadFit() {
  if (!fitP) fitP = import('./echoes-fit.js?v=v1').then((m) => {
    m.init({ esc, D: () => D, pick, itemName, store: ctx.store, showToast: ctx.showToast, copyText: ctx.copyText, renderSide, openDrawer: ctx.openDrawer });
    Fit = m;
    return m;
  }).catch((e) => { fitP = null; throw e; });
  return fitP.then((m) => {
    if (shared) { if (!m.importShared(shared)) ctx.showToast('分享链接里的装配读不出来', 'error'); shared = ''; }
    return m;
  });
}

function render() {
  setHash();
  renderSide();
  const main = $('echoesMain');
  main.innerHTML = `<section class="pi-page ech-page">
    <div class="pi-head ech-head"><h2>EVE 手游</h2>
      <div class="segmented ech-server" role="group" aria-label="服务器">${SERVERS.map(([k, l, sub]) => `<button type="button" data-ech-server="${k}" class="${S.server === k ? 'active' : ''}" title="${esc(sub)}">${l}</button>`).join('')}</div>
      ${S.server === 'cn' ? '<span class="ech-badge" title="国服现在用国际服的数据（属性、加成相同），名称用国服的叫法">按国际服数据</span>' : ''}
      <div class="segmented ech-tabs" role="tablist">${TABS.map(([k, l]) => `<button type="button" role="tab" data-ech-tab="${k}" class="${S.tab === k ? 'active' : ''}" aria-selected="${S.tab === k}">${l}</button>`).join('')}</div>
    </div>
    <div id="echoesBody"></div></section>`;
  const body = $('echoesBody');
  if (S.tab === 'fit') {
    if (Fit) body.innerHTML = Fit.html();
    else loadFit().then(() => { if (S.tab === 'fit') render(); }, (e) => { body.innerHTML = `<div class="empty-state"><p>装配页加载失败：${esc(e.message)}</p></div>`; });
    return;
  }
  if (S.item && D.it[S.item]) body.innerHTML = itemHtml(S.item);
  else if (S.group) body.innerHTML = groupHtml(S.group);
  else body.innerHTML = homeHtml();
  if (S.item && D.it[S.item]) fillDesc(S.item);
  $('echoesMain').closest('.kb-scroll')?.scrollTo?.(0, 0);
}

// ---------- 侧栏：市场分组树 / 搜索 ----------
const sideItem = (id) => `<button type="button" class="ind-side-item${id === S.item ? ' active' : ''}" data-ech-item="${id}"><span class="notranslate" translate="no">${esc(itemName(id))}</span></button>`;

function groupTree(g, depth) {
  const kids = (IDX.kids.get(g) || []).filter((k) => IDX.count.get(k)).sort((a, b) => a - b);
  const items = IDX.items.get(g) || [];
  return `<details class="${depth ? 'ind-side-group' : 'ind-side-cat'}" data-ech-key="${g}"${S.open.has(String(g)) ? ' open' : ''}>
    <summary><span class="notranslate" translate="no">${esc(mgName(g))}</span><small>${IDX.count.get(g)}</small></summary>
    <div class="ind-side-items">${S.open.has(String(g)) ? groupInner(g, kids, items, depth) : ''}</div></details>`;
}
function groupInner(g, kids, items, depth) {
  return kids.map((k) => groupTree(k, depth + 1)).join('') + sortByName(items).map(sideItem).join('');
}
function skillInner() {
  return [...IDX.skillGroups.entries()].sort((a, b) => a[0] - b[0]).map(([g, ids]) => `<details class="ind-side-group" data-ech-key="sg${g}"${S.open.has('sg' + g) ? ' open' : ''}>
      <summary><span class="notranslate" translate="no">${esc(pick(D.grp[g]) || g)}</span><small>${ids.length}</small></summary>
      <div class="ind-side-items">${S.open.has('sg' + g) ? sortByName(ids).map(sideItem).join('') : ''}</div></details>`).join('');
}
function skillTree() {
  const open = S.open.has('skills');
  return `<details class="ind-side-cat" data-ech-key="skills"${open ? ' open' : ''}>
    <summary>${esc(pick(D.cat[49]) || '技能')}<small>${[...IDX.skillGroups.values()].reduce((s, l) => s + l.length, 0)}</small></summary>
    <div class="ind-side-items">${open ? skillInner() : ''}</div></details>`;
}
function fillGroup(d) {
  const box = d.querySelector(':scope > .ind-side-items');
  if (!box || box.children.length) return;
  const key = d.dataset.echKey;
  if (key === 'skills') { box.innerHTML = skillInner(); return; }
  if (key.startsWith('sg')) { box.innerHTML = sortByName(IDX.skillGroups.get(Number(key.slice(2))) || []).map(sideItem).join(''); return; }
  const g = Number(key);
  const depth = d.classList.contains('ind-side-cat') ? 0 : 1;
  box.innerHTML = groupInner(g, (IDX.kids.get(g) || []).filter((k) => IDX.count.get(k)).sort((a, b) => a - b), IDX.items.get(g) || [], depth);
}

function renderSide() {
  const el = $('echoesSide');
  if (!el || !D) return;
  const q = S.q.toLowerCase();
  if (q) {
    // 名称以搜索词开头的排前面，其次名称短的
    const all = [];
    const ok = S.tab === 'fit' && Fit ? Fit.searchOk() : null;
    for (const [id, s] of searchIndex()) if (s.includes(q) && (!ok || ok(id))) all.push(id);
    const rank = (id) => { const n = itemName(id).toLowerCase(); return (n.startsWith(q) ? 0 : n.includes(q) ? 1 : 2) * 1000 + n.length; };
    const hits = all.map((id) => [rank(id), id]).sort((a, b) => a[0] - b[0]).slice(0, 200).map((x) => x[1]);
    el.innerHTML = `<div class="ind-side-section"><h4>搜索结果 <small>${all.length > 200 ? '前 200 个' : hits.length + ' 个'}</small></h4>${hits.map(sideItem).join('') || '<p class="ind-side-empty">没有匹配的物品</p>'}</div>`;
    return;
  }
  const keep = el.scrollTop;
  if (S.tab === 'fit' && Fit) {
    const f = Fit.sideFilter();
    if (f && D.mg[f.root]) {
      S.open.add(String(f.root));
      el.innerHTML = `<div class="ind-side-section"><h4>${esc(f.title)}</h4>${groupTree(f.root, 0)}</div>`;
      return;
    }
    el.innerHTML = `<div class="ind-side-section">${Fit.sideRoots().filter((g) => IDX.count.get(g)).map((g) => groupTree(g, 0)).join('')}</div>`;
    el.scrollTop = keep;
    return;
  }
  el.innerHTML = `<div class="ind-side-section">${roots().map((g) => groupTree(g, 0)).join('')}${skillTree()}</div>`;
  el.scrollTop = keep;
}

function onSideClick(e) {
  const b = e.target.closest('[data-ech-item]');
  if (!b) return;
  const id = Number(b.dataset.echItem);
  ctx.closeDrawer?.();
  if (S.tab === 'fit' && Fit) { Fit.pick(id); return; }
  go('#echoes/item/' + id);
}

function onClick(e) {
  if (S.tab === 'fit' && Fit && Fit.onClick(e)) return;
  const sv = e.target.closest('[data-ech-server]');
  if (sv) { S.server = sv.dataset.echServer; ctx.store.set(SERVER_KEY, S.server); IDX.search = null; render(); return; }
  const tb = e.target.closest('[data-ech-tab]');
  if (tb) { go(tb.dataset.echTab === 'fit' ? '#echoes/fit' : S.item ? `#echoes/item/${S.item}` : '#echoes'); return; }
  const it = e.target.closest('[data-ech-item]');
  if (it) { go('#echoes/item/' + it.dataset.echItem); return; }
  const gp = e.target.closest('[data-ech-group]');
  if (gp) { go('#echoes/group/' + gp.dataset.echGroup); return; }
  const cp = e.target.closest('[data-ech-copy]');
  if (cp) { ctx.copyText(cp.dataset.echCopy); return; }
}


// ---------- 首页 / 分组页 ----------
function homeHtml() {
  const cards = roots().map((g) => `<button type="button" class="ech-cat" data-ech-group="${g}"><b class="notranslate" translate="no">${esc(mgName(g))}</b><span>${IDX.count.get(g)}</span></button>`).join('');
  const skills = [...IDX.skillGroups.values()].reduce((s, l) => s + l.length, 0);
  return `<div class="ech-cats">${cards}<button type="button" class="ech-cat" data-ech-group="-49"><b>${esc(pick(D.cat[49]) || '技能')}</b><span>${skills}</span></button></div>`;
}

function crumbs(g) {
  const path = [];
  for (let x = g; x && D.mg[x]; x = D.mg[x].p) path.unshift(x);
  return `<nav class="ech-crumbs"><a href="#echoes">资料库</a>${path.map((x) => ` / <a href="#echoes/group/${x}" class="notranslate" translate="no">${esc(mgName(x))}</a>`).join('')}</nav>`;
}

function groupHtml(g) {
  if (g === -49) {
    const groups = [...IDX.skillGroups.entries()].sort((a, b) => a[0] - b[0]);
    return `<nav class="ech-crumbs"><a href="#echoes">资料库</a> / ${esc(pick(D.cat[49]) || '技能')}</nav>
      ${groups.map(([gid, ids]) => `<h3 class="ech-h3 notranslate" translate="no">${esc(pick(D.grp[gid]) || gid)}</h3><div class="ech-list">${sortByName(ids).map(listItem).join('')}</div>`).join('')}`;
  }
  if (!D.mg[g]) return homeHtml();
  const kids = (IDX.kids.get(g) || []).filter((k) => IDX.count.get(k)).sort((a, b) => a - b);
  const items = sortByName(IDX.items.get(g) || []);
  return `${crumbs(g)}
    ${kids.length ? `<div class="ech-cats">${kids.map((k) => `<button type="button" class="ech-cat" data-ech-group="${k}"><b class="notranslate" translate="no">${esc(mgName(k))}</b><span>${IDX.count.get(k)}</span></button>`).join('')}</div>` : ''}
    ${items.length ? `<div class="ech-list">${items.map(listItem).join('')}</div>` : ''}`;
}
const listItem = (id) => `<button type="button" class="ech-li" data-ech-item="${id}"><span class="notranslate" translate="no">${esc(itemName(id))}</span>${metaTag(id)}</button>`;
function metaTag(id) {
  const a = D.it[id]?.a || {};
  const tl = a[1], ml = a[4];
  if (tl >= 2) return `<small>T${tl}</small>`;
  if (ml) return `<small>${ml}</small>`;
  return '';
}

// ---------- 数值格式：属性的显示公式（A*100、(1-A)*100、A/1000、bool(A)…）----------
// 只认数字、A、+ - * / 括号和 bool()，自己解析，不用 eval
function evalFormula(f, A) {
  const src = String(f || 'A').replace(/\s+/g, '');
  let i = 0;
  const peek = () => src[i];
  const expr = () => { let v = term(); while (peek() === '+' || peek() === '-') { const op = src[i++]; const r = term(); v = op === '+' ? v + r : v - r; } return v; };
  const term = () => { let v = unary(); while (peek() === '*' || peek() === '/') { const op = src[i++]; const r = unary(); v = op === '*' ? v * r : v / r; } return v; };
  const unary = () => { if (peek() === '-') { i++; return -unary(); } if (peek() === '+') { i++; return unary(); } return atom(); };
  const atom = () => {
    if (src.startsWith('bool(', i)) { i += 5; const v = expr(); i++; return v ? 1 : 0; }
    if (peek() === '(') { i++; const v = expr(); i++; return v; }
    if (peek() === 'A') { i++; return A; }
    const m = /^\d+(\.\d+)?/.exec(src.slice(i));
    if (!m) throw new Error('bad formula');
    i += m[0].length;
    return Number(m[0]);
  };
  try { const v = expr(); return i === src.length ? v : A; } catch { return A; }
}
function fmtNum(v) {
  if (!Number.isFinite(v)) return '—';
  const a = Math.abs(v);
  const digits = a >= 1000 ? 0 : a >= 100 ? 1 : a >= 1 ? 2 : 4;
  return ctx.formatNumber ? Number(v.toFixed(digits)).toLocaleString('zh-CN', { maximumFractionDigits: digits }) : String(v);
}
function fmtAttr(attrId, raw) {
  const a = D.attr[attrId] || {};
  if (/^bool\(/.test(a.f || '')) return raw ? '是' : '否';
  const v = evalFormula(a.f, raw);
  const unit = pick(a.un).replace(/[.:]$/, '');
  return `${fmtNum(v)}${unit ? (unit.startsWith('%') ? unit : ' ' + unit) : ''}`;
}
const attrName = (id) => pick(D.attr[id]?.n) || D.attr[id]?.k || String(id);

// ---------- 物品详情 ----------
// 属性按 ID 段分组显示（库里没有界面分组，段落按属性 ID 的规律划分：100 段导航、160 段装配、200 段护盾…），按 SECTIONS 的顺序排
const SECTIONS = [
  [1, 99, '基本'], [160, 199, '装配'], [400, 482, '武器'], [489, 499, '武器'], [483, 488, '无人机'], [200, 229, '护盾'], [230, 259, '装甲'],
  [260, 299, '结构'], [300, 329, '电容'], [330, 399, '锁定'], [100, 159, '导航'], [580, 581, '采矿'], [619, 631, '货舱']
];
const SECTION_ORDER = [...new Set(SECTIONS.map((x) => x[2])), '其他'];
function sectionOf(id) {
  for (const [a, b, l] of SECTIONS) if (id >= a && id <= b) return l;
  return '其他';
}
const SLOT_ATTRS = [[164, '高槽'], [166, '中槽'], [168, '低槽'], [170, '战斗改装件'], [172, '工程改装件']];

function skillReqs(id, seen = new Set()) {
  const out = [];
  for (const s of D.it[id]?.pre || []) {
    const [sid, lv] = String(s).split('|').map(Number);
    if (!sid || seen.has(sid)) continue;
    seen.add(sid);
    out.push({ id: sid, lv: lv || 1, sub: skillReqs(sid, seen) });
  }
  return out;
}
function reqHtml(list) {
  return `<ul class="ech-req">${list.map((r) => `<li><a href="#echoes/item/${r.id}" class="notranslate" translate="no">${esc(itemName(r.id))}</a> <b>${r.lv} 级</b>${r.sub.length ? reqHtml(r.sub) : ''}</li>`).join('')}</ul>`;
}

function bonusHtml(it) {
  if (!it.bc?.length) return '';
  const rows = it.bc.map((code, i) => {
    const sid = it.bs?.[i] || 0;
    const mods = (D.mod[code] || []).filter((m) => m[0] !== 'self');
    if (!mods.length) return '';
    const lines = mods.map(([, range, attrId, val, , rn]) => {
      const target = rn ? pick(D.rn[rn]) : '';
      const v = fmtAttr(attrId, val);
      return `<li>${target ? `<span class="notranslate" translate="no">${esc(target)}</span> ` : ''}<span class="notranslate" translate="no">${esc(attrName(attrId))}</span> <b>${val > 0 && !v.startsWith('-') ? '+' : ''}${esc(v)}</b></li>`;
    }).join('');
    return `<div class="ech-bonus"><h4>${sid ? `<a href="#echoes/item/${sid}" class="notranslate" translate="no">${esc(itemName(sid))}</a> 每升一级` : '特有加成'}</h4><ul>${lines}</ul></div>`;
  }).join('');
  return rows ? `<div class="ech-card"><h3>加成</h3>${rows}</div>` : '';
}

function itemHtml(id) {
  const it = D.it[id];
  const cat = catOf(id);
  const a = it.a || {};
  const names = [['英文', it.n[0]], ['国际服', it.n[1]], ['国服', it.n[2]]];
  const nameChips = names.filter(([, n], i) => n && (i === 0 || n !== it.n[0])).filter((x, i, arr) => arr.findIndex((y) => y[1] === x[1]) === i)
    .map(([l, n]) => `<button type="button" class="ech-name" data-ech-copy="${esc(n)}" title="复制"><small>${l}</small><span class="notranslate" translate="no">${esc(n)}</span></button>`).join('');
  const group = pick(D.grp[groupOf(id)]);
  const slots = cat === 10 ? SLOT_ATTRS.filter(([k]) => a[k]).map(([k, l]) => `<div class="stat-card"><div class="stat-label">${l}</div><div class="stat-value">${a[k]}</div></div>`).join('') : '';
  const shown = Object.keys(a).map(Number).filter((k) => D.attr[k]?.n && D.attr[k]?.av !== 0 && a[k] !== 0 && !SLOT_ATTRS.some(([s]) => s === k)).sort((x, y) => x - y);
  const bySec = new Map(SECTION_ORDER.map((x) => [x, []]));
  for (const k of shown) bySec.get(sectionOf(k)).push(k);
  const attrs = [...bySec].filter(([, ks]) => ks.length).map(([s, ks]) => `<div class="ech-card"><h3>${s}</h3><table class="pi-table ech-attrs"><tbody>${ks.map((k) => `<tr><td class="notranslate" translate="no">${esc(attrName(k))}</td><td class="num">${esc(fmtAttr(k, a[k]))}</td></tr>`).join('')}</tbody></table></div>`).join('');
  const reqs = skillReqs(id);
  const bp = Object.entries(D.it).find(([, x]) => x.prod === id)?.[0];
  return `${it.mg ? crumbs(it.mg) : `<nav class="ech-crumbs"><a href="#echoes">资料库</a></nav>`}
    <div class="ech-title"><h3 class="notranslate" translate="no">${esc(itemName(id))}</h3><span class="ech-sub notranslate" translate="no">${esc(group || '')}${group && pick(D.cat[cat]) ? ' · ' : ''}${esc(pick(D.cat[cat]) || '')}</span></div>
    <div class="ech-names">${nameChips}</div>
    <p class="ech-desc" id="echDesc" hidden></p>
    ${slots ? `<div class="stats-grid ech-slots">${slots}</div>` : ''}
    <div class="ech-grid">
      ${bonusHtml(it)}
      ${reqs.length ? `<div class="ech-card"><h3>技能要求</h3>${reqHtml(reqs)}</div>` : ''}
      ${it.prod && D.it[it.prod] ? `<div class="ech-card"><h3>产品</h3><a href="#echoes/item/${it.prod}" class="notranslate" translate="no">${esc(itemName(it.prod))}</a></div>` : ''}
      ${bp ? `<div class="ech-card"><h3>蓝图</h3><a href="#echoes/item/${bp}" class="notranslate" translate="no">${esc(itemName(Number(bp)))}</a></div>` : ''}
      ${attrs}
    </div>`;
}

async function fillDesc(id) {
  const d = await loadDesc();
  const el = $('echDesc');
  if (!el || S.item !== id) return;
  const t = pick(d[id]);
  if (!t) return;
  el.textContent = t.replace(/<[^>]+>/g, '');
  el.classList.add('notranslate');
  el.setAttribute('translate', 'no');
  el.hidden = false;
}

export { S as state, pick, itemName, fmtAttr, attrName, evalFormula };
