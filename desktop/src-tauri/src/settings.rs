// 사이드바 설정 (연결한 쌤드롭 주소·보이는 방식·폭·모니터·마지막 화면) — 프로그램을 다시 켜도 그대로

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
  /// 늘 보임 (윈도우: 화면 오른쪽 자리를 차지)
  Pinned,
  /// 마우스가 떠나면 숨고, 화면 오른쪽 끝에 닿으면 나옴
  Autohide,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
  pub mode: Mode,
  /// 폭 (배율 반영 전 px)
  pub width: f64,
  /// 붙일 모니터 이름 (없으면 주 모니터)
  pub monitor: Option<String>,
  /// 마지막으로 보던 화면 주소 ('/', '/admin', '/admin/r/…')
  pub path: String,
  /// 연결한 쌤드롭 주소 (예: https://ssamdrop.kim.workers.dev) — 없으면 처음 켤 때 '연결할 쌤드롭 주소' 화면
  pub server: Option<String>,
  /// 최근에 연결한 주소 (최근 것이 앞, 5개까지)
  pub recent: Vec<String>,
  /// 이 PC에서 만든(또는 새 버전으로 바꾼) 내 연수 서버 — 비밀값은 여기 두지 않음 (deploy.rs: 암호 보관함)
  pub mine: Option<MyServer>,
}

/// 내 연수 서버 (Cloudflare 계정·주소)
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct MyServer {
  pub account_id: String,
  /// https://ssamdrop.kim.workers.dev
  pub origin: String,
}

impl Default for Settings {
  fn default() -> Self {
    Self { mode: Mode::Pinned, width: 400.0, monitor: None, path: "/".into(), server: None, recent: vec![], mine: None }
  }
}

/// 최근 주소는 이만큼만 기억
pub const RECENT_MAX: usize = 5;

impl Settings {
  /// 연결한 주소를 최근 목록 맨 앞에
  pub fn push_recent(&mut self, origin: &str) {
    self.recent.retain(|r| r != origin);
    self.recent.insert(0, origin.to_string());
    self.recent.truncate(RECENT_MAX);
  }
}

pub const MIN_W: f64 = 300.0;
pub const MAX_W: f64 = 720.0;

/// 개발용(tauri dev)으로 켤 때는 다른 파일에 저장 — 이 PC에 설치해 쓰는 사이드바 설정을 건드리지 않게
fn file(app: &AppHandle) -> Option<PathBuf> {
  let name = if cfg!(debug_assertions) { "settings-dev.json" } else { "settings.json" };
  app.path().app_config_dir().ok().map(|d| d.join(name))
}

/// 설정 글을 읽음. 0.1.x가 남긴 설정(연결 주소 칸이 없음)이면 그때 쓰던 주소를 그대로 이어받음
fn parse(text: Option<&str>) -> Settings {
  let Some(text) = text else { return Settings::default() };
  let raw: serde_json::Value = serde_json::from_str(text).unwrap_or_default();
  let mut s: Settings = serde_json::from_value(raw.clone()).unwrap_or_default();
  if raw.is_object() && raw.get("server").is_none() {
    s.server = Some(crate::server::LEGACY_URL.to_string());
    s.push_recent(crate::server::LEGACY_URL);
  }
  s.width = s.width.clamp(MIN_W, MAX_W);
  if !s.path.starts_with('/') {
    s.path = "/".into();
  }
  s.recent.truncate(RECENT_MAX);
  s
}

pub fn load(app: &AppHandle) -> Settings {
  let text = file(app).and_then(|f| std::fs::read_to_string(f).ok());
  let s = parse(text.as_deref());
  // 0.1.x에서 이어받았으면 바로 저장해 둠 (다음부터는 새 형식)
  if text.is_some_and(|t| !t.contains("\"server\"")) {
    save(app, &s);
  }
  s
}

pub fn save(app: &AppHandle, s: &Settings) {
  let Some(f) = file(app) else { return };
  if let Some(dir) = f.parent() {
    let _ = std::fs::create_dir_all(dir);
  }
  if let Ok(t) = serde_json::to_string_pretty(s) {
    let _ = std::fs::write(f, t);
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn fresh_install_has_no_server() {
    let s = parse(None);
    assert!(s.server.is_none());
    assert!(s.recent.is_empty());
  }

  #[test]
  fn old_settings_keep_old_address() {
    // 0.1.x가 남긴 설정 파일
    let s = parse(Some(r#"{"mode":"autohide","width":420,"monitor":null,"path":"/admin"}"#));
    assert_eq!(s.server.as_deref(), Some(crate::server::LEGACY_URL));
    assert_eq!(s.recent, vec![crate::server::LEGACY_URL.to_string()]);
    assert_eq!(s.mode, Mode::Autohide);
    assert_eq!(s.path, "/admin");
  }

  #[test]
  fn new_settings_are_read_as_is() {
    let s =
      parse(Some(r#"{"server":"https://ssamdrop.kim.workers.dev","recent":["https://ssamdrop.kim.workers.dev"]}"#));
    assert_eq!(s.server.as_deref(), Some("https://ssamdrop.kim.workers.dev"));
    // 주소를 아직 고르지 않은 새 설정(null)은 0.1.x로 보지 않음
    let s = parse(Some(r#"{"server":null,"recent":[]}"#));
    assert!(s.server.is_none());
  }

  #[test]
  fn recent_is_unique_and_short() {
    let mut s = Settings::default();
    for i in 0..8 {
      s.push_recent(&format!("https://a{i}.workers.dev"));
    }
    s.push_recent("https://a5.workers.dev");
    assert_eq!(s.recent.len(), RECENT_MAX);
    assert_eq!(s.recent[0], "https://a5.workers.dev");
    assert_eq!(s.recent.iter().filter(|r| *r == "https://a5.workers.dev").count(), 1);
  }
}
