// EVE 辅助工具桌面版 / 安卓版：一个窗口直接打开线上网站（永远是最新版），
// 页面加载前注入 app-init.js：标记运行环境（桌面版网页把菜单栏放到左侧；安卓版用手机布局），外部链接交给系统浏览器打开。
// 桌面版另有悬浮窗（float_* 命令）：网页里点「悬浮窗」开一个置顶、无边框、半透明的小窗口，加载本站 float.html，
// 内容（击杀预警、到价提醒、本地红名）由主窗口的网页经 BroadcastChannel 推过去；悬浮窗里点开的详情另开一个置顶窗口（float_detail）。
// 本地红名在桌面版由 local_grab 直接截 EVE 窗口（capture.rs），不走浏览器共享屏幕（那样 Windows 会给游戏窗口加一圈黄框）。
// 日志预警在桌面版由 logs_* 命令自动找、读 EVE 日志文件夹（logs.rs），不用在浏览器里选文件夹、每次重新授权。
// 托盘：点主窗口 ✕ 先问最小化到托盘还是退出，可记住选择（tray.rs）。
// 原生引擎（可选组件，native.rs）：战场 / 驾驶模拟可以另开一个 CCP 开源引擎 trinity 渲染的窗口，网页每帧把船位、相机发过去。
use tauri::{WebviewUrl, WebviewWindowBuilder};

#[cfg(desktop)]
mod capture;
#[cfg(desktop)]
mod logs;
#[cfg(desktop)]
mod native;
#[cfg(desktop)]
mod pi_tpl;
#[cfg(desktop)]
mod tray;

// WebView2 启动参数：所有窗口必须一致（同一个数据目录只能用一套参数）。前三个是 wry 的默认值；
// 后面关掉后台降速：主窗口最小化或藏到托盘时网页定时器照常跑，预警不会被拖慢
#[cfg(windows)]
const BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows";
#[cfg(desktop)]
fn browser_args<'a, R: tauri::Runtime, M: tauri::Manager<R>>(b: WebviewWindowBuilder<'a, R, M>) -> WebviewWindowBuilder<'a, R, M> {
    #[cfg(windows)]
    let b = b.additional_browser_args(BROWSER_ARGS);
    b
}

const SITE: &str = "https://eve.navexor.top/";
#[cfg(desktop)]
const NATIVE_PILOT_WINDOW: &str = "native-pilot";

fn initialization_script(flag: &str) -> String {
    include_str!("app-init.js")
        .replace("__FLAG__", flag)
        .replace("__VERSION__", env!("CARGO_PKG_VERSION"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let flag = if cfg!(desktop) { "__EVE_DESKTOP__" } else { "__EVE_APP__" };
    let init = initialization_script(flag);
    let builder = tauri::Builder::default();
    #[cfg(desktop)]
    let builder = builder
        // 再次双击图标时切回已打开的窗口，不开第二个
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            tray::show_main(app);
        }))
        // 记住窗口大小、位置与最大化状态（不记是否显示：藏在托盘时退出，下次启动也要显示出来；询问窗口不记）
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(tauri_plugin_window_state::StateFlags::all() - tauri_plugin_window_state::StateFlags::VISIBLE)
                .with_denylist(&["close-ask"])
                .build(),
        )
        // 自动更新：启动时查 GitHub 发布仓库的 latest.json，有新版就弹窗询问
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![float_open, float_pass, float_drag, float_close, float_focus_main, float_detail, update_check, capture::local_grab, capture::local_windows, logs::logs_dir, logs::logs_list, logs::logs_stat, logs::logs_read, pi_tpl::pi_tpl_save, tray::close_choice, native_pilot_open, native_pilot_close, native_pilot_failed, native_pilot_progress, native_pilot_revealed, native_pilot_cancel, native::native_status, native::native_install, native::native_uninstall, native::native_start, native::native_send, native::native_poll, native::native_stop])
        // 点主窗口 ✕：按设置藏到托盘 / 退出 / 先问（tray.rs）；主窗口真的关掉就退出（悬浮窗不单独留着）
        .on_window_event(|w, e| match w.label() {
            "main" => match e {
                tauri::WindowEvent::CloseRequested { api, .. } => tray::on_close(w, api),
                tauri::WindowEvent::Destroyed => {
                    native::shutdown();
                    tauri::Manager::app_handle(w).exit(0)
                }
                _ => {}
            },
            NATIVE_PILOT_WINDOW => match e {
                tauri::WindowEvent::Destroyed => {
                    native::shutdown_window(NATIVE_PILOT_WINDOW);
                    pilot_loading_event(tauri::Manager::app_handle(w), serde_json::json!({"phase": "closed"}));
                }
                _ => {}
            },
            _ => {}
        });
    builder
        .plugin(tauri_plugin_opener::init())
        // 网页的 Notification（击杀预警、压价、到价提醒）改走系统通知：插件会替换页面里的 window.Notification
        .plugin(tauri_plugin_notification::init())
        .setup(move |app| {
            let win = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(SITE.parse().unwrap()))
                .initialization_script(&init);
            #[cfg(desktop)]
            let win = win
                .title("EVE 辅助工具")
                .inner_size(1440.0, 900.0)
                .min_inner_size(960.0, 600.0)
                .center();
            #[cfg(desktop)]
            let win = browser_args(win);
            win.build()?;
            #[cfg(desktop)]
            {
                // 托盘建不起来也照常启动（这时点关闭就直接退出）
                let _ = tray::setup(app);
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    let _ = update_check(handle).await;
                });
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("启动失败");
}

#[cfg(desktop)]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "lowercase")]
enum PilotLaunchKind {
    Solo,
    Tutorial,
    Match,
}

#[cfg(desktop)]
#[derive(serde::Deserialize, serde::Serialize)]
struct PilotLaunch {
    kind: PilotLaunchKind,
    id: Option<String>,
    settings: serde_json::Map<String, serde_json::Value>,
}

#[cfg(desktop)]
fn pilot_loading_event(app: &tauri::AppHandle, detail: serde_json::Value) {
    use tauri::Manager;
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.eval(format!("window.dispatchEvent(new CustomEvent('eve-native-pilot-loading',{{detail:{detail}}}));"));
    }
}

#[cfg(desktop)]
#[tauri::command]
async fn native_pilot_open(app: tauri::AppHandle, webview: tauri::Webview, launch: PilotLaunch) -> Result<bool, String> {
    use tauri::Manager;
    if !cfg!(windows) || webview.label() != "main" {
        return Ok(false);
    }
    if matches!(&launch.kind, PilotLaunchKind::Match) {
        let id = launch.id.as_deref().unwrap_or_default();
        let join = id.strip_prefix("join:").is_some_and(|code| code.len() == 6
            && code.bytes().all(|ch| b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789".contains(&ch)));
        if !matches!(id, "queue" | "room") && !join {
            return Err("无法识别匹配方式或房间号".into());
        }
    }
    // 后台控制器用同站驾驶页推进模拟，前台窗口和界面均由 Trinity 创建。
    let mut url = webview.url().map_err(|e| e.to_string())?;
    let site = tauri::Url::parse(SITE).map_err(|e| e.to_string())?;
    let loopback = matches!(url.host_str(), Some("127.0.0.1" | "[::1]" | "localhost"));
    if (url.scheme() != "https" && !(url.scheme() == "http" && loopback))
        || url.origin() != site.origin() || !url.username().is_empty() || url.password().is_some()
    {
        return Err("当前页面不能打开独立驾驶窗口".into());
    }
    if app.get_webview_window(NATIVE_PILOT_WINDOW).is_some() {
        if !native::focus_pilot() {
            pilot_loading_event(&app, serde_json::json!({"phase": "loading", "stage": "controller"}));
        }
        return Ok(true);
    }
    url.set_path("/index-v2.html");
    url.set_query(None);
    url.set_fragment(Some("fly"));
    let origin = url.origin();
    let path = url.path().to_owned();
    let launch = serde_json::to_string(&launch).map_err(|e| e.to_string())?;
    let payload = serde_json::to_string(&launch).map_err(|e| e.to_string())?;
    let init = format!("{}\nwindow.__EVE_NATIVE_PILOT__ = true;\nwindow.__EVE_PILOT_LAUNCH__ = JSON.parse({});", initialization_script("__EVE_DESKTOP__"), payload);
    let builder = WebviewWindowBuilder::new(&app, NATIVE_PILOT_WINDOW, WebviewUrl::External(url))
        .title("EVE 辅助工具 · 模拟控制器")
        .visible(false)
        .focused(false)
        .skip_taskbar(true)
        .initialization_script(&init)
        .on_navigation(move |target| target.origin() == origin && target.path() == path.as_str());
    pilot_loading_event(&app, serde_json::json!({"phase": "loading", "stage": "controller"}));
    if let Err(error) = browser_args(builder).build() {
        pilot_loading_event(&app, serde_json::json!({"phase": "closed"}));
        return Err(error.to_string());
    }
    Ok(true)
}

#[cfg(desktop)]
#[tauri::command]
fn native_pilot_progress(app: tauri::AppHandle, window: tauri::WebviewWindow, stage: String, message: Option<String>, done: Option<u32>, total: Option<u32>, pending_loads: Option<u32>) {
    use tauri::Manager;
    if window.label() != NATIVE_PILOT_WINDOW || native::pilot_visible()
        || app.get_webview_window(NATIVE_PILOT_WINDOW).is_none()
    {
        return;
    }
    let stage: String = stage.chars().take(60).collect();
    let message = message.map(|text| text.chars().take(200).collect::<String>());
    pilot_loading_event(&app, serde_json::json!({"phase": "loading", "stage": stage, "message": message,
        "done": done, "total": total, "pendingLoads": pending_loads}));
}

#[cfg(desktop)]
#[tauri::command]
fn native_pilot_revealed(app: tauri::AppHandle, window: tauri::WebviewWindow) -> Result<(), String> {
    if window.label() != NATIVE_PILOT_WINDOW { return Ok(()); }
    native::mark_pilot_revealed()?;
    native::focus_pilot();
    pilot_loading_event(&app, serde_json::json!({"phase": "shown"}));
    Ok(())
}

#[cfg(desktop)]
#[tauri::command]
async fn native_pilot_cancel(app: tauri::AppHandle, window: tauri::WebviewWindow) -> Result<(), String> {
    use tauri::Manager;
    if window.label() != "main" || native::pilot_visible() { return Ok(()); }
    if let Some(pilot) = app.get_webview_window(NATIVE_PILOT_WINDOW) {
        pilot.destroy().map_err(|e| e.to_string())?;
    } else {
        pilot_loading_event(&app, serde_json::json!({"phase": "closed"}));
    }
    Ok(())
}

#[cfg(desktop)]
#[tauri::command]
async fn native_pilot_close(window: tauri::WebviewWindow) -> Result<(), String> {
    if window.label() == NATIVE_PILOT_WINDOW {
        window.destroy().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(desktop)]
#[tauri::command]
async fn native_pilot_failed(app: tauri::AppHandle, window: tauri::WebviewWindow, message: String) -> Result<(), String> {
    use tauri::Manager;
    if window.label() != NATIVE_PILOT_WINDOW { return Ok(()); }
    let text: String = message.chars().take(1000).collect();
    if let Some(main) = app.get_webview_window("main") {
        let detail = serde_json::to_string(&text).map_err(|e| e.to_string())?;
        let _ = main.eval(format!("window.dispatchEvent(new CustomEvent('eve-native-pilot-failed',{{detail:{detail}}}));"));
    }
    window.destroy().map_err(|e| e.to_string())
}

// ---------- 悬浮窗 ----------
// 默认一个悬浮窗（标签 float），顶部切换击杀预警 / 到价提醒 / 本地红名 / 日志预警 / 频道翻译；位置、大小由 window-state 插件记住。
// 1.0.16 起标签可以从悬浮窗里拖出来单独成窗（标签 float-w1、float-w2…），也能拖回别的悬浮窗：哪个内容在哪个窗口由网页记着（float.html），
// 这里只按网页给的 win 开窗口，新拆出来的窗口开在鼠标松开的位置（x、y）；没给 win（旧网页）就是 float。
// 已经开着就切到要的内容、恢复可点击并切到前面（鼠标穿透后从主窗口再点一次「悬浮窗」就能解开）。
// 窗口建在异步命令里：Windows 上同步命令里建窗口会卡死。
#[cfg(desktop)]
#[tauri::command]
async fn float_open(app: tauri::AppHandle, webview: tauri::Webview, kind: String, title: String, win: Option<String>, x: Option<f64>, y: Option<f64>) -> Result<(), String> {
    use tauri::Manager;
    let kind: String = kind.chars().filter(|c| c.is_ascii_alphanumeric()).take(16).collect();
    if kind.is_empty() {
        return Err("kind".into());
    }
    let label = match win.as_deref() {
        None | Some("float") => "float".to_string(),
        Some(w) if w.len() <= 12 && w.strip_prefix("float-w").is_some_and(|n| !n.is_empty() && n.chars().all(|c| c.is_ascii_digit())) => w.to_string(),
        _ => return Err("win".into()),
    };
    if let Some(w) = app.get_webview_window(&label) {
        let _ = w.set_ignore_cursor_events(false);
        let _ = w.eval(format!("window.__floatPass && window.__floatPass(false); window.__floatKind && window.__floatKind('{kind}')"));
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        return Ok(());
    }
    // 跟主窗口同一个站点
    let mut url = webview.url().map_err(|e| e.to_string())?;
    url.set_path("/float.html");
    url.set_query(Some(&format!("kind={kind}&win={label}")));
    url.set_fragment(None);
    let title: String = title.chars().take(40).collect();
    let mut b = WebviewWindowBuilder::new(&app, &label, WebviewUrl::External(url))
        .title(title)
        .inner_size(480.0, 460.0)
        .min_inner_size(220.0, 140.0)
        .resizable(true)
        .decorations(false)
        // Windows 上无边框窗口默认带阴影，会多出一圈 1px 的直角边框，盖住网页里的圆角
        .shadow(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true);
    if let (Some(x), Some(y)) = (x, y) {
        if x.is_finite() && y.is_finite() {
            b = b.position(x, y);
        }
    }
    browser_args(b).build().map_err(|e| e.to_string())?;
    Ok(())
}

// 下面几个只对悬浮窗自己生效
#[cfg(desktop)]
fn is_float(w: &tauri::WebviewWindow) -> bool {
    w.label() == "float" || w.label().starts_with("float-")
}

// 鼠标穿透：点击直接落到下面的游戏上
#[cfg(desktop)]
#[tauri::command]
fn float_pass(window: tauri::WebviewWindow, on: bool) -> Result<(), String> {
    if !is_float(&window) {
        return Ok(());
    }
    window.set_ignore_cursor_events(on).map_err(|e| e.to_string())
}

// 无边框窗口：按住标题栏拖动
#[cfg(desktop)]
#[tauri::command]
fn float_drag(window: tauri::WebviewWindow) -> Result<(), String> {
    if !is_float(&window) {
        return Ok(());
    }
    window.start_dragging().map_err(|e| e.to_string())
}

// 直接销毁（不走关闭请求），异步命令里做，避免 Windows 上在主线程里关窗口没反应
#[cfg(desktop)]
#[tauri::command]
async fn float_close(window: tauri::WebviewWindow) -> Result<(), String> {
    if !is_float(&window) {
        return Ok(());
    }
    window.destroy().map_err(|e| e.to_string())
}

// 悬浮窗 / 详情窗口里要在主窗口打开的（市场价格、人物页等）：主窗口切到前面
#[cfg(desktop)]
#[tauri::command]
fn float_focus_main(app: tauri::AppHandle) {
    use tauri::Manager;
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

// 悬浮窗里点开的击杀 / 物品 / 人物详情：点了才开一个置顶窗口（标签 float-detail）加载本站 float-detail.html，跟网页里的详情弹窗一样，
// 无边框、页面自己的标题栏拖动和 ✕ 关闭（float_drag / float_close），关掉就没了；还开着时再点别的就换内容并切到前面。内容由主窗口的网页生成。
#[cfg(desktop)]
#[tauri::command]
async fn float_detail(app: tauri::AppHandle, webview: tauri::Webview, kind: String, id: u64) -> Result<(), String> {
    use tauri::Manager;
    if !matches!(kind.as_str(), "item" | "kill" | "char") {
        return Err("kind".into());
    }
    let label = "float-detail";
    if let Some(w) = app.get_webview_window(label) {
        let _ = w.eval(format!("window.__floatDetail && window.__floatDetail('{kind}', {id})"));
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        return Ok(());
    }
    let mut url = webview.url().map_err(|e| e.to_string())?;
    url.set_path("/float-detail.html");
    url.set_query(Some(&format!("kind={kind}&id={id}")));
    url.set_fragment(None);
    let b = WebviewWindowBuilder::new(&app, label, WebviewUrl::External(url))
        .title("详情")
        .inner_size(400.0, 600.0)
        .min_inner_size(300.0, 300.0)
        .decorations(false)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true);
    browser_args(b).build().map_err(|e| e.to_string())?;
    Ok(())
}

// 查更新：启动时自动查一次，失败（断网、GitHub 访问不了）就静默跳过，不打扰用户；
// 网页左侧菜单底部的「检查更新」调 update_check 手动查，结果返回给网页提示（latest 已是最新 / later 用户选了以后再说 / busy 正在查）。
// 有新版时弹窗询问，用户点「现在更新」后下载安装包，Windows 上安装器会自动关闭本程序、装完再启动新版。
#[cfg(desktop)]
static CHECKING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[cfg(desktop)]
#[tauri::command]
async fn update_check(app: tauri::AppHandle) -> Result<String, String> {
    use std::sync::atomic::Ordering;
    if CHECKING.swap(true, Ordering::SeqCst) {
        return Ok("busy".into());
    }
    let r = check_update(app).await;
    CHECKING.store(false, Ordering::SeqCst);
    r.map(String::from)
}

#[cfg(desktop)]
async fn check_update(app: tauri::AppHandle) -> Result<&'static str, String> {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
    use tauri_plugin_updater::UpdaterExt;
    let update = match app.updater().map_err(|e| e.to_string())?.check().await.map_err(|e| e.to_string())? {
        Some(update) => update,
        None => return Ok("latest"),
    };
    let mut msg = format!("发现新版本 {}（当前 {}），现在更新吗？", update.version, update.current_version);
    if let Some(notes) = update.body.as_deref().filter(|n| !n.trim().is_empty()) {
        msg.push_str("\n\n");
        msg.push_str(notes.trim());
    }
    let yes = app
        .dialog()
        .message(msg)
        .title("EVE 辅助工具 · 更新")
        .buttons(MessageDialogButtons::OkCancelCustom("现在更新".into(), "以后再说".into()))
        .blocking_show();
    if !yes {
        return Ok("later");
    }
    if let Err(e) = update.download_and_install(|_, _| {}, || {}).await {
        app.dialog()
            .message(format!("更新失败：{e}\n可以到网站重新下载安装。"))
            .kind(MessageDialogKind::Error)
            .title("EVE 辅助工具 · 更新")
            .blocking_show();
        return Ok("failed");
    }
    app.restart();
}
