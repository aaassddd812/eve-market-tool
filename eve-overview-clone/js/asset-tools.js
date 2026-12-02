// ===== 资产页扩展：净值趋势、清仓小助手、交易中心资产的近期涨跌 =====
// 净值趋势：每次打开资产页记一笔（每个角色每天一条，保留一年）：资产按卖价 / 收价估值、订单（卖单货值 + 收单托管）、钱包；
//          画成折线，看资产总值随时间的变化。只存在本机浏览器，换设备或清缓存就没了。
// 清仓小助手：把资产按物品合计，对比五个交易中心「直接卖给收单」与「挂卖单」的税后所得，
//          给出每种物品去哪卖、怎么卖；挂单要按成交量估算多久卖完（超过 7 天的建议直接卖收单），按交易中心分组可复制清单。
//          行情用击杀记录服务的交易中心快照（/api/v1/hubs/arbitrage，约每 5 分钟汇总），未计运费，物品不在交易中心时要自己运过去。
// 近期涨跌：物品就在交易中心空间站（吉他 4-4 等，可以直接挂单 / 卖给收单）时，按所在星域 ESI 每日成交历史看最近几天的价格，
//          近期上涨的提示「可考虑出货」（见下面「近期涨跌」一节）。
let ctx;   // esc, formatISK, formatNumber, typeName, serverKey, store, TF, server, regions, showToast, isActive, regionHistory
const $ = (id) => document.getElementById(id);
const DAY = 86400e3;
const KEEP = 366;
const LIST_DAYS = 7;          // 挂单预计超过 7 天卖完的，建议直接卖收单
const LIST_BONUS = 0.03;      // 挂单比直接卖多 3% 以上才建议挂单（挂单要等、要改价）

export function initAssetTools(context) { ctx = context; }

// ---------- 净值趋势 ----------
const nwKey = (charId) => ctx.serverKey('eve-networth-' + charId);
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60e3).toISOString().slice(0, 10);

export function recordNetWorth(charId, { sell, buy, orders, wallet }) {
  if (!charId || !(sell > 0)) return;
  const list = (ctx.store.getJSON(nwKey(charId), []) || []).filter((x) => x?.d);
  const point = { d: today(), s: Math.round(sell), b: Math.round(buy || 0), o: Math.round(orders || 0), w: wallet == null ? null : Math.round(wallet) };
  if (list.length && list[list.length - 1].d === point.d) list[list.length - 1] = point;
  else list.push(point);
  ctx.store.setJSON(nwKey(charId), list.slice(-KEEP));
}

const total = (p) => p.s + p.o + (p.w || 0);

export function netWorthHtml(charId) {
  const { esc, formatISK: isk } = ctx;
  const list = (ctx.store.getJSON(nwKey(charId), []) || []).filter((x) => x?.d);
  if (!list.length) return '';
  const last = list[list.length - 1];
  const prev = (days) => {
    const t = new Date(last.d).getTime() - days * DAY;
    for (let i = list.length - 1; i >= 0; i--) if (new Date(list[i].d).getTime() <= t) return list[i];
    return null;
  };
  const delta = (p, label) => {
    if (!p) return '';
    const d = total(last) - total(p);
    const pct = total(p) ? (d / total(p)) * 100 : 0;
    return `<span class="nw-delta ${d >= 0 ? 'up' : 'down'}">${label} ${d >= 0 ? '+' : ''}${isk(d)}（${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%）</span>`;
  };
  const head = `<div class="nw-head"><h3 title="资产按卖价 + 订单 + 钱包；每天记一笔，只存在本机浏览器">净值趋势</h3><b>${isk(total(last))} ISK</b>${delta(prev(1), '较前一天')}${delta(prev(7), '7 天')}${delta(prev(30), '30 天')}</div>`;
  // 当前构成：资产 / 订单 / 钱包 按比例的横条
  const parts = [['s', '资产', last.s], ['o', '订单', last.o], ['w', '钱包', last.w || 0]].filter((x) => x[2] > 0);
  const sum = parts.reduce((t, x) => t + x[2], 0) || 1;
  const mix = `<div class="nw-mix"><div class="nw-mix-bar">${parts.map(([k, , v]) => `<i class="nw-${k}" style="width:${(v / sum * 100).toFixed(2)}%"></i>`).join('')}</div>
    <div class="nw-mix-keys">${parts.map(([k, label, v]) => `<span class="nw-${k}"><i></i>${label} <b>${esc(isk(v))}</b> ${(v / sum * 100).toFixed(0)}%</span>`).join('')}${last.w == null ? '<span class="text-muted">未计钱包（无权限）</span>' : ''}</div></div>`;
  if (list.length < 2) return `<div class="nw-card">${head}${mix}<p class="text-muted">已记录今天，明天起显示曲线</p></div>`;
  // 折线由 kb-charts.js 的 drawNetWorth 画（bindNetWorth），与钱包每日统计同一套样式
  return `<div class="nw-card">${head}${mix}
    <div class="kb-br-plot nw-trend" data-nw-plot="${esc(String(charId))}"><svg></svg><div class="kb-br-tip" hidden></div></div>
    <div class="nw-foot"><span class="nw-key bal"><i></i>净值</span><span class="nw-key inc"><i></i>上涨</span><span class="nw-key out"><i></i>下跌</span><span class="text-muted">${list.length} 天记录 · 只存在本机浏览器</span></div></div>`;
}

const localDay = (d) => { const [y, m, dd] = d.split('-').map(Number); return new Date(y, m - 1, dd).getTime(); };
export function bindNetWorth(box, charts) {
  const plot = box.querySelector('[data-nw-plot]');
  if (!plot) return;
  const pts = (ctx.store.getJSON(nwKey(plot.dataset.nwPlot), []) || []).filter((x) => x?.d)
    .map((p) => ({ t: localDay(p.d), total: total(p), s: p.s, o: p.o, w: p.w }));
  const date = (t, long) => { const d = new Date(t); return long ? d.toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short' }) : `${d.getMonth() + 1}/${d.getDate()}`; };
  charts.drawNetWorth(plot, pts, { isk: (v) => ctx.formatISK(v), date });
}

// ---------- 近期涨跌 ----------
// 近 3 天 = 最近 3 个交易日的成交均价（按成交量加权），和它之前 30 天里每日成交均价的中位数比（中位数不怕个别日子的乱价）。
// 涨了 5% 以上、并且最近一天还高出 3% 以上（没有跌回去）才提示「可考虑出货」。
// 不算的：之前 30 天里成交不到 10 天（价格不连续）、最近 3 个交易日不在近 6 天内（最近没什么成交）。
// 每种物品查一次所在星域的历史（本次打开网页内缓存），只查本站估值最高的 TREND_MAX 种，4 个一起查。
const TREND_DAYS = 3, TREND_BASE = 30, TREND_MIN_DAYS = 10, TREND_RISE = 0.05, TREND_HOLD = 0.03, TREND_MAX = 300;
const trends = new Map();   // 星域:物品 -> { chg, rise, avg, last, base } | null（成交太少，不算）
const trendRuns = new Map();   // 星域 -> 正在查的 { done, total, promise }
const median = (xs) => { const a = [...xs].sort((x, y) => x - y), n = a.length; return n % 2 ? a[(n - 1) / 2] : (a[n / 2 - 1] + a[n / 2]) / 2; };

export function calcTrend(hist, now = Date.now()) {
  const h = (hist || []).filter((d) => d.volume > 0 && d.average > 0).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  if (h.length < TREND_DAYS + TREND_MIN_DAYS) return null;
  const recent = h.slice(-TREND_DAYS);
  const t0 = Date.parse(recent[0].date + 'T00:00:00Z');
  if (!(now - t0 <= 6 * DAY)) return null;
  const from = t0 - TREND_BASE * DAY;
  const prior = h.slice(0, -TREND_DAYS).filter((d) => Date.parse(d.date + 'T00:00:00Z') >= from);
  if (prior.length < TREND_MIN_DAYS) return null;
  const vol = recent.reduce((t, d) => t + d.volume, 0);
  const avg = recent.reduce((t, d) => t + d.average * d.volume, 0) / vol;
  const base = median(prior.map((d) => d.average));
  const last = recent[recent.length - 1].average;
  const chg = avg / base - 1;
  return { chg, rise: chg >= TREND_RISE && last >= base * (1 + TREND_HOLD), avg, last, base };
}

// 查过的结果：undefined = 还没查（或超出查询上限），null = 成交太少
export const trendOf = (region, type) => trends.get(region + ':' + type);
export const trendProgress = (region) => trendRuns.get(region) || null;

// 查一批物品（按估值从高到低给）；onUpdate 每查完 20 种和全部查完时各调一次
export function loadTrends(region, ids, onUpdate) {
  const run = trendRuns.get(region);
  if (run) { run.listeners.add(onUpdate); return run.promise; }
  const todo = ids.slice(0, TREND_MAX).filter((t) => !trends.has(region + ':' + t));
  if (!todo.length) return null;
  const r = { done: 0, total: todo.length, listeners: new Set([onUpdate]) };
  const tell = () => r.listeners.forEach((f) => { try { f(); } catch { /* 页面已换掉 */ } });
  let i = 0;
  const worker = async () => {
    while (i < todo.length) {
      const t = todo[i++];
      const hist = await ctx.regionHistory(t, region).catch(() => []);
      trends.set(region + ':' + t, calcTrend(hist));
      if (++r.done % 20 === 0) tell();
    }
  };
  r.promise = Promise.all(Array.from({ length: 4 }, worker)).finally(() => { trendRuns.delete(region); tell(); });
  trendRuns.set(region, r);
  return r.promise;
}

// ---------- 粘贴导入资产 ----------
// ESI 读不到资产（国服资产接口 404）时，把游戏里复制的物品列表按位置粘贴进来；存在哪、在哪里用见 modern-app.js「粘贴导入的资产」。
// opts：reason（读不到的原因）、open（默认展开）、locs [{ id, name, group }]（位置下拉）、pick（默认位置）、pasted [{ id, name, n, at }]、
//       search(q) → [{ id, name, sub }]、onImport(位置, 文本) → { n, unknown, name, failed }、onRemove(位置；null = 全部)
let pasteOpen = null;   // 本次会话里点过的展开 / 收起
const trUi = (s) => (window.I18N?.lang === 'en' && window.I18N.t ? window.I18N.t(s) : s);   // <optgroup label>、textarea 的 placeholder 不会自动翻译
const PASTE_PH = '游戏里打开这个位置的物品机库或舰船机库，Ctrl+A 全选、Ctrl+C 复制，粘贴到这里再点「导入」\n同一位置再导入会覆盖上次的\n\n例如：\n三钛合金\t1000\t矿物\t材料\n裂谷级\t\t护卫舰\t舰船';
let pasteLoc = null;    // 上次选的位置
let pasteMsg = '';      // 导入后资产页重画时显示一次的结果
export function mountPaste(el, opts) {
  const { esc } = ctx;
  const when = (t) => new Date(t).toLocaleString('zh-CN', { hour12: false, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const has = opts.pasted.length > 0;
  const open = !has || (pasteOpen ?? opts.open);
  const locs = [...opts.locs];
  const pick = pasteLoc != null ? pasteLoc : opts.pick;
  if (!locs.some((l) => l.id === pick)) locs.unshift({ id: pick, name: opts.pasted.find((l) => l.id === pick)?.name || String(pick), group: '' });
  const opt = (l) => `<option value="${l.id}"${l.id === pick ? ' selected' : ''}>${esc(l.name)}</option>`;
  const groups = [...new Set(locs.map((l) => l.group))];
  const select = groups.map((g) => (g ? `<optgroup label="${esc(trUi(g))}">${locs.filter((l) => l.group === g).map(opt).join('')}</optgroup>` : locs.filter((l) => !l.group).map(opt).join(''))).join('');
  const latest = opts.pasted.reduce((t, l) => Math.max(t, l.at), 0);
  const msg = pasteMsg;
  pasteMsg = '';
  el.className = 'nw-card asp-card';
  el.innerHTML = `
    <div class="asp-head">
      <h3>${has ? '粘贴导入的资产' : '粘贴导入资产'}</h3>
      <span class="ap-warn">${esc(opts.reason)}</span>
      ${has ? `<span class="asp-sum">已粘贴 ${opts.pasted.length} 个位置 · 最近 ${when(latest)}</span>
        <button type="button" class="btn btn-sm asp-toggle" data-asp-toggle>${open ? '收起' : '粘贴资产'}</button>` : ''}
    </div>
    ${open ? `<div class="asp-body">
      <div class="asp-loc">
        <label class="asp-sel"><span>位置</span><select class="pi-input" data-asp-loc>${select}</select></label>
        <div class="asp-find"><input type="search" class="cr-input" data-asp-q placeholder="搜索其他 NPC 空间站 / 玩家建筑" autocomplete="off"><div class="ap-cmp-list" data-asp-hits hidden></div></div>
      </div>
      <textarea class="ap-input" data-asp-text spellcheck="false" placeholder="${esc(trUi(PASTE_PH))}"></textarea>
      <div class="asp-foot">
        <span class="asp-msg" data-asp-msg>${msg}</span>
        <span class="asp-btns"><button type="button" class="btn btn-ghost" data-asp-clear>清空</button><button type="button" class="btn btn-primary" data-asp-go>导入</button></span>
      </div>
      ${has ? `<div class="asp-list">${opts.pasted.map((l) => `<div class="asp-row"><b>${esc(l.name)}</b><span>${l.n} 种</span><span>${when(l.at)}</span>
          <button type="button" class="link-btn" data-asp-redo="${l.id}">重新粘贴</button><button type="button" class="link-btn" data-asp-del="${l.id}">删除</button></div>`).join('')}
        ${opts.pasted.length > 1 ? '<div class="asp-row is-all"><button type="button" class="link-btn" data-asp-del="all">全部删除</button></div>' : ''}</div>` : ''}
    </div>` : ''}`;

  const sel = el.querySelector('[data-asp-loc]');
  const text = el.querySelector('[data-asp-text]');
  const hits = el.querySelector('[data-asp-hits]');
  const q = el.querySelector('[data-asp-q]');
  const say = (html) => { const m = el.querySelector('[data-asp-msg]'); if (m) m.innerHTML = html; };
  const choose = (id, name) => {
    if (![...sel.options].some((o) => Number(o.value) === id)) sel.insertAdjacentHTML('afterbegin', `<option value="${id}">${esc(name)}</option>`);
    sel.value = String(id);
    pasteLoc = id;
  };
  const go = async (btn) => {
    if (!text.value.trim()) { say('<span class="ap-warn">先粘贴物品列表</span>'); text.focus(); return; }
    const loc = Number(sel.value);
    btn.disabled = true;
    say('导入中…');
    try {
      const r = await opts.onImport(loc, text.value);
      const bad = r.unknown?.length ? `<span class="ap-warn">${r.unknown.length} 行没认出来：<span translate="no">${r.unknown.slice(0, 5).map((l) => esc(l.slice(0, 30))).join('、')}</span>${r.unknown.length > 5 ? ' 等' : ''}</span>` : '';
      if (!r.n) { say(r.failed ? '<span class="ap-warn">没存上，请检查浏览器是否禁用了本地存储</span>' : `<span class="ap-warn">没有识别出物品</span>${bad ? ' ' + bad : ''}`); return; }
      pasteLoc = loc;
      pasteOpen = true;   // 导入后保持展开，方便接着粘下一个位置
      pasteMsg = `<span class="up">已导入 ${r.n} 种物品到「${esc(r.name)}」</span>${bad ? ' ' + bad : ''}`;
      if (el.isConnected) say(pasteMsg);   // 资产页没重画（已离开）时就地显示
    } catch (e) {
      say(`<span class="ap-warn">导入失败：${esc(e.message)}</span>`);
    } finally {
      btn.disabled = false;
    }
  };
  el.onclick = (e) => {
    const t = e.target;
    if (t.closest('[data-asp-toggle]')) { pasteOpen = !open; mountPaste(el, opts); return; }
    if (t.closest('[data-asp-clear]')) { text.value = ''; text.focus(); return; }
    const goBtn = t.closest('[data-asp-go]');
    if (goBtn) { go(goBtn); return; }
    const hit = t.closest('[data-asp-hit]');
    if (hit) { choose(Number(hit.dataset.aspHit), hit.dataset.name); q.value = ''; hits.hidden = true; text.focus(); return; }
    const redo = t.closest('[data-asp-redo]');
    if (redo) { sel.value = redo.dataset.aspRedo; pasteLoc = Number(sel.value); text.focus(); text.scrollIntoView({ block: 'center', behavior: 'smooth' }); return; }
    const del = t.closest('[data-asp-del]');
    if (del) {
      const all = del.dataset.aspDel === 'all';
      if (all && !confirm('删除全部粘贴导入的资产？')) return;
      opts.onRemove(all ? null : Number(del.dataset.aspDel));
    }
  };
  if (!sel) return;
  sel.onchange = () => { pasteLoc = Number(sel.value); };
  text.onkeydown = (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); go(el.querySelector('[data-asp-go]')); } };
  q.oninput = () => {
    const list = opts.search(q.value);
    hits.hidden = !q.value.trim();
    hits.innerHTML = list.length
      ? list.map((h) => `<button type="button" data-asp-hit="${h.id}" data-name="${esc(h.name)}"><span>${esc(h.name)}${h.sub ? `<small>${esc(h.sub)}</small>` : ''}</span></button>`).join('')
      : `<p class="text-muted">${q.value.trim().length >= 2 ? '没有匹配的地点' : '输入至少两个字'}</p>`;
  };
  q.onkeydown = (e) => { if (e.key === 'Escape') { q.value = ''; hits.hidden = true; } };
}

// 表格里的一格：▲ 6.2%（近期上涨的再加「可考虑出货」）；title 写明怎么算的
export function trendCell(region, type) {
  const x = trendOf(region, type);
  if (x === undefined) return trendRuns.has(region) ? '<span class="muted-cell">…</span>' : '<span class="muted-cell">—</span>';
  if (!x) return '<span class="muted-cell" title="最近成交太少，看不出涨跌">—</span>';
  const isk = (v) => ctx.formatISK(v);
  const pct = Math.abs(x.chg * 100).toFixed(1) + '%';
  const dir = Math.abs(x.chg) < 0.005 ? '' : x.chg > 0 ? 'up' : 'down';
  const tip = `近 3 天成交均价 ${isk(x.avg)}（最近一天 ${isk(x.last)}），之前 30 天每日成交均价的中位数 ${isk(x.base)}`;
  return `<span class="asset-trend ${dir}" title="${ctx.esc(tip)}">${dir === 'up' ? '▲ ' : dir === 'down' ? '▼ ' : ''}${pct}</span>` +
    (x.rise ? ' <span class="pill buy sell-hint">可考虑出货</span>' : '');
}

// ---------- 清仓小助手 ----------
let snap = null;   // { at, hubs: [regionId], types: { id: [[sell, buy, sellQty, buyQty, sellDepth, buyDepth, daily, avg], …] } }
let snapLoading = null;
function loadSnap() {
  if (snap) return Promise.resolve(snap);
  if (!snapLoading) {
    snapLoading = fetch('/api/v1/hubs/arbitrage?server=' + ctx.server).then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (!d?.types || !d.hubs?.length || d.progress && !d.updated) throw new Error(d?.progress ? '服务器正在汇总行情，稍后再试' : '没有交易中心行情'); snap = { at: d.updated, hubs: d.hubs, types: d.types }; return snap; })
      .finally(() => { snapLoading = null; });
  }
  return snapLoading;
}

const S = { minValue: 1e6, method: 'auto', focus: '' };   // minValue：只看合计价值 ≥ 的物品；method：auto 推荐 / buy 全部卖收单；focus：只看某组（交易中心:方式）

function analyze(assets) {
  const byType = new Map();
  for (const a of assets) {
    if (a.is_blueprint_copy || a.is_singleton) continue;   // 拷贝不能上市场；组装状态的舰船 / 装配中的装备要先打包
    byType.set(a.type_id, (byType.get(a.type_id) || 0) + (a.quantity || 1));
  }
  const netBuy = ctx.TF.netBuy(), netSell = ctx.TF.netSell();
  const rows = [];
  for (const [id, qty] of byType) {
    const per = snap.types[id];
    if (!per) continue;
    let best = null;
    per.forEach((h, i) => {
      if (!h) return;
      const [sell, buy, , buyQty, , buyDepth, daily] = h;
      // 直接卖：最高收单深度以内按最高价，超出部分按 9 折估（实际会一路砸到更低的收单）
      const inDepth = Math.min(qty, buyDepth || 0);
      const instant = buy ? (inDepth * buy + (qty - inDepth) * buy * 0.9) * netBuy : 0;
      const instantOk = buy && (buyQty || 0) >= qty;
      // 挂单：比最低卖价低一档；按日成交量的 1/4 估算自己能分到的量
      const listPrice = sell ? sell * 0.999 : null;
      const listNet = listPrice ? qty * listPrice * netSell : 0;
      const days = daily > 0 ? qty / (daily / 4) : Infinity;
      const c = { hub: i, region: snap.hubs[i], instant, instantOk, listNet, listPrice, days, buy, sell, daily };
      c.method = S.method === 'buy' || !listNet || days > LIST_DAYS || listNet < instant * (1 + LIST_BONUS) ? 'buy' : 'list';
      if (c.method === 'buy' && !instant) c.method = listNet ? 'list' : null;
      c.value = c.method === 'buy' ? instant : c.method === 'list' ? listNet : 0;
      if (c.value && (!best || c.value > best.value)) best = c;
    });
    if (!best || best.value < S.minValue) continue;
    const main = per[0] && per[0][1] ? qty * per[0][1] * netBuy : 0;   // 主交易中心直接卖，作对比
    rows.push({ id, qty, ...best, gain: main ? best.value - main : null });
  }
  rows.sort((a, b) => b.value - a.value);
  return rows;
}

const hubName = (regionId) => ctx.regions.find((r) => r.id === regionId)?.hub.name || '星域 ' + regionId;

// 按「交易中心 + 方式」分组：一组就是一趟出售（复制清单用）
function groupRows(rows) {
  const groups = new Map();
  for (const r of rows) {
    const k = r.region + ':' + r.method;
    if (!groups.has(k)) groups.set(k, { key: k, region: r.region, method: r.method, rows: [], value: 0 });
    const g = groups.get(k);
    g.rows.push(r);
    g.value += r.value;
  }
  return [...groups.values()].sort((a, b) => b.value - a.value);
}
const METHOD = { buy: '卖给收单', list: '挂卖单' };
const daysText = (d) => (d < 1 ? '1 天内' : `约 ${Math.ceil(d)} 天`);

function clearanceHtml(rows, groups, filters) {
  const { esc, formatISK: isk, formatNumber: num } = ctx;
  const sum = rows.reduce((t, r) => t + r.value, 0);
  const part = (m) => { const l = rows.filter((r) => r.method === m); return { n: l.length, v: l.reduce((t, r) => t + r.value, 0), days: Math.max(0, ...l.map((r) => r.days)) }; };
  const buy = part('buy'), list = part('list');
  const hero = `<section class="clr-hero">
      <div class="clr-hero-intro">
        <h3>清仓小助手</h3>
      </div>
      <div class="clr-hero-nums">
        <div class="clr-total"><span>预计可得（税后）</span><strong>${isk(sum)}<small> ISK</small></strong><em>${num(rows.length)} 种物品</em></div>
        <div class="clr-part buy"><span>立即到手</span><b>${isk(buy.v)}</b><em>卖给收单 · ${buy.n} 种</em></div>
        <div class="clr-part list"><span>挂单等待</span><b>${isk(list.v)}</b><em>${list.n ? `挂卖单 · ${list.n} 种 · 最慢${daysText(list.days)}` : '无'}</em></div>
      </div>
    </section>`;
  if (!rows.length) return hero + filters + '<p class="clr-empty">没有符合条件的物品</p>';
  const focus = groups.find((g) => g.key === S.focus);
  const plans = groups.map((g, k) => `<div class="clr-plan ${g.method}${focus === g ? ' on' : ''}" data-clr-focus="${g.key}" role="button" tabindex="0" aria-pressed="${focus === g}" title="点击只看这一组">
      <span class="clr-plan-no">${k + 1}</span>
      <div class="clr-plan-main"><b>${esc(hubName(g.region))}</b><span class="clr-method ${g.method}">${METHOD[g.method]}</span></div>
      <div class="clr-plan-val"><strong>${isk(g.value)}</strong><em>${g.rows.length} 种</em></div>
      <button type="button" class="btn btn-sm ${k === 0 ? 'btn-primary' : 'btn-ghost'}" data-clr-copy="${k}" title="${g.method === 'buy' ? '复制「物品名 数量」，粘贴到游戏的「多重出售」窗口' : '复制「物品名 数量」清单，到交易中心逐个挂单'}">复制清单</button>
    </div>`).join('');
  const shown = focus ? focus.rows : rows;
  const mainHub = hubName(snap.hubs[0]);
  const body = shown.slice(0, 300).map((r) => `<tr>
      <td><div class="pi-prod"><img src="https://images.evetech.net/types/${r.id}/icon?size=32" data-item-pop="${r.id}" alt="" width="24" height="24" loading="lazy"><span>${esc(ctx.typeName(r.id))}</span></div></td>
      <td class="num">${num(r.qty)}</td>
      <td>${esc(hubName(r.region))}</td>
      <td><span class="clr-method ${r.method}">${METHOD[r.method]}</span>${r.method === 'buy' && !r.instantOk ? ' <span class="clr-warn" title="收单量不够，要往下砸到更低的收单价">收单不足</span>' : ''}</td>
      <td class="num">${formatP(r.method === 'buy' ? r.buy : r.listPrice)}</td>
      <td class="num"><b>${isk(r.value)}</b></td>
      <td class="num clr-gain">${r.gain > r.value * 0.01 ? '+' + isk(r.gain) : ''}</td>
      <td class="num pi-hide-sm">${r.method === 'list' ? daysText(r.days) : '立即'}</td></tr>`).join('');
  return `${hero}${filters}
    <h4 class="clr-h">出售计划</h4>
    <div class="clr-plans">${plans}</div>
    <div class="clr-table-head">
      ${focus ? `<span class="clr-chip">只看：${esc(hubName(focus.region))} · ${METHOD[focus.method]}<button type="button" data-clr-focus="" aria-label="显示全部">×</button></span>` : `<b>全部物品</b>`}
      <span class="text-muted">${num(shown.length)} 种${shown.length > 300 ? '，显示前 300 种' : ''}</span>
    </div>
    <div class="table-scroll"><table class="pi-table clr-table"><thead><tr><th>物品</th><th class="num">数量</th><th>去哪卖</th><th>怎么卖</th><th class="num">单价</th><th class="num">税后所得</th><th class="num" title="比在${esc(mainHub)}直接卖给收单多得">多赚</th><th class="num pi-hide-sm">卖完时间</th></tr></thead><tbody>${body}</tbody></table></div>`;
}
const formatP = (v) => (v == null ? '—' : ctx.formatISK(v));

let last = null;   // 最近一次的分组结果（复制清单用）
export async function showClearance(box, assets, onBack) {
  const draw = () => {
    const rows = analyze(assets);
    last = groupRows(rows);
    if (S.focus && !last.some((g) => g.key === S.focus)) S.focus = '';
    const seg = (name, items, cur) => `<div class="segmented">${items.map(([v, l]) => `<button type="button" data-clr-set="${name}" data-v="${v}" class="${String(cur) === String(v) ? 'active' : ''}">${l}</button>`).join('')}</div>`;
    const filters = `
      <div class="clr-filters">
        <div class="pi-inline"><span>卖法</span>${seg('method', [['auto', '推荐'], ['buy', '全部卖给收单']], S.method)}</div>
        <div class="pi-inline"><span>只看价值 ≥</span>${seg('minValue', [[0, '全部'], [1e6, '100 万'], [1e7, '1000 万'], [1e8, '1 亿']], S.minValue)}</div>
        <span class="text-muted" title="挂单按日成交量 1/4 估算，超过 ${LIST_DAYS} 天或多赚不到 ${LIST_BONUS * 100}% 则卖收单；不含蓝图拷贝与组装舰船，未计运费">行情 ${snap.at ? new Date(snap.at).toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' }) : '—'}</span>
      </div>`;
    box.innerHTML = `<div class="valuation-toolbar"><button type="button" class="btn btn-ghost" data-clr-back>← 返回资产</button></div>${clearanceHtml(rows, last, filters)}`;
  };
  box.innerHTML = '<div class="pi-loading">读取中…</div>';
  try { await loadSnap(); } catch (e) { box.innerHTML = `<div class="valuation-toolbar"><button type="button" class="btn btn-ghost" data-clr-back>← 返回资产</button></div><p class="text-muted">行情读取失败：${ctx.esc(e.message)}</p>`; bind(box, draw, onBack); return; }
  if (!ctx.isActive()) return;
  draw();
  bind(box, draw, onBack);
}

function bind(box, draw, onBack) {
  box.onclick = (e) => {
    if (e.target.closest('[data-clr-back]')) { box.onclick = null; onBack(); return; }
    const set = e.target.closest('[data-clr-set]');
    if (set) { const k = set.dataset.clrSet; S[k] = k === 'minValue' ? Number(set.dataset.v) : set.dataset.v; draw(); return; }
    const cp = e.target.closest('[data-clr-copy]');
    if (!cp) {
      const fo = e.target.closest('[data-clr-focus]');
      if (fo) { S.focus = fo.dataset.clrFocus === S.focus ? '' : fo.dataset.clrFocus; draw(); return; }
    }
    if (cp && last) {
      const g = last[Number(cp.dataset.clrCopy)];
      navigator.clipboard.writeText(g.rows.map((r) => `${ctx.typeName(r.id)}\t${r.qty}`).join('\n'))
        .then(() => ctx.showToast(`已复制 ${g.rows.length} 种物品`, 'success', 1800), () => ctx.showToast('浏览器阻止了复制', 'error'));
    }
  };
  box.onkeydown = (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.clr-plan')) { e.preventDefault(); e.target.click(); }
  };
}
