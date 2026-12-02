// ===== 消息推送：企业微信 / 邮箱 / QQ 群 / Server酱 / PushPlus / 钉钉 / 飞书 / Bark（击杀预警、本地日志、本地红名、虫洞求救、订单被压价、会战、到价提醒、角色提醒共用）=====
// 「预警」弹窗的「消息推送」标签页（alert-center.js）：
//   企业微信：群里添加「群机器人」，把它的 Webhook 地址填进来；
//   邮箱：用户自己的发件邮箱 + 授权码（SMTP 服务器按邮箱域名自动填，也可手改），发给自己指定的收件邮箱；保存时先发一封测试，成功才保存。
//   QQ 群：QQ 没有群 webhook，用户自己运行 OneBot 11 程序（登录一个 QQ 号），填它的 HTTP 地址、access_token、群号；
//     服务器转发到 {地址}/send_group_msg，所以地址要能从公网访问（本机 / 局域网地址在这里就拦下）。保存时先发一条测试。
//   Server酱、PushPlus、钉钉、飞书、Bark（TK）：只填 key（钉钉、飞书可加签名密钥），保存时先发一条测试，成功才保存；没设置的收在「添加渠道」里。
//   每个渠道分别勾选推送哪种预警。都经击杀记录服务转发（/api/kb/push/*，浏览器不能直接跨域调企业微信，也不能直连 SMTP），
//   邮箱账号和授权码只存在本机浏览器，每次发信随请求带给服务器，服务器不保存。
// 发送：push(src, { sig, text, url })。多个标签页同一条只发一次（sig 记在 localStorage 5 分钟）；
//   同一渠道把一段时间里的提醒合并成一条（企业微信至少隔 5 秒，邮件至少隔 60 秒，上次发送时间多个标签页共用）。
//   内容语言跟随界面语言（调用方用 alert-mail.js 的 L() 生成文字）。
// 设置存在 eve-alert-push-v1（各服务器共用）：{ wecom: { key, use: { 提醒种类: 是否推送 } }, mail: { user, pass, to, host, port, security, ok, use },
//   onebot: { url, token, group, use }, sct / pushplus / …: { key, secret, use } }；
//   种类见 SRC；技能队列、工业任务、行星开采、订单成交、合同只能推送（char-alerts.js 在有渠道要推时才去读角色数据）。
//   ok：测试邮件发成功过（这之后才推送）。
// 下面还有「服务器托管」分区（alert-host.js）：托管了的预警由服务器推送，这里的 push 跳过，免得重复。

import { SERVER } from './server.js?v=s4';
import { L } from './alert-mail.js?v=v8';
import * as AH from './alert-host.js?v=v9';

let ctx;   // esc, showToast
const KEY = 'eve-alert-push-v1';
const SENT_KEY = 'eve-alert-pushed';
const LAST_KEY = 'eve-alert-push-last';
const API = '/api/kb/push/';
// 只填 key 的渠道：名称、说明、输入框提示、从粘贴的内容里取 key 的正则、签名密钥（[提示, 格式]）、合并间隔
const TK = {
  sct: { name: 'Server酱', sub: '推送到微信', ph: 'SendKey（SCT 开头）', re: /(SCT[0-9A-Za-z]{10,60}|sctp\d{1,12}t[0-9A-Za-z]{10,60})/, gap: 60e3 },
  pushplus: { name: 'PushPlus', sub: '推送到微信公众号', ph: 'token（32 位）', re: /\b([0-9a-f]{32})\b/i, gap: 30e3 },
  dingtalk: { name: '钉钉', sub: '群机器人', ph: 'https://oapi.dingtalk.com/robot/send?access_token=…', re: /access_token=([0-9a-f]{64})/i, secret: ['加签密钥（SEC 开头，没开加签就留空）', /^SEC[0-9a-f]{64}$/], gap: 5e3 },
  feishu: { name: '飞书', sub: '群机器人', ph: 'https://open.feishu.cn/open-apis/bot/v2/hook/…', re: /\/hook\/([0-9a-f-]{36})/i, secret: ['签名校验密钥（没开就留空）', /^[0-9A-Za-z]{10,64}$/], gap: 5e3 },
  bark: { name: 'Bark', sub: 'iPhone 通知', ph: 'https://api.day.app/你的key/ 或 key', re: /^(?:https:\/\/api\.day\.app\/)?([0-9A-Za-z]{16,40})(?:\/.*)?$/, gap: 5e3 }
};
const CH = ['wecom', 'mail', 'onebot', ...Object.keys(TK)];
const LABEL = { wecom: '企业微信', mail: '邮箱', onebot: 'QQ 群', ...Object.fromEntries(Object.entries(TK).map(([k, t]) => [k, t.name])) };
const GAP = { wecom: 5e3, mail: 60e3, onebot: 10e3, ...Object.fromEntries(Object.entries(TK).map(([k, t]) => [k, t.gap])) };
// [种类, 名称, 说明]；会战默认不推（全服的会战，开了会比较多）
const SRC = [['kill', '击杀预警'], ['intel', '本地日志'], ['local', '本地红名'], ['ov', '总览预警', '总览里出现设定的东西（泰坦怪、官员怪等）'], ['sos', '虫洞求救'], ['order', '订单被压价'], ['battle', '会战', '击杀页「疑似会战」，按那里设的提醒规模'],
  ['price', '到价提醒', '自选看板里设的到价提醒'], ['skill', '技能队列', '当前角色的技能练完、队列剩不到 24 小时、队列空了'], ['job', '工业任务', '当前角色的制造、研究、发明、反应任务完成'],
  ['pi', '行星开采', '当前角色的行星开采器停了'], ['sold', '订单成交', '当前角色的市场订单全部成交或过期'], ['contract', '合同', '当前角色发布的合同被接、完成、失败，拍卖有新出价，收到指定给你的合同']];
const useDefault = () => Object.fromEntries(SRC.map(([s]) => [s, s !== 'battle']));
const P = { wecom: { key: '', use: useDefault() }, mail: { user: '', pass: '', to: '', host: '', port: 465, security: 'ssl', ok: false, use: useDefault() },
  onebot: { url: '', token: '', group: '', use: useDefault() },
  ...Object.fromEntries(Object.keys(TK).map((k) => [k, { key: '', secret: '', use: useDefault() }])) };
// edit：正在修改邮箱设置；custom：展开了服务器设置；help：展开的教程；adding：正在填写的 TK 渠道或 QQ 群（onebot）
const S = { edit: false, custom: false, help: '', busy: '', adding: '', error: Object.fromEntries(CH.map((k) => [k, ''])) };
// 标题旁「?」展开的教程：[步骤…]、[提示…]；步骤可以是 [文字, [分项…]]
const HELP = {
  wecom: [[
    '手机或电脑打开企业微信，进入要接收提醒的群聊（只有企业内部群能加机器人；没有企业的话，可以在企业微信里免费创建一个）',
    '群聊右上角「…」→「群机器人」→「添加」→「新创建一个机器人」，名字随意',
    '创建后复制它的 Webhook 地址（https://qyapi.weixin.qq.com 开头），粘贴到上面点「保存」',
    '点「发送测试」，群里收到消息就成功了'
  ], [
    '5 秒内的多条提醒合并成一条发送',
    'Webhook 地址相当于往群里发消息的钥匙，不要发给别人'
  ]],
  mail: [[
    ['在网页版邮箱里开启 SMTP 服务，生成授权码', [
      'QQ 邮箱：「设置 → 账号与安全」（旧版是「设置 → 账户」）→ 开启「POP3/IMAP/SMTP 服务」，按提示发短信后得到授权码',
      '163 / 126 邮箱：「设置 → POP3/SMTP/IMAP」→ 开启 SMTP 服务，新增授权密码',
      'Gmail：先开启两步验证，再在 Google 账号里创建「应用专用密码」'
    ]],
    '「发件邮箱」填这个邮箱，「授权码」填刚生成的授权码（不是邮箱登录密码）',
    '「收件邮箱」留空就发给自己，也可以填另一个常看的邮箱；手机装上邮箱 App 就能收到通知',
    '点「保存并发送测试」，收到测试邮件就成功了；没收到的话看看垃圾邮件，并把发件地址加进白名单'
  ], [
    '1 分钟内的多条提醒合并成一封发送',
    '账号和授权码只存在这台电脑的浏览器里，发信时经本站服务器转发，服务器不保存；换浏览器或清除网站数据后要重新填写',
    'Outlook / Hotmail 邮箱微软正在停用授权码登录，可能用不了，建议用 QQ 或 163 邮箱'
  ]],
  onebot: [[
    '准备一个 QQ 小号，在一台长期开机、能从公网访问的电脑或云服务器上运行支持 OneBot 11 的 QQ 机器人程序，用小号登录',
    '把小号拉进要接收提醒的 QQ 群',
    '在程序的 OneBot 11 设置里开启「HTTP 服务」（有的叫 HTTP 服务器），主机填 0.0.0.0，记下端口，并设置一个 Token（access_token）',
    '云服务器在安全组 / 防火墙里放行这个端口；家里的电脑要在路由器上做端口转发，或者用内网穿透',
    '「HTTP 地址」填 http://公网 IP 或域名:端口，再填 Token 和群号，点「保存并发送测试」，群里收到消息就成功了'
  ], [
    '10 秒内的多条提醒合并成一条发送',
    '这类程序不是 QQ 官方的，登录的号有被风控、封号的风险，请用小号',
    '地址加 Token 能用这个 QQ 号发任何消息，Token 一定要设得复杂些，不要发给别人',
    '地址和 Token 只存在这台电脑的浏览器里，发消息时经本站服务器转发，服务器不保存（开启服务器托管时会加密保存）'
  ]],
  sct: [[
    '打开 sct.ftqq.com，用微信扫码登录',
    '在「SendKey」页面复制 SendKey（SCT 开头；Server酱³ 的 sctp 开头的也可以）',
    '粘贴到上面，点「保存并发送测试」，微信里「方糖」服务号收到消息就成功了'
  ], [
    '免费版每天只能推 5 条，1 分钟内的多条提醒合并成一条；提醒多的话建议用企业微信、PushPlus 或钉钉',
    'SendKey 相当于往你微信发消息的钥匙，不要发给别人'
  ]],
  pushplus: [[
    '打开 www.pushplus.plus，用微信扫码登录，按提示关注「pushplus 推送加」公众号',
    '在「发送消息 → 一对一消息」里复制你的 token',
    '粘贴到上面，点「保存并发送测试」，公众号收到消息就成功了'
  ], [
    '30 秒内的多条提醒合并成一条；免费账号每天有条数上限，以 PushPlus 官网为准',
    'token 相当于往你微信发消息的钥匙，不要发给别人'
  ]],
  dingtalk: [[
    '钉钉群「设置 → 机器人 → 添加机器人 → 自定义」（需要群主或管理员）',
    '安全设置勾选「加签」，复制 SEC 开头的密钥；也可以选「自定义关键词」，关键词填 EVE',
    '完成后复制 Webhook 地址，连同加签密钥一起填到上面，点「保存并发送测试」'
  ], [
    '5 秒内的多条提醒合并成一条',
    'Webhook 地址和加签密钥相当于往群里发消息的钥匙，不要发给别人'
  ]],
  feishu: [[
    '飞书群「设置 → 群机器人 → 添加机器人 → 自定义机器人」',
    '复制 Webhook 地址；安全设置可以开「签名校验」，把密钥一起填上（不要开「IP 白名单」）',
    '填到上面，点「保存并发送测试」，群里收到消息就成功了；Lark 国际版也可以'
  ], [
    '5 秒内的多条提醒合并成一条',
    'Webhook 地址相当于往群里发消息的钥匙，不要发给别人'
  ]],
  bark: [[
    'iPhone / iPad 上从 App Store 安装 Bark',
    '打开 App，复制首页上的示例地址（https://api.day.app/ 后面那一段就是 key）',
    '粘贴到上面，点「保存并发送测试」，手机收到通知就成功了'
  ], [
    '只支持官方服务器 api.day.app；点通知会打开第一条提醒的链接',
    'key 相当于往你手机发通知的钥匙，不要发给别人'
  ]]
};
// 常用邮箱的 SMTP 服务器（其它域名猜 smtp.域名:465，用户可改）
const QQ = ['smtp.qq.com', 465, 'ssl'], OUTLOOK = ['smtp-mail.outlook.com', 587, 'starttls'];
const PRESET = {
  'qq.com': QQ, 'foxmail.com': QQ, 'vip.qq.com': QQ, '163.com': ['smtp.163.com', 465, 'ssl'], '126.com': ['smtp.126.com', 465, 'ssl'],
  'yeah.net': ['smtp.yeah.net', 465, 'ssl'], 'sina.com': ['smtp.sina.com', 465, 'ssl'], 'aliyun.com': ['smtp.aliyun.com', 465, 'ssl'],
  '139.com': ['smtp.139.com', 465, 'ssl'], 'gmail.com': ['smtp.gmail.com', 465, 'ssl'], 'yahoo.com': ['smtp.mail.yahoo.com', 465, 'ssl'],
  'outlook.com': OUTLOOK, 'hotmail.com': OUTLOOK, 'live.com': OUTLOOK
};
const presetOf = (user) => { const d = user.split('@')[1]?.toLowerCase() || ''; return PRESET[d] || [d ? 'smtp.' + d : '', 465, 'ssl']; };
const SEC = { ssl: 'SSL', starttls: 'STARTTLS' };
const Q = Object.fromEntries(CH.map((k) => [k, []]));
const timer = {};
const subs = new Set();

try {
  const saved = JSON.parse(localStorage.getItem(KEY) || 'null');
  for (const ch of CH) if (saved?.[ch]) Object.assign(P[ch], saved[ch], { use: { ...P[ch].use, ...saved[ch].use } });
} catch { /* 忽略 */ }

export function initAlertPush(context) {
  ctx = ctx || context;
  if (context.host) AH.initAlertHost({ ...context.host, esc: context.esc, showToast: context.showToast, render, channels: () => ({ P, ready, CH, LABEL }), lang: () => L('zh', 'en') });
}
export function onPushChange(fn) { subs.add(fn); }
function save() { try { localStorage.setItem(KEY, JSON.stringify(P)); } catch { /* 忽略 */ } }
function changed() {
  save();
  AH.sync();
  subs.forEach((fn) => { try { fn(); } catch (e) { console.error(e); } });
  render();
}

const ready = (ch) => (ch === 'mail' ? P.mail.ok : ch === 'onebot' ? Boolean(P.onebot.url && P.onebot.group) : Boolean(P[ch].key));
// 有渠道在推送（标签上的状态点）
export const isOn = () => CH.some((ch) => ready(ch) && SRC.some(([s]) => P[ch].use[s]));
// 别的页面（改单小助手）自己画开关时用：渠道是否已设置、某种提醒推不推送
export const isReady = (ch) => ready(ch);
// 已设置的渠道：[[渠道, 名称]]
export const readyList = () => CH.filter(ready).map((ch) => [ch, LABEL[ch]]);
export const uses = (ch, src) => Boolean(P[ch].use[src]);
export function setUse(ch, src, on) { P[ch].use[src] = Boolean(on); changed(); }
// 网页上有没有渠道要推这种提醒（服务器托管了的不算）：会战监测据此决定后台标签页要不要接着查
export const wants = (src) => !AH.covers(src) && CH.some((ch) => ready(ch) && P[ch].use[src]);
// 别的模块的设置变了：同步给服务器托管
export const hostSync = () => AH.sync();

async function post(op, body) {
  const res = await fetch(API + op, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  let d = null;
  try { d = await res.json(); } catch { /* 下面报错 */ }
  if (!res.ok || !d || d.error) throw new Error(d?.error || (res.status === 404 ? '提醒服务暂不可用' : 'HTTP ' + res.status));
  return d;
}
const mailBody = (m, title, lines, test) => ({
  smtp: { host: m.host, port: m.port, security: m.security, user: m.user, password: m.pass }, to: m.to || m.user, title, lines, lang: L('zh', 'en'), test
});

// 多个标签页同一条只发一次
function claim(sig) {
  try {
    const now = Date.now();
    const m = JSON.parse(localStorage.getItem(SENT_KEY) || '{}');
    for (const [k, t] of Object.entries(m)) if (now - t > 300e3) delete m[k];
    if (m[sig]) return false;
    m[sig] = now;
    localStorage.setItem(SENT_KEY, JSON.stringify(m));
  } catch { /* 无痕模式：照发 */ }
  return true;
}
const lastSent = (ch) => { try { return JSON.parse(localStorage.getItem(LAST_KEY) || '{}')[ch] || 0; } catch { return 0; } };
function markSent(ch, at) {
  try { const m = JSON.parse(localStorage.getItem(LAST_KEY) || '{}'); m[ch] = at; localStorage.setItem(LAST_KEY, JSON.stringify(m)); } catch { /* 忽略 */ }
}

// 一条提醒：src 为 kill / intel，text 一行文字，url 可选（击杀详情）
export function push(src, item) {
  const chs = CH.filter((ch) => ready(ch) && P[ch].use[src] && !AH.covers(src));
  if (!chs.length || !claim(item.sig)) return;
  for (const ch of chs) {
    Q[ch].push({ src, text: item.text, url: item.url || '' });
    schedule(ch);
  }
}
function schedule(ch, extra = 0) {
  if (timer[ch]) return;
  timer[ch] = setTimeout(() => flush(ch), Math.max(2e3, lastSent(ch) + GAP[ch] - Date.now()) + extra);
}
const TITLE = { kill: ['击杀预警', 'Kill alert'], intel: ['本地日志', 'Local intel'], local: ['本地红名', 'Local reds'], ov: ['总览预警', 'Overview alert'], sos: ['虫洞求救', 'Wormhole SOS'], order: ['订单被压价', 'Order undercut'],
  battle: ['会战', 'Battle'], price: ['到价提醒', 'Price alert'], skill: ['技能队列', 'Skill queue'], job: ['工业任务', 'Industry job'], pi: ['行星开采', 'PI extractor'],
  sold: ['订单成交', 'Order filled'], contract: ['合同', 'Contract'] };
const srcTitle = (s) => L(...(TITLE[s] || TITLE.intel));
async function flush(ch) {
  timer[ch] = 0;
  const list = Q[ch].splice(0);
  if (!list.length || !ready(ch)) return;
  const kinds = [...new Set(list.map((x) => x.src))];
  const title = `${kinds.length === 1 ? srcTitle(kinds[0]) : L('预警', 'Alerts')} · ${L(SERVER.name, SERVER.id === 'tq' ? 'Tranquility' : SERVER.id === 'serenity' ? 'Serenity' : 'Infinity')}`
    + (list.length > 1 ? L(`（${list.length} 条）`, ` (${list.length})`) : '');
  try {
    await send(ch, title, list.map(({ text, url }) => ({ text, url })));
  } catch (error) {
    // 别的标签页刚发过：放回去稍后再发
    if (/太频繁/.test(error.message) && !list.retried) { Q[ch].unshift(...list); list.retried = true; schedule(ch, 10e3); }
  }
}
async function send(ch, title, lines, test = false) {
  markSent(ch, Date.now());
  try {
    if (ch === 'mail') await post('mail', mailBody(P.mail, title, lines, test));
    else if (ch === 'onebot') await post('onebot', { url: P.onebot.url, token: P.onebot.token, group: P.onebot.group, title, lines, lang: L('zh', 'en') });
    else await post(ch, { key: P[ch].key, secret: P[ch].secret || '', title, lines, lang: L('zh', 'en') });
    if (S.error[ch]) { S.error[ch] = ''; render(); }
  } catch (error) {
    console.warn('预警推送失败', ch, error);
    S.error[ch] = error.message;
    render();
    throw error;
  }
}
const testTitle = () => L('预警测试', 'Alert test') + ' · ' + L(SERVER.name, 'EVE Market');
const testLines = () => [{ text: L('这是一条测试消息：EVE Market 预警可以正常送达。', 'This is a test: EVE Market alerts are being delivered.') }];

// ---------- 击杀预警 / 本地日志标签页「提醒方式」里的两行开关 ----------
// 已设置的渠道显示开关（即这种预警推不推送）；一个都没设置时显示一行「去设置」（跳到「消息推送」标签页）
const subOf = (ch) => (ch === 'wecom' ? '群机器人' : ch === 'mail' ? P.mail.to || P.mail.user : ch === 'onebot' ? '群号 ' + P.onebot.group : TK[ch].sub);
export function switchHtml(src) {
  const esc = ctx.esc;
  const on = CH.filter(ready);
  if (!on.length) return '<div class="ka-opt"><span><b>消息推送</b><small>企业微信、QQ 群、邮箱、钉钉等，未设置</small></span><button type="button" class="ka-chip toggle ka-chip-link" data-ac-goto="push">去设置</button></div>';
  return on.map((ch) => `<label class="ka-opt"><span><b>${LABEL[ch]}</b><small>${esc(subOf(ch))}</small></span><input type="checkbox" class="ka-switch" data-ap-src="${ch}:${src}"${P[ch].use[src] ? ' checked' : ''}></label>`).join('');
}
// 开关的事件（每个面板容器绑一次）
export function bindSwitch(box) {
  if (box.dataset.apBound) return;
  box.dataset.apBound = '1';
  box.addEventListener('change', (e) => {
    const t = e.target.closest('[data-ap-src]');
    if (!t) return;
    const [ch, src] = t.dataset.apSrc.split(':');
    P[ch].use[src] = t.checked;
    changed();
  });
}

// ---------- 「消息推送」标签页 ----------
let panel = null;
let shell = null;   // { close, isOpen }
function render() {
  if (!panel || !shell.isOpen(panel)) return;
  const keep = [...panel.querySelectorAll('[data-ap-in]')].map((el) => [el.dataset.apIn, el.value, document.activeElement === el]);
  panel.innerHTML = draw();
  for (const [k, v, focus] of keep) {
    const el = panel.querySelector(`[data-ap-in="${k}"]`);
    if (!el) continue;
    el.value = v;
    if (focus) el.focus();
  }
}
const chips = (ch) => `<span class="ka-chips">${SRC.map(([s, l, tip]) => `<button type="button" class="ka-chip toggle${P[ch].use[s] ? ' on' : ''}" data-ap-use="${ch}:${s}"${tip ? ` title="${tip}"` : ''}>${l}</button>`).join('')}</span>`;
const errLine = (ch) => (S.error[ch] ? `<p class="ka-warn">发送失败：${ctx.esc(S.error[ch])}</p>` : '');
function draw() {
  const esc = ctx.esc;
  const busy = (k) => (S.busy === k ? ' disabled' : '');
  const w = P.wecom;
  const wecom = w.key
    ? `<div class="ka-opt"><span><b>群机器人</b><small>key ${esc(w.key.slice(0, 8))}…</small></span><button class="btn btn-ghost btn-sm" data-ap-del="wecom">移除</button></div>
       <div class="ka-opt"><span class="ap-use-label"><b>推送</b></span>${chips('wecom')}</div>`
    : `<div class="ka-opt ka-stack"><div class="ka-watch-add">
        <input type="text" class="cr-input" data-ap-in="wecom" placeholder="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…" autocomplete="off" spellcheck="false" aria-label="Webhook 地址">
        <button class="btn btn-primary btn-sm" data-ap-wecom>保存</button></div></div>`;
  const m = P.mail;
  const editing = !m.ok || S.edit;
  const mail = editing ? mailForm(m, busy) : `<div class="ka-opt"><span><b>${esc(m.to && m.to !== m.user ? `${m.user} → ${m.to}` : m.user)}</b><small>${esc(m.host)}</small></span>
       <span class="ka-chips"><button class="btn btn-ghost btn-sm" data-ap-edit>修改</button><button class="btn btn-ghost btn-sm" data-ap-del="mail">移除</button></span></div>
       <div class="ka-opt"><span class="ap-use-label"><b>推送</b></span>${chips('mail')}</div>`;
  return `
    <section class="ka-sec">${head('wecom', '企业微信')}<div class="ka-list">${wecom}</div>${errLine('wecom')}
      ${w.key ? `<div class="ka-actions"><button class="btn btn-ghost btn-sm" data-ap-test="wecom"${busy('test-wecom')}>发送测试</button></div>` : ''}</section>
    <section class="ka-sec">${head('mail', '邮箱')}<div class="ka-list">${mail}</div>${errLine('mail')}
      ${editing ? '' : `<div class="ka-actions"><button class="btn btn-ghost btn-sm" data-ap-test="mail"${busy('test-mail')}>发送测试</button></div>`}</section>
    ${obSection(busy)}
    ${Object.keys(TK).map((ch) => tkSection(ch, busy)).join('')}
    ${addRow()}
    ${AH.html()}`;
}
// Server酱 / PushPlus / 钉钉 / 飞书 / Bark：设置了或正在填写时显示一个分区
function tkSection(ch, busy) {
  const esc = ctx.esc, t = TK[ch], c = P[ch];
  if (!c.key && S.adding !== ch) return '';
  const body = c.key
    ? `<div class="ka-opt"><span><b>${t.sub}</b><small>key ${esc(c.key.replace(/^lark:/, '').slice(0, 8))}…${c.secret ? '<span> · 已加签</span>' : ''}</small></span><button class="btn btn-ghost btn-sm" data-ap-del="${ch}">移除</button></div>
       <div class="ka-opt"><span class="ap-use-label"><b>推送</b></span>${chips(ch)}</div>`
    : `<div class="ka-opt ka-stack ap-form">
        <input type="text" class="cr-input" data-ap-in="${ch}" placeholder="${esc(t.ph)}" autocomplete="off" spellcheck="false" aria-label="${t.name}">
        ${t.secret ? `<input type="text" class="cr-input ap-secret" data-ap-in="${ch}-secret" placeholder="${esc(t.secret[0])}" autocomplete="off" spellcheck="false" aria-label="${esc(t.secret[0])}">` : ''}
        <div class="ka-actions"><button class="btn btn-primary btn-sm" data-ap-tk="${ch}"${busy('save-' + ch)}>${S.busy === 'save-' + ch ? '发送测试中…' : '保存并发送测试'}</button><button class="btn btn-ghost btn-sm" data-ap-add="">取消</button></div></div>`;
  return `<section class="ka-sec">${head(ch, t.name)}<div class="ka-list">${body}</div>${errLine(ch)}
    ${c.key ? `<div class="ka-actions"><button class="btn btn-ghost btn-sm" data-ap-test="${ch}"${busy('test-' + ch)}>发送测试</button></div>` : ''}</section>`;
}
// QQ 群（OneBot）：设置了或正在填写 / 修改时显示一个分区
function obSection(busy) {
  const esc = ctx.esc, o = P.onebot;
  const editing = S.adding === 'onebot';
  if (!o.url && !editing) return '';
  const body = editing
    ? `<div class="ka-opt ka-stack ap-form">
        ${field('ob-url', 'HTTP 地址', `type="text" value="${esc(o.url)}" placeholder="http://服务器 IP:端口" autocomplete="off"`)}
        ${field('ob-token', 'Token', `type="text" class="ap-secret" value="${esc(o.token)}" placeholder="程序里设的 access_token" autocomplete="off"`)}
        ${field('ob-group', '群号', `type="text" inputmode="numeric" value="${esc(o.group)}" placeholder="接收提醒的 QQ 群号" autocomplete="off"`)}
        <div class="ka-actions"><button class="btn btn-primary btn-sm" data-ap-ob${busy('save-onebot')}>${S.busy === 'save-onebot' ? '发送测试中…' : '保存并发送测试'}</button><button class="btn btn-ghost btn-sm" data-ap-add="">取消</button></div></div>`
    : `<div class="ka-opt"><span><b>群号 ${esc(o.group)}</b><small translate="no">${esc(o.url)}</small></span>
         <span class="ka-chips"><button class="btn btn-ghost btn-sm" data-ap-ob-edit>修改</button><button class="btn btn-ghost btn-sm" data-ap-del="onebot">移除</button></span></div>
       <div class="ka-opt"><span class="ap-use-label"><b>推送</b></span>${chips('onebot')}</div>`;
  return `<section class="ka-sec">${head('onebot', 'QQ 群')}<div class="ka-list">${body}</div>${errLine('onebot')}
    ${o.url && !editing ? `<div class="ka-actions"><button class="btn btn-ghost btn-sm" data-ap-test="onebot"${busy('test-onebot')}>发送测试</button></div>` : ''}</section>`;
}
// 还没设置的渠道收成一行按钮（QQ 群排最前）
function addRow() {
  const left = [...(P.onebot.url || S.adding === 'onebot' ? [] : ['onebot']), ...Object.keys(TK).filter((ch) => !P[ch].key && S.adding !== ch)];
  if (!left.length) return '';
  const sub = (ch) => (ch === 'onebot' ? '自己运行的 QQ 机器人（OneBot 11）' : TK[ch].sub);
  return `<section class="ka-sec"><h4 class="ka-h">添加更多渠道</h4><div class="ka-list"><div class="ka-opt"><div class="ka-chips">${left.map((ch) => `<button type="button" class="ka-chip toggle" data-ap-add="${ch}" title="${sub(ch)}">+ <span>${LABEL[ch]}</span></button>`).join('')}</div></div></div></section>`;
}
// 分区标题 + 「?」教程按钮；展开时标题下面显示步骤和提示
function head(ch, label) {
  const open = S.help === ch;
  const [steps, tips] = HELP[ch];
  return `<h4 class="ka-h">${label}<button type="button" class="ap-help-btn${open ? ' on' : ''}" data-ap-help="${ch}" aria-expanded="${open}" aria-label="使用教程" title="使用教程">?</button></h4>
    ${open ? `<div class="ap-help"><ol>${steps.map((x) => (Array.isArray(x) ? `<li>${x[0]}<ul>${x[1].map((y) => `<li>${y}</li>`).join('')}</ul></li>` : `<li>${x}</li>`)).join('')}</ol><ul>${tips.map((x) => `<li>${x}</li>`).join('')}</ul></div>` : ''}`;
}
// 带标题的输入框（邮箱、QQ 群）。授权码 / Token 用普通输入框 + 圆点遮挡（不用 password：浏览器会弹「保存密码」，把它存进本站的密码库）
const field = (k, label, attrs) => `<label class="ap-field"><span>${label}</span><input class="cr-input${/ap-secret/.test(attrs) ? ' ap-secret' : ''}" data-ap-in="${k}" ${attrs.replace(' class="ap-secret"', '')} spellcheck="false"></label>`;
// 邮箱设置表单：发件邮箱、授权码、收件邮箱；服务器按发件邮箱自动填，点「修改」展开
function mailForm(m, busy) {
  const esc = ctx.esc;
  const [host, port, sec] = S.custom ? [m.host, m.port, m.security] : presetOf(m.user);
  return `<div class="ka-opt ka-stack ap-form">
      ${field('user', '发件邮箱', `type="email" value="${esc(m.user)}" placeholder="例如 12345@qq.com" autocomplete="email"`)}
      ${field('pass', '授权码', `type="text" class="ap-secret" value="${esc(m.pass)}" placeholder="邮箱设置里生成的授权码" autocomplete="off"`)}
      ${field('to', '收件邮箱', `type="email" value="${esc(m.to)}" placeholder="留空则发给发件邮箱" autocomplete="off"`)}
      ${S.custom ? `<div class="ap-server">${field('host', '服务器', `type="text" value="${esc(host)}" placeholder="smtp.example.com" autocomplete="off"`)}
        ${field('port', '端口', `type="number" value="${esc(String(port))}" min="1" max="65535"`)}
        <label class="ap-field"><span>加密</span><select class="cr-input" data-ap-in="sec">${Object.entries(SEC).map(([k, l]) => `<option value="${k}"${k === sec ? ' selected' : ''}>${l}</option>`).join('')}</select></label></div>`
      : `<div class="ap-server-line"><small>服务器 <span data-ap-host>${esc(host ? `${host}:${port}` : '按发件邮箱自动填写')}</span></small><button type="button" class="ka-chip toggle ka-chip-link" data-ap-custom>修改</button></div>`}
      <div class="ka-actions"><button class="btn btn-primary btn-sm" data-ap-save${busy('save')}>${S.busy === 'save' ? '发送测试中…' : '保存并发送测试'}</button>${m.ok ? '<button class="btn btn-ghost btn-sm" data-ap-cancel>取消</button>' : ''}</div></div>`;
}

async function run(k, fn) {
  S.busy = k;
  render();
  try { await fn(); } catch (error) { ctx.showToast(error.message, 'error', 5000); }
  S.busy = '';
  render();
}
function saveWecom() {
  const v = panel.querySelector('[data-ap-in="wecom"]')?.value.trim() || '';
  const key = (v.match(/[?&]key=([0-9a-f-]{36})/i) || v.match(/^([0-9a-f-]{36})$/i) || [])[1];
  if (!key) { ctx.showToast('请粘贴群机器人的 Webhook 地址（含 key=）', 'error', 4000); return; }
  P.wecom.key = key.toLowerCase();
  S.error.wecom = '';
  changed();
}
const val = (k) => (panel.querySelector(`[data-ap-in="${k}"]`)?.value || '').trim();
function saveToken(ch) {
  const t = TK[ch];
  const v = val(ch);
  let key = (v.match(t.re) || [])[1] || '';
  if (ch === 'feishu' && key && /larksuite\.com/i.test(v)) key = 'lark:' + key;
  if (ch !== 'sct' && ch !== 'bark') key = key.toLowerCase();
  if (!key) { ctx.showToast(`${t.name}的 key 不对，请按「?」里的教程复制`, 'error', 4000); return; }
  const secret = t.secret ? val(ch + '-secret') : '';
  if (secret && !t.secret[1].test(secret)) { ctx.showToast(`${t.name}的密钥不对`, 'error', 4000); return; }
  run('save-' + ch, async () => {
    await post(ch, { key, secret, title: testTitle(), lines: testLines(), lang: L('zh', 'en') });
    Object.assign(P[ch], { key, secret });
    S.adding = '';
    S.error[ch] = '';
    changed();
    ctx.showToast(`已保存，测试消息已发到${t.name}，请查看`, 'success', 5000);
  });
}
// QQ 群：地址补全 http://、去掉末尾的 /send_group_msg；本机 / 局域网地址服务器连不到，这里就拦下
const LAN_RE = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|0\.|\[)/i;
function saveOnebot() {
  let url = val('ob-url').replace(/\/+$/, '').replace(/\/send_group_msg$/i, '');
  if (url && !/^[a-z]+:\/\//i.test(url)) url = 'http://' + url;
  const token = val('ob-token'), group = val('ob-group').replace(/\s+/g, '');
  let u = null;
  try { u = new URL(url); } catch { /* 下面报错 */ }
  if (!u || !/^https?:$/.test(u.protocol) || u.search || u.hash || u.username || u.password) { ctx.showToast('HTTP 地址不对，例如 http://1.2.3.4:3000', 'error', 4000); return; }
  if (u.hostname.startsWith('[')) { ctx.showToast('暂不支持 IPv6 地址，请填 IPv4 地址或域名', 'error', 4000); return; }
  if (LAN_RE.test(u.hostname) || !u.hostname.includes('.')) { ctx.showToast('这是本机或局域网地址，本站服务器连不到：要填能从公网访问的地址（云服务器 IP、路由器端口转发或内网穿透）', 'error', 6000); return; }
  if (!token) { ctx.showToast('请填写 Token（程序里设的 access_token）', 'error', 4000); return; }
  if (!/^[1-9]\d{4,11}$/.test(group)) { ctx.showToast('群号只能是 5 到 12 位数字', 'error', 4000); return; }
  const o = { url: u.origin + u.pathname.replace(/\/+$/, ''), token, group };
  run('save-onebot', async () => {
    await post('onebot', { ...o, title: testTitle(), lines: testLines(), lang: L('zh', 'en') });
    Object.assign(P.onebot, o);
    S.adding = '';
    S.error.onebot = '';
    changed();
    ctx.showToast('已保存，测试消息已发到 QQ 群，请查看', 'success', 5000);
  });
}
function saveMail() {
  const user = val('user'), pass = panel.querySelector('[data-ap-in="pass"]')?.value || '', to = val('to');
  const [host, port, security] = S.custom ? [val('host').toLowerCase(), Number(val('port')), val('sec')] : presetOf(user);
  const mailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!mailRe.test(user)) { ctx.showToast('发件邮箱不对', 'error'); return; }
  if (!pass) { ctx.showToast('请填写授权码', 'error'); return; }
  if (to && !mailRe.test(to)) { ctx.showToast('收件邮箱不对', 'error'); return; }
  if (!host || !port) { ctx.showToast('请填写邮件服务器和端口', 'error'); return; }
  const m = { user, pass, to: to === user ? '' : to, host, port, security };
  run('save', async () => {
    await post('mail', mailBody(m, testTitle(), testLines(), true));
    Object.assign(P.mail, m, { ok: true });
    S.edit = false;
    S.custom = false;
    S.error.mail = '';
    changed();
    ctx.showToast('已保存，测试邮件已发送，请查收（没收到看看垃圾邮件）', 'success', 5000);
  });
}
function test(ch) {
  run('test-' + ch, async () => {
    await send(ch, testTitle(), testLines(), true);
    ctx.showToast(ch === 'mail' ? '测试邮件已发送，请查收（没收到看看垃圾邮件）' : ch === 'wecom' ? '测试消息已发送，请在企业微信群里查看' : ch === 'onebot' ? '测试消息已发到 QQ 群，请查看' : `测试消息已发到${TK[ch].name}，请查看`, 'success', 5000);
  });
}

// 把标签页挂到弹窗里（只挂一次）
export function mountPanel(el, opts) {
  if (panel) return;
  panel = el;
  shell = opts;
  panel.addEventListener('click', (e) => {
    if (AH.onClick(e.target)) return;
    const t = e.target.closest('[data-ap-help], [data-ap-wecom], [data-ap-tk], [data-ap-ob], [data-ap-ob-edit], [data-ap-add], [data-ap-save], [data-ap-edit], [data-ap-cancel], [data-ap-custom], [data-ap-test], [data-ap-del], [data-ap-use]');
    if (!t) return;
    if (t.dataset.apHelp) { S.help = S.help === t.dataset.apHelp ? '' : t.dataset.apHelp; render(); }
    else if (t.dataset.apWecom != null) saveWecom();
    else if (t.dataset.apTk) saveToken(t.dataset.apTk);
    else if (t.dataset.apOb != null) saveOnebot();
    else if (t.dataset.apObEdit != null) { S.adding = 'onebot'; render(); }
    else if (t.dataset.apAdd != null) {
      S.adding = t.dataset.apAdd;
      S.help = S.adding;   // 新加渠道时直接展开教程
      render();
      panel.querySelector(`[data-ap-in="${S.adding === 'onebot' ? 'ob-url' : S.adding}"]`)?.focus();
    }
    else if (t.dataset.apSave != null) saveMail();
    else if (t.dataset.apEdit != null || t.dataset.apCancel != null) {
      S.edit = t.dataset.apEdit != null;
      // 之前手改过服务器的，修改时直接展开服务器设置
      S.custom = S.edit && presetOf(P.mail.user).join() !== [P.mail.host, P.mail.port, P.mail.security].join();
      render();
    }
    else if (t.dataset.apCustom != null) {
      // 展开服务器设置：先按当前发件邮箱填好
      const [host, port, security] = presetOf(val('user'));
      Object.assign(P.mail, { host, port, security });
      S.custom = true;
      render();
    } else if (t.dataset.apTest) test(t.dataset.apTest);
    else if (t.dataset.apDel) {
      const ch = t.dataset.apDel;
      if (ch === 'mail') Object.assign(P.mail, { pass: '', ok: false });
      else if (ch === 'onebot') Object.assign(P.onebot, { url: '', token: '', group: '' });
      else Object.assign(P[ch], { key: '', secret: '' });
      Q[ch].length = 0;
      S.error[ch] = '';
      changed();
    } else {
      const [ch, s] = t.dataset.apUse.split(':');
      P[ch].use[s] = !P[ch].use[s];
      changed();
    }
  });
  panel.addEventListener('change', (e) => AH.onChange(e.target));
  panel.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && AH.onEnter(e.target)) { e.preventDefault(); return; }
    if (e.key !== 'Enter' || !e.target.matches('[data-ap-in]')) return;
    e.preventDefault();
    const k = e.target.dataset.apIn.replace(/-secret$/, '');
    if (k === 'wecom') saveWecom(); else if (TK[k]) saveToken(k); else if (k.startsWith('ob-')) saveOnebot(); else saveMail();
  });
  // 改发件邮箱时，服务器那一行跟着变
  panel.addEventListener('input', (e) => {
    if (!e.target.matches('[data-ap-in="user"]')) return;
    const el = panel.querySelector('[data-ap-host]');
    const [host, port] = presetOf(e.target.value.trim());
    if (el) el.textContent = host ? `${host}:${port}` : '按发件邮箱自动填写';
  });
}
export function showPanel() { render(); AH.shown(); }
