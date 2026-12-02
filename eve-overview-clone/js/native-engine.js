// 桌面版原生引擎（可选组件，CCP 开源引擎 trinity）：战场模拟可以另开一个原生渲染的窗口，和网页 3D 画面同步。
// 网页还是模拟的“大脑”：sim-3d 每帧把相机、船位、朝向交给这里（view.setNative），这里经桌面版的 native_send 转给原生进程
// （desktop/src-tauri/src/native.rs → host/bridge.py）。组件第一次用时下载（约 120 MB），以后直接启动。
// 桌面版 1.0.18 起才有这些命令；旧版本、浏览器里 supported() 为假，界面不显示入口。
const FROM = [1, 0, 18];
// 桥协议版本（host/bridge.py 开头的消息格式；它在 ready 消息里带 proto），对不上时提示一句，照样接着画
const PROTO = 4;
const ipc = () => {
  const v = String(window.__EVE_DESKTOP__ || '').split('.').map(Number);
  if (!window.__TAURI_INTERNALS__ || v.length < 3) return null;
  for (let i = 0; i < 3; i++) if (v[i] !== FROM[i]) return v[i] > FROM[i] ? window.__TAURI_INTERNALS__ : null;
  return window.__TAURI_INTERNALS__;
};
export const supported = () => Boolean(ipc());
export const status = () => ipc().invoke('native_status');
export const openPilot = (launch) => ipc().invoke('native_pilot_open', { launch });
export const closePilot = () => ipc().invoke('native_pilot_close');
export const cancelPilot = () => ipc().invoke('native_pilot_cancel');
export const failPilot = (message) => ipc().invoke('native_pilot_failed', { message });
export const pilotProgress = (progress) => ipc().invoke('native_pilot_progress', progress);
export const pilotRevealed = () => ipc().invoke('native_pilot_revealed');

// 下载安装；onProgress({ stage, done, total })：stage = manifest / download / verify / extract
export async function install(onProgress) {
  const job = ipc().invoke('native_install');
  let finished = false;
  job.then(() => { finished = true; }, () => { finished = true; });
  while (!finished) {
    await new Promise((r) => setTimeout(r, 400));
    try { const s = await status(); if (s.download && !finished) onProgress?.(s.download); } catch { /* 查不到进度不要紧 */ }
  }
  return job;
}

// 当前连接（含启动中）；结束旧进程后才能复用桌面版的单连接。
let cur = null;
let closing = Promise.resolve();
export const running = () => Boolean(cur);
// 界面模式在跑（网页不画 3D、飞行界面在原生窗口里）
export const uiMode = () => Boolean(cur?.sink?.ui);
export const pilotWindowVisible = () => Boolean(cur?.sink?.windowVisible);
export function revealPilotWindow() { cur?.sink?.reveal(); }
export function pilotMouseSettings(mouse) { cur?.sink?.mouseSettings(mouse); }
export const pilotServicesReady = () => Boolean(cur?.sink?.ui && cur.sink.hasPilotServices);
export const pilotPanelsReady = () => Boolean(cur?.sink?.ui && cur.sink.hasPilotPanels);
let preflightSequence = 0;
export const flightPreflightStatus = () => cur?.preflight || null;
export function prepareFlightPreflight(plan, build) { cur?.setFlightPlan?.(plan, build); }
// 界面模式：飞船 HUD 状态（只发最新的）
export function hud(st) { cur?.sink?.hud(st); }
// 界面模式：太空括号的物体清单 objs（变了才给，新的整份替换旧的）、选中 / 锁定 / 威胁 / 距离 st（只发最新的）；字段见原生 space.py 开头
export function space(objs, st) { cur?.sink?.space(objs, st); }
export function windows(sel, ov) { cur?.sink?.windows(sel, ov); }
export function dmsg(m) { cur?.sink?.dmsg(m); }
export function popup(kind, state, token) { cur?.sink?.popup(kind, state, token); }
export function panels(st) { cur?.sink?.panels(st); }
export function pilotServices(st) { cur?.sink?.pilotServices(st); }
export function pilotPanel(st) { cur?.sink?.pilotPanel(st); }
export function toggleFullscreen() { cur?.sink?.fullscreen(); }
export function activateGate(index) {
  const sink = cur?.sink;
  if (sink?.accelGate && Number.isInteger(index) && index >= 0) sink.fx([['gateActivation', 'c' + index]]);
}

// 原生进程退出（native_poll 的 exit 消息：code 退出码、codeText、killed 被桌面版结束、log 日志最后几行）时给用户的提示：
// 自己关了窗口只提一句；出错时报错提示的「提交工单」附上日志。返回 [文字, 类型, 附在工单里的详情]
export function exitNotice(m) {
  if (m?.killed) return ['原生引擎没有响应，已结束，画面照常用网页渲染', 'error', logDetail(m.log)];
  if (m?.code === 0) return ['原生引擎窗口已关闭，画面照常用网页渲染', 'info', ''];
  return [`原生引擎意外退出（退出码 ${m?.codeText ?? '?'}），画面照常用网页渲染`, 'error', logDetail(m?.log)];
}
// 启动 / 下载出错：桌面版把日志最后几行接在「\n---\n」后面
export function errorNotice(e) {
  const [msg, log] = String(e?.message || e).split('\n---\n');
  return [`原生引擎：${msg}`, 'error', logDetail(log)];
}
const logDetail = (log) => (log ? `原生引擎日志（最后几行）：\n${log}` : '');

// 启动原生窗口并接到 view 上；hooks.onStatus({ ships, built, busy, fps })、hooks.onExit(退出消息，见 exitNotice；网页这边主动关的没有)、
// hooks.onWarn(文字)：组件和网页的协议版本对不上；hooks.gfx：画质 auto / high / medium / low（不给 = auto）
// hooks.ui：界面模式——像游戏客户端一样整局在原生窗口里（界面、镜头、键盘都在原生窗口），网页只跑模拟、不再画 3D；
//   原生窗口的界面操作和按键交给 hooks.onAct / onKey，失焦清空按键状态。
// hooks.playable：独立原生驾驶窗口，必需原生 HUD、总览和飞行输入。
// hooks.panels：通过 Trinity 绘制现有驾驶面板，并把指针 / 字符事件交给隐藏的控制页。
export async function connect(view, hooks = {}) {
  if (cur) disconnect();
  if (!view || hooks.isCurrent?.() === false) return;
  const desktop = ipc();
  const scene = view.nativeScene?.() || null;
  const me = { timer: 0, start: null, attached: false, sink: null, uiRequested: false, revealRequested: false };
  cur = me;
  await closing;
  if (cur !== me) return;
  if (hooks.isCurrent?.() === false) { disconnect(); return; }
  try {
    me.start = desktop.invoke('native_start', { scene, rect: null, gfx: hooks.gfx || null });
    await me.start;
  } catch (e) {
    if (cur !== me) return;
    cur = null;
    throw e;
  }
  if (cur !== me) return;
  if (hooks.isCurrent?.() === false) { disconnect(); return; }
  let pending = false, latest = null, frameTimer = 0;
  const flush = () => {
    if (cur !== me || pending || !latest) return;
    const text = latest;
    latest = null;
    pending = true;
    desktop.invoke('native_send', { text }).then((ok) => { pending = false; if (!ok) lost(); else flush(); }, () => { pending = false; lost(); });
  };
  const send = (msg) => { latest = latest ? `${latest}\n${JSON.stringify(msg)}` : JSON.stringify(msg); flush(); };
  // 独立驾驶以 30 Hz 合并最新的画面和 HUD 状态，原生端在帧间插值。模型清单、场景和事件仍即时发出。
  const sendLatest = (t, msg) => {
    const line = JSON.stringify({ t, ...msg }), head = `{"t":"${t}"`;
    latest = latest ? latest.split('\n').filter((l) => !l.startsWith(head)).concat(line).join('\n') : line;
    if (!hooks.playable) flush();
    else if (!frameTimer) frameTimer = setTimeout(() => { frameTimer = 0; flush(); }, 1000 / 30);
  };
  const sink = me.sink = {
    ui: false,
    windowVisible: false,
    hasPilotServices: false,
    hasPilotPanels: false,
    hasFlightPreflight: false,
    browserCamera: Boolean(hooks.panels),
    abyssEnv: false,
    abyssJump: false,
    abyssGate: false,
    accelGate: false,
    abyssStatus: null,
    frame(f) { sendLatest('frame', f); },
    hud(st) { if (sink.ui && st) sendLatest('hud', { st }); },
    panels(st) { if (sink.ui && hooks.panels) sendLatest('panels', { st }); },
    mouseSettings(mouse) { if (sink.ui && hooks.playable) sendLatest('camera_settings', { mouse }); },
    reveal() {
      if (!hooks.playable || !sink.ui || sink.windowVisible || me.revealRequested) return;
      me.revealRequested = true;
      send({ t: 'reveal' });
    },
    pilotServices(st) { if (sink.ui && sink.hasPilotServices) send({ t: 'pilot_services', ...st }); },
    pilotPanel(st) { if (sink.ui && sink.hasPilotPanels) send({ t: 'pilot_panel', ...st }); },
    fullscreen() { if (sink.ui && (hooks.playable || hooks.panels)) send({ t: 'fullscreen' }); },
    space(objs, st) { if (!sink.ui) return; if (objs) sendLatest('objs', { list: objs }); if (st) sendLatest('tgt', { st }); },
    windows(sel, ov) { if (!sink.ui) return; if (sel) sendLatest('sel', { st: sel }); if (ov) sendLatest('ov', { st: ov }); },
    // 飘字一条条都要到（不能只留最新的）
    dmsg(m) { if (sink.ui && m) send({ t: 'dmsg', m }); },
    popup(kind, state, token) {
      if (sink.ui && hooks.playable) send({ t: 'popup', kind, state, token });
    },
    ships(list) { send({ t: 'ships', list }); },
    scene(path) { send({ t: 'scene', path }); },
    fx(ev) { send({ t: 'fx', ev }); },   // 开火、导弹、阵亡等事件（不能丢）
  };
  let flightPlan = hooks.flightPlan || null, buildFlightManifest = hooks.buildFlightManifest, requestedPlan = null;
  const startFlightPreflight = () => {
    if (!sink.hasFlightPreflight || !flightPlan || !buildFlightManifest || requestedPlan === flightPlan) return;
    const plan = requestedPlan = flightPlan;
    const build = buildFlightManifest;
    const id = ++preflightSequence;
    me.preflight = { id, state: 'working', stage: 'catalog', pending: 0 };
    Promise.resolve().then(() => build(plan)).then((manifest) => {
      if (cur !== me || hooks.isCurrent?.() === false || me.preflight?.id !== id) return;
      send({ t: 'flight_preflight', id, ...manifest });
    }, (error) => {
      if (cur !== me || me.preflight?.id !== id) return;
      me.preflight = { id, state: 'failed', stage: 'catalog', pending: 0, error: error?.message || String(error) };
    });
  };
  me.setFlightPlan = (plan, build) => {
    flightPlan = plan;
    buildFlightManifest = build;
    startFlightPreflight();
  };
  const markVisible = () => {
    if (!hooks.playable || sink.windowVisible) return;
    sink.windowVisible = true;
    hooks.onRevealed?.();
  };
  // exit：原生进程自己退出的退出消息；网页这边主动关（disconnect）时为空
  const stop = (exit = null) => {
    if (cur !== me) return;
    clearTimeout(me.timer);
    clearTimeout(frameTimer);
    cur = null;
    if (me.attached) view.setNative(null);
    if (sink.ui) {
      sink.ui = false;
      hooks.onInputReset?.();
      hooks.onUiChange?.(false);
    }
    hooks.onExit?.(exit);
  };
  me.stop = stop;
  const handle = (lines) => {
    for (const l of lines) {
      if (cur !== me || hooks.isCurrent?.() === false) return;
      let m;
      try { m = JSON.parse(l); } catch { continue; }
      if (m.t === 'status') {
        sink.abyssStatus = m.abyss || null;
        if (m.preflight && m.preflight.id === me.preflight?.id && ['working', 'ready', 'failed'].includes(m.preflight.state)) {
          me.preflight = m.preflight;
        }
        hooks.onStatus?.(m);
      }
      else if (m.t === 'ready') {
        sink.hasPilotServices = m.pilotServices === 1 && m.proto === PROTO;
        sink.hasFlightPreflight = Boolean(hooks.playable) && m.flightPreflight === 1 && m.proto === PROTO;
        startFlightPreflight();
        sink.abyssEnv = m.abyssEnv === 1;
        sink.abyssJump = m.abyssJump === 1;
        sink.abyssGate = m.abyssGate === 1;
        sink.accelGate = m.accelGate === 1;
        if (m.proto !== PROTO) hooks.onWarn?.('原生引擎组件和网页版本不一致，部分特效可能不显示');
        if (hooks.ui && !me.uiRequested) {
          if (m.ui === 1 && m.proto === PROTO && (!hooks.playable || (m.nativeFlight === 1 && m.deferredShow === 1))
              && (!hooks.panels || m.nativePanels === 1)) {
            me.uiRequested = true;
            send({ t: 'ui', on: 1, cam: hooks.panels ? 0 : 1, keys: 1, panels: hooks.panels ? 1 : 0,
              playable: hooks.playable ? 1 : 0, mouse: hooks.mouse || null });
          } else if (hooks.playable || hooks.panels) {
            disconnect();
            hooks.onFailure?.('当前原生组件不支持独立驾驶，请使用更新后的原生组件');
          } else hooks.onWarn?.('当前原生组件只支持同步画面，驾驶操作仍在网页中');
        }
      } else if (m.t === 'ui_ready' && me.uiRequested) {
        if (m.ok === true && !sink.ui) {
          sink.ui = true;
          sink.hasPilotPanels = sink.hasPilotServices && m.flightPanels === true;
          hooks.onUiChange?.(true);
        } else if (m.ok === false) {
          disconnect();
          if (hooks.playable || hooks.panels) hooks.onFailure?.('原生驾驶界面启动失败');
          else hooks.onWarn?.('原生界面启动失败，已恢复网页渲染');
        }
      } else if (m.t === 'revealed' && hooks.playable && me.revealRequested) {
        if (m.ok === true) markVisible();
        else if (m.retry === true) me.revealRequested = false;
        else {
          disconnect();
          hooks.onFailure?.(String(m.message || '原生驾驶窗口无法显示'));
        }
      } else if (m.t === 'pilot_service_act' && sink.ui && sink.hasPilotServices) {
        if (!Number.isSafeInteger(m.request) || m.request < 1 || !Number.isSafeInteger(m.flight) || m.flight < 1) continue;
        let ok = false;
        try { ok = hooks.onPilotServiceAction?.(m) === true; }
        catch (error) { console.warn('原生驾驶服务动作失败', error); }
        send({ t: 'pilot_service_result', flight: m.flight, request: m.request, ok });
      } else if (m.t === 'act' && sink.ui) hooks.onAct?.(m);
      else if (m.t === 'blur' && sink.ui) hooks.onInputReset?.();
      else if (m.t === 'pointer' && sink.ui) hooks.onNativePointer?.(m);
      else if (m.t === 'text' && sink.ui) hooks.onText?.(String(m.value || ''));
      else if (m.t === 'key' && sink.ui) {
        hooks.onKey?.(new KeyboardEvent(m.type === 'keyup' ? 'keyup' : 'keydown', {
          key: String(m.key), code: String(m.code), shiftKey: Boolean(m.shift), ctrlKey: Boolean(m.ctrl), altKey: Boolean(m.alt),
          repeat: Boolean(m.repeat), bubbles: true, cancelable: true,
        }));
      } else if (m.t === 'exit') { stop(m); return; }
    }
  };
  let polling = false, failedSends = 0;
  const poll = async () => {
    if (cur !== me || polling) return;
    if (hooks.isCurrent?.() === false) { disconnect(); return; }
    polling = true;
    const retrying = failedSends > 0;
    try {
      const lines = await desktop.invoke('native_poll');
      if (cur !== me) return;
      if (hooks.isCurrent?.() === false) { disconnect(); return; }
      handle(lines);
    } catch (e) {
      if (cur === me && !retrying) console.warn('原生引擎状态读取失败', e);
    } finally {
      polling = false;
      if (cur === me) {
        // 写入失败后给桌面端一次短暂机会收集真实退出码和日志。
        if (retrying && ++failedSends >= 4) close({ killed: true });
        else me.timer = setTimeout(poll, me.uiRequested || failedSends || hooks.playable || hooks.panels ? 25 : 400);
      }
    }
  };
  const lost = () => {
    if (cur !== me || failedSends) return;
    failedSends = 1;
    clearTimeout(me.timer);
    poll();
  };
  me.attached = true;
  view.setNative(sink);
  poll();
  return true;
}

function close(exit) {
  if (!cur) return;
  const me = cur;
  const desktop = ipc();
  if (me.start) closing = me.start.then(() => desktop.invoke('native_stop')).catch(() => {});
  if (me.stop) me.stop(exit);
  else cur = null;
}

export function disconnect() { close(null); }
