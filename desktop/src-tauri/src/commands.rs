// 쌤드롭 화면(웹)이 부르는 명령들 — 쌤드롭 사이트(와 프로그램 안 페이지)만 부를 수 있음 (capabilities/*.json)

use crate::dock::{self, DeskState};
use crate::settings::Mode;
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

/// 쌤드롭 주소(파일 미리 보기 등)를 프로그램 안 새 창으로 — 로그인 정보가 그대로라 열림
#[tauri::command]
pub async fn desk_open_window(app: AppHandle, url: String) -> Result<(), String> {
  let u = web_url(&url)?;
  let base = dock::with(&app, |d| d.base.clone());
  if u.origin() != base.origin() {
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
  crate::appbar::undock();
  app.exit(0);
}

/// 프로그램 안 페이지(시작 화면)에서 쌤드롭으로 들어가기
#[tauri::command]
pub fn desk_enter(app: AppHandle) {
  let (base, path) = dock::with(&app, |d| (d.base.clone(), d.settings.path.clone()));
  if let (Some(main), Ok(u)) = (app.get_webview_window(dock::MAIN), base.join(&path)) {
    let _ = main.navigate(u);
  }
}
