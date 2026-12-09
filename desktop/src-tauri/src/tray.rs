// 작업 표시줄 알림 영역(윈도우) · 메뉴 막대(맥)의 쌤드롭 아이콘과 메뉴

use crate::dock;
use crate::settings::Mode;
use std::sync::Mutex;
use tauri::menu::{CheckMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Wry};

const TRAY_ID: &str = "ssamdrop-tray";
/// 메뉴를 다시 만들 필요가 있는지 (보이는 방식·모니터가 바뀔 때만)
static LAST: Mutex<String> = Mutex::new(String::new());

fn build(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
  let st = dock::state(app);
  let json = serde_json::to_value(&st).unwrap_or_default();
  let mode = json.get("mode").and_then(|m| m.as_str()).unwrap_or("pinned").to_string();
  let monitor = json.get("monitor").and_then(|m| m.as_u64()).unwrap_or(0) as usize;
  let monitors: Vec<String> = json
    .get("monitors")
    .and_then(|m| m.as_array())
    .map(|a| a.iter().filter_map(|m| m.get("label").and_then(|l| l.as_str()).map(String::from)).collect())
    .unwrap_or_default();

  let ready = crate::update::ready_version();
  let menu = Menu::new(app)?;
  if let Some(v) = &ready {
    menu.append(&MenuItem::with_id(app, "update", format!("새 버전({v})으로 다시 시작"), true, None::<&str>)?)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;
  }
  menu.append(&MenuItem::with_id(app, "show", "사이드바 보이기", true, None::<&str>)?)?;
  menu.append(&PredefinedMenuItem::separator(app)?)?;
  menu.append(&CheckMenuItem::with_id(
    app,
    "mode-pinned",
    "고정 — 늘 보이기",
    true,
    mode == "pinned",
    None::<&str>,
  )?)?;
  menu.append(&CheckMenuItem::with_id(
    app,
    "mode-autohide",
    "자동 숨김 — 오른쪽 끝에 대면 나오기",
    true,
    mode == "autohide",
    None::<&str>,
  )?)?;
  if monitors.len() > 1 {
    let sub = Submenu::with_id(app, "monitors", "붙일 모니터", true)?;
    for (i, label) in monitors.iter().enumerate() {
      sub.append(&CheckMenuItem::with_id(app, format!("mon-{i}"), label, true, i == monitor, None::<&str>)?)?;
    }
    menu.append(&sub)?;
  }
  menu.append(&PredefinedMenuItem::separator(app)?)?;
  menu.append(&MenuItem::with_id(app, "go-trainee", "연수생 화면", true, None::<&str>)?)?;
  menu.append(&MenuItem::with_id(app, "go-admin", "강사 화면", true, None::<&str>)?)?;
  menu.append(&MenuItem::with_id(app, "reload", "새로 고침", true, None::<&str>)?)?;
  menu.append(&MenuItem::with_id(app, "connect", "다른 연수 주소로 바꾸기…", true, None::<&str>)?)?;
  menu.append(&MenuItem::with_id(app, "setup", "내 연수 서버 (만들기·새 버전)…", true, None::<&str>)?)?;
  menu.append(&MenuItem::with_id(app, "report", "오류 신고…", true, None::<&str>)?)?;
  menu.append(&PredefinedMenuItem::separator(app)?)?;
  menu.append(&MenuItem::with_id(app, "quit", "쌤드롭 사이드바 끝내기", true, None::<&str>)?)?;
  *LAST.lock().unwrap_or_else(|e| e.into_inner()) =
    format!("{mode}|{monitor}|{}|{}", monitors.join(","), ready.unwrap_or_default());
  Ok(menu)
}

pub fn create(app: &AppHandle) -> tauri::Result<()> {
  let menu = build(app)?;
  let mut b =
    TrayIconBuilder::with_id(TRAY_ID).tooltip("쌤드롭 사이드바").menu(&menu).on_menu_event(on_menu).on_tray_icon_event(
      |tray, event| {
        // 윈도우: 아이콘을 누르면 바로 사이드바 (오른쪽 클릭은 메뉴)
        if cfg!(windows) {
          if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
            dock::reveal(tray.app_handle(), true);
          }
        }
      },
    );
  if cfg!(windows) {
    b = b.show_menu_on_left_click(false);
  }
  if let Some(icon) = app.default_window_icon() {
    b = b.icon(icon.clone());
  }
  b.build(app)?;
  Ok(())
}

/// 보이는 방식·모니터가 바뀌었으면 메뉴의 체크 표시를 새로
pub fn refresh(app: &AppHandle) {
  let st = dock::state(app);
  let json = serde_json::to_value(&st).unwrap_or_default();
  let key = format!(
    "{}|{}|{}|{}",
    json.get("mode").and_then(|m| m.as_str()).unwrap_or(""),
    json.get("monitor").and_then(|m| m.as_u64()).unwrap_or(0),
    json
      .get("monitors")
      .and_then(|m| m.as_array())
      .map(|a| a.iter().filter_map(|m| m.get("label").and_then(|l| l.as_str())).collect::<Vec<_>>().join(","))
      .unwrap_or_default(),
    crate::update::ready_version().unwrap_or_default()
  );
  if *LAST.lock().unwrap_or_else(|e| e.into_inner()) == key {
    return;
  }
  if let (Some(tray), Ok(menu)) = (app.tray_by_id(TRAY_ID), build(app)) {
    let _ = tray.set_menu(Some(menu));
  }
}

fn go(app: &AppHandle, path: &str) {
  let Some(base) = dock::with(app, |d| d.base.clone()) else {
    crate::show_connect(app);
    return;
  };
  if let (Some(main), Ok(u)) = (app.get_webview_window(dock::MAIN), base.join(path)) {
    let _ = main.navigate(u);
  }
  dock::reveal(app, true);
}

fn on_menu(app: &AppHandle, event: MenuEvent) {
  let id = event.id().as_ref();
  match id {
    "show" => dock::reveal(app, true),
    "mode-pinned" => dock::set_mode(app, Mode::Pinned),
    "mode-autohide" => dock::set_mode(app, Mode::Autohide),
    "go-trainee" => go(app, "/"),
    "go-admin" => go(app, "/admin"),
    "setup" => crate::show_setup(app),
    "report" => {
      use tauri_plugin_opener::OpenerExt;
      let _ = app.opener().open_url(crate::commands::report_url("트레이 메뉴"), None::<&str>);
    }
    "connect" => {
      dock::with(app, |d| d.pending = None);
      crate::show_connect(app);
    }
    "reload" => {
      if let Some(main) = app.get_webview_window(dock::MAIN) {
        let _ = main.eval("location.reload()");
      }
      dock::reveal(app, true);
    }
    "update" => {
      let app = app.clone();
      tauri::async_runtime::spawn(async move {
        let _ = crate::update::restart_now(&app).await;
      });
    }
    "quit" => crate::update::quit(app),
    other => {
      if let Some(i) = other.strip_prefix("mon-").and_then(|n| n.parse::<usize>().ok()) {
        dock::set_monitor(app, i);
      }
    }
  }
  // 체크 표시가 눌린 대로 바뀌어 버리므로 실제 상태로 다시 맞춤
  *LAST.lock().unwrap_or_else(|e| e.into_inner()) = String::new();
  refresh(app);
}
