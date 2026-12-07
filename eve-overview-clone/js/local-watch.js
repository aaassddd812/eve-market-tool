// ===== 本地红名（右上角铃铛「预警」弹窗的「本地红名」标签页）=====
// 用户点「开始」后选择共享 EVE 窗口（浏览器 getDisplayMedia，只在本机处理，不上传），后台线程（local-worker.js）每 0.1 秒看一次本地频道成员列表：
//   自动找到本地列表（local-detect.js：一列声望图标 + 上方频道标签的「本」字）；找了 8 秒找不到时把几个像名单的地方截图列出来让用户点选，
//   都不是再让用户在整张截图上自己框选（选定的区域记在设置里，之后只在里面找）；
//   红 / 橙图标（声望恶劣 / 不良、嫌犯等）持续 2 秒以上都看到、名字和所属查完确认不是自己或友方后报警（一般 2.5 秒左右，最多等 4 秒；设成「只看色块」时颜色确认了就报）；
//   无图标（白名、中立）可选报警，要等名字认出来、确认不是自己之后才报。
// 名字：新出现的人把名字那一行截下来交给文字识别（Tesseract.js，js/vendor/tesseract，本地运行），再用 ESI /universe/ids/ 换成角色；
//   查不到（认错字母）或名字被截断（列表太窄）时在本站击杀记录里搜相近的名字（/api/kb/search），只有一个最像的才认，否则标「…?」，并提示把列表拉宽。
//   认出角色后查所属军团 / 联盟（standings.js）与近 30 天击杀记录（/api/v1/pilots），显示在名单与悬浮窗里。
// 自己：已绑定 ESI 的角色名、名单里手动点「这是我」的名字，以及没有图标却和本地友方同联盟 / 同军团的人（游戏里只有自己那一行没有图标），不报警。
// 提醒方式：提示音、网页卡片、系统通知、企业微信 / 邮箱（alert-push.js）、悬浮窗（float-feed.js 的 local 一栏）。
// 多开：可以同时监视几个游戏窗口（桌面版在窗口列表里接着点、或「全部监视」；网页版每点一次「添加窗口」共享一个），每个窗口一份：自己的后台线程、本地名单、手动框选的区域；
//   报警、悬浮窗、名单里写是哪个窗口（桌面版用窗口标题里的角色名，网页版用名单里认出的自己，都没有就叫「窗口 N」）。监视的这几个角色互相不报警。
// 设置存在 eve-localwatch-v1（不分服务器），手动框选的区域按窗口标题（角色）分开记。共享画面每次打开网页都要重新选择（浏览器规定），不会自动恢复。
// 国服（晨曦、曙光）的桌面版不能用本地红名（LOCKED）：不截游戏画面、不列 EVE 窗口，「开始」按钮和各开关变灰不能点；设置照旧保存，切回宁静服还按原来的来。宁静服和网页版不变。
// 总览预警（ov-watch.js）自己截画面，不受影响。

import * as AP from './alert-push.js?v=v16';
import * as SND from './alert-sound.js?v=v2';
import * as ST from './standings.js?v=v6';
import * as FF from './float-feed.js?v=v12';
import { SERVER, IS_TQ } from './server.js?v=s4';

let ctx;   // esc, showToast, resolveNames, resolveTypeNames, selfNames()
const KEY = 'eve-localwatch-v1';
const DEFAULTS = { red: true, orange: true, neutral: false, withName: true, onlyHostile: true, sound: true, web: true, notify: false, me: [] };   // onlyHostile：名单与悬浮窗只显示红 / 橙 / 白名
const T = { ...DEFAULTS };
// 共用：最近报警、手动框选的浮层（pickW 是给哪个窗口框）、桌面版点「开始 / 添加窗口」后列出的 EVE 窗口（给用户选）
const S = { log: [], lastAlert: 0, alertTimer: 0, pick: null, pickW: null, wins: null, floatOn: false };
// 正在监视的窗口，每个一份
const W = [];
let wseq = 0;
const newWatch = (o) => ({
  key: ++wseq, native: false, hwnd: 0, title: '', name: '', me: '', stream: null, worker: null, video: null, canvas: null,
  state: 'starting', region: null, since: Date.now(), ms: 0, clipped: false, grabErr: '', rows: [], people: new Map(), gone: new Map(), friendOrgs: new Set(),
  options: undefined,  // 自动找不到时给用户选的区域：undefined 还没截，null 正在截，[] 截好了
  ...o
});
const testW = newWatch({ key: 0 });   // 没在监视时「测试提醒」用
const OCR_BASE = new URL('./vendor/tesseract/', import.meta.url).href;
const WHITE = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 -\'.';
const CLS = { red: '红名', orange: '橙名', friend: '友方', none: '白名', pending: '…' };
const subs = new Set();
const LOCKED = Boolean(window.__EVE_DESKTOP__ && window.__TAURI_INTERNALS__) && !IS_TQ;

try { Object.assign(T, JSON.parse(localStorage.getItem(KEY) || '{}')); } catch { /* 忽略 */ }
// 旧版只记一个框选区域（manual）和上次用的窗口（win）
if (T.manual && !T.manualBy) T.manualBy = { [T.win || '']: T.manual };
if (T.win && !T.lastWins) T.lastWins = [T.win];
delete T.manual; delete T.win;
const manualOf = (w) => T.manualBy?.[w.title || ''] || null;
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(T)); } catch { /* 忽略 */ } };

export function initLocalWatch(context) {
  ctx = context;
  AP.onPushChange(renderPanel);
  ST.onStandings(renderPanel);
}
export function onChange(fn) { subs.add(fn); }
function notify() {
  W.forEach(findMates);
  // 报警后名字、击杀记录陆续查到：补进最近的报警与卡片
  for (const e of S.log) {
    if (Date.now() - e.at > 60e3) break;
    e.names = e.ids.map((id, i) => e.w.people.get(id)?.name || e.names[i] || '?');
    paintCard(e);
  }
  for (const fn of subs) { try { fn(); } catch (e) { console.error(e); } }
  renderPanel();
  publishFloat();
}
// 桌面版：Rust 直接截 EVE 窗口（local_grab，desktop/src-tauri/src/capture.rs），不走浏览器共享屏幕（Windows 会给被共享的窗口加一圈黄框）
// 截图命令从桌面版 1.0.6 开始才有；旧版本（window.__EVE_DESKTOP__ 是版本号）还是走共享屏幕。
// 要按版本判断、不能先调一次命令试：等命令返回后再调 getDisplayMedia 就不算用户点击触发的了，WebView2 会直接拒绝，弹不出选择窗口
const NATIVE_FROM = [1, 0, 6];
const tauri = () => {
  const v = String(window.__EVE_DESKTOP__ || '').split('.').map(Number);
  if (!window.__TAURI_INTERNALS__ || v.length < 3) return null;
  for (let i = 0; i < 3; i++) if (v[i] !== NATIVE_FROM[i]) return v[i] > NATIVE_FROM[i] ? window.__TAURI_INTERNALS__ : null;
  return window.__TAURI_INTERNALS__;
};
// 总览预警（ov-watch.js）和这里共用画面来源：网页共享的视频轨道、桌面版选中的 EVE 窗口（多开时几个）
export const shared = { tauri, sources: () => W.map((w) => ({ hwnd: w.hwnd, title: w.title, name: label(w), track: w.stream?.getVideoTracks()[0] || null })) };
// 浏览器只在 https（或本机地址）的页面里允许共享屏幕
export const supported = () => Boolean(tauri() || navigator.mediaDevices?.getDisplayMedia);
// http 地址（演示站）：Chrome / Edge 可以在 chrome://flags 的「Insecure origins treated as secure」里加上这个地址，重启浏览器后就能用
const whyNot = () => (!window.isSecureContext ? `浏览器只允许 https 地址的网页共享画面，现在是 http 地址。请用 https 打开本站；或者在浏览器地址栏打开 chrome://flags/#unsafely-treat-insecure-origin-as-secure（Edge 是 edge://flags），把 ${location.origin} 填进去、设为 Enabled，重启浏览器` : '这个浏览器不能共享画面：请用电脑版 Chrome / Edge');
const running = () => W.length > 0;
// 窗口叫什么：桌面版是窗口标题里的角色名；网页版共享的画面没有名字，用名单里认出的自己，都没有就按顺序叫「窗口 N」
// （窗口名放在不自动翻译的地方，「窗口 N」在这里先翻好）
const tr = (t) => (window.I18N?.lang === 'en' && window.I18N.t ? window.I18N.t(t) : t);
const label = (w) => w.name || w.me || (w.key ? tr(`窗口 ${W.indexOf(w) + 1}`) : '');
// 截一次：返回 { width, height, buffer }（RGBA），截不到返回 null（原因记在 w.grabErr）
async function nativeGrab(w, rect, front = false) {
  try {
    const buf = await tauri().invoke('local_grab', { rect: rect || null, hwnd: w.hwnd || null, front });
    const v = new DataView(buf);
    w.grabErr = '';
    return { width: v.getUint32(0, true), height: v.getUint32(4, true), buffer: buf.slice(8) };
  } catch (e) {
    w.grabErr = String(e?.message || e);
    return null;
  }
}
const STATE_TEXT = {
  off: '未开启', starting: '正在启动…', locating: '正在找本地频道…', 'manual-miss': '框选的区域里没找到成员列表，请重新框选',
  noframe: '没有收到画面', lost: '本地列表不见了，正在重新找…', locked: '监视中'
};
const redsOf = (w) => w.rows.filter((r) => r.cls === 'red' || r.cls === 'orange').length;
// 一个窗口的状态
function winText(w) {
  if (w.state === 'noframe' && w.native) return w.grabErr === 'minimized' ? 'EVE 窗口最小化了，截不到画面' : w.grabErr === 'no-eve' ? '没找到 EVE 窗口：先打开游戏' : w.grabErr === 'gone' ? 'EVE 窗口关掉了：停止后重新添加' : w.grabErr === 'covered' ? 'EVE 窗口被挡住了，截不到画面：把游戏窗口放到前面' : '截不到 EVE 窗口的画面';
  if (w.state === 'locked') { const reds = redsOf(w); return `监视中 · 本地 ${w.rows.length} 人${reds ? ` · 红名 ${reds}` : ''}`; }
  return STATE_TEXT[w.state] || w.state;
}
export function status() {
  if (LOCKED) return { on: false, alert: false, text: '国服桌面版不能用本地红名' };
  if (!W.length) return { on: false, alert: false, text: '本地红名未开启' };
  const reds = W.reduce((n, w) => n + redsOf(w), 0);
  if (W.length === 1) return { on: true, alert: reds > 0, text: winText(W[0]) };
  const bad = W.filter((w) => w.state !== 'locked').length;
  return { on: true, alert: reds > 0, text: `监视 ${W.length} 个窗口${reds ? ` · 红名 ${reds}` : ''}${bad ? ` · ${bad} 个看不到本地` : ''}` };
}

// ---------- 开始 / 停止 ----------
// 「开始」/「添加窗口」：桌面版列出 EVE 窗口让用户选（多开可以选几个）；网页版每点一次共享一个窗口
async function start() {
  if (LOCKED) return;
  if (!supported()) { ctx.showToast(whyNot(), 'error', 5000); return; }
  if (tauri()) { await listWindows(); return; }
  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 10, max: 15 }, displaySurface: 'window' }, audio: false, selfBrowserSurface: 'exclude', surfaceSwitching: 'include' });
  } catch {
    ctx.showToast('没有共享画面', 'info');
    return;
  }
  const track = stream.getVideoTracks()[0];
  if (!track) return;
  const w = newWatch({ stream });
  W.push(w);
  track.addEventListener('ended', () => stopWatch(w));
  const wk = startWorker(w);
  // Chrome / Edge：视频帧直接交给后台线程；其他浏览器：后台线程要画面时由这里从 <video> 截
  if (typeof window.MediaStreamTrackProcessor === 'function') {
    const proc = new window.MediaStreamTrackProcessor({ track });
    wk.postMessage({ t: 'stream', stream: proc.readable }, [proc.readable]);
  } else {
    w.video = document.createElement('video');
    w.video.muted = true;
    w.video.srcObject = stream;
    await w.video.play().catch(() => {});
    wk.postMessage({ t: 'grab-mode' });
  }
  notify();
}
// 桌面版：列出所有 EVE 窗口让用户选（多开时按角色名选，可以选几个），每个窗口截一张缩略图；
// 1.0.7 及更早的客户端没有 local_windows：不选，自动找（只能监视一个窗口）
async function listWindows() {
  if (LOCKED) return;
  let list;
  try { list = await tauri().invoke('local_windows'); }
  catch { if (!W.length) addWindow({ id: 0, title: '', name: '' }); return; }
  if (!list.length) { S.wins = null; ctx.showToast('没找到 EVE 窗口：先打开游戏', 'error', 5000); notify(); return; }
  S.wins = list.map((w) => ({ ...w, name: w.title.replace(/^EVE( - )?/, '') || 'EVE', src: '' }));
  notify();
  for (const w of S.wins) {
    if (w.minimized) continue;
    try {
      const buf = await tauri().invoke('local_grab', { rect: null, hwnd: w.id, thumb: 360 });
      const v = new DataView(buf);
      w.src = toUrl({ width: v.getUint32(0, true), height: v.getUint32(4, true), data: new Uint8ClampedArray(buf.slice(8)) });
    } catch { w.src = ''; w.blocked = true; }
    notify();
  }
}
const watching = (id) => W.some((w) => w.native && w.hwnd === id);
const freeWins = () => (S.wins || []).filter((x) => !x.minimized && !watching(x.id));
function useWindow(id) {
  if (LOCKED) return;
  const x = S.wins?.find((y) => y.id === id);
  if (!x || watching(x.id)) return;
  if (x.minimized) { ctx.showToast('这个窗口最小化了：先把游戏窗口还原，再点「刷新」', 'info', 5000); return; }
  addWindow(x);
  // 还有没监视的窗口：列表留着，接着点可以一起监视
  if (!freeWins().length) S.wins = null;
  notify();
}
function useAll() {
  if (LOCKED) return;
  freeWins().forEach(addWindow);
  S.wins = null;
  notify();
}
function addWindow(x) {
  const w = newWatch({ native: true, hwnd: x.id, title: x.title, name: x.name });
  W.push(w);
  if (x.title) { T.lastWins = [x.title, ...(T.lastWins || []).filter((t) => t !== x.title)].slice(0, 8); save(); }
  startWorker(w);
  return w;
}
function windowsHtml() {
  const esc = ctx.esc;
  const last = T.lastWins || [];
  return `<div class="ka-opt ka-stack lw-opts"><span><b>选择要监视的 EVE 窗口</b><small>点一下就开始监视它；多开可以接着点别的窗口${S.wins.length > 1 ? `（找到 ${S.wins.length} 个窗口）` : ''}</small></span>
    <div class="lw-opt-grid">${S.wins.map((w) => { const on = watching(w.id), was = !on && last.includes(w.title); return `<button type="button" class="lw-opt lw-win${on ? ' on' : was ? ' last' : ''}" data-lw-win="${w.id}"${on ? ' disabled' : ''}>
      ${w.src ? `<img src="${w.src}" alt="">` : `<span class="lw-win-ph">${w.minimized ? '最小化了' : w.blocked ? '被挡住了，看不到预览' : '截图中…'}</span>`}
      <span class="lw-win-name"><span translate="no">${esc(w.name)}</span>${on ? ' <small>监视中</small>' : was ? ' <small>上次用的</small>' : ''}</span></button>`; }).join('')}</div>
    <div class="ka-actions">${freeWins().length > 1 ? '<button class="btn btn-primary btn-sm" data-lw-win-all>全部监视</button>' : ''}<button class="btn btn-ghost btn-sm" data-lw-wins>刷新</button><button class="btn btn-ghost btn-sm" data-lw-wins-x>${W.length ? '完成' : '取消'}</button></div></div>`;
}
// 给这个窗口开后台线程；native：桌面版截图（后台线程每次要画面都经这里调 local_grab）
function startWorker(w) {
  w.state = 'starting';
  w.since = Date.now();
  w.options = undefined;
  w.rows = []; w.people.clear(); w.gone.clear();
  const wk = new Worker(new URL('./local-worker.js?v=v11', import.meta.url), { type: 'module' });
  w.worker = wk;
  wk.onmessage = (e) => onWorker(w, e);
  if (w.native) wk.postMessage({ t: 'grab-mode' });
  if (manualOf(w)) wk.postMessage({ t: 'manual', rect: manualOf(w) });
  notify();
  return wk;
}
function stopWatch(w) {
  w.worker?.postMessage({ t: 'stop' });
  w.worker?.terminate();
  w.worker = null;
  w.stream?.getTracks().forEach((t) => t.stop());
  w.stream = null;
  if (w.video) { w.video.srcObject = null; w.video = null; }
  w.state = 'off';
  w.rows = []; w.people.clear(); w.gone.clear();
  const i = W.indexOf(w);
  if (i >= 0) W.splice(i, 1);
  if (S.pickW === w) closePick();
  notify();
}
const stopAll = () => [...W].forEach(stopWatch);

function grabFromVideo(w, rect) {
  const v = w.video;
  if (!v || !v.videoWidth) return null;
  const VW = v.videoWidth, VH = v.videoHeight;
  if (!w.canvas) w.canvas = document.createElement('canvas');
  if (w.canvas.width !== VW || w.canvas.height !== VH) { w.canvas.width = VW; w.canvas.height = VH; }
  const c = w.canvas.getContext('2d', { willReadFrequently: true });
  c.drawImage(v, 0, 0);
  const r = rect ? { x: Math.max(0, rect.x | 0), y: Math.max(0, rect.y | 0), w: Math.min(VW, rect.x + rect.w | 0) - Math.max(0, rect.x | 0), h: Math.min(VH, rect.y + rect.h | 0) - Math.max(0, rect.y | 0) } : { x: 0, y: 0, w: VW, h: VH };
  if (r.w <= 0 || r.h <= 0) return null;
  return c.getImageData(r.x, r.y, r.w, r.h);
}

function onWorker(w, e) {
  const m = e.data || {};
  if (!W.includes(w)) return;   // 已经停了
  if (m.t === 'grab' && w.native) {
    nativeGrab(w, m.rect, m.front).then((img) => {
      w.worker?.postMessage(img ? { t: 'grabbed', id: m.id, width: img.width, height: img.height, buffer: img.buffer } : { t: 'grabbed', id: m.id }, img ? [img.buffer] : []);
      if (!img && w.state !== 'noframe' && W.includes(w)) { w.state = 'noframe'; notify(); }
    });
  } else if (m.t === 'grab') {
    const img = grabFromVideo(w, m.rect);
    w.worker?.postMessage(img ? { t: 'grabbed', id: m.id, width: img.width, height: img.height, buffer: img.data.buffer } : { t: 'grabbed', id: m.id }, img ? [img.data.buffer] : []);
  } else if (m.t === 'status') {
    const prev = w.state;
    w.state = m.state;
    if (m.state === 'locked') { w.region = m.region; w.options = undefined; }
    if (m.state === 'locked' || m.state === 'lost') { w.rows = []; w.people.clear(); w.gone.clear(); }
    if (m.state === 'lost') w.since = Date.now();
    // 找了 8 秒还没找到：截几个像名单的地方给用户选
    if (m.state === 'locating' && w.options === undefined && Date.now() - w.since > 8000) askOptions(w);
    if (prev !== m.state) notify();
  } else if (m.t === 'rows') onRows(w, m);
  else if (m.t === 'ocr') ocrRow(w, m);
  else if (m.t === 'snapshot') showPick(w, m.frame);
  else if (m.t === 'options') {
    w.options = m.list.map((o) => ({ rect: o.rect, src: toUrl(o.img) }));
    notify();
  }
  else if (m.t === 'ended') stopWatch(w);
}

// ---------- 名单与报警 ----------
// 多开监视的几个角色（桌面版窗口标题里的名字）也算自己
const isMe = (name) => {
  const n = String(name || '').toLowerCase();
  return Boolean(n) && [...(ctx.selfNames?.() || []), ...T.me, ...W.map((w) => w.name).filter(Boolean)].some((x) => String(x).toLowerCase() === n);
};
const newPerson = (id, w) => ({ id, w, name: '', raw: '', look: 'ocr', alerted: false, first: Date.now(), cls: 'pending', y: 0 });
// 自己那一行没有图标，同联盟 / 同军团的人在游戏里一定带蓝 / 绿星：
// 没有图标、却和本地里带友方图标的人同联盟（或同军团）的，只可能是自己（或自己的另一个号）；绑定了 ESI 时也按联系人声望认友方
function findMates(w) {
  const orgs = w.friendOrgs = new Set();
  for (const p of w.people.values()) if (p.cls === 'friend' && p.affDone) { if (p.alliance) orgs.add(p.alliance); if (p.corp) orgs.add(p.corp); }
  for (const p of w.people.values()) if (!p.self && p.cls === 'none' && friendly(p)) { p.self = true; p.mate = true; }
  // 网页版没有窗口标题：名单里认出的自己（开始监视时就在、一直没有图标的那一行）当窗口名
  if (!w.name) w.me = [...w.people.values()].find((p) => p.init && p.charId)?.name || w.me;
}
// 自己：认出的名字是绑定的角色 / 点过「这是我」、和友方同联盟（findMates），或开始监视时就在、一直没有图标（后台线程标 mine）
const mine = (p) => p.self || p.init;
// 查到所属后认得出是友方：和本地里带友方图标的人同联盟 / 同军团，或 ESI 联系人声望是友方
const friendly = (p) => Boolean(p.affDone && (p.w?.friendOrgs.has(p.alliance) || p.w?.friendOrgs.has(p.corp) || ST.group({ char: p.charId, corp: p.corp, alliance: p.alliance }) === 'friend'));
// 名字和所属查完了（或查不到），可以下结论
const settled = (p) => p.look === 'miss' || p.affDone;
const alarming = (cls) => (cls === 'red' && T.red) || (cls === 'orange' && T.orange);
// 确认是敌对：红 / 橙（后台线程已确认颜色）等名字和所属查完（最多 2 秒）、不是友方；白名要名字和所属查完、不是自己和友方。
// 「只看色块」（withName 关）时红 / 橙颜色确认了就算，不等名字
const hostile = (p) => !mine(p) && ((p.cls === 'red' || p.cls === 'orange')
  ? !T.withName || ((settled(p) || Date.now() - p.hostileAt > 2000) && !friendly(p))
  : p.cls === 'none' && (!T.withName || (settled(p) && !friendly(p))));
// 本地里红名（红 / 橙，颜色已确认）与白名的人数：不算自己、不算查出来是友方的
function counts(w) {
  let red = 0, white = 0;
  for (const p of w.people.values()) {
    if (mine(p) || friendly(p)) continue;
    if (p.cls === 'red' || p.cls === 'orange') red++;
    else if (p.cls === 'none') white++;
  }
  return { red, white };
}
const countText = (c) => (c.red || c.white ? `本地 ${c.red} 个红名、${c.white} 个白名` : '本地没有红名 / 白名');

function onRows(w, m) {
  findMates(w);
  w.state = 'locked';   // 暂时截不到画面后又恢复了
  w.ms = m.ms;
  w.clipped = m.clipped;
  const alive = new Set();
  const fire = [];
  for (const r of m.rows) {
    alive.add(r.id);
    let p = w.people.get(r.id);
    // 滚出视野又滚回来的人后台线程会给回原编号：名字、所属、报过警都接着用
    if (!p) { p = w.gone.get(r.id) || newPerson(r.id, w); w.gone.delete(r.id); w.people.set(r.id, p); }
    p.first = r.first;
    Object.assign(p, { cls: r.cls, y: r.y, clipped: r.clipped, base: r.base, init: r.mine });
    // 红 / 橙：后台线程已确认颜色；默认再等名字和所属查完（最多 2 秒），是自己或友方（颜色认错）就不报
    if ((r.cls === 'red' || r.cls === 'orange') && !p.hostileAt) p.hostileAt = Date.now();
    if (!p.alerted && alarming(r.cls) && hostile(p)) { p.alerted = true; fire.push(p); }
    // 白名：认出名字、查到所属、确认不是自己后才报（基线里的不报：刚开始监视或换了星系）
    if (!p.alerted && T.neutral && r.cls === 'none' && !r.base && hostile(p)) { p.alerted = true; fire.push(p); }
  }
  for (const [id, p] of w.people) if (!alive.has(id) && !p.test) { w.people.delete(id); p.goneAt = Date.now(); w.gone.set(id, p); }
  for (const [id, p] of w.gone) if (Date.now() - p.goneAt > 10 * 60e3) w.gone.delete(id);
  w.rows = m.rows;
  if (fire.length) raise(w, fire);
  notify();
}

// w：哪个窗口；同时监视几个窗口时报警里写窗口名（win）
function raise(w, list) {
  const reds = list.filter((p) => p.cls === 'red' || p.cls === 'orange');
  // 只看色块（不识别名字）：只报人数
  const colorOnly = !T.withName && !list[0].test;
  const title = colorOnly ? `${reds.length ? '红名进本地' : '白名进本地'} · ${countText(counts(w))}` : reds.length ? `本地出现 ${reds.length} 个红名` : `本地来了 ${list.length} 个白名`;
  const at = Date.now();
  const win = W.length > 1 ? label(w) : '';
  const entry = { at, w, win, ids: colorOnly ? [] : list.map((p) => p.id), names: [], cls: reds.length ? 'red' : 'none', n: list.length, title, colorOnly };
  S.log.unshift(entry);
  S.log.length = Math.min(S.log.length, 30);
  S.lastAlert = at;
  clearTimeout(S.alertTimer);
  S.alertTimer = setTimeout(notify, 61e3);
  if (T.sound) beep(reds.length ? 4 : 2);
  if (T.web) card(entry);
  publishFloat();
  FF.alert('local');
  // 名字要等文字识别（一般不到 1 秒），系统通知与微信 / 邮箱等名字认出来再发，最多等 2 秒
  const t0 = Date.now();
  const later = () => {
    const ps = entry.ids.map((id) => w.people.get(id)).filter(Boolean);
    if (T.withName && ps.some((p) => p.look === 'ocr') && Date.now() - t0 < 2000) { setTimeout(later, 200); return; }
    entry.names = ps.map((p) => p.name || '?');
    const body = colorOnly ? '' : entry.names.join('、');
    const head = win ? `${win}：${title}` : title;
    if (T.notify && window.Notification?.permission === 'granted') {
      try { const n = new Notification(head, { body, tag: 'eve-local', renotify: true }); n.onclick = () => window.focus(); } catch { /* 忽略 */ }
    }
    if (!list[0].test) AP.push('local', { sig: 'local|' + at + '|' + body, text: body ? `${head} · ${body}` : head });
    notify();
  };
  if (T.withName) setTimeout(later, 200); else later();
}

// 提示音：有红名 4 声、其他 2 声；声音和音量在个性化设置里换（alert-sound.js）
function beep(n) { SND.play('local', n); }

let layer = null;
function card(entry) {
  if (!layer) {
    layer = document.createElement('div');
    layer.className = 'ka-layer';
    layer.innerHTML = '<div class="ka-cards lw-cards" aria-live="assertive"></div>';
    document.body.appendChild(layer);
    layer.addEventListener('click', (e) => { const c = e.target.closest('.ka-card'); if (c) c.remove(); });
  }
  const box = layer.querySelector('.ka-cards');
  const el = document.createElement('div');
  el.className = 'ka-card lw-card' + (entry.cls === 'red' ? ' here' : '');
  el.dataset.lwAt = entry.at;
  box.prepend(el);
  paintCard(entry);
  while (box.children.length > 4) box.lastChild.remove();
  setTimeout(() => el.remove(), 30e3);
}
function paintCard(entry) {
  const el = layer?.querySelector(`[data-lw-at="${entry.at}"]`);
  if (!el) return;
  const ps = entry.ids.map((id) => entry.w.people.get(id)).filter(Boolean);
  el.innerHTML = `<div class="ka-head"><span class="ka-badge">本地</span>${entry.win ? `<span class="ka-badge lw-win-tag" translate="no">${ctx.esc(entry.win)}</span>` : ''}<b>${ctx.esc(entry.title)}</b><button class="ka-close" data-ka-close aria-label="关闭">×</button></div>
    <div class="ka-body">${entry.colorOnly ? '' : ps.length ? ps.map((p) => `<span class="lw-card-who"><i class="lw-dot ${p.cls}"></i>${p.name ? `<span translate="no">${ctx.esc(p.name)}</span>` : '<span>识别中…</span>'}${p.st ? ` <small>${statLine(p)}</small>` : ''}</span>`).join('') : ctx.esc(entry.names.join('、'))}</div>
    <div class="ka-meta">${new Date(entry.at).toLocaleTimeString('zh-CN', { hour12: false })}</div>`;
}

// ---------- 文字识别 → 角色 → 击杀记录 ----------
let ocr = null;
function loadScript(src) {
  return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('文字识别加载失败')); document.head.append(s); });
}
function ocrWorker() {
  if (!ocr) {
    ocr = (async () => {
      if (!window.Tesseract) await loadScript(OCR_BASE + 'tesseract.min.js');
      const w = await window.Tesseract.createWorker('eng', 1, { workerPath: OCR_BASE + 'worker.min.js', corePath: OCR_BASE + 'core/', langPath: OCR_BASE + 'lang/', workerBlobURL: false });
      await w.setParameters({ tessedit_pageseg_mode: '7', tessedit_char_whitelist: WHITE, preserve_interword_spaces: '1' });
      return w;
    })().catch((e) => { ocr = null; throw e; });
  }
  return ocr;
}
// 识别排队（一个识别线程，一次一行）
let ocrQ = Promise.resolve();
function ocrRow(w, m) {
  // 识别请求比名单（rows）先到：先建好这个人
  if (!w.people.has(m.id)) w.people.set(m.id, newPerson(m.id, w));
  // 只看色块：不识别名字（打开「色块 + 人物名」时再补认）
  if (!T.withName) { w.people.get(m.id).look = 'off'; return; }
  ocrQ = ocrQ.then(async () => {
    const p = w.people.get(m.id) || w.gone.get(m.id);
    if (!p) return;
    try {
      const w = await ocrWorker();
      const c = document.createElement('canvas');
      c.width = m.img.width; c.height = m.img.height;
      c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(m.img.data.buffer || m.img.data), m.img.width, m.img.height), 0, 0);
      const { data } = await w.recognize(c);
      p.raw = cleanName(data.text);
    } catch (e) {
      console.warn('本地红名：文字识别失败', e);
      p.raw = '';
    }
    p.clipped = m.clipped;
    p.self = isMe(p.raw);
    p.name = p.raw;
    p.look = p.raw ? 'look' : 'miss';
    notify();
    if (p.raw) identify(p).catch(() => {});
  });
}
// 编辑距离（文字识别认错的字母数）
function lev(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}
const cleanName = (s) => String(s || '').replace(/\s+/g, ' ').trim().replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '');

// 名字 → 角色 ID：先按识别出的完整名字查 ESI；查不到（文字识别认错一两个字母）或名字被截断时在本站按开头几个字母搜，
// 和识别结果最像（编辑距离最小、且在容许范围内）的只有一个才认；截断的名字只比较能看到的那一段。
// 多个同样像的（常是同一人的一串小号）不猜：显示识别到的文字并标「…?」，免得显示别人的击杀记录
async function identify(p) {
  let id = 0, cand = 0;
  // 判成截断的也先按完整名字查一次：几个名字碰巧一样长时会被误判成截断
  id = (await ST.idsByName([p.raw])).get(p.raw.toLowerCase()) || 0;
  if (id) p.clipped = false;
  if (!id) {
    const pre = (p.clipped ? p.raw.slice(0, -1) : p.raw).trim().toLowerCase();
    const tol = Math.max(1, Math.floor(pre.length * 0.2));
    for (const q of [...new Set([pre, pre.slice(0, 4)])]) {
      if (q.length < 3) continue;
      const d = await fetch('/api/kb/search?q=' + encodeURIComponent(q) + (IS_TQ ? '' : '&server=' + SERVER.id)).then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
      const hits = (d.results || []).filter((x) => x.category === 'character')
        .map((x) => ({ ...x, d: lev(pre, (p.clipped ? x.name.slice(0, pre.length) : x.name).toLowerCase()) })).filter((x) => x.d <= tol);
      if (!hits.length) continue;
      const best = Math.min(...hits.map((x) => x.d));
      const top = hits.filter((x) => x.d === best);
      cand = top.length;
      if (top.length === 1) { id = top[0].id; p.name = top[0].name; }
      break;
    }
  }
  if (!p.w.people.has(p.id)) return;
  p.charId = id;
  p.cand = cand;
  p.look = id ? 'ok' : 'miss';
  if (!p.self && isMe(p.name)) p.self = true;
  notify();
  if (!id) return;
  const aff = (await ST.affiliation([id])).get(id) || {};
  p.corp = aff.corp || 0;
  p.alliance = aff.alliance || 0;
  const { names } = await ctx.resolveNames([p.corp, p.alliance].filter(Boolean));
  p.corpName = names.get(p.corp) || '';
  p.allianceName = names.get(p.alliance) || '';
  p.affDone = true;
  notify();
  const res = await fetch('/api/v1/pilots?ids=' + id + (IS_TQ ? '' : '&server=' + SERVER.id)).catch(() => null);
  const d = res?.ok ? await res.json().catch(() => ({})) : {};
  p.st = d.pilots?.[id] || { kills: 0, losses: 0, solo: 0, ships: [] };
  const ships = (p.st.ships || []).slice(0, 3).map(([t]) => t);
  const types = ships.length ? await ctx.resolveTypeNames(ships).catch(() => new Map()) : new Map();
  p.ships = ships.map((t) => types.get(t) || '#' + t);
  notify();
}
const statLine = (p) => (p.st ? `近 30 天 击杀 ${p.st.kills} · 损失 ${p.st.losses}${p.ships?.length ? ' · ' + p.ships.join(' / ') : ''}` : '');

// ---------- 悬浮窗 ----------
function publishFloat() {
  if (!FF.isOpen('local') && !S.floatOn && !running()) return;
  FF.publish('local', floatData());
}
export function floatData() {
  const st = status();
  const gs = (W.length ? W : [testW]).map(groupData);
  const sum = (k) => gs.reduce((n, g) => n + g[k], 0);
  // 最外层是所有窗口合在一起（旧版悬浮窗只认这些）；同时监视几个窗口时 groups 分窗口列
  return {
    on: st.on, locked: LOCKED, status: st.text, clipped: gs.some((g) => g.clipped), n: sum('n'), hidden: sum('hidden'),
    colorOnly: !T.withName, reds: sum('reds'), whites: sum('whites'), moreRed: sum('moreRed'), moreWhite: sum('moreWhite'),
    items: gs.flatMap((g) => g.items), groups: W.length > 1 ? gs : null
  };
}
function groupData(w) {
  const all = [...w.people.values()].filter((p) => !mine(p));
  // 悬浮窗只列认出来、确认是敌对的人（颜色确认了、名字认出来、所属查完且不是友方）；
  // 颜色确认了但名字没认全的只写「还有 N 个红名」；只看色块（不识别名字）时不列人，只写红名、白名各几个
  const sure = (p) => hostile(p) && p.name && p.affDone && !friendly(p);
  const people = !T.withName ? [] : all.filter((p) => (T.onlyHostile ? sure(p) : shown(p))).sort((a, b) => rank(a) - rank(b) || a.y - b.y);
  const c = counts(w);
  const listed = (f) => people.filter((p) => f(p.cls)).length;
  const moreRed = T.withName && T.onlyHostile ? Math.max(0, c.red - listed((x) => x === 'red' || x === 'orange')) : 0;
  const moreWhite = T.withName && T.onlyHostile ? Math.max(0, c.white - listed((x) => x === 'none')) : 0;
  return {
    name: label(w), status: winText(w), clipped: Boolean(w.clipped && T.withName), n: w.rows.length,
    hidden: T.withName && T.onlyHostile ? Math.max(0, all.length - people.length - moreRed - moreWhite) : 0,
    reds: c.red, whites: c.white, moreRed, moreWhite,
    items: people.map((p) => ({
      id: p.charId || 0, key: w.key + ':' + p.id, cls: p.cls, name: p.name || '', sure: Boolean(p.charId) || !p.clipped, look: p.look, clipped: p.clipped,
      org: [p.allianceName, p.corpName].filter(Boolean).join(' · '),
      st: p.st ? { kills: p.st.kills, losses: p.st.losses, solo: p.st.solo || 0, ships: p.ships || [], last: p.st.last || '' } : null,
      fresh: !p.base && Date.now() - p.first < 60e3
    }))
  };
}
// 「只显示红名 / 白名」开着时：友方（蓝、绿、紫等）、自己、刚出现还没定颜色的不显示
const shown = (p) => !T.onlyHostile || (!mine(p) && (p.cls === 'red' || p.cls === 'orange' || p.cls === 'none'));
const rank = (p) => ({ red: 0, orange: 1, none: 2, pending: 3, friend: 4 }[p.cls] ?? 5);
export function startFloat() { S.floatOn = true; publishFloat(); }

// ---------- 从截图里选 / 手动框选 ----------
function askOptions(w) {
  w.options = null;
  w.worker?.postMessage({ t: 'options' });
  notify();
}
function toUrl(img) {
  const c = document.createElement('canvas');
  c.width = img.width; c.height = img.height;
  c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(img.data.buffer || img.data), img.width, img.height), 0, 0);
  return c.toDataURL();
}
// 框选的区域按窗口标题（角色）记，网页版共享的画面没有标题，共用一个
function useRect(w, rect) {
  const by = T.manualBy = { ...(T.manualBy || {}) };
  if (rect) by[w.title || ''] = rect; else delete by[w.title || ''];
  save();
  w.since = Date.now();
  w.options = undefined;
  w.worker?.postMessage({ t: 'manual', rect: rect || null });
  notify();
}
function askPick(w) {
  w.worker?.postMessage({ t: 'snapshot' });
}
function showPick(w, frame) {
  if (!frame) { ctx.showToast(w.native && w.grabErr === 'minimized' ? 'EVE 窗口最小化了：先把游戏窗口还原' : '还没有收到画面', 'error'); return; }
  closePick();
  const wrap = document.createElement('div');
  wrap.className = 'lw-pick';
  wrap.innerHTML = `<div class="lw-pick-bar"><b>拖动鼠标框住本地频道的成员列表（含左边的图标）</b>${W.length > 1 ? `<span class="ka-badge lw-win-tag" translate="no">${ctx.esc(label(w))}</span>` : ''}<span class="lw-pick-btns"><button class="btn btn-ghost btn-sm" data-lw-pick-auto>改回自动识别</button><button class="btn btn-ghost btn-sm" data-lw-pick-close>取消</button></span></div><div class="lw-pick-stage"><canvas></canvas><i class="lw-pick-rect" hidden></i></div>`;
  document.body.append(wrap);
  S.pick = wrap;
  S.pickW = w;
  const cv = wrap.querySelector('canvas');
  cv.width = frame.width; cv.height = frame.height;
  cv.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(frame.data.buffer || frame.data), frame.width, frame.height), 0, 0);
  const box = wrap.querySelector('.lw-pick-rect');
  let a = null;
  const stage = wrap.querySelector('.lw-pick-stage');
  // x / y：画面坐标；cx / cy：在 stage 里的显示坐标（画框用）
  const pt = (e) => {
    const r = cv.getBoundingClientRect(), s = stage.getBoundingClientRect();
    const px = Math.min(r.right, Math.max(r.left, e.clientX)), py = Math.min(r.bottom, Math.max(r.top, e.clientY));
    return { x: (px - r.left) * frame.width / r.width, y: (py - r.top) * frame.height / r.height, cx: px - s.left, cy: py - s.top };
  };
  cv.addEventListener('pointerdown', (e) => { a = pt(e); cv.setPointerCapture(e.pointerId); box.hidden = false; Object.assign(box.style, { left: a.cx + 'px', top: a.cy + 'px', width: 0, height: 0 }); });
  cv.addEventListener('pointermove', (e) => {
    if (!a) return;
    const b = pt(e);
    Object.assign(box.style, { left: Math.min(a.cx, b.cx) + 'px', top: Math.min(a.cy, b.cy) + 'px', width: Math.abs(b.cx - a.cx) + 'px', height: Math.abs(b.cy - a.cy) + 'px' });
  });
  cv.addEventListener('pointerup', (e) => {
    if (!a) return;
    const b = pt(e);
    const rect = { x: Math.round(Math.min(a.x, b.x)), y: Math.round(Math.min(a.y, b.y)), w: Math.round(Math.abs(b.x - a.x)), h: Math.round(Math.abs(b.y - a.y)) };
    a = null;
    if (rect.w < 30 || rect.h < 30) { box.hidden = true; return; }
    useRect(w, rect);
    closePick();
    ctx.showToast('已按框选的区域找本地列表', 'success');
  });
  wrap.addEventListener('click', (e) => {
    if (e.target.closest('[data-lw-pick-close]')) closePick();
    else if (e.target.closest('[data-lw-pick-auto]')) { useRect(w, null); closePick(); }
  });
}
function closePick() { S.pick?.remove(); S.pick = null; S.pickW = null; }

// ---------- 面板 ----------
let panel = null, shell = null;
const sw = (key, label, sub = '', tip = '') => `<label class="ka-opt"${tip ? ` title="${tip}"` : ''}><span><b>${label}</b>${sub ? `<small>${sub}</small>` : ''}</span><input type="checkbox" class="ka-switch" data-lw-set="${key}"${T[key] ? ' checked' : ''}></label>`;
const sec = (title, body) => `<section class="ka-sec"><h4 class="ka-h">${title}</h4>${body}</section>`;

function renderPanel() {
  if (!panel || !shell?.isOpen(panel)) return;
  const sc = panel.closest('.modal-body') || panel;
  const top = sc.scrollTop;
  panel.innerHTML = drawPanel();
  sc.scrollTop = top;
}
// 自动找不到：列出截好的几个候选区域让用户点；都不是再自己框选
function optionsHtml(w) {
  if (manualOf(w)) return '';
  const tip = '确认本地频道窗口露在外面、成员列表显示着（不要最小化 EVE）';
  if (w.options === null || w.options === undefined) return `<p class="ka-warn">还没找到本地频道：${tip}。正在截取可能的位置…</p>`;
  // 一个像名单的地方都没有（比如本地只有一两个彩色图标）：直接让用户在截图上框出来
  if (!w.options.length) return `<div class="ka-opt ka-stack lw-opts"><span><b>没认出本地频道</b><small>截一张游戏画面，把本地成员列表框出来就行（${tip}）</small></span>
    <div class="ka-actions"><button class="btn btn-primary btn-sm" data-lw-pick="${w.key}">截图框选</button><button class="btn btn-ghost btn-sm" data-lw-reopt="${w.key}">重新截取</button></div></div>`;
  return `<div class="ka-opt ka-stack lw-opts"><span><b>没认出哪个是本地频道，下面哪个是？</b><small>点一下就用它；都不是的话点「都不是，自己框选」</small></span>
    <div class="lw-opt-grid">${w.options.map((o, i) => `<button type="button" class="lw-opt" data-lw-opt="${w.key}:${i}"><img src="${o.src}" alt="候选 ${i + 1}"></button>`).join('')}</div>
    <div class="ka-actions"><button class="btn btn-ghost btn-sm" data-lw-pick="${w.key}">都不是，自己框选</button><button class="btn btn-ghost btn-sm" data-lw-reopt="${w.key}">重新截取</button></div></div>`;
}
// 「监视」一栏里一个窗口：名字、状态、手动框选 / 停止；找不到本地时的候选区域、手动框选的说明、名字显示不全的提示
function watchHtml(w) {
  const esc = ctx.esc;
  const multi = W.length > 1;
  const slow = w.state !== 'locked' && Date.now() - w.since > 8000;
  const region = w.region && w.state === 'locked' ? `<span>本地列表 ${w.region.w}×${w.region.h}${manualOf(w) ? '（手动框选）' : ''} · 每次 ${w.ms} 毫秒</span>` : '';
  return `<div class="ka-opt${multi ? ' lw-watch' : ''}"><span><b>${w.name || multi ? `正在监视：<span translate="no">${esc(label(w))}</span>` : '正在监视'}</b><small>${multi || !region ? `<span>${esc(winText(w))}</span>${region ? ' · ' : ''}` : ''}${region}</small></span>
      <span class="ka-ctl"><button class="btn btn-ghost btn-sm" data-lw-pick="${w.key}">手动框选</button><button class="btn btn-ghost btn-sm" data-lw-stop="${w.key}">停止</button></span></div>
    ${slow ? optionsHtml(w) : ''}
    ${manualOf(w) ? `<div class="ka-opt"><span><b>只在选定的区域里找</b><small>${w.state === 'manual-miss' ? '选定的区域里没有成员列表了（窗口挪动过？）' : '本地频道窗口挪动后要重新选'}</small></span><button class="btn btn-ghost btn-sm" data-lw-auto="${w.key}">改回自动识别</button></div>` : ''}
    ${w.clipped && T.withName ? '<p class="ka-warn">有名字显示不全（标「…?」的没认出来）：把本地频道的成员列表拉宽一点就好</p>' : ''}`;
}
// 一个窗口的本地名单
function peopleHtml(people) {
  const esc = ctx.esc;
  return `<ul class="lw-list">${people.map((p) => `<li class="lw-row ${p.cls}${mine(p) ? ' self' : ''}">
        <i class="lw-dot ${p.cls}" title="${CLS[p.cls] || ''}"></i>
        <span class="lw-who"><b>${p.charId ? `<a class="kb-link" href="#kb/character/${p.charId}" translate="no">${esc(p.name)}</a>` : p.name ? `<span translate="no">${esc(p.name)}</span>` : `<span>${p.look === 'ocr' ? '识别中…' : '没认出来'}</span>`}</b>${!p.charId && p.clipped && p.name ? `<small class="lw-unsure" title="${p.cand ? `名字显示不全，同前缀的有 ${p.cand} 个人` : '名字显示不全，没查到'}">…?</small>` : ''}${mine(p) ? ` <small${p.mate ? ' title="没有声望图标，又和本地里的友方同联盟 / 同军团，应该是你自己"' : !p.self ? ' title="开始监视时就在本地、一直没有声望图标，当作你自己"' : ''}>（我）</small>` : ''}
          <small>${p.charId ? ST.badge({ char: p.charId, corp: p.corp, alliance: p.alliance }) : ''}<span translate="no">${esc([p.allianceName, p.corpName].filter(Boolean).join(' · '))}</span>${p.st ? ` · ${statLine(p)}` : ''}</small></span>
        ${p.raw && !mine(p) && p.cls === 'none' ? `<button class="btn btn-ghost btn-sm" data-lw-me="${esc(p.raw)}" title="以后不对这个名字报警">这是我</button>` : ''}</li>`).join('')}</ul>`;
}

function drawPanel() {
  if (LOCKED) return lockedPanel();
  if (!supported()) return `<p class="ka-warn">${whyNot()}</p>`;
  const esc = ctx.esc;
  const st = status();
  const on = st.on;
  const multi = W.length > 1;
  const everyone = W.flatMap((w) => [...w.people.values()]);
  const hid = everyone.filter((p) => !shown(p)).length;
  const listOf = (w) => [...w.people.values()].filter(shown).sort((a, b) => a.y - b.y);
  const emptyText = (w) => (w.people.size ? '本地没有红名 / 白名' : '还没有识别到名单');
  const ago = (t) => { const m = Math.floor((Date.now() - t) / 60e3); return m < 1 ? '刚刚' : m < 60 ? m + ' 分钟前' : Math.floor(m / 60) + ' 小时前'; };
  // 本地名单：同时监视几个窗口时按窗口分开列
  const one = (w) => (!T.withName ? `<p class="ka-empty">${countText(counts(w))}（只看色块，不识别名字）</p>` : listOf(w).length ? peopleHtml(listOf(w)) : `<p class="ka-empty">${emptyText(w)}</p>`);
  const names = !on ? `<p class="ka-empty">${T.withName ? '开始监视后显示本地里的人' : '开始监视后显示红名、白名人数'}</p>`
    : !multi ? one(W[0])
      : W.map((w) => `<h5 class="lw-win-h"><span translate="no">${esc(label(w))}</span><small>本地 ${w.rows.length} 人</small></h5>${one(w)}`).join('');
  return `
    <div class="ka-top"><span class="ka-status${on ? ' on' : ''}"><i></i>${esc(st.text)}</span>${FF.buttonHtml('local')}</div>
    <p class="ka-note">${tauri() ? '直接截取 EVE 窗口，自动找到本地频道的成员列表，每 0.1 秒看一次；画面只在本机处理，不会上传' : '共享 EVE 窗口后自动找到本地频道的成员列表，每 0.1 秒看一次；画面只在本机处理，不会上传'}</p>
    ${sec('监视', `<div class="ka-list">
      ${on ? W.map(watchHtml).join('') : `<div class="ka-opt"><span><b>${tauri() ? '监视游戏画面' : '共享游戏画面'}</b><small>${tauri() ? '点「开始」后选择 EVE 窗口，多开可以选几个，游戏不要最小化' : '选择 EVE 窗口（或整个屏幕），多开可以再添加'}</small></span>
        <span class="ka-ctl">${S.wins ? '' : '<button class="btn btn-primary btn-sm" data-lw-start>开始</button>'}</span></div>`}
      ${S.wins ? windowsHtml() : on ? `<div class="ka-opt"><span><b>${multi ? `同时监视 ${W.length} 个窗口` : '多开'}</b></span>
        <span class="ka-ctl"><button class="btn btn-ghost btn-sm" data-lw-start>添加窗口</button>${multi ? '<button class="btn btn-ghost btn-sm" data-lw-stop-all>全部停止</button>' : ''}</span></div>` : ''}
      ${sw('red', '红名报警', '声望恶劣、敌对', '图标为红色的人一出现就报警')}
      ${sw('orange', '橙名报警', '声望不良、嫌犯、罪犯', '图标为橙色 / 黄色的人一出现就报警')}
      ${sw('neutral', '白名也报警', '没有声望图标的人（中立）', '00 区里中立一般也是敌人；名字认出来、确认不是自己后才报')}
      ${sw('withName', '色块 + 人物名一起预警', '关掉就只看色块：颜色确认了马上报警', '开着时等名字和所属查完（最多 2 秒）再报，并排除自己和友方；关掉报得快，但颜色认错的友方也会报')}
    </div>`)}
    ${sec('提醒方式', `<div class="ka-list">
      ${sw('sound', '提示音', '<button type="button" class="link-btn" data-open-prefs="sound">换声音、调音量</button>')}
      ${sw('web', '网页卡片', '', '右上角弹出卡片')}
      ${sw('notify', '系统通知', '', '浏览器在后台时也能看到（需要允许通知）')}
      ${AP.switchHtml('local')}
    </div>
    <div class="ka-actions"><button class="btn btn-ghost btn-sm" data-lw-test>测试提醒</button></div>`)}
    ${sec(`本地名单${everyone.length ? `（${everyone.length}）` : ''}`, `<div class="ka-list">${sw('onlyHostile', '只显示红名 / 白名', hid ? `已隐藏 ${hid} 个友方` : '友方（蓝、绿、紫等）不显示', '关掉就显示本地里的所有人；悬浮窗也一样')}</div>` + names)}
    ${T.me.length ? sec('不报警的名字', `<div class="ka-chips">${T.me.map((n, i) => `<span class="ka-chip"><span translate="no">${esc(n)}</span><button class="ka-close" data-lw-unme="${i}" aria-label="移除">×</button></span>`).join('')}</div>`) : ''}
    ${sec('最近报警', S.log.length ? `<ul class="ka-history">${S.log.map((r) => `<li><span class="ka-badge${r.cls === 'red' ? '' : ' clear'}">${r.cls === 'red' ? '红名' : '白名'}</span><span>${r.win ? `<span class="lw-win-tag" translate="no">${esc(r.win)}</span>` : ''}<span translate="no">${esc(r.names.join('、') || '…')}</span></span><small>${ago(r.at)}</small></li>`).join('')}</ul>` : '<p class="ka-empty">还没有报警</p>')}`;
}

// 国服桌面版：只留「监视」一栏，「开始」和报警开关变灰不能点，其余设置不显示
function lockedPanel() {
  const off = (label, sub) => `<label class="ka-opt"><span><b>${label}</b><small>${sub}</small></span><input type="checkbox" class="ka-switch" disabled></label>`;
  return `
    <div class="ka-top"><span class="ka-status"><i></i>${ctx.esc(status().text)}</span></div>
    <p class="ka-note">晨曦、曙光服的桌面版不截取 EVE 游戏画面，本地红名用不了，切到宁静服可以用</p>
    ${sec('监视', `<div class="ka-list ka-locked">
      <div class="ka-opt"><span><b>监视游戏画面</b><small>不截取游戏画面，也不能手动开始</small></span>
        <span class="ka-ctl"><button class="btn btn-primary btn-sm" disabled>开始</button></span></div>
      ${off('红名报警', '声望恶劣、敌对')}
      ${off('橙名报警', '声望不良、嫌犯、罪犯')}
    </div>`)}`;
}

export function mountPanel(el, opts) {
  if (panel) return;
  panel = el;
  shell = opts;
  AP.bindSwitch(panel);
  panel.addEventListener('click', (e) => {
    if (LOCKED) return;
    const t = (sel) => e.target.closest(sel);
    // 按钮上的 data-lw-xxx="窗口编号"
    const wOf = (sel, attr) => W.find((w) => w.key === Number(String(t(sel).dataset[attr]).split(':')[0]));
    if (t('[data-lw-start]')) start();
    else if (t('[data-lw-win]')) useWindow(Number(t('[data-lw-win]').dataset.lwWin));
    else if (t('[data-lw-win-all]')) useAll();
    else if (t('[data-lw-wins]')) listWindows();
    else if (t('[data-lw-wins-x]')) { S.wins = null; notify(); }
    else if (t('[data-lw-stop-all]')) stopAll();
    else if (t('[data-lw-stop]')) { const w = wOf('[data-lw-stop]', 'lwStop'); if (w) stopWatch(w); }
    else if (t('[data-lw-pick]')) { const w = wOf('[data-lw-pick]', 'lwPick'); if (w) askPick(w); }
    else if (t('[data-lw-opt]')) {
      const w = wOf('[data-lw-opt]', 'lwOpt'), o = w?.options?.[Number(t('[data-lw-opt]').dataset.lwOpt.split(':')[1])];
      if (o) { useRect(w, o.rect); ctx.showToast('已选定，开始监视这个列表', 'success'); }
    }
    else if (t('[data-lw-reopt]')) { const w = wOf('[data-lw-reopt]', 'lwReopt'); if (w) askOptions(w); }
    else if (t('[data-lw-auto]')) { const w = wOf('[data-lw-auto]', 'lwAuto'); if (w) useRect(w, null); }
    else if (t('[data-lw-test]')) test();
    else if (t('[data-lw-me]')) { const n = t('[data-lw-me]').dataset.lwMe; if (!T.me.includes(n)) T.me.push(n); save(); for (const w of W) for (const p of w.people.values()) if (isMe(p.raw)) p.self = true; notify(); }
    else if (t('[data-lw-unme]')) { T.me.splice(Number(t('[data-lw-unme]').dataset.lwUnme), 1); save(); notify(); }
    else if (t('.kb-link')) shell.close();
  });
  panel.addEventListener('change', async (e) => {
    const s = e.target.closest('[data-lw-set]');
    if (!s || LOCKED) return;
    const key = s.dataset.lwSet;
    if (key === 'notify' && s.checked && window.Notification && Notification.permission !== 'granted') {
      const p = await Notification.requestPermission().catch(() => 'denied');
      if (p !== 'granted') { s.checked = false; ctx.showToast('浏览器没有允许通知', 'error'); return; }
    }
    T[key] = s.checked;
    save();
    // 打开「色块 + 人物名」：之前没认的名字补认
    if (key === 'withName' && T.withName) for (const w of W) for (const p of w.people.values()) if (p.look === 'off') { p.look = 'ocr'; w.worker?.postMessage({ t: 'reocr', id: p.id }); }
    notify();
  });
}
export function showPanel() { renderPanel(); }

function test() {
  if (!T.sound && !T.web && !T.notify && !FF.isOpen('local')) { ctx.showToast('先打开提示音、网页卡片或系统通知', 'info'); return; }
  const id = -Date.now();
  const w = W[0] || testW;
  w.people.set(id, { id, w, cls: 'red', name: '测试红名', raw: '测试红名', look: 'ok', first: Date.now(), y: -1, test: true });
  raise(w, [w.people.get(id)]);
  publishFloat();
  setTimeout(() => { w.people.delete(id); notify(); }, 5000);
}
