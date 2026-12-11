// 쌤드롭 화면(웹)이 부르는 명령들 — 연결한 쌤드롭 주소(lib.rs allow_server)와 프로그램 안 페이지만 부를 수 있음
// (프로그램 안 페이지만: capabilities/local.json — 연결 주소 고르기 등)

use crate::dock::{self, DeskState};
use crate::server::{self, ServerInfo};
use crate::settings::{self, Mode};
use serde::Serialize;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;

fn web_url(raw: &str) -> Result<url::Url, String> {
  let u = url::Url::parse(raw).map_err(|_| "주소가 올바르지 않아요".to_string())?;
  match u.scheme() {
    "http" | "https" => Ok(u),
    _ => Err("http·https 주소만 열 수 있어요".into()),
  }
}

#[tauri::command]
pub fn desk_state(app: AppHandle) -> DeskState {
  dock::state(&app)
}

#[tauri::command]
pub fn desk_set_mode(app: AppHandle, mode: Mode) {
  dock::set_mode(&app, mode);
}

#[tauri::command]
pub fn desk_set_width(app: AppHandle, width: f64, live: Option<bool>) {
  dock::set_width(&app, width, live.unwrap_or(false));
}

#[tauri::command]
pub fn desk_hide(app: AppHandle) {
  dock::hide_now(&app);
}

/// 손잡이를 눌렀을 때
#[tauri::command]
pub fn desk_show(app: AppHandle) {
  dock::reveal(&app, true);
}

#[tauri::command]
pub fn desk_open_url(app: AppHandle, url: String) -> Result<(), String> {
  let u = web_url(&url)?;
  app.opener().open_url(u.as_str(), None::<&str>).map_err(|e| e.to_string())
}

/// 오류 신고 센터 (쌤드롭 개발자가 모으는 곳) — 비밀값·개인정보는 넣지 않음. 프로그램 버전과 화면 이름만 붙임
const REPORT_URL: &str =
  "https://script.google.com/macros/s/AKfycbxsRD7vRlEP9oKlvlDDPww8cYaDadTTIp1KrqYWSVU5qE5_gUh3bNUskBhHDlXH6FskvA/exec";

pub fn report_url(place: &str) -> String {
  let place: String =
    place.chars().filter(|c| c.is_alphanumeric() || matches!(c, ' ' | '-' | '_' | '·')).take(40).collect();
  let mut q = url::form_urlencoded::Serializer::new(String::new());
  q.append_pair("app", "ssamdrop");
  q.append_pair("v", concat!("sidebar-", env!("CARGO_PKG_VERSION")));
  if !place.is_empty() {
    q.append_pair("where", &place);
  }
  format!("{REPORT_URL}?{}", q.finish())
}

/// [오류 신고] — 기본 브라우저로 신고 화면을 엶
#[tauri::command]
pub fn desk_report(app: AppHandle, place: Option<String>) -> Result<(), String> {
  let url = report_url(place.as_deref().unwrap_or(""));
  app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())
}

/// 쌤드롭 주소(파일 미리 보기 등)를 프로그램 안 새 창으로 — 로그인 정보가 그대로라 열림
#[tauri::command]
pub async fn desk_open_window(app: AppHandle, url: String) -> Result<(), String> {
  let u = web_url(&url)?;
  let base = dock::with(&app, |d| d.base.clone());
  if base.is_none_or(|b| u.origin() != b.origin()) {
    return desk_open_url(app, url);
  }
  crate::open_preview(&app, u).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn desk_set_badge(app: AppHandle, count: u32, text: String, accent: String) {
  let resize = dock::with(&app, |d| {
    let changed = (d.badge_count > 0) != (count > 0);
    d.badge_count = count;
    d.badge_text = text.chars().take(80).collect();
    d.accent = if accent == "admin" { "admin".into() } else { "trainee".into() };
    changed && !d.shown
  });
  dock::push_badge(&app);
  if resize {
    dock::apply(&app);
  }
}

#[tauri::command]
pub fn desk_set_hold(app: AppHandle, hold: bool) {
  dock::with(&app, |d| d.hold = hold);
}

#[tauri::command]
pub fn desk_pause(app: AppHandle, ms: u64) {
  dock::with(&app, |d| d.pause_until = Instant::now() + Duration::from_millis(ms.min(300_000)));
}

#[tauri::command]
pub fn desk_set_monitor(app: AppHandle, index: usize) {
  dock::set_monitor(&app, index);
}

/// 받은 파일을 폴더에서 보기
#[tauri::command]
pub fn desk_show_file(app: AppHandle, path: String) -> Result<(), String> {
  let known = dock::with(&app, |d| d.downloads.values().any(|p| p.to_string_lossy() == path));
  if !known {
    return Err("받은 파일만 열 수 있어요".into());
  }
  app.opener().reveal_item_in_dir(path).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn desk_quit(app: AppHandle) {
  crate::update::quit(&app);
}

/// 뒤에서 받아 둔 사이드바 새 버전 (없으면 null)
#[tauri::command]
pub fn desk_update_ready() -> Option<String> {
  crate::update::ready_version()
}

/// [새 버전으로 다시 시작]
#[tauri::command]
pub async fn desk_update_restart(app: AppHandle) -> Result<(), String> {
  crate::update::restart_now(&app).await
}

/// 프로그램 안 페이지(시작 화면)에서 쌤드롭으로 들어가기 — 아직 주소를 고르지 않았으면 '연결할 쌤드롭 주소' 화면
#[tauri::command]
pub fn desk_enter(app: AppHandle) {
  dock::step_back(&app);
  let (base, path) = dock::with(&app, |d| (d.base.clone(), d.settings.path.clone()));
  let Some(base) = base else {
    crate::show_connect(&app);
    return;
  };
  if let (Some(main), Ok(u)) = (app.get_webview_window(dock::MAIN), base.join(&path)) {
    let _ = main.navigate(u);
  }
}

// ───────── 연결할 쌤드롭 주소 ─────────

/// 쌤드롭 화면의 ⋯ → [내 연수 서버] (만들기 · 새 버전으로)
#[tauri::command]
pub fn desk_setup_screen(app: AppHandle) {
  crate::show_setup(&app);
}

/// 쌤드롭 화면의 ⋯ → [다른 연수 주소로 바꾸기]
#[tauri::command]
pub fn desk_connect_screen(app: AppHandle) {
  dock::with(&app, |d| d.pending = None);
  crate::show_connect(&app);
}

#[derive(Serialize)]
pub struct ConnectInfo {
  /// 지금 연결한 주소 (없으면 처음 켠 것)
  current: Option<String>,
  recent: Vec<String>,
  /// [사이드바로 열기] 링크로 받은 주소 — 확인을 기다림
  pending: Option<String>,
  /// 개발용(tauri dev): http://localhost도 받음
  dev: bool,
}

/// '연결할 쌤드롭 주소' 화면이 처음 열릴 때 (링크로 받은 주소는 한 번만 넘겨줌)
#[tauri::command]
pub fn desk_connect_info(app: AppHandle) -> ConnectInfo {
  dock::with(&app, |d| ConnectInfo {
    current: d.base.as_ref().map(server::origin_of),
    recent: d.settings.recent.clone(),
    pending: d.pending.take(),
    dev: cfg!(debug_assertions),
  })
}

/// 쌤드롭 서버가 맞는지 확인 (/api/hello). 확인한 주소만 연결할 수 있음
#[tauri::command]
pub async fn desk_check_server(app: AppHandle, url: String) -> Result<ServerInfo, String> {
  let input = server::parse_input(&url)?;
  let info = server::check(&input).await?;
  dock::with(&app, |d| d.verified.insert(info.origin.clone()));
  Ok(info)
}

/// 확인한 주소에 연결. 이미 다른 주소에 연결해 쓰던 중이면 프로그램을 다시 켬 (예전 주소의 허용이 남지 않게)
#[tauri::command]
pub fn desk_connect(app: AppHandle, origin: String) -> Result<(), String> {
  let base = server::parse_origin(&origin).ok_or("주소가 올바르지 않아요.")?;
  let origin = server::origin_of(&base);
  if !dock::with(&app, |d| d.verified.contains(&origin)) {
    return Err("먼저 주소를 확인해 주세요.".into());
  }
  let (s, restart) = dock::with(&app, |d| {
    let same = d.base.as_ref().is_some_and(|b| server::origin_of(b) == origin);
    if !same {
      d.settings.path = "/".into();
    }
    d.settings.server = Some(origin.clone());
    d.settings.push_recent(&origin);
    (d.to_save(), d.allowed_once && !same)
  });
  settings::save(&app, &s);
  if restart {
    crate::appbar::undock();
    app.restart();
  }
  if dock::with(&app, |d| d.base.is_none()) {
    crate::allow_server(&app, &base).map_err(|e| e.to_string())?;
    dock::with(&app, |d| d.base = Some(base.clone()));
  }
  desk_enter(app);
  Ok(())
}

/// 최근 주소에서 지우기 (지금 연결한 주소는 못 지움)
#[tauri::command]
pub fn desk_forget(app: AppHandle, origin: String) -> Vec<String> {
  let s = dock::with(&app, |d| {
    let current = d.base.as_ref().map(server::origin_of);
    if current.as_deref() != Some(origin.as_str()) {
      d.settings.recent.retain(|r| *r != origin);
    }
    d.to_save()
  });
  settings::save(&app, &s);
  s.recent
}
