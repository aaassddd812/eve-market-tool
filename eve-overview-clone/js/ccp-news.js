// ===== 官网动态（宁静服）=====
// 数据：www.eveonline.com 的 RSS（官网允许跨域，浏览器直接读，不经过本站）：/rss 是所有分类最新 8 篇，
// /rss/<分类> 是这个分类最新 8 篇（offers 优惠促销、in-game-events 游戏活动、patch-notes 补丁说明、new-features 新功能、community 社区）。
// 文章是英文原文（有中文译文的显示译文，见下），分类、日期和算出来的数字用中文。读到的列表 10 分钟内不重读；「最新」「优惠促销」还存在本机，进页面先显示上次的再刷新。
// 优惠文章里的价格表自动读出来（按表头认：Price / Total = 价格，Omega、Skill Points、MCT、Extractor、Accelerator = 内容；价格写成「原价 → 折后」）：
//   美元买 PLEX 的礼包：每卡（500 PLEX）多少美元、按吉他最高收价卖掉合多少 ISK、每 1 美元合多少 ISK；
//   美元买的其他礼包（Omega 等）：内容折合多少 ISK、每 1 美元合多少 ISK；
//   商城（NES）按 PLEX 标价的：合几卡、到市场买这些 PLEX 要多少 ISK、内容折合多少 ISK、内容 ÷ 花费；
//   内容估值：Omega 按商城原价每月 500 PLEX，技能点按大型技能注入器（每个 50 万点），技能提取器按市价；MCT、加速器不能在市场交易，只列数量。
// 「优惠促销」最上面是计算器：填美元或 PLEX，按选的礼包单价折算 PLEX、卡数和 ISK。
// 中文译文：站长要翻的时候整批翻一次放在站点根目录 ccp-news-zh.json（{ items: { 文章链接: { t: 标题, b: 正文 HTML } } }，每次都向服务器确认有没有新版）；
// 中文界面有译文的文章显示中文（标题、摘要、全文，优惠表的名称取译文表格同一格），可切回英文原文；没有译文的新文章仍是英文。英文界面一律原文。

let ctx;   // esc, formatISK, formatNumber, showToast, store, getHubPrices, server
const $ = (id) => document.getElementById(id);
const SITE = 'https://www.eveonline.com';
const TABS = [['all', '最新', '/rss'], ['offers', '优惠促销', '/rss/offers'], ['in-game-events', '游戏活动', '/rss/in-game-events'],
  ['patch-notes', '补丁说明', '/rss/patch-notes'], ['new-features', '新功能', '/rss/new-features'], ['community', '社区', '/rss/community']];
const CAT_ZH = { offers: '优惠促销', 'in-game-events': '游戏活动', 'patch-notes': '补丁说明', 'new-features': '新功能', community: '社区',
  news: '新闻', ccptv: 'CCP TV', 'dev-blogs': '开发日志', esports: '电竞', expansions: '资料片', updates: '游戏更新' };
const TTL = 10 * 60e3;
const CACHE_KEY = 'eve-ccp-news-v1-';
const CACHED = new Set(['all', 'offers']);   // 只把「最新」「优惠促销」存在本机（每类几十 KB）；补丁说明全文七百多 KB，其他分类每次现读
const PLEX = 44992, LSI = 40520, EXTRACTOR = 40519;
const CARD = 500;                 // 一卡 = 500 PLEX
const OMEGA_PLEX = 500;           // 商城 Omega 原价：每月 500 PLEX
const LSI_SP = 500000;            // 大型技能注入器：50 万技能点
const S = { tab: 'all', feeds: new Map(), px: null, pxLoading: null, open: new Set(), orig: new Set(), calc: { usd: '100', plex: '', from: 'usd', rate: '', card: '', picked: false } };

const EN = () => window.I18N?.lang === 'en';
const ZH = { map: null, loading: null };
function loadZh() {
  if (EN() || ZH.map || ZH.loading) return;
  ZH.loading = fetch('ccp-news-zh.json', { cache: 'no-cache' })
    .then((r) => (r.ok ? r.json() : {}))
    .then((j) => { ZH.map = j?.items || {}; })
    .catch(() => { ZH.map = {}; })
    .finally(() => { ZH.loading = null; render(); });
}
// 这篇文章当前显示的译文（英文界面、没有译文、点了「英文原文」时为 null）
const zhOf = (it) => (!EN() && !S.orig.has(it.link) && ZH.map?.[it.link]) || null;

export function initNews(context) {
  ctx = context;
}

export async function showNews(hash) {
  const main = $('newsMain');
  route(hash || location.hash);
  if (!main.dataset.ready) {
    main.dataset.ready = '1';
    main.innerHTML = `<section class="pi-page nw-page">
      <div class="pi-head"><h2>官网动态</h2>
        <div class="segmented nw-tabs" role="tablist">${TABS.map(([k, l]) => `<button type="button" data-nw-tab="${k}">${l}</button>`).join('')}</div>
        <span class="toolbar-spacer"></span><a class="btn btn-ghost btn-sm" href="${SITE}/news" target="_blank" rel="noopener">官网</a></div>
      <div id="nwBody"></div></section>`;
    main.addEventListener('click', onClick);
    main.addEventListener('input', onInput);
    main.addEventListener('change', onInput);
  }
  if (ctx.server !== 'tq') {
    $('nwBody').innerHTML = '<div class="pi-card"><p class="text-muted">官网动态只有宁静服（国际服）有</p></div>';
    return;
  }
  loadZh();
  render();
  await load(S.tab);
}

function route(hash) {
  const m = /^#news\/?([\w-]+)?/.exec(hash || '');
  S.tab = TABS.some(([k]) => k === m?.[1]) ? m[1] : 'all';
}

// ---------- 读取 ----------
function cached(tab) {
  if (!CACHED.has(tab)) return null;
  try {
    const v = JSON.parse(localStorage.getItem(CACHE_KEY + tab) || 'null');
    return Array.isArray(v?.items) ? v : null;
  } catch { return null; }
}
function saveCache(tab, f) {
  try {
    const s = JSON.stringify({ at: f.at, items: f.items.map(({ title, link, date, cats, html }) => ({ title, link, date, cats, html })) });
    if (CACHED.has(tab) && s.length < 3e5) localStorage.setItem(CACHE_KEY + tab, s);
  } catch { /* 存不下就算了 */ }
}
function feed(tab) {
  let f = S.feeds.get(tab);
  if (!f) {
    const c = cached(tab);
    f = { at: c?.at || 0, items: c?.items || null, error: null, loading: null };
    S.feeds.set(tab, f);
  }
  return f;
}
function load(tab, force = false) {
  const f = feed(tab);
  if (f.loading) return f.loading;
  if (!force && f.items && Date.now() - f.at < TTL) { loadPrices(); return Promise.resolve(); }
  f.error = null;
  f.loading = (async () => {
    try {
      const res = await fetch(SITE + TABS.find(([k]) => k === tab)[2], { cache: 'no-cache' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const xml = new DOMParser().parseFromString(await res.text(), 'text/xml');
      if (xml.querySelector('parsererror')) throw new Error('官网返回的内容不是 RSS');
      f.items = [...xml.querySelectorAll('channel > item')].map((it) => {
        const t = (sel) => it.querySelector(sel)?.textContent || '';
        return { title: t('title').trim(), link: t('link').trim(), date: Date.parse(t('pubDate')) || 0,
          cats: [...it.querySelectorAll('category')].map((c) => c.textContent.trim()).filter(Boolean), html: t('description') };
      });
      f.at = Date.now();
      saveCache(tab, f);
    } catch (e) {
      f.error = e.message;
    } finally {
      f.loading = null;
    }
    if (S.tab === tab) render();
  })();
  if (S.tab === tab) render();
  loadPrices();
  return f.loading;
}
// PLEX、大型技能注入器、技能提取器的吉他价（和市场中心同一份价格缓存）
function loadPrices() {
  if (S.px || S.pxLoading) return;
  S.pxLoading = ctx.getHubPrices([PLEX, LSI, EXTRACTOR])
    .then((m) => { S.px = { plex: m.get(PLEX) || {}, lsi: m.get(LSI) || {}, extr: m.get(EXTRACTOR) || {} }; })
    .catch(() => { S.px = { plex: {}, lsi: {}, extr: {} }; })
    .finally(() => { S.pxLoading = null; render(); });
}

// ---------- 正文：只留排版用的标签，去掉脚本、样式、嵌入框和所有属性（链接、图片地址除外） ----------
const KEEP = new Set(['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'UL', 'OL', 'LI', 'TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR', 'TD', 'TH', 'A', 'STRONG', 'EM', 'B', 'I', 'U', 'S',
  'BR', 'HR', 'IMG', 'BLOCKQUOTE', 'FIGURE', 'FIGCAPTION', 'CODE', 'PRE', 'SUP', 'SUB', 'SPAN', 'DIV']);
const DROP = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'FORM', 'INPUT', 'BUTTON', 'SELECT', 'TEXTAREA', 'LINK', 'META', 'SVG', 'MATH', 'VIDEO', 'AUDIO', 'SOURCE', 'NOSCRIPT', 'TEMPLATE']);
function cleanNode(node) {
  for (const el of [...node.children]) {
    if (DROP.has(el.tagName)) { el.remove(); continue; }
    cleanNode(el);
    if (!KEEP.has(el.tagName)) { el.replaceWith(...el.childNodes); continue; }
    const href = el.tagName === 'A' ? el.getAttribute('href') : null;
    const src = el.tagName === 'IMG' ? el.getAttribute('src') : null;
    for (const a of [...el.attributes]) el.removeAttribute(a.name);
    if (href) {
      const url = (() => { try { return new URL(href, SITE + '/news/'); } catch { return null; } })();
      if (url && /^https?:$/.test(url.protocol)) { el.setAttribute('href', url.href); el.setAttribute('target', '_blank'); el.setAttribute('rel', 'noopener noreferrer'); }
    }
    if (src) {
      const url = (() => { try { return new URL(src.startsWith('//') ? 'https:' + src : src, SITE); } catch { return null; } })();
      if (url?.protocol === 'https:') { el.setAttribute('src', url.href); el.setAttribute('loading', 'lazy'); el.setAttribute('alt', ''); } else el.remove();
    }
  }
}
function docOf(item) {
  return new DOMParser().parseFromString(item.html || '', 'text/html');
}
function bodyHtml(item) {
  const z = zhOf(item);
  if (z) {
    if (item.zbody == null) { const d = new DOMParser().parseFromString(z.b || '', 'text/html'); cleanNode(d.body); item.zbody = d.body.innerHTML; }
    return item.zbody;
  }
  if (item.body == null) { const d = docOf(item); cleanNode(d.body); item.body = d.body.innerHTML; }
  return item.body;
}
function excerpt(item) {
  const z = zhOf(item);
  if (z) {
    if (item.zex == null) {
      const t = (new DOMParser().parseFromString(z.b || '', 'text/html').body.textContent || '').replace(/\s+/g, ' ').trim();
      item.zex = t.length > 120 ? t.slice(0, 120) + '…' : t;
    }
    return item.zex;
  }
  if (item.ex == null) {
    const t = (docOf(item).body.textContent || '').replace(/\s+/g, ' ').trim();
    item.ex = t.length > 240 ? t.slice(0, 240).replace(/\s+\S*$/, '') + '…' : t;
  }
  return item.ex;
}
const titleOf = (it) => zhOf(it)?.t || it.title;
// 译文里的表格（每格文字），优惠表的名称列按同一张表、同一行取中文
function zhTables(it) {
  const z = zhOf(it);
  if (!z?.b) return null;
  if (!it.ztabs) it.ztabs = [...new DOMParser().parseFromString(z.b, 'text/html').querySelectorAll('table')].map((t) => [...t.rows].map((r) => [...r.cells].map((c) => c.textContent.replace(/\s+/g, ' ').trim())));
  return it.ztabs;
}

// ---------- 优惠文章的价格表 ----------
const num = (s) => Number(String(s).replace(/,/g, ''));
// 「$25 → $18.75」「1,200 -> 960」「600」→ { base, sale, usd }
function priceOf(cell) {
  const s = String(cell || '');
  const usd = s.includes('$');
  const m = /\$?\s*([\d,]+(?:\.\d+)?)\s*(?:→|->|➔|⟶)\s*\$?\s*([\d,]+(?:\.\d+)?)/.exec(s);
  if (m) return { base: num(m[1]), sale: num(m[2]), usd };
  const one = /^\s*\$?\s*([\d,]+(?:\.\d+)?)/.exec(s);
  return one ? { base: num(one[1]), sale: num(one[1]), usd } : null;
}
const daysOf = (s) => {
  const d = /(\d+)\s*d\b/i.exec(s);
  if (d) return Number(d[1]);
  const m = /(\d+)\s*months?\b/i.exec(s);
  return m ? Number(m[1]) * 30 : 0;
};
const monthsOf = (s) => Number(/(\d+)\s*months?\b/i.exec(s)?.[1] || 0);
// 技能点：「1,496k (648*2 + 100*2)」「3 x 648,000 (1,944,000), …」「7.7M」
function spOf(s) {
  s = String(s || '');
  const times = /[\d,]+\s*x\s*[\d,]+\s*\(([\d,]+)\)/i.exec(s);
  if (times) return num(times[1]);
  const m = /([\d,]+(?:\.\d+)?)\s*([kKmM])?/.exec(s);
  if (!m) return 0;
  return num(m[1]) * (/k/i.test(m[2] || '') ? 1e3 : /m/i.test(m[2] || '') ? 1e6 : 1);
}
const countOf = (s) => Number(/^\s*(\d+)/.exec(String(s || ''))?.[1] || 0);

function tablesOf(item) {
  if (item.offer) return item.offer;
  const out = [];
  for (const [ti, t] of [...docOf(item).querySelectorAll('table')].entries()) {
    const rows = [...t.rows].map((r) => [...r.cells].map((c) => c.textContent.replace(/\s+/g, ' ').trim()));
    if (rows.length < 2) continue;
    const head = rows[0].map((h) => h.toLowerCase());
    const col = (re, not) => head.findIndex((h, i) => i > 0 && re.test(h) && !(not && not.test(h)));
    const price = col(/price|total|cost/, /\bper\b/);
    if (price < 0) continue;
    const c = { omega: col(/omega/, /package|price/), sp: col(/skill points/), mct: col(/\bmct\b/, /package|price/), extr: col(/extractor/), acc: col(/accelerator/) };
    const h0 = head[0];
    const list = [];
    for (const [ri, r] of rows.entries()) {
      if (!ri) continue;
      const p = priceOf(r[price]);
      if (!p || !p.sale) continue;
      const name = r[0] || '';
      const row = { name, ri, ...p, usd: p.usd || /usd|\$/.test(head[price]),
        plex: num(/([\d,]+)\s*PLEX/i.exec(name)?.[1] || 0),
        omegaDays: (c.omega > 0 ? daysOf(r[c.omega]) : 0) + (/omega/.test(h0) ? daysOf(name) : 0),
        mctMonths: /\bmct\b/.test(h0) ? monthsOf(name) : 0,
        sp: c.sp > 0 ? spOf(r[c.sp]) : 0, mct: c.mct > 0 ? countOf(r[c.mct]) : 0, extr: c.extr > 0 ? countOf(r[c.extr]) : 0, acc: c.acc > 0 ? countOf(r[c.acc]) : 0 };
      list.push(row);
    }
    if (!list.length) continue;
    const usd = list.some((x) => x.usd);
    out.push({ kind: usd ? (list.every((x) => x.plex) ? 'plexUsd' : 'usd') : 'plex', head: rows[0][0], rows: list, ti, n: rows.length });
  }
  item.offer = out;
  return out;
}

// 内容折合 ISK（Omega、技能点、技能提取器；MCT、加速器没有市价只列数量）
function contents(row) {
  const px = S.px || {};
  const P = px.plex?.sell, L = px.lsi?.sell, X = px.extr?.sell;
  const parts = [];
  let isk = 0, priced = false, missing = false;
  const add = (v) => { if (v == null || !isFinite(v)) missing = true; else { isk += v; priced = true; } };
  if (row.omegaDays) { parts.push(`Omega ${row.omegaDays} 天`); add(P ? (row.omegaDays / 30) * OMEGA_PLEX * P : null); }
  if (row.sp) { parts.push(`技能点 ${ctx.formatNumber(row.sp)}`); add(L ? (row.sp / LSI_SP) * L : null); }
  if (row.extr) { parts.push(`技能提取器 ×${row.extr}`); add(X ? row.extr * X : null); }
  if (row.mctMonths) parts.push(`MCT ${row.mctMonths} 个月`);
  if (row.mct) parts.push(`MCT ×${row.mct}`);
  if (row.acc) parts.push(`加速器 ×${row.acc}`);
  return { parts, isk: priced && !missing ? isk : null };
}

const usd = (v) => '$' + (Math.round(v * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 });
const partsHtml = (c) => (c.parts.length ? c.parts.map((p) => `<span>${ctx.esc(p)}</span>`).join(' · ') : '—');
const isk = (v) => (v == null || !isFinite(v) ? '—' : ctx.formatISK(v));
function priceCell(r, money) {
  const off = r.base > r.sale ? Math.round((1 - r.sale / r.base) * 100) : 0;
  return `<b>${money(r.sale)}</b>${off ? ` <s>${money(r.base)}</s> <span class="nw-off">−${off}%</span>` : ''}`;
}
// zt：译文里同一张表的文字（行数对得上才用，名称列显示中文）
function offerTable(t, zt) {
  const z = zt && zt.length === t.n ? zt : null;
  const hd = z?.[0]?.[0] || t.head, nm = (r) => z?.[r.ri]?.[0] || r.name;
  const px = S.px || {};
  const P = px.plex?.sell, Pb = px.plex?.buy;
  const plexN = (v) => ctx.formatNumber(v);
  const basis = `Omega 按商城原价每月 ${OMEGA_PLEX} PLEX、技能点按大型技能注入器（每个 50 万点）、技能提取器按吉他卖价；MCT、加速器不能在市场交易，不计价`;
  let head, body;
  if (t.kind === 'plexUsd') {
    head = `<th>${ctx.esc(hd)}</th><th class="num">价格</th><th class="num" title="${CARD} PLEX 多少美元">每卡</th><th class="num" title="按吉他 PLEX 最高收价卖掉">卖掉合 ISK</th><th class="num">每 1 美元合 ISK</th>`;
    body = t.rows.map((r) => {
      const sold = Pb ? r.plex * Pb : null;
      return `<tr><td translate="no">${ctx.esc(nm(r))}</td><td class="num">${priceCell(r, usd)}</td><td class="num">${usd((r.sale / r.plex) * CARD)}</td><td class="num">${isk(sold)}</td><td class="num">${isk(sold && sold / r.sale)}</td></tr>`;
    }).join('');
  } else if (t.kind === 'usd') {
    const has = t.rows.some((r) => contents(r).parts.length);   // 官网表里只列了价格（比如美元买的精通礼包）就不放空的内容列
    head = `<th>${ctx.esc(hd)}</th><th class="num">价格</th>` + (has ? `<th class="nw-wrap">内容</th><th class="num" title="${basis}">内容折合 ISK</th><th class="num">每 1 美元合 ISK</th>` : '');
    body = t.rows.map((r) => {
      const c = contents(r);
      return `<tr><td translate="no">${ctx.esc(nm(r))}</td><td class="num">${priceCell(r, usd)}</td>` + (has ? `<td class="nw-wrap">${partsHtml(c)}</td><td class="num">${isk(c.isk)}</td><td class="num">${isk(c.isk && c.isk / r.sale)}</td>` : '') + '</tr>';
    }).join('');
  } else {
    head = `<th>${ctx.esc(hd)}</th><th class="num">价格（PLEX）</th><th class="num">合几卡</th><th class="num" title="按吉他 PLEX 最低卖价从市场买">买 PLEX 要 ISK</th><th class="nw-wrap">内容</th><th class="num" title="${basis}">内容折合 ISK</th><th class="num" title="内容折合 ISK ÷ 买 PLEX 要的 ISK，大于 1 就比直接在市场上买划算">内容 ÷ 花费</th>`;
    body = t.rows.map((r) => {
      const c = contents(r);
      const cost = P ? r.sale * P : null;
      const ratio = c.isk && cost ? c.isk / cost : null;
      return `<tr><td translate="no">${ctx.esc(nm(r))}</td><td class="num">${priceCell(r, plexN)}</td><td class="num">${(r.sale / CARD).toFixed(r.sale % CARD ? 2 : 0)}</td><td class="num">${isk(cost)}</td><td class="nw-wrap">${partsHtml(c)}</td><td class="num">${isk(c.isk)}</td>` +
        `<td class="num${ratio ? (ratio >= 1 ? ' up' : ' down') : ''}">${ratio ? ratio.toFixed(2) : '—'}</td></tr>`;
    }).join('');
  }
  return `<div class="pi-table-wrap nw-offer"><table class="pi-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

// ---------- 计算器 ----------
// 可选的单价：读到的优惠文章里美元买 PLEX 的礼包，按文章分组（最新的在前，折后价）；原价单独一组；另有「自己填每卡美元价」
function rates() {
  const groups = [], base = [], seen = new Set();
  const items = [...(feed('offers').items || []), ...(feed('all').items || [])].filter((it) => it.cats.includes('offers'));
  const opt = (r, price) => ({ k: `${r.plex}:${price}`, plex: r.plex, usd: price, label: `${r.name} ${usd(price)} · 每卡 ${usd((price / r.plex) * CARD)}` });
  for (const it of items.sort((a, b) => b.date - a.date)) {
    if (seen.has(it.link)) continue;
    seen.add(it.link);
    const list = [];
    for (const t of tablesOf(it)) {
      if (t.kind !== 'plexUsd') continue;
      for (const r of t.rows) {
        if (r.base > r.sale && !list.some((x) => x.k === `${r.plex}:${r.sale}`)) list.push(opt(r, r.sale));
        if (!base.some((x) => x.k === `${r.plex}:${r.base}`)) base.push(opt(r, r.base));
      }
    }
    if (list.length) groups.push({ label: `${fmtDate(it.date)} ${titleOf(it)}`, list });
  }
  if (base.length) groups.push({ label: '原价', list: base.sort((a, b) => a.plex - b.plex) });
  return groups;
}
function calcHtml() {
  const groups = rates(), all = groups.flatMap((g) => g.list);
  const C = S.calc;
  // 没自己选过：默认最新一篇优惠里每 PLEX 最便宜的
  if (!C.picked || (C.rate !== 'custom' && !all.some((r) => r.k === C.rate))) C.rate = groups.length ? groups[0].list.slice().sort((a, b) => a.usd / a.plex - b.usd / b.plex)[0].k : 'custom';
  const opts = groups.map((g) => `<optgroup label="${ctx.esc(g.label)}">${g.list.map((r) => `<option value="${r.k}"${C.rate === r.k ? ' selected' : ''}>${ctx.esc(r.label)}</option>`).join('')}</optgroup>`).join('') +
    `<option value="custom"${C.rate === 'custom' ? ' selected' : ''}>自己填每卡美元价</option>`;
  const px = S.px?.plex || {};
  const head = px.sell ? `<span class="nw-px"><span>PLEX 卖价 ${isk(px.sell)}</span> · <span>收价 ${isk(px.buy)}</span> · <span>一卡 ${isk(px.sell * CARD)}</span></span>` : '';
  return `<div class="pi-card nw-calc"><div class="pi-card-head"><h3>算一算</h3>${head}</div>
    <div class="nw-calc-row">
      <label class="pi-inline"><span>美元</span><input type="number" class="pi-input" min="0" step="any" data-nw-usd value="${ctx.esc(C.usd)}"></label>
      <label class="pi-inline"><span>PLEX</span><input type="number" class="pi-input" min="0" step="1" data-nw-plex value="${ctx.esc(C.plex)}"></label>
      <label class="pi-inline nw-rate"><span>按</span><select class="pi-input" data-nw-rate>${opts}</select></label>
      <label class="pi-inline"${C.rate === 'custom' ? '' : ' hidden'}><span>每卡</span><input type="number" class="pi-input" min="0" step="any" data-nw-card value="${ctx.esc(C.card)}" placeholder="美元"></label>
    </div>
    <div class="nw-calc-out" id="nwCalcOut">${calcOut()}</div></div>`;
}
// 每 PLEX 多少美元
function perPlex() {
  const C = S.calc;
  if (C.rate === 'custom') { const v = Number(C.card); return v > 0 ? v / CARD : null; }
  const r = rates().flatMap((g) => g.list).find((x) => x.k === C.rate);
  return r ? r.usd / r.plex : null;
}
function calcOut() {
  const C = S.calc, rate = perPlex();
  if (!rate) return '<span>选一个礼包单价，或者填每卡美元价</span>';
  let plex, money;
  if (C.from === 'plex') { plex = Number(C.plex) || 0; money = plex * rate; } else { money = Number(C.usd) || 0; plex = money / rate; }
  if (!(plex > 0)) return '<span>填美元或 PLEX</span>';
  const px = S.px?.plex || {};
  const parts = [C.from === 'plex' ? `要花 ${usd(money)}` : `可得 ${ctx.formatNumber(Math.floor(plex))} PLEX`, `${(plex / CARD).toFixed(2)} 卡`];
  if (px.buy) parts.push(`卖给收单 ${isk(plex * px.buy)} ISK`);
  if (px.sell) parts.push(`挂卖单 ${isk(plex * px.sell)} ISK`);
  if (px.buy) parts.push(`每 1 美元合 ${isk(px.buy / rate)} ISK`);
  return parts.map((p) => `<span>${p}</span>`).join(' · ');
}

// ---------- 页面 ----------
const fmtDate = (t) => (t ? new Date(t).toISOString().slice(0, 10) : '');
function itemHtml(it) {
  const open = S.open.has(it.link);
  const offer = it.cats.includes('offers') ? tablesOf(it) : [];
  const hasZh = !EN() && ZH.map?.[it.link], zt = zhTables(it);
  return `<article class="pi-card nw-item">
    <div class="nw-meta">${it.cats.map((c) => `<span class="nw-tag">${ctx.esc(CAT_ZH[c] || c)}</span>`).join('')}<span class="nw-date">${fmtDate(it.date)}</span></div>
    <h3 class="nw-title" translate="no"><a href="${ctx.esc(it.link)}" target="_blank" rel="noopener">${ctx.esc(titleOf(it))}</a></h3>
    ${open ? '' : `<p class="nw-ex" translate="no">${ctx.esc(excerpt(it))}</p>`}
    ${offer.map((t) => offerTable(t, zt?.[t.ti])).join('')}
    ${open ? `<div class="nw-body" translate="no">${bodyHtml(it)}</div>` : ''}
    <div class="nw-actions"><button type="button" class="btn btn-ghost btn-sm" data-nw-open="${ctx.esc(it.link)}">${open ? '收起' : '展开全文'}</button>${hasZh ? `<button type="button" class="btn btn-ghost btn-sm" data-nw-orig="${ctx.esc(it.link)}">${S.orig.has(it.link) ? '看中文' : '英文原文'}</button>` : ''}<a class="btn btn-ghost btn-sm" href="${ctx.esc(it.link)}" target="_blank" rel="noopener">官网原文</a></div>
  </article>`;
}
function render() {
  const body = $('nwBody');
  if (!body || ctx.server !== 'tq') return;
  for (const b of document.querySelectorAll('[data-nw-tab]')) { const on = b.dataset.nwTab === S.tab; b.classList.toggle('active', on); b.setAttribute('aria-selected', on); }
  const f = feed(S.tab);
  const calc = S.tab === 'offers' ? calcHtml() : '';
  let list;
  if (f.items?.length) list = f.items.map(itemHtml).join('');
  else if (f.loading || !f.at) list = '<div class="pi-loading">读取官网…</div>';
  else list = '<div class="pi-card"><p class="text-muted">没有文章</p></div>';
  const err = f.error ? `<div class="pi-card nw-err"><p>官网读取失败：${ctx.esc(f.error)} <button type="button" class="link-btn" data-nw-retry>重试</button></p></div>` : '';
  // 保留输入框焦点：只在计算器以外的地方变化时整块重画
  const focus = document.activeElement?.matches?.('[data-nw-usd], [data-nw-plex], [data-nw-card]') ? [...document.activeElement.attributes].find((a) => a.name.startsWith('data-nw-'))?.name : null;
  body.innerHTML = calc + err + `<div class="nw-list">${list}</div>`;
  if (focus) { const el = body.querySelector(`[${focus}]`); el?.focus(); }
}

function onClick(e) {
  const t = e.target;
  const tab = t.closest('[data-nw-tab]');
  if (tab) {
    S.tab = tab.dataset.nwTab;
    history.replaceState(null, '', location.pathname + location.search + (S.tab === 'all' ? '#news' : '#news/' + S.tab));
    render();
    load(S.tab);
    return;
  }
  const open = t.closest('[data-nw-open]');
  if (open) {
    const k = open.dataset.nwOpen;
    S.open.has(k) ? S.open.delete(k) : S.open.add(k);
    render();
    if (!S.open.has(k)) open.closest('.nw-item')?.scrollIntoView({ block: 'nearest' });
    return;
  }
  const orig = t.closest('[data-nw-orig]');
  if (orig) {
    const k = orig.dataset.nwOrig;
    S.orig.has(k) ? S.orig.delete(k) : S.orig.add(k);
    render();
    return;
  }
  if (t.closest('[data-nw-retry]')) load(S.tab, true);
}
function onInput(e) {
  const t = e.target, C = S.calc;
  if (t.matches('[data-nw-usd]')) { C.usd = t.value; C.from = 'usd'; }
  else if (t.matches('[data-nw-plex]')) { C.plex = t.value; C.from = 'plex'; }
  else if (t.matches('[data-nw-card]')) C.card = t.value;
  else if (t.matches('[data-nw-rate]')) { C.rate = t.value; C.picked = true; render(); return; }
  else return;
  const out = $('nwCalcOut');
  if (out) out.innerHTML = calcOut();
}
