// 사이드바 자동 업데이트
//
// - 켜고 1분 뒤, 그 뒤로 6시간마다 공개 저장소(GitHub Releases)의 latest.json을 확인 (tauri.conf.json → plugins.updater)
// - 새 버전이 있으면 뒤에서 받아 두기만 함 (쌤드롭 서명이 맞는지 확인). 연수 중에 저절로 꺼지지 않게, 설치는
//   ① 선생님이 [새 버전으로 다시 시작]을 누를 때  ② 사이드바를 끝낼 때
// - 쌤드롭 개발자 서버로는 아무것도 보내지 않음 (GitHub에서 파일을 받기만 함)

use std::sync::Mutex;
use std::time::Duration;
use tauri::AppHandle;
use tauri_plugin_updater::{Update, UpdaterExt};

struct Ready {
  update: Update,
  bytes: Vec<u8>,
}

static READY: Mutex<Option<Ready>> = Mutex::new(None);

pub fn start(app: &AppHandle) {
  // 개발용(npm run dev)은 확인하지 않음
  if cfg!(debug_assertions) {
    return;
  }
  let app = app.clone();
  tauri::async_runtime::spawn(async move {
    tokio::time::sleep(Duration::from_secs(60)).await;
    loop {
      if ready_version().is_none() {
        // 인터넷이 없거나 아직 새 버전 정보가 없으면 다음에 다시
        let _ = check(&app).await;
      }
      tokio::time::sleep(Duration::from_secs(6 * 60 * 60)).await;
    }
  });
}

async fn check(app: &AppHandle) -> Result<(), tauri_plugin_updater::Error> {
  // 끝낼 때 설치하는 경우: 윈도우 설치 프로그램이 사이드바를 다시 켜지 않게
  let updater = app.updater_builder().restart_after_install(false).build()?;
  let Some(update) = updater.check().await? else { return Ok(()) };
  let bytes = update.download(|_, _| {}, || {}).await?;
  *READY.lock().unwrap_or_else(|e| e.into_inner()) = Some(Ready { update, bytes });
  crate::tray::refresh(app);
  Ok(())
}

/// 받아 둔 새 버전 (설치를 기다리는 중)
pub fn ready_version() -> Option<String> {
  READY.lock().unwrap_or_else(|e| e.into_inner()).as_ref().map(|r| r.update.version.clone())
}

/// [새 버전으로 다시 시작]
pub async fn restart_now(app: &AppHandle) -> Result<(), String> {
  let Some(ready) = READY.lock().unwrap_or_else(|e| e.into_inner()).take() else {
    return Err("받아 둔 새 버전이 없어요.".into());
  };
  crate::appbar::undock();
  // 윈도우: 설치가 끝나면 사이드바를 다시 켜도록 한 번 더 확인 (받아 둔 파일은 그대로 씀)
  let mut update = ready.update;
  if cfg!(windows) {
    if let Ok(Some(u)) = async {
      let up = app.updater_builder().restart_after_install(true).build()?;
      up.check().await
    }
    .await
    {
      if u.version == update.version {
        update = u;
      }
    }
  }
  // 윈도우는 여기서 설치 프로그램이 이어서 실행되고 이 프로그램은 끝남
  update
    .install(&ready.bytes)
    .map_err(|_| "새 버전을 설치하지 못했어요. 사이드바를 끝냈다가 다시 켜 주세요.".to_string())?;
  app.restart();
}

/// 사이드바 끝내기 — 받아 둔 새 버전이 있으면 설치하고 끝냄
pub fn quit(app: &AppHandle) {
  crate::appbar::undock();
  if let Some(ready) = READY.lock().unwrap_or_else(|e| e.into_inner()).take() {
    let _ = ready.update.install(&ready.bytes);
  }
  app.exit(0);
}
