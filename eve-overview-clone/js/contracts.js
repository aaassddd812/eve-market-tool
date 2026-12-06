// ===== 合同中心 =====
// 公开合同：击杀记录服务的公开合同存档（/api/kb/contracts，国服带 server=）。宁静服由 EVE Ref 每 30 分钟抓一次全服公开合同，
//   晨曦 / 曙光由服务自己每 30 分钟按星域读一遍网易 ESI（从接入那天起收录；玩家建筑里的合同只知道星域），服务逐份比对：
//   在售 = 最新快照里还在；推测成交 = 到期前消失（物品交换 / 快递为被接，拍卖为一口价；发起人手动删除也会这样，无法区分）或拍卖到期有出价；
//   过期 = 到期后消失且没人出价；撤单重发 = 同一发起人在同一份快照里发了物品完全相同的新合同。
// 我的合同（绑定 ESI）：个人 /characters/{id}/contracts/，军团 /corporations/{id}/contracts/（「军团合同」权限）。
//   ESI 没有联盟合同接口，「联盟」列出的是这两处里可见范围为联盟的合同（指派给联盟、但自己与军团都不是发起方 / 接受方的合同读不到）。
//   军团接口也会返回给联盟的合同（可见范围为联盟，或「私人」合同指派给自己的联盟），这些只归「联盟」，不在「军团」里重复。
//   我的合同和公开合同显示同样的列（主物品、类型、地点与发起人、价格、估值与价格占估值的比例、体积、时间）：物品在后台逐份读（见 loadParts）。

import * as ST from './standings.js?v=v6';

let ctx;   // esc, formatISK, formatPrice, formatNumber, fetchESI, resolveTypeNames, resolveNames, resolveStructures, officialName, locationName, loadNpcNames,
           // valuation, valuationCard, store, game, regions, marketRegions, loadMarketRegions, getTypeIndex, archive, esiAuthFetch, esiAuthFetchPaged,
           // hasEsiToken, tokenInfo, hasScopeGroup, scopeNeededHtml, openEsiBind, icon
const PAGE = 50;
const KEY = 'eve-contracts-page';
const PUBLIC_TABS = [['open', '在售'], ['done', '推测成交'], ['expired', '已过期'], ['repost', '撤单重发']];
const MY_TABS = [['me', '个人'], ['corp', '军团'], ['alliance', '联盟']];
const TYPE_ZH = { item_exchange: '物品交换', auction: '拍卖', courier: '快递', loan: '租借', unknown: '未知' };
const STATUS_ZH = { open: '在售', done: '推测成交', expired: '已过期', repost: '撤单重发' };
const ESI_STATUS_ZH = {
  outstanding: '待接受', in_progress: '进行中', finished_issuer: '已完成', finished_contractor: '已完成', finished: '已完成',
  cancelled: '已取消', rejected: '已拒绝', failed: '已失败', deleted: '已删除', reversed: '已撤销'
};
const AVAIL_ZH = { public: '公开', personal: '私人', corporation: '军团', alliance: '联盟' };
const SORTS = {
  open: [['issued', '最新发布'], ['expires', '即将到期'], ['price', '价格'], ['value', '估值'], ['ratio', '价格 ÷ 估值']],
  ended: [['ended', '最近结束'], ['price', '价格'], ['value', '估值'], ['ratio', '价格 ÷ 估值']]
};
const S = {
  tab: 'open', type: '', regions: [], favRegions: [], rpOpen: false, rpQ: '', q: '', item: '', itemIds: null, sort: '', order: 'desc',
  list: [], total: 0, counts: {}, snapshot: null, sold: null, loading: false, error: null, seq: 0,
  esi: new Map(),            // 'me' / 'corp' -> { list } | { error } | { scope: true }
  me: null,                  // { id, corp, alliance }
  gen: 0,                    // 换角色时 +1：上个角色还没读完的合同不再写进来
  names: new Map(), types: new Map(), detail: null
};
const $ = (id) => document.getElementById(id);
const esc = (s) => ctx.esc(s);
// 合同标题里常带 HTML 实体（&gt; 等），先还原再转义
const unent = (s) => String(s || '').replace(/&(lt|gt|amp|quot|#39);/g, (m, k) => ({ lt: '<', gt: '>', amp: '&', quot: '"', '#39': "'" })[k]);

export function initContracts(context) {
  ctx = context;
  const saved = ctx.store.getJSON(KEY, {});
  if (PUBLIC_TABS.some(([k]) => k === saved.tab) || MY_TABS.some(([k]) => k === saved.tab)) S.tab = saved.tab;
  S.type = saved.type || '';
  // 星域可多选（空 = 全部星域）；旧版存的是单个 region
  S.regions = (Array.isArray(saved.regions) ? saved.regions : saved.region ? [saved.region] : []).map(Number).filter(Boolean);
  S.favRegions = (Array.isArray(saved.fav) ? saved.fav : []).map(Number).filter(Boolean);
  if (!ctx.archive && isPublic()) S.tab = 'me';
  ST.onStandings(renderBody);   // 发起人声望查到后重画
  // 换了角色（顶栏或个人中心）：清掉上个角色的「我的合同」和物品缓存，正在看的话按新角色重读
  window.addEventListener('eve-account-change', () => {
    S.gen++;
    S.esi.clear();
    S.me = null;
    P.got.clear(); P.wait.clear(); P.stop.clear(); P.busy = ''; P.run++;
    if (!isPublic()) renderBody();
  });
}
const save = () => ctx.store.setJSON(KEY, { tab: S.tab, type: S.type, regions: S.regions, fav: S.favRegions });
const isPublic = (tab = S.tab) => PUBLIC_TABS.some(([k]) => k === tab);
const srvQs = (sep) => (ctx.server && ctx.server !== 'tq' ? sep + 'server=' + ctx.server : '');

// ---------------- 小工具
function ago(iso) {
  if (!iso) return '—';
  const s = (Date.now() - new Date(iso)) / 1000;
  if (s < 0) return left(iso);
  if (s < 3600) return Math.max(1, Math.round(s / 60)) + ' 分钟前';
  if (s < 86400) return Math.round(s / 3600) + ' 小时前';
  return Math.round(s / 86400) + ' 天前';
}
function left(iso) {
  const ms = new Date(iso) - Date.now();
  if (ms <= 0) return '已到期';
  const h = Math.floor(ms / 3600e3), d = Math.floor(h / 24);
  return d ? `剩 ${d} 天` : h ? `剩 ${h} 小时` : `剩 ${Math.max(1, Math.round(ms / 60e3))} 分钟`;
}
const fmtTime = (iso) => (iso ? new Date(iso).toLocaleString('zh-CN', { hour12: false, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
const typeName = (id) => S.types.get(id) || ctx.typeName?.(id) || 'Type ' + id;
const nameOf = (id) => S.names.get(id) || (id ? '#' + id : '—');
// 位置名：曙光重新排布过，部分空间站不在官方中文表里（显示「位置 #ID」），这些和发起人一起向 ESI 查名称（fillNames）
function locName(id) {
  const n = ctx.locationName(id);
  if (/^位置 #/.test(n)) { const e = S.names.get(Number(id)); if (e && !e.startsWith('#')) return e; }
  return n;
}
const unnamedLocs = (list) => list.flatMap((c) => [c.location_id ?? c.start_location_id, c.end_location_id]).filter((id) => id && id < 1e12 && !ctx.officialName(id));
function place(c) {
  const loc = c.location_id ?? c.start_location_id;
  const n = loc ? locName(loc) : '';
  if (n && !/^\d+$/.test(n) && !n.startsWith('#') && !/^(建筑|位置) ?\d+/.test(n)) return n;
  if (c.system_id) return (ctx.officialName(c.system_id) || '星系 ' + c.system_id) + ' · 玩家建筑';
  // 国服存档：玩家建筑里的合同 ESI 只给星域
  return c.region_id && loc > 1e12 ? (ctx.officialName(c.region_id) || '星域 ' + c.region_id) + ' · 玩家建筑' : (n || '—');
}
// 价格列：物品交换为价格（收购合同为报酬）；拍卖为最高出价 / 起拍价；快递为报酬
function priceOf(c) {
  if (c.status === 'done' && c.final != null) return c.final;
  if (c.type === 'courier') return c.reward;
  if (c.type === 'auction') return c.top_bid || c.price;
  return c.price || c.reward;
}

async function fillNames(ids) {
  const todo = [...new Set(ids.filter((id) => id && !S.names.has(id)))];
  if (!todo.length) return false;
  try {
    const { names } = await ctx.resolveNames(todo);
    for (const [k, v] of names) S.names.set(k, v);
  } catch { /* 名称读不到时显示 ID */ }
  todo.forEach((id) => { if (!S.names.has(id)) S.names.set(id, '#' + id); });
  return true;
}
async function fillTypes(ids) {
  const todo = [...new Set(ids.filter((id) => id && !S.types.has(id)))];
  if (!todo.length) return false;
  try {
    const m = await ctx.resolveTypeNames(todo);
    for (const [k, v] of m) S.types.set(Number(k), v);
  } catch { /* 显示 Type ID */ }
  return true;
}

// ---------------- 物品搜索：按市场目录名称匹配（完全相同优先，否则最多 50 种包含关键字的物品）
async function matchItems(text) {
  const q = text.trim().toLowerCase();
  if (!q) return null;
  const index = await ctx.getTypeIndex();
  const exact = [], part = [];
  for (const [id, { type }] of index || []) {
    const n = String(type.name || '').toLowerCase();
    if (n === q) exact.push(id);
    else if (n.includes(q)) part.push(id);
  }
  return exact.length ? exact : part.slice(0, 50);
}

// ---------------- 公开合同存档
async function loadPublic(more) {
  const seq = ++S.seq;
  S.loading = true; S.error = null;
  if (!more) { S.list = []; S.total = 0; S.sold = null; }
  renderBody();
  const p = new URLSearchParams({ status: S.tab, limit: PAGE, offset: more ? S.list.length : 0 });
  if (S.type) p.set('type', S.type);
  if (S.regions.length) p.set('region', S.regions.join(','));
  if (S.q) p.set('q', S.q);
  if (S.itemIds) p.set('item', S.itemIds.join(','));
  if (S.sort) p.set('sort', S.sort);
  if (S.order === 'asc') p.set('order', 'asc');
  try {
    if (S.itemIds && !S.itemIds.length) throw new Error('没有找到名称包含「' + S.item + '」的物品');
    if (ctx.server && ctx.server !== 'tq') p.set('server', ctx.server);
    const r = await fetch('/api/kb/contracts?' + p);
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || 'HTTP ' + r.status);
    if (seq !== S.seq) return;
    S.list = more ? S.list.concat(data.list) : data.list;
    S.total = data.total; S.counts = data.counts || {}; S.snapshot = data.snapshot; S.sold = data.sold || null;
    const ids = data.list.flatMap((c) => (c.items || []).map((i) => i[0]).concat(c.main_type || []));
    await Promise.all([fillTypes(ids), ctx.loadNpcNames?.()]);
    fillNames(data.list.map((c) => c.issuer_id).concat(unnamedLocs(data.list))).then((changed) => { if (changed && seq === S.seq) renderBody(); });
  } catch (error) {
    if (seq !== S.seq) return;
    S.error = error.message;
  }
  S.loading = false;
  renderTabs();
  renderBody();
}

// 物品列：items 为 [[物品, 数量, 是否提供], …]（公开合同存档的格式；我的合同由 ESI 物品换算），main_type 为价值最高的提供物品
function itemsSummary(c) {
  const given = (c.items || []).filter((i) => i[2]);
  const main = c.main_type || given[0]?.[0];
  if (c.type === 'courier') return { main: null, text: '快递合同', sub: c.title || '', courier: true };
  if (!main) {
    // 我的合同物品还没读到（或读不到）：先显示合同标题
    if (!c.items) return { main: null, text: c.title ? unent(c.title) : '（无标题）', own: Boolean(c.title), sub: '' };
    const want = c.items.filter((i) => !i[2]);
    return want.length ? { main: want[0][0], text: '收购 ' + typeName(want[0][0]), sub: c.title } : { main: null, text: '（无物品）', sub: c.title };
  }
  const qty = given.find((i) => i[0] === main)?.[1] || 1;
  const kinds = c.n_items || given.length;
  return { main, text: typeName(main) + (qty > 1 ? ' ×' + ctx.formatNumber(qty) : ''), more: kinds > 1 ? kinds : 0, sub: c.title || '' };
}
const volText = (v) => (v ? ctx.formatNumber(v >= 10 ? Math.round(v) : +v.toFixed(2)) + ' m³' : '');
// 价格 ÷ 估值的小标签：≤ 90% 绿，≥ 120% 红
function ratioTag(price, value, title) {
  const r = value && price ? price / value : null;
  return r == null ? '' : `<span class="ct-ratio ${r <= 0.9 ? 'up' : r >= 1.2 ? 'down' : ''}" title="${esc(title)}">${r >= 10 ? '≥10×' : Math.round(r * 100) + '%'}</span>`;
}
// 公开合同和我的合同共用一行：物品 / 类型 / 地点与发起人 / 价格 / 估值 / 体积 / 时间
function rowHtml(c, o) {
  const { formatISK } = ctx;
  const it = itemsSummary(c);
  const typePill = `<span class="pill ct-type-${c.type}">${esc(TYPE_ZH[c.type] || c.type)}</span>`;
  const vol = volText(c.volume);
  const subs = [it.more ? `<span>等 ${it.more} 项</span>` : '', it.sub ? `<span translate="no">${esc(unent(it.sub))}</span>` : ''].filter(Boolean);
  const value = c.type === 'courier' ? '<span class="muted-cell">—</span>'
    : o.value === undefined ? '<span class="muted-cell" title="正在读取合同物品">…</span>'
      : (o.value ? formatISK(o.value) : '—') + ratioTag(o.price, o.value, o.valueTip) + (o.valueSub ? `<span class="cell-sub">${esc(o.valueSub)}</span>` : '');
  return `<tr class="ct-row" ${o.attr} tabindex="0">
      <td><div class="ct-item">${it.main ? `<img src="${ctx.icon(it.main)}" data-item-pop="${it.main}" onerror="if(!this.dataset.bp){this.dataset.bp=1;this.src=this.src.replace('/icon','/bp')}" alt="" width="32" height="32" loading="lazy">` : '<span class="ct-noimg"></span>'}
        <span><b${it.own ? ' translate="no"' : ''}>${esc(it.text)}</b><span class="ct-show-sm">${typePill}${o.status ? ' ' + o.status : ''}</span>${it.courier && vol ? `<span class="cell-sub ct-show-sm">${vol}</span>` : ''}${subs.length ? `<span class="cell-sub">${subs.join(' · ')}</span>` : ''}</span></div></td>
      <td class="ct-hide-sm">${typePill}${o.status ? ' ' + o.status : ''}</td>
      <td class="ct-hide-sm">${o.place}</td>
      <td class="num"><strong>${o.price ? formatISK(o.price) : '—'}</strong>${o.priceSub ? `<span class="cell-sub">${esc(o.priceSub)}</span>` : ''}${c.type !== 'courier' && o.value ? `<span class="cell-sub ct-show-sm ct-val-sm"><span>估值</span> ${formatISK(o.value)}${ratioTag(o.price, o.value, o.valueTip)}</span>` : ''}</td>
      <td class="num ct-hide-sm">${value}</td>
      <td class="num ct-hide-sm">${vol || '<span class="muted-cell">—</span>'}</td>
      <td class="ct-time">${o.time}</td>
    </tr>`;
}

function publicRows() {
  const { formatISK } = ctx;
  return S.list.map((c) => {
    const price = priceOf(c);
    const priceSub = c.type === 'courier' ? '抵押 ' + formatISK(c.collateral)
      : c.type === 'auction' ? (c.status === 'done' ? (c.final === c.buyout ? '一口价' : '最高出价') : c.top_bid ? `${c.bids} 次出价` : '起拍价') + (c.buyout && c.status !== 'done' ? ' · 一口价 ' + formatISK(c.buyout) : '')
      : !c.price && c.reward ? '收购报酬' : '';
    const time = c.status === 'open' ? `<span>${esc(ago(c.issued))}</span><span class="cell-sub">${esc(left(c.expires))}</span>`
      : `<span>${esc(ago(c.ended))}</span><span class="cell-sub"><span>发布于</span> <span>${esc(ago(c.issued))}</span></span>`;
    return rowHtml(c, {
      attr: `data-ct="${c.contract_id}"`, price, priceSub, time, value: c.value || 0, valueTip: `价格为估值（${ctx.server === 'infinity' ? '索巴色基' : '吉他'}中间价）的百分比`,
      status: S.tab !== c.status ? `<span class="pill">${esc(STATUS_ZH[c.status] || c.status)}</span>` : '',
      place: `<span>${esc(place(c))}</span><span class="cell-sub">${ST.badge(ST.entById(c.issuer_id))}${esc(nameOf(c.issuer_id))}${c.for_corp ? ' · <span>军团</span>' : ''}</span>`
    });
  }).join('');
}

function soldHtml() {
  const s = S.sold;
  if (!s) return '';
  const { formatISK, formatPrice } = ctx;
  return `<div class="ct-sold"><img src="${ctx.icon(s.type_id)}" data-item-pop="${s.type_id}" onerror="if(!this.dataset.bp){this.dataset.bp=1;this.src=this.src.replace('/icon','/bp')}" alt="" width="32" height="32">
    <div><b>${esc(typeName(s.type_id))}</b><span title="只统计单一物品的合同">近 ${s.days} 天推测成交 ${s.count} 份</span></div>
    <div class="ct-sold-num"><span>单价中位数</span><b>${formatPrice(s.median)} ISK</b><small>${formatISK(s.min)} – ${formatISK(s.max)}</small></div></div>`;
}

// ---------------- 我的合同（ESI）
async function myInfo() {
  const token = ctx.tokenInfo();
  if (!token?.character_id) return null;
  if (S.me?.id === token.character_id) return S.me;
  const ch = await ctx.esiAuthFetch(`/characters/${token.character_id}/`);
  S.me = { id: token.character_id, corp: ch.corporation_id, alliance: ch.alliance_id || null };
  return S.me;
}
async function loadEsi(kind, force) {
  if (!force && S.esi.has(kind)) return;
  S.esi.set(kind, { loading: true });
  renderBody();
  const gen = S.gen;
  const put = (v) => { if (gen === S.gen) S.esi.set(kind, v); };
  try {
    const me = await myInfo();
    let list;
    if (kind === 'corp' || kind === 'alliance') {
      const out = [];
      const mine = await ctx.esiAuthFetchPaged(`/characters/${me.id}/contracts/`).catch(() => []);
      mine.forEach((c) => out.push({ ...c, _src: 'me' }));
      if (ctx.hasScopeGroup('corpContracts')) {
        const corp = await ctx.esiAuthFetchPaged(`/corporations/${me.corp}/contracts/`);
        corp.forEach((c) => { if (!out.some((x) => x.contract_id === c.contract_id)) out.push({ ...c, _src: 'corp' }); });
      } else if (kind === 'corp') {
        put({ scope: true });
        renderBody();
        return;
      }
      const ally = (c) => c.availability === 'alliance' || (me.alliance && c.assignee_id === me.alliance);
      list = kind === 'corp' ? out.filter((c) => !ally(c) && (c._src === 'corp' || c.availability === 'corporation' || c.issuer_corporation_id === me.corp && c.for_corporation))
        : out.filter(ally);
    } else {
      list = (await ctx.esiAuthFetchPaged(`/characters/${me.id}/contracts/`)).map((c) => ({ ...c, _src: 'me' }));
    }
    list.sort((a, b) => new Date(b.date_issued) - new Date(a.date_issued));
    put({ list });
    await Promise.all([fillNames(list.flatMap((c) => [c.issuer_id, c.acceptor_id, c.assignee_id])), ctx.loadNpcNames?.()]);
    await fillNames(unnamedLocs(list));
    const structs = [...new Set(list.map((c) => c.start_location_id).filter((id) => id > 1e12))];
    if (structs.length) ctx.resolveStructures(structs).then(() => renderBody()).catch(() => {});
  } catch (error) {
    put({ error: error.status === 403 ? '没有「军团合同」权限' : error.message });
  }
  renderBody();
}

function esiStatus(c) {
  if (c.status === 'outstanding' && c.date_expired && new Date(c.date_expired) < new Date()) return ['expired', '已过期'];
  return [c.status, ESI_STATUS_ZH[c.status] || c.status];
}
// ---------------- 我的合同的物品与估值
// ESI 合同列表不带物品，每份合同单独读 /contracts/{id}/items/（拍卖再读出价）。列表打开后在后台读：每批 20 份、4 个并发，
// 读完一批就按估值来源的价格算估值、重画列表；连续 3 份读失败（多半是权限或合同已不存在）就停下，免得一串 4xx。
// 估值和公开合同同一口径：提供物品按中间价（（最低卖价 + 最高收价）÷ 2；卖价是收价 10 倍以上时用成交中位价，只有一边时用那一边）
const P = { got: new Map(), wait: new Map(), run: 0, busy: '', stop: new Set(), region: 0 };   // got：合同 ID -> { items, bids } | { error }
const partsOk = (c) => (c.type === 'item_exchange' || c.type === 'auction') && c.status !== 'deleted';
const esiPath = (c, me) => `${c._src === 'corp' ? `/corporations/${me.corp}` : `/characters/${me.id}`}/contracts/${c.contract_id}`;
function fetchParts(c) {
  const id = c.contract_id;
  if (P.got.has(id)) return Promise.resolve(P.got.get(id));
  if (P.wait.has(id)) return P.wait.get(id);
  const p = (async () => {
    try {
      const me = await myInfo();
      const base = esiPath(c, me);
      const [items, bids] = await Promise.all([
        c.type === 'courier' ? [] : ctx.esiAuthFetch(base + '/items/').then((x) => x || []),
        c.type === 'auction' ? ctx.esiAuthFetch(base + '/bids/').then((x) => x || []).catch(() => null) : null
      ]);
      P.got.set(id, { items: items.map((i) => ({ ...i, is_blueprint_copy: i.raw_quantity === -2 })), bids });
    } catch (error) {
      P.got.set(id, { error: error.message });
    }
    P.wait.delete(id);
    return P.got.get(id);
  })();
  P.wait.set(id, p);
  return p;
}
// 单价（估值来源的交易中心）：见上面的口径说明
function unitPrice(id) {
  const p = P.price?.(id);
  if (!p) return 0;
  if (p.sell != null && p.buy != null) return p.sell > p.buy * 10 && p.mid != null ? p.mid : (p.sell + p.buy) / 2;
  return p.sell ?? p.buy ?? p.mid ?? 0;
}
async function priceParts(list) {
  const items = list.flatMap((c) => P.got.get(c.contract_id)?.items || []);
  if (!items.length) return;
  await fillTypes(items.map((i) => i.type_id));
  const v = await ctx.valuation.items(items).catch(() => null);
  if (v) { P.price = v.price; P.region = v.region.id; P.hub = v.region.hub.name; }
}
async function loadParts(kind) {
  const run = ++P.run;
  P.busy = kind;
  const live = () => run === P.run && S.tab === kind && Boolean($('ctBody')?.isConnected);
  const todo = (S.esi.get(kind)?.list || []).filter((c) => partsOk(c) && !P.got.has(c.contract_id));
  // 估值来源换过：已读到的物品按新来源重新取价
  if (P.region && P.region !== ctx.valuation.region().id) { P.region = ctx.valuation.region().id; await priceParts(S.esi.get(kind)?.list || []); }
  let fails = 0;
  for (let i = 0; i < todo.length && live() && fails < 3; i += 20) {
    const batch = todo.slice(i, i + 20);
    let cur = 0;
    const worker = async () => {
      while (cur < batch.length && live() && fails < 3) fails = (await fetchParts(batch[cur++])).error ? fails + 1 : 0;
    };
    await Promise.all(Array.from({ length: 4 }, worker));
    if (live()) await priceParts(batch);
    if (live()) renderBody();
  }
  if (fails >= 3 && run === P.run) P.stop.add(kind);
  if (run === P.run) { P.busy = ''; if (live()) renderBody(); }
}
// ESI 合同的价格与估值（列表和排序共用）：value 为 undefined = 物品还在读
function esiCalc(c) {
  const got = P.got.get(c.contract_id);
  const items = got?.items?.map((i) => [i.type_id, i.quantity, i.is_included, i.is_blueprint_copy]);
  const val = (list) => list.reduce((s, [t, q, , bpc]) => s + (bpc ? 0 : unitPrice(t) * q), 0);
  const given = (items || []).filter((i) => i[2]), want = (items || []).filter((i) => !i[2]);
  // 主物品：价值最高的提供物品（价格还没读到时取第一件）
  const main = given.reduce((best, i) => (!best || unitPrice(i[0]) * i[1] > unitPrice(best[0]) * best[1] ? i : best), null)?.[0];
  const top = got?.bids?.length ? Math.max(...got.bids.map((b) => b.amount)) : 0;
  const price = c.type === 'courier' ? c.reward : c.type === 'auction' ? top || c.price : c.price || c.reward;
  // 估值：提供物品；只索取物品（收购合同）时为索取物品的估值。undefined = 还在读
  const priced = P.price && items;
  let value, valueSub = '';
  if (c.type !== 'courier') {
    if (!got) value = partsOk(c) && !P.stop.has(S.tab) ? undefined : 0;
    else if (got.error) value = 0;
    else if (!priced) value = undefined;
    else if (given.length) value = val(given);
    else if (want.length) { value = val(want); valueSub = '索取物品'; }
    else value = 0;
  }
  return { got, items, given, main, top, price, value, valueSub };
}
// ESI 合同 -> 和公开合同同样的一行
function esiRow(c, d = esiCalc(c)) {
  const { formatISK } = ctx;
  const [st, label] = esiStatus(c);
  const { got, items, given, main, top, price, value, valueSub } = d;
  const priceSub = c.type === 'courier' ? '抵押 ' + formatISK(c.collateral)
    : c.type === 'auction' ? (top ? `${got.bids.length} 次出价` : '起拍价') + (c.buyout ? ' · 一口价 ' + formatISK(c.buyout) : '')
      : !c.price && c.reward ? '收购报酬' : '';
  const end = c.type === 'courier' && c.end_location_id && c.end_location_id !== c.start_location_id ? c.end_location_id : null;
  return rowHtml({ type: c.type, title: c.title, volume: c.volume, items, main_type: main, n_items: given.length }, {
    attr: `data-ct-esi="${c.contract_id}"`, price, priceSub, value, valueSub,
    valueTip: `价格为估值（${P.hub || '吉他'}中间价）的百分比`,
    status: `<span class="pill status-${st}">${esc(label)}</span>`,
    place: `<span>${esc(locName(c.start_location_id))}</span>${end ? `<span class="cell-sub">→ ${esc(locName(end))}</span>` : ''}`
      + `<span class="cell-sub">${ST.badge(ST.entById(c.issuer_id))}${esc(nameOf(c.issuer_id))}${c.for_corporation ? ' · <span>代表军团</span>' : ''} · <span>${esc(AVAIL_ZH[c.availability] || c.availability)}</span>${c.assignee_id && c.availability !== 'public' ? ' → ' + esc(nameOf(c.assignee_id)) : ''}</span>`,
    time: `<span>${esc(ago(c.date_issued))}</span><span class="cell-sub">${c.status === 'outstanding' ? esc(left(c.date_expired)) : esc(fmtTime(c.date_completed || c.date_accepted || c.date_expired))}</span>`
  });
}
// 我的合同也能按物品筛选、排序（和公开合同同样的选项；没有值的排在最后）。物品在后台逐份读，读到一批筛一批
function esiRows(list) {
  const q = S.q.toLowerCase();
  const ids = S.itemIds && new Set(S.itemIds);
  const hasItem = (c) => P.got.get(c.contract_id)?.items?.some((i) => i.is_included && ids.has(i.type_id));
  const rows = list.filter((c) => (!S.type || c.type === S.type) && (!q || (c.title || '').toLowerCase().includes(q)) && (!ids || hasItem(c)))
    .map((c) => ({ c, d: esiCalc(c) }));
  const sort = S.sort || 'issued';
  const key = ({ c, d }) => {
    const v = sort === 'issued' ? Date.parse(c.date_issued) : sort === 'expires' ? Date.parse(c.date_expired)
      : sort === 'price' ? d.price : sort === 'value' ? d.value || null : d.value && d.price ? d.price / d.value : null;
    return Number.isFinite(v) ? v : null;
  };
  const dir = S.order === 'asc' ? 1 : -1;
  rows.forEach((r) => { r.k = key(r); });
  rows.sort((a, b) => (a.k == null) - (b.k == null) || (a.k == null ? 0 : (a.k - b.k) * dir) || b.c.contract_id - a.c.contract_id);
  return rows.map(({ c, d }) => esiRow(c, d)).join('');
}

// ---------------- 页面
function renderTabs() {
  const box = $('ctTabs');
  if (!box) return;
  const n = (k) => (S.counts[k] != null ? ` <small>${ctx.formatNumber(S.counts[k])}</small>` : '');
  box.innerHTML = `<div class="segmented ct-tabs" role="tablist" aria-label="公开合同">${PUBLIC_TABS.map(([k, l]) => `<button type="button" role="tab" data-ct-tab="${k}" class="${S.tab === k ? 'active' : ''}"${ctx.archive ? '' : ' disabled'}>${esc(l)}${n(k)}</button>`).join('')}</div>
    <div class="segmented ct-tabs" role="tablist" aria-label="我的合同">${MY_TABS.map(([k, l]) => `<button type="button" role="tab" data-ct-tab="${k}" class="${S.tab === k ? 'active' : ''}">${esc(l)}</button>`).join('')}</div>`;
}

// ---------------- 星域：能搜索、能收藏、能多选（合同在任一选中的星域就显示；一个不选 = 全部星域）
const STAR = '<svg viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>';
const sep = () => (window.I18N?.lang === 'en' ? ', ' : '、');
// 全部星域（交易中心星域在前），名称用地图数据里的（英文界面已换成英文名）
function regionList() {
  const all = ctx.marketRegions() || [];
  const byId = new Map(all.map((r) => [r.id, r.name]));
  const hubs = ctx.regions.map((r) => ({ id: r.id, name: byId.get(r.id) || (window.I18N?.lang === 'en' ? r.en : r.name) || r.name }));
  return { hubs, others: all.filter((r) => !ctx.regions.some((h) => h.id === r.id)) };
}
function regionName(id) {
  const { hubs, others } = regionList();
  return (hubs.find((r) => r.id === id) || others.find((r) => r.id === id))?.name || String(id);
}
function regionLabel() {
  const n = S.regions.length;
  if (!n) return '全部星域';
  if (n <= 2) return S.regions.map(regionName).join(sep());
  return `${regionName(S.regions[0])} 等 ${n} 个星域`;
}
function regionRows() {
  const { hubs, others } = regionList();
  const q = S.rpQ.trim().toLowerCase();
  const fav = new Set(S.favRegions), on = new Set(S.regions);
  const row = (r) => `<div class="ct-rp-row${on.has(r.id) ? ' on' : ''}"><button type="button" class="ct-rp-pick" data-ct-rp-pick="${r.id}" aria-pressed="${on.has(r.id)}"><i class="ct-rp-check"></i><span>${esc(r.name)}</span></button>` +
    `<button type="button" class="ct-rp-star${fav.has(r.id) ? ' on' : ''}" data-ct-rp-fav="${r.id}" title="${fav.has(r.id) ? '取消收藏' : '收藏星域'}" aria-pressed="${fav.has(r.id)}" aria-label="收藏星域">${STAR}</button></div>`;
  const group = (title, list, extra = '') => (list.length ? `<div class="ct-rp-group"><div class="ct-rp-title"><span>${title}</span>${extra}</div>${list.map(row).join('')}</div>` : '');
  if (q) {
    const hit = [...hubs, ...others].filter((r) => r.name.toLowerCase().includes(q));
    return hit.length ? group('搜索结果', hit) : '<p class="ct-rp-empty">没有匹配的星域</p>';
  }
  const favList = S.favRegions.map((id) => hubs.find((r) => r.id === id) || others.find((r) => r.id === id)).filter(Boolean);
  return group('收藏的星域', favList, favList.length > 1 ? '<button type="button" class="link-btn" data-ct-rp-favall>全选</button>' : '') + group('交易中心星域', hubs) + group('其他星域', others);
}
function regionPicker() {
  return `<div class="ct-rp">
    <button type="button" class="region-select ct-rp-btn" data-ct-rp aria-haspopup="true" aria-expanded="${S.rpOpen}" aria-label="星域"><span>${esc(regionLabel())}</span></button>
    ${S.rpOpen ? `<div class="ct-rp-pop" role="dialog" aria-label="星域">
      <div class="ct-rp-top"><input type="search" class="cr-input" data-ct-rp-q placeholder="搜索星域" value="${esc(S.rpQ)}" autocomplete="off" spellcheck="false" aria-label="搜索星域">
        <button type="button" class="btn btn-ghost btn-sm" data-ct-rp-clear${S.regions.length ? '' : ' disabled'}>全部星域</button></div>
      <div class="ct-rp-list">${regionRows()}</div></div>` : ''}
  </div>`;
}
// 只重画按钮文字和列表，搜索框保持焦点
function refreshPicker() {
  const btn = document.querySelector('[data-ct-rp] span');
  if (btn) btn.textContent = regionLabel();
  const list = document.querySelector('.ct-rp-list');
  if (list) list.innerHTML = regionRows();
  const clr = document.querySelector('[data-ct-rp-clear]');
  if (clr) clr.disabled = !S.regions.length;
}
// 弹出框超出屏幕右边（手机上按钮靠右时）就往左挪，留 16px 边距
function placePop() {
  const pop = document.querySelector('.ct-rp-pop');
  if (!pop) return;
  pop.style.left = '';
  const r = pop.getBoundingClientRect(), over = r.right - (document.documentElement.clientWidth - 16);
  if (over > 0) pop.style.left = -Math.min(over, Math.max(0, r.left - 16)) + 'px';
}
function closePicker() {
  if (!S.rpOpen) return;
  S.rpOpen = false; S.rpQ = '';
  document.querySelector('.ct-rp-pop')?.remove();
  document.querySelector('[data-ct-rp]')?.setAttribute('aria-expanded', 'false');
}
let rpTimer = 0;
function setRegions(list) {
  S.regions = list;
  save(); refreshPicker();
  clearTimeout(rpTimer);
  rpTimer = setTimeout(loadPublic, 400);   // 连着勾几个星域只查一次
}

function renderFilters() {
  const box = $('ctFilters');
  if (!box) return;
  const pub = isPublic();
  const sorts = SORTS[S.tab === 'open' || !pub ? 'open' : 'ended'];
  box.innerHTML = `
    <label class="select-wrap"><select data-ct-type aria-label="合同类型"><option value="">全部类型</option>${['item_exchange', 'auction', 'courier'].map((t) => `<option value="${t}"${S.type === t ? ' selected' : ''}>${TYPE_ZH[t]}</option>`).join('')}</select></label>
    ${pub ? regionPicker() : ''}
    <div class="search-box ct-search"><svg class="search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/></svg>
      <input type="search" data-ct-item placeholder="物品名称" value="${esc(S.item)}" autocomplete="off" aria-label="按物品筛选"></div>
    <div class="search-box ct-search"><svg class="search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/></svg>
      <input type="search" data-ct-q placeholder="合同标题" value="${esc(S.q)}" autocomplete="off" aria-label="按合同标题筛选"></div>
    <label class="select-wrap"><select data-ct-sort aria-label="排序">${sorts.map(([k, l]) => `<option value="${k}"${(S.sort || sorts[0][0]) === k ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
    <button type="button" class="btn btn-ghost ct-order" data-ct-order title="${S.order === 'asc' ? '从小到大' : '从大到小'}">${S.order === 'asc' ? '↑' : '↓'}</button>
    <span class="toolbar-spacer"></span>
    <button type="button" class="btn btn-ghost" data-ct-reload>刷新</button>`;
  if (S.rpOpen) placePop();
}

function tableHead(pub) {
  return `<thead><tr><th>物品</th><th class="ct-hide-sm">类型</th><th class="ct-hide-sm">地点</th><th class="num">价格</th><th class="num ct-hide-sm">估值</th><th class="num ct-hide-sm">体积</th><th>${pub && S.tab !== 'open' ? '结束' : '发布'}</th></tr></thead>`;
}

function renderBody() {
  const box = $('ctBody');
  if (!box) return;
  ST.lookupIds((isPublic() ? S.list : S.esi.get(S.tab)?.list || []).map((c) => c.issuer_id));
  if (isPublic()) {
    if (!ctx.archive) { box.innerHTML = '<div class="empty-state"><p>公开合同存档仅宁静服提供</p></div>'; return; }
    const why = S.tab === 'done' ? '到期前从公开列表消失的合同（被接受，或发起人手动删除，ESI 无法区分），拍卖含到期有出价的'
      : S.tab === 'repost' ? '同一发起人删掉后马上重发了物品相同的合同，不算成交' : '';
    const note = `<p class="text-muted ct-note"${why ? ` title="${why}"` : ''}><span>${S.snapshot ? `最新快照 ${esc(fmtTime(S.snapshot))} · ` : ''}共 ${ctx.formatNumber(S.total)} 份</span></p>`;
    if (S.error) { box.innerHTML = soldHtml() + `<p class="text-muted">读取失败：${esc(S.error)}</p>`; return; }
    if (!S.list.length) { box.innerHTML = S.loading ? '<div class="pi-loading">读取公开合同…</div>' : soldHtml() + note + '<p class="text-muted">没有符合条件的合同</p>'; return; }
    box.innerHTML = soldHtml() + note +
      `<div class="table-scroll"><table class="pc-mini-table ct-table">${tableHead(true)}<tbody>${publicRows()}</tbody></table></div>` +
      (S.list.length < S.total ? `<div class="au-more"><button class="btn btn-ghost" data-ct-more${S.loading ? ' disabled' : ''}>${S.loading ? '读取中…' : `再显示 ${Math.min(PAGE, S.total - S.list.length)} 份`}</button></div>` : '');
    return;
  }
  if (!ctx.hasEsiToken()) {
    box.innerHTML = '<div class="empty-state"><p>绑定角色后查看我的合同</p><button class="btn btn-primary" data-ct-bind>绑定角色</button></div>';
    return;
  }
  const st = S.esi.get(S.tab);
  if (!st || st.loading) { box.innerHTML = '<div class="pi-loading">读取合同…</div>'; if (!st) loadEsi(S.tab); return; }
  if (st.scope) { box.innerHTML = ctx.scopeNeededHtml('corpContracts', '查看军团合同'); return; }
  if (st.error) { box.innerHTML = `<p class="text-muted">读取失败：${esc(st.error)}</p>`; return; }
  const note = S.tab === 'alliance'
    ? '<p class="text-muted ct-note">仅含给联盟的个人 / 军团合同（可见范围为联盟，或指派给联盟）</p>'
    : S.tab === 'corp' ? '<p class="text-muted ct-note">仅 30 天内的合同与进行中的快递</p>'
      : '<p class="text-muted ct-note">仅 30 天内的合同</p>';
  const rows = esiRows(st.list);
  const none = S.itemIds && !S.itemIds.length ? `没有找到名称包含「${esc(S.item)}」的物品`
    : S.itemIds && P.busy === S.tab ? '正在读取合同物品…' : S.itemIds || S.q || S.type ? '没有符合条件的合同' : '没有合同';
  box.innerHTML = note + (rows ? `<div class="table-scroll"><table class="pc-mini-table ct-table">${tableHead(false)}<tbody>${rows}</tbody></table></div>` : `<p class="text-muted">${none}</p>`);
  // 后台读物品算估值（已在读这一页就不重复开始）
  const stale = P.region && P.region !== ctx.valuation.region().id;
  if (P.busy !== S.tab && !P.stop.has(S.tab) && (stale || st.list.some((c) => partsOk(c) && !P.got.has(c.contract_id)))) loadParts(S.tab);
}

// ---------------- 详情
function modal() {
  let m = $('ctModal');
  if (m) return m;
  m = document.createElement('div');
  m.className = 'modal';
  m.id = 'ctModal';
  m.hidden = true;
  m.setAttribute('role', 'dialog');
  m.setAttribute('aria-modal', 'true');
  m.innerHTML = `<div class="modal-backdrop" data-ct-close></div><div class="modal-content ct-modal">
    <div class="modal-header"><h3 id="ctTitle">合同</h3><button class="modal-close" data-ct-close aria-label="关闭"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button></div>
    <div class="modal-body" id="ctDetail"></div></div>`;
  document.body.appendChild(m);
  m.addEventListener('click', (e) => {
    if (e.target.closest('[data-ct-close]')) { m.hidden = true; return; }
    const g = e.target.closest('[data-ct-game]');
    if (g) { ctx.game.contract(Number(g.dataset.ctGame)); return; }
    const j = e.target.closest('[data-ct-jump]');
    if (j) openPublic(Number(j.dataset.ctJump));
  });
  m.addEventListener('change', (e) => {
    if (e.target.closest('.val-src')) { ctx.valuation.set(e.target.value); if (S.detail) renderDetail(S.detail); if (!isPublic()) renderBody(); }
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !m.hidden) { e.stopImmediatePropagation(); m.hidden = true; } }, true);
  return m;
}

async function openPublic(id) {
  const m = modal();
  m.hidden = false;
  $('ctTitle').textContent = '合同 #' + id;
  $('ctTitle').setAttribute('translate', 'yes');
  $('ctDetail').innerHTML = '<div class="pi-loading">读取合同…</div>';
  try {
    const r = await fetch('/api/kb/contracts/' + id + srvQs('?'));
    const c = await r.json();
    if (!r.ok) throw new Error(r.status === 404 ? '存档里没有这份合同' : c.error || 'HTTP ' + r.status);
    let bids = null;
    if (c.type === 'auction' && c.status === 'open') {
      bids = await fetch(`${ctx.esiBase}/contracts/public/bids/${id}/?datasource=${ctx.datasource}`).then((x) => (x.status === 204 ? [] : x.ok ? x.json() : null)).catch(() => null);
    }
    await Promise.all([fillNames([c.issuer_id, c.issuer_corp, ...unnamedLocs([c])]), fillTypes(c.items.map((i) => i.type_id))]);
    S.detail = { kind: 'public', c, items: c.items, bids };
    renderDetail(S.detail);
  } catch (error) {
    $('ctDetail').innerHTML = '<p class="text-muted">读取失败：' + esc(error.message) + '</p>';
  }
}

async function openEsi(c) {
  const m = modal();
  m.hidden = false;
  $('ctTitle').textContent = unent(c.title) || '合同 #' + c.contract_id;
  $('ctTitle').setAttribute('translate', c.title ? 'no' : 'yes');
  $('ctDetail').innerHTML = '<div class="pi-loading">读取合同物品…</div>';
  try {
    // 和列表估值共用读到的物品；列表里读失败的这里再试一次
    if (P.got.get(c.contract_id)?.error) P.got.delete(c.contract_id);
    const got = await fetchParts(c);
    const items = got.items || [], bids = got.bids ?? null;
    await Promise.all([fillNames([c.issuer_id, c.issuer_corporation_id, c.acceptor_id, c.assignee_id, ...unnamedLocs([c])]), fillTypes(items.map((i) => i.type_id))]);
    S.detail = { kind: 'esi', c, items, bids };
    renderDetail(S.detail);
  } catch (error) {
    $('ctDetail').innerHTML = '<p class="text-muted">读取失败：' + esc(error.message) + '</p>';
  }
}

function compareCard(label, price, value, noun) {
  if (!value || !price) return '';
  const diff = price - value, pct = (diff / value) * 100;
  return ctx.valuationCard(label, (diff <= 0 ? '低 ' : '高 ') + ctx.formatISK(Math.abs(diff)) + ' ISK',
    `${noun}为估值的 ${((price / value) * 100).toFixed(1)}%（${pct <= 0 ? '低' : '高'}${Math.abs(pct).toFixed(1)}%）`, diff <= 0 ? 'is-buy' : 'is-sell');
}

async function renderDetail(d) {
  const { c, items } = d;
  const body = $('ctDetail');
  const pub = d.kind === 'public';
  const given = items.filter((i) => i.is_included);
  const wanted = items.filter((i) => !i.is_included);
  const { formatISK, formatNumber } = ctx;
  body.innerHTML = '<div class="pi-loading">读取行情…</div>';
  const [vg, vw] = await Promise.all([ctx.valuation.items(given), wanted.length ? ctx.valuation.items(wanted) : null]);
  if (S.detail !== d) return;
  const top = d.bids?.length ? Math.max(...d.bids.map((b) => b.amount)) : (pub ? c.top_bid : 0);
  const price = pub ? priceOf({ ...c, top_bid: top || c.top_bid }) : c.type === 'courier' ? c.reward : c.type === 'auction' ? (top || c.price) : c.price || c.reward;
  const status = pub ? STATUS_ZH[c.status] : esiStatus(c)[1];
  const priceLabel = c.type === 'courier' ? '报酬' : c.type === 'auction' ? (pub && c.status === 'done' ? '成交价（推测）' : top ? '当前最高出价' : '起拍价') : pub && c.status === 'done' ? '成交价（推测）' : c.price ? '合同价格' : '收购报酬';
  const issued = pub ? c.issued : c.date_issued, expires = pub ? c.expires : c.date_expired;
  const kv = (k, v) => (v ? `<div class="kv"><span>${esc(k)}</span><strong>${v}</strong></div>` : '');
  const loc = pub ? c.location_id : c.start_location_id;
  const end = c.end_location_id && c.end_location_id !== loc ? c.end_location_id : null;
  const info =
    kv('标题', c.title ? `<span translate="no">${esc(unent(c.title))}</span>` : '') +
    kv('类别', esc(TYPE_ZH[c.type] || c.type)) +
    kv('状态', `<span class="pill${pub ? ' ct-st-' + c.status : ' status-' + esiStatus(c)[0]}">${esc(status)}</span>`) +
    (pub ? '' : kv('可见范围', `<span>${esc(AVAIL_ZH[c.availability] || c.availability)}</span>` + (c.for_corporation ? '<span>（代表军团）</span>' : ''))) +
    kv('发起人', ST.badge(ST.entById(c.issuer_id)) + esc(nameOf(c.issuer_id)) + (pub && c.for_corp ? '<span>（代表军团）</span>' : '')) +
    kv('发起军团', esc(nameOf(pub ? c.issuer_corp : c.issuer_corporation_id))) +
    (pub ? '' : kv('指派对象', c.assignee_id ? esc(nameOf(c.assignee_id)) : '') + kv('接受人', c.acceptor_id ? esc(nameOf(c.acceptor_id)) : '')) +
    kv(c.type === 'courier' ? '起点' : '地点', esc(pub ? place(c) : locName(loc))) +
    kv('终点', end ? esc(locName(end)) : '') +
    kv('完成期限', c.type === 'courier' && (c.days || c.days_to_complete) ? (c.days || c.days_to_complete) + ' 天' : '') +
    kv('体积', c.volume ? formatNumber(Math.round(c.volume)) + ' m³' : '') +
    kv('发布时间', esc(fmtTime(issued))) + kv('到期时间', esc(fmtTime(expires))) +
    (pub ? kv('最后见到', esc(fmtTime(c.last_seen))) + kv(c.status === 'open' ? '' : '消失于（快照）', c.status === 'open' ? '' : esc(fmtTime(c.ended))) : '') +
    (pub ? '' : kv('接受时间', esc(fmtTime(c.date_accepted))) + kv('完成时间', esc(fmtTime(c.date_completed))));
  const repost = pub && c.repost ? `<p class="ct-repost"><span>撤单后重发为</span> <button class="link-btn" data-ct-jump="${c.repost}">#${c.repost}</button>${c.repost_status ? ` <span class="pill ct-st-${c.repost_status}">${esc(STATUS_ZH[c.repost_status] || c.repost_status)}</span>` : ''}</p>`
    : pub && c.repost_of ? `<p class="ct-repost"><span>撤单重发自</span> <button class="link-btn" data-ct-jump="${c.repost_of}">#${c.repost_of}</button></p>` : '';
  let cards = ctx.valuationCard(priceLabel, price ? formatISK(price) + ' ISK' : '—',
    c.type === 'courier' ? '抵押 ' + formatISK(c.collateral) : c.type === 'auction' ? (c.buyout ? '一口价 ' + formatISK(c.buyout) : '没有一口价') + (d.bids ? ` · ${d.bids.length} 次出价` : c.bids ? ` · ${c.bids} 次出价` : '') : '', 'is-order');
  if (c.type !== 'courier') {
    // 只放一张对比卡：有成交中位价时对比它（不受挂单乱价影响），否则对比最低卖价
    if (vg.n) cards += ctx.valuation.cards(vg, '物品估值') + (vg.mid ? compareCard('对比成交价估值', price, vg.mid, '价格') : compareCard('对比卖价估值', price, vg.sell, '价格'));
    if (vw?.n) cards += ctx.valuation.cards(vw, '索取物品');
    if (given.length && !vg.n) cards += ctx.valuationCard('物品估值', '—', '蓝图副本没有市场价');
  }
  const row = (i, v) => {
    const p = i.is_blueprint_copy ? {} : v.price(i.type_id);
    const cell = (x, cls = '') => (x == null ? '<td class="num muted-cell">—</td>' : `<td class="num ${cls}">${formatISK(x * i.quantity)}</td>`);
    return `<tr><td><div class="ct-item"><img src="${ctx.icon(i.type_id)}"${i.is_blueprint_copy ? '' : ` data-item-pop="${i.type_id}"`} onerror="if(!this.dataset.bp){this.dataset.bp=1;this.src=this.src.replace('/icon','/bp')}" alt="" width="24" height="24" loading="lazy"><span>${esc(typeName(i.type_id))}${i.is_blueprint_copy ? ' <span class="pill">蓝图副本</span>' : ''}${i.runs > 0 || i.me || i.te ? `<span class="cell-sub">${i.runs > 0 ? i.runs + ' 流程 · ' : ''}ME ${i.me || 0} · TE ${i.te || 0}</span>` : ''}</span></div></td>
      <td class="num">${formatNumber(i.quantity)}</td>${cell(p.sell, 'down')}${cell(p.buy, 'up')}${ctx.valuation.hasMed() ? cell(p.mid, 'mid-cell') : ''}</tr>`;
  };
  const table = (list, v, title) => (list.length ? `<h4 class="info-section-title section-gap">${esc(title)}（${list.length}）</h4>
    <div class="table-scroll"><table class="pc-mini-table ct-items"><thead><tr><th>物品</th><th class="num">数量</th><th class="num">卖价估值</th><th class="num">收价估值</th>${ctx.valuation.hasMed() ? '<th class="num">成交价估值</th>' : ''}</tr></thead>
    <tbody>${list.sort((a, b) => (v.price(b.type_id).sell || 0) * b.quantity - (v.price(a.type_id).sell || 0) * a.quantity).map((i) => row(i, v)).join('')}</tbody></table></div>` : '');
  const open = pub ? c.status === 'open' : c.status === 'outstanding';
  body.innerHTML = repost +
    `<div class="valuation-grid ct-grid">${cards}</div>
    <div class="valuation-toolbar">${ctx.valuation.select('', vg.region)}<span class="toolbar-spacer"></span>${open ? `<button class="btn" data-ct-game="${c.contract_id}" title="需要「游戏内操作」权限，角色需在线">游戏内打开合同</button>` : ''}${!pub && open && c.availability === 'public' && !c.for_corporation ? `<a class="btn btn-primary" href="#plaza/market/new/${c.contract_id}/${c.issuer_id}" title="把这份公开合同挂到广场的集市，让更多人看到">挂到广场</a>` : ''}</div>
    <div class="kv-grid">${info}</div>
    ${c.type === 'courier' && pub ? '<p class="text-muted">公开快递合同的物品不对外公开</p>' : ''}
    ${table(given, vg, c.type === 'courier' ? '运送物品' : '提供物品')}${vw ? table(wanted, vw, '索取物品') : ''}
    ${d.bids?.length ? `<h4 class="info-section-title section-gap">出价记录（${d.bids.length}）</h4><div class="table-scroll"><table class="pc-mini-table"><thead><tr><th>出价</th><th>时间</th></tr></thead><tbody>${[...d.bids].sort((a, b) => b.amount - a.amount).map((b) => `<tr><td>${ctx.formatPrice(b.amount)} ISK</td><td>${esc(fmtTime(b.date_bid))}</td></tr>`).join('')}</tbody></table></div>` : ''}`;
}

// ---------------- 入口
// 市场物品详情页「在合同中搜索」：公开合同「在售」按这个物品筛选（物品框填上名称，其他筛选清空）
export function searchItem(id, name) {
  if (!ctx.archive) return false;
  S.tab = 'open'; S.item = name || ''; S.itemIds = [id]; S.q = ''; S.type = ''; S.regions = []; S.sort = '';
  save();
  if ($('ctMain')?.dataset.ready) { renderTabs(); renderFilters(); loadPublic(); }
  return true;
}

export async function showContracts() {
  const main = $('ctMain');
  if (main.dataset.ready) {
    if (!isPublic() && !S.esi.has(S.tab)) renderBody();
    return;
  }
  main.dataset.ready = '1';
  main.innerHTML = `<section class="ct-page">
    <div class="ap-head"><h2>合同</h2></div>
    <div class="ct-tabbar" id="ctTabs"></div>
    <div class="cr-toolbar ct-filters" id="ctFilters"></div>
    <div id="ctBody"></div></section>`;
  ctx.loadMarketRegions?.().then(() => { if (isPublic()) renderFilters(); }).catch(() => {});
  renderTabs();
  renderFilters();
  main.addEventListener('click', (e) => {
    if (e.target.closest('[data-ct-rp]')) {
      if (S.rpOpen) { closePicker(); return; }
      S.rpOpen = true; renderFilters();
      ctx.loadMarketRegions?.().then(refreshPicker).catch(() => {});
      document.querySelector('[data-ct-rp-q]')?.focus({ preventScroll: true });
      return;
    }
    const pick = e.target.closest('[data-ct-rp-pick]');
    if (pick) { const id = Number(pick.dataset.ctRpPick); setRegions(S.regions.includes(id) ? S.regions.filter((x) => x !== id) : [...S.regions, id]); return; }
    const fav = e.target.closest('[data-ct-rp-fav]');
    if (fav) { const id = Number(fav.dataset.ctRpFav); S.favRegions = S.favRegions.includes(id) ? S.favRegions.filter((x) => x !== id) : [...S.favRegions, id]; save(); refreshPicker(); return; }
    if (e.target.closest('[data-ct-rp-favall]')) { setRegions([...S.favRegions]); return; }
    if (e.target.closest('[data-ct-rp-clear]')) { setRegions([]); return; }
    if (e.target.closest('.ct-rp-pop')) return;
    const tab = e.target.closest('[data-ct-tab]');
    if (tab && !tab.disabled) {
      const was = isPublic();
      S.tab = tab.dataset.ctTab;
      if (isPublic() !== was || (isPublic() && S.sort)) S.sort = '';   // 公开合同各页的排序项不同；我的合同三页共用
      save(); renderTabs(); renderFilters();
      if (isPublic()) loadPublic(); else renderBody();
      return;
    }
    if (e.target.closest('[data-ct-more]')) { loadPublic(true); return; }
    if (e.target.closest('[data-ct-order]')) { S.order = S.order === 'asc' ? 'desc' : 'asc'; renderFilters(); if (isPublic()) loadPublic(); else renderBody(); return; }
    if (e.target.closest('[data-ct-reload]')) {
      if (isPublic()) { loadPublic(); return; }
      // 刷新：之前读失败的物品也重新读
      P.stop.delete(S.tab);
      for (const [k, v] of P.got) if (v.error) P.got.delete(k);
      loadEsi(S.tab, true);
      return;
    }
    if (e.target.closest('[data-ct-bind]')) { ctx.openEsiBind(); return; }
    const row = e.target.closest('[data-ct]');
    if (row) { openPublic(Number(row.dataset.ct)); return; }
    const er = e.target.closest('[data-ct-esi]');
    if (er) { const c = S.esi.get(S.tab)?.list?.find((x) => x.contract_id === Number(er.dataset.ctEsi)); if (c) openEsi(c); }
  });
  main.addEventListener('keydown', (e) => {
    if (e.target.matches('[data-ct-rp-q]')) {
      // 搜索框里回车：勾上 / 取消第一个结果；Esc 收起
      if (e.key === 'Enter') { e.preventDefault(); document.querySelector('.ct-rp-list [data-ct-rp-pick]')?.click(); }
      else if (e.key === 'Escape') { closePicker(); document.querySelector('[data-ct-rp]')?.focus(); }
      return;
    }
    if (e.key === 'Escape' && S.rpOpen) { closePicker(); return; }
    if (e.key === 'Enter' && e.target.closest('.ct-row')) e.target.closest('.ct-row').click();
  });
  main.addEventListener('change', (e) => {
    const t = e.target;
    if (t.matches('[data-ct-type]')) { S.type = t.value; save(); if (isPublic()) loadPublic(); else renderBody(); }
    else if (t.matches('[data-ct-sort]')) { S.sort = t.value; if (isPublic()) loadPublic(); else renderBody(); }
  });
  let timer = 0;
  main.addEventListener('input', (e) => {
    const t = e.target;
    if (t.matches('[data-ct-rp-q]')) { S.rpQ = t.value; refreshPicker(); return; }
    if (!t.matches('[data-ct-q], [data-ct-item]')) return;
    clearTimeout(timer);
    timer = setTimeout(async () => {
      if (t.matches('[data-ct-q]')) { S.q = t.value.trim(); if (isPublic()) loadPublic(); else renderBody(); return; }
      S.item = t.value.trim();
      S.itemIds = await matchItems(S.item);
      if (isPublic()) loadPublic(); else renderBody();
    }, 350);
  });
  // 点星域选择框以外的地方收起
  document.addEventListener('click', (e) => { if (S.rpOpen && e.target.isConnected && !e.target.closest?.('.ct-rp')) closePicker(); });   // 列表重画后被点的元素已不在页面里，不算点到外面
  if (isPublic()) loadPublic(); else renderBody();
}
