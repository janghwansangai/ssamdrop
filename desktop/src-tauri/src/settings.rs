// 사이드바 설정 (보이는 방식·폭·모니터·마지막 화면) — 프로그램을 다시 켜도 그대로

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
}

impl Default for Settings {
  fn default() -> Self {
    Self { mode: Mode::Pinned, width: 400.0, monitor: None, path: "/".into() }
  }
}

pub const MIN_W: f64 = 300.0;
pub const MAX_W: f64 = 720.0;

fn file(app: &AppHandle) -> Option<PathBuf> {
  app.path().app_config_dir().ok().map(|d| d.join("settings.json"))
}

pub fn load(app: &AppHandle) -> Settings {
  let mut s: Settings = file(app)
    .and_then(|f| std::fs::read_to_string(f).ok())
    .and_then(|t| serde_json::from_str(&t).ok())
    .unwrap_or_default();
  s.width = s.width.clamp(MIN_W, MAX_W);
  if !s.path.starts_with('/') {
    s.path = "/".into();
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
