// 쌤드롭 사이드바 — 쌤드롭 웹사이트를 화면 오른쪽에 붙은 창으로 띄우는 PC 프로그램.
// 쌤드롭 화면 자체는 늘 인터넷의 최신 사이트를 그대로 열고, 이 프로그램은 창을 붙이고·숨기는 일만 맡음.
// 어느 쌤드롭에 연결할지는 선생님이 고름 (server.rs) — 각 선생님이 자기 Cloudflare 계정에 만든 쌤드롭.

mod appbar;
mod commands;
mod deploy;
mod dock;
mod front;
mod server;
mod settings;
mod tray;
mod uninstall;
mod update;

use dock::{Dock, DockState, HANDLE, MAIN};
use std::sync::Mutex;
use tauri::ipc::CapabilityBuilder;
use tauri::webview::{DownloadEvent, NewWindowResponse, PageLoadEvent};
use tauri::window::Color;
use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_opener::OpenerExt;

/// 연결한 쌤드롭 화면이 부를 수 있는 명령 (이 주소 하나에만 허용 — allow_server)
const COMMANDS: &[&str] = &[
  "allow-desk-state",
  "allow-desk-set-mode",
  "allow-desk-set-width",
  "allow-desk-hide",
  "allow-desk-show",
  "allow-desk-open-url",
  "allow-desk-open-window",
  "allow-desk-set-badge",
  "allow-desk-set-hold",
  "allow-desk-pause",
  "allow-desk-set-monitor",
  "allow-desk-show-file",
  "allow-desk-connect-screen",
  "allow-desk-setup-screen",
  "allow-desk-update-ready",
  "allow-desk-update-restart",
  "allow-desk-quit",
  "allow-desk-uninstall",
];

/// 켤 때 연결할 주소: 설정에 저장한 주소. 아직 없으면 개발용 SSAMDROP_URL(npm run dev → http://localhost:5173)
fn start_url(s: &settings::Settings) -> Option<url::Url> {
  let dev = || std::env::var("SSAMDROP_URL").ok().and_then(|v| server::parse_origin(&v));
  s.server.as_deref().and_then(server::parse_origin).or_else(dev)
}

/// 이 주소의 쌤드롭 화면만 사이드바 명령을 부를 수 있게 (프로그램이 켜져 있는 동안 주소 하나만)
pub fn allow_server(app: &AppHandle, base: &url::Url) -> tauri::Result<()> {
  let mut cap = CapabilityBuilder::new("server").remote(format!("{}/*", server::origin_of(base))).window(MAIN);
  for c in COMMANDS {
    cap = cap.permission(*c);
  }
  app.add_capability(cap)?;
  dock::with(app, |d| d.allowed_once = true);
  Ok(())
}

/// 프로그램 안 페이지 주소 (맥 tauri://localhost/…, 윈도우 http://tauri.localhost/…)
pub fn local_url(page: &str) -> url::Url {
  let base = if cfg!(windows) { "http://tauri.localhost/" } else { "tauri://localhost/" };
  url::Url::parse(base).and_then(|b| b.join(page)).expect("프로그램 안 주소")
}

/// '연결할 쌤드롭 주소' 화면으로
pub fn show_connect(app: &AppHandle) {
  dock::step_back(app);
  if let Some(main) = app.get_webview_window(MAIN) {
    let _ = main.navigate(local_url("connect.html"));
  }
  dock::reveal(app, true);
}

/// '내 연수 서버 만들기 · 새 버전으로' 화면으로
pub fn show_setup(app: &AppHandle) {
  if let Some(main) = app.get_webview_window(MAIN) {
    let _ = main.navigate(local_url("setup.html"));
  }
  dock::reveal(app, true);
}

/// [사이드바로 열기](ssamdrop://connect?url=…)로 열렸을 때: 지금 주소와 다르면 확인 화면으로
fn on_deep_link(app: &AppHandle, links: Vec<url::Url>) {
  let Some(target) = links.iter().find_map(server::parse_deep_link) else {
    dock::reveal(app, true);
    return;
  };
  let origin = server::origin_of(&target);
  let same = dock::with(app, |d| {
    let same = d.base.as_ref().is_some_and(|b| server::origin_of(b) == origin);
    d.pending = if same { None } else { Some(origin.clone()) };
    same
  });
  if same {
    dock::reveal(app, true);
  } else {
    show_connect(app);
  }
}

/// 페이지가 그려지기 전에 넣어 두는 값 — 쌤드롭 화면은 이것으로 '사이드바 프로그램 안'임을 앎
fn init_script(base: Option<&url::Url>) -> String {
  let os = if cfg!(windows) {
    "windows"
  } else if cfg!(target_os = "macos") {
    "mac"
  } else {
    "other"
  };
  let v = serde_json::json!(env!("CARGO_PKG_VERSION"));
  let os = serde_json::json!(os);
  let base = serde_json::json!(base.map(server::origin_of));
  format!(
    r#"(function(){{
  if (window.__SSAMDROP_DESK__) return;
  var d = {{ version: {v}, os: {os}, base: {base}, state: null, listeners: [] }};
  window.__SSAMDROP_DESK__ = d;
  window.__sdDeskPush = function (s) {{
    d.state = s;
    d.listeners.slice().forEach(function (f) {{ try {{ f(s); }} catch (e) {{}} }});
  }};
  window.__sdDeskDownload = function (x) {{ if (d.onDownload) d.onDownload(x); }};
}})();"#
  )
}

/// 사이드바 창 안에서 열어도 되는 주소: 연결한 쌤드롭, 프로그램 안 페이지, 쌤드롭이 넣어 보여 주는 동영상·문서 미리 보기
fn allowed(url: &url::Url, base: Option<&url::Url>) -> bool {
  match url.scheme() {
    "about" | "blob" | "data" | "tauri" | "asset" => true,
    "http" | "https" => {
      if base.is_some_and(|b| url.origin() == b.origin()) {
        return true;
      }
      let host = url.host_str().unwrap_or("");
      // 윈도우의 프로그램 안 페이지 · 맥은 iframe(유튜브·구글 드라이브 미리 보기)도 여기를 거침
      host == "tauri.localhost"
        || ["youtube-nocookie.com", "youtube.com", "ytimg.com", "google.com", "googleusercontent.com", "gstatic.com"]
          .iter()
          .any(|d| host == *d || host.ends_with(&format!(".{d}")))
    }
    _ => false,
  }
}

/// 쌤드롭이 아닌 주소 → 기본 브라우저
fn to_browser(app: &AppHandle, url: &url::Url) {
  if matches!(url.scheme(), "http" | "https") {
    let _ = app.opener().open_url(url.as_str(), None::<&str>);
  }
}

fn on_download(app: AppHandle) -> impl Fn(tauri::Webview, DownloadEvent<'_>) -> bool + Send + Sync + 'static {
  move |_webview, event| {
    match event {
      DownloadEvent::Requested { url, destination } => {
        // 다운로드 폴더에 같은 이름이 있으면 '이름 (1)'로 — 운영체제가 정해 준 자리를 그대로 씀
        dock::with(&app, |d| d.downloads.insert(url.to_string(), destination.clone()));
      }
      DownloadEvent::Finished { url, path, success } => {
        let path = path.or_else(|| dock::with(&app, |d| d.downloads.get(url.as_str()).cloned()));
        let name = path
          .as_ref()
          .and_then(|p| p.file_name())
          .map(|n| n.to_string_lossy().to_string())
          .unwrap_or_else(|| "파일".into());
        let payload = serde_json::json!({
          "name": name,
          "path": path.map(|p| p.to_string_lossy().to_string()).unwrap_or_default(),
          "ok": success,
        });
        if let Some(main) = app.get_webview_window(MAIN) {
          let _ = main.eval(format!("window.__sdDeskDownload && window.__sdDeskDownload({payload})"));
        }
      }
      _ => {}
    }
    true
  }
}

/// 쌤드롭 안의 파일·미리 보기 주소를 프로그램 안 새 창으로 (로그인 정보가 그대로라 열림)
pub fn open_preview(app: &AppHandle, url: url::Url) -> tauri::Result<()> {
  let label = format!(
    "preview-{}",
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)
  );
  let nav_app = app.clone();
  let w = WebviewWindowBuilder::new(app, label, WebviewUrl::External(url))
    .title("쌤드롭 미리 보기")
    .inner_size(980.0, 720.0)
    .min_inner_size(420.0, 320.0)
    .center()
    .on_navigation(move |u| {
      let base = dock::with(&nav_app, |d| d.base.clone());
      if allowed(u, base.as_ref()) {
        true
      } else {
        to_browser(&nav_app, u);
        false
      }
    })
    .on_download(on_download(app.clone()))
    .build()?;
  let _ = w.set_focus();
  Ok(())
}

fn build_main(app: &AppHandle, base: Option<&url::Url>) -> tauri::Result<()> {
  let width = dock::with(app, |d| d.settings.width);
  let nav_app = app.clone();
  let win_app = app.clone();
  let load_app = app.clone();
  let main = WebviewWindowBuilder::new(app, MAIN, WebviewUrl::App("index.html".into()))
    .title("쌤드롭 사이드바")
    .inner_size(width, 720.0)
    .decorations(false)
    .resizable(false)
    .maximizable(false)
    .minimizable(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .visible(false)
    .focused(false)
    .shadow(true)
    .visible_on_all_workspaces(true)
    // 맥: 다른 프로그램을 쓰다가 사이드바 단추를 눌러도 한 번에 눌리게
    .accept_first_mouse(true)
    .background_color(Color(243, 244, 248, 255))
    .initialization_script(init_script(base))
    // 파일을 끌어다 놓으면 쌤드롭 화면이 받도록 (프로그램이 가로채지 않게)
    .disable_drag_drop_handler()
    .on_navigation(move |u| {
      // 연결 주소는 바뀔 수 있으므로 그때그때 확인
      let base = dock::with(&nav_app, |d| d.base.clone());
      if allowed(u, base.as_ref()) {
        true
      } else {
        to_browser(&nav_app, u);
        false
      }
    })
    .on_new_window(move |u, _features| {
      let base = dock::with(&win_app, |d| d.base.clone());
      if base.is_some_and(|b| u.origin() == b.origin()) {
        let app = win_app.clone();
        std::thread::spawn(move || {
          let _ = open_preview(&app, u);
        });
      } else {
        to_browser(&win_app, &u);
      }
      NewWindowResponse::Deny
    })
    .on_download(on_download(app.clone()))
    .on_page_load(move |_w, payload| {
      if payload.event() == PageLoadEvent::Finished {
        dock::remember(&load_app, payload.url());
        dock::push_state(&load_app);
      }
    })
    .build()?;

  let ev_app = app.clone();
  main.on_window_event(move |e| match e {
    WindowEvent::Focused(f) => dock::with(&ev_app, |d| d.focused = *f),
    WindowEvent::ScaleFactorChanged { .. } => {}
    WindowEvent::CloseRequested { api, .. } => {
      // Alt+F4 등으로 닫으면: 자리 차지를 돌려주고 끝냄
      api.prevent_close();
      appbar::undock();
      ev_app.exit(0);
    }
    _ => {}
  });
  Ok(())
}

fn build_handle(app: &AppHandle) -> tauri::Result<()> {
  WebviewWindowBuilder::new(app, HANDLE, WebviewUrl::App("handle.html".into()))
    .title("쌤드롭 손잡이")
    .inner_size(6.0, 132.0)
    .decorations(false)
    .resizable(false)
    .maximizable(false)
    .minimizable(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .visible(false)
    .focused(false)
    .focusable(false)
    .shadow(false)
    .visible_on_all_workspaces(true)
    .accept_first_mouse(true)
    .background_color(Color(79, 70, 229, 255))
    .disable_drag_drop_handler()
    .build()?;
  Ok(())
}

fn setup(app: &AppHandle) -> tauri::Result<()> {
  deploy::init_keychain(&app.config().identifier);
  let s = settings::load(app);
  let base = start_url(&s);
  app.manage(DockState(Mutex::new(Dock::new(s, base.clone()))));
  if let Some(b) = &base {
    allow_server(app, b)?;
  }
  appbar::init(app);
  build_main(app, base.as_ref())?;
  build_handle(app)?;
  tray::create(app)?;
  update::start(app);
  dock::apply(app);
  dock::watch(app.clone());

  // ssamdrop:// 링크 — 윈도우는 설치할 때 등록되지만, 혹시 빠졌으면 이 사용자 계정에 다시 등록
  #[cfg(windows)]
  let _ = app.deep_link().register_all();
  let link_app = app.clone();
  app.deep_link().on_open_url(move |e| on_deep_link(&link_app, e.urls()));
  if let Ok(Some(links)) = app.deep_link().get_current() {
    on_deep_link(app, links);
  }
  Ok(())
}

pub fn run() {
  tauri::Builder::default()
    // 이미 켜져 있으면 새로 켜지 않고 사이드바를 꺼냄
    // ssamdrop:// 링크로 다시 켜면 그 주소는 deep-link가 받아 처리함(on_deep_link)
    .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| dock::reveal(app, true)))
    .plugin(tauri_plugin_deep_link::init())
    .plugin(tauri_plugin_opener::init())
    .plugin(tauri_plugin_updater::Builder::new().build())
    .invoke_handler(tauri::generate_handler![
      commands::desk_state,
      commands::desk_set_mode,
      commands::desk_set_width,
      commands::desk_hide,
      commands::desk_show,
      commands::desk_open_url,
      commands::desk_open_window,
      commands::desk_set_badge,
      commands::desk_set_hold,
      commands::desk_pause,
      commands::desk_set_monitor,
      commands::desk_show_file,
      commands::desk_quit,
      commands::desk_enter,
      commands::desk_connect_screen,
      commands::desk_connect_info,
      commands::desk_check_server,
      commands::desk_connect,
      commands::desk_forget,
      commands::desk_setup_screen,
      deploy::desk_setup_info,
      deploy::desk_setup_token,
      deploy::desk_setup_token_accounts,
      deploy::desk_setup_account,
      deploy::desk_setup_deploy,
      deploy::desk_setup_progress,
      deploy::desk_setup_forget,
      deploy::desk_server_live,
      deploy::desk_setup_link,
      deploy::desk_setup_link_text,
      commands::desk_report,
      commands::desk_update_ready,
      commands::desk_update_restart,
      uninstall::desk_uninstall,
    ])
    .setup(|app| {
      setup(app.handle())?;
      Ok(())
    })
    .build(tauri::generate_context!())
    .expect("쌤드롭 사이드바를 시작하지 못했어요")
    .run(|_app, event| match event {
      RunEvent::Exit => appbar::undock(),
      #[cfg(target_os = "macos")]
      RunEvent::Reopen { .. } => dock::reveal(_app, true),
      _ => {}
    });
}
