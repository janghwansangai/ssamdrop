// 설치 제거 — 연수가 끝난 PC(연수장 공용 PC 등)에서 사이드바와 이 PC에 남은 흔적을 한 번에 지움.
//
// 지우는 것: 프로그램 · 연결 주소와 설정 · 로그인 상태(쿠키·저장값) · 암호 보관함에 둔 쌤드롭 열쇠
// 남는 것:   Cloudflare의 내 연수 서버와 연수방·자료, 내려받아 저장한 파일
//
// 켜져 있는 프로그램은 자기 파일을 지울 수 없어서, 끝난 뒤 지우는 일을 맡기고 끝냄:
//   윈도우: 설치할 때 함께 깔린 uninstall.exe /S /DELETEAPPDATA (바로 가기·등록 정보·앱 데이터까지)
//   맥:     /bin/sh 가 이 프로그램이 끝나길 기다렸다가 .app 과 ~/Library 의 흔적을 지움

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;
use tauri::{AppHandle, Manager};

/// 지우기 시작하면 프로그램이 끝남 (Ok는 '시작했음'). 지울 수 없으면 아무것도 건드리지 않고 Err(까닭)
#[tauri::command]
pub async fn desk_uninstall(app: AppHandle) -> Result<(), String> {
  if cfg!(debug_assertions) {
    return Err("개발용으로 켠 사이드바에서는 지우지 않아요.".into());
  }
  let exe = std::env::current_exe().map_err(|_| "프로그램 위치를 찾지 못했어요.".to_string())?;
  let plan = plan(&app, &exe)?;

  // ① 암호 보관함: Cloudflare 열쇠 + 서버마다 둔 '새 버전으로 바꾸기' 열쇠
  let origins = crate::dock::with(&app, |d| {
    let s = &d.settings;
    let mut v = s.recent.clone();
    v.extend(s.server.clone());
    v.extend(s.mine.as_ref().map(|m| m.origin.clone()));
    v
  });
  crate::deploy::forget_all(&origins);

  // ② 로그인 상태·저장값: 폴더는 끝난 뒤 통째로 지우지만, 혹시 못 지워도 로그인은 남지 않게 먼저 비움
  for w in app.webview_windows().values() {
    let _ = w.clear_all_browsing_data();
  }
  tokio::time::sleep(Duration::from_millis(600)).await;

  // ③ 끝난 뒤 지우기를 맡기고 끝냄 — 받아 둔 새 버전은 설치하지 않음 (update::quit을 거치지 않음)
  plan.start()?;
  crate::appbar::undock();
  app.exit(0);
  Ok(())
}

fn detached(cmd: &mut Command) -> &mut Command {
  cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null())
}

// ───────── 윈도우 ─────────

#[cfg(windows)]
struct Plan {
  uninstaller: PathBuf,
}

#[cfg(windows)]
fn plan(_app: &AppHandle, exe: &Path) -> Result<Plan, String> {
  let uninstaller = exe
    .parent()
    .map(|d| d.join("uninstall.exe"))
    .filter(|p| p.is_file())
    .ok_or_else(|| "설치 제거 프로그램을 찾지 못했어요. 윈도우 [설정 → 앱]에서 '쌤드롭 사이드바'를 제거해 주세요.".to_string())?;
  Ok(Plan { uninstaller })
}

#[cfg(windows)]
impl Plan {
  fn start(&self) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let sys = PathBuf::from(std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into())).join("System32");
    // 2초 기다렸다가(사이드바와 웹뷰가 다 끝나도록) 조용히 제거 + 앱 데이터(설정·로그인)까지
    let line = format!(
      "/d /c \"\"{}\" -n 3 127.0.0.1 >nul & \"{}\" /S /DELETEAPPDATA\"",
      sys.join("PING.EXE").display(),
      self.uninstaller.display()
    );
    detached(Command::new(sys.join("cmd.exe")).raw_arg(line).creation_flags(CREATE_NO_WINDOW))
      .spawn()
      .map(|_| ())
      .map_err(|_| "설치 제거를 시작하지 못했어요.".to_string())
  }
}

// ───────── 맥 ─────────

#[cfg(target_os = "macos")]
struct Plan {
  remove: Vec<PathBuf>,
  /// 지울 권한이 없는 프로그램 → 끝날 때 Finder에서 보여 줌 (휴지통으로 옮기게)
  reveal: Option<PathBuf>,
}

#[cfg(target_os = "macos")]
fn plan(app: &AppHandle, exe: &Path) -> Result<Plan, String> {
  let id = app.config().identifier.clone();
  // 엉뚱한 폴더(~/Library/Caches 통째 등)를 지우지 않게
  if id.len() < 5 || !id.contains('.') || id.contains('/') {
    return Err("프로그램 정보가 올바르지 않아요.".into());
  }
  let lib = app.path().home_dir().map_err(|_| "내 폴더를 찾지 못했어요.".to_string())?.join("Library");
  let mut remove = vec![
    lib.join("Application Support").join(&id),
    lib.join("Caches").join(&id),
    lib.join("Logs").join(&id),
    lib.join("WebKit").join(&id),
    lib.join("HTTPStorages").join(&id),
    lib.join("HTTPStorages").join(format!("{id}.binarycookies")),
    lib.join("Cookies").join(format!("{id}.binarycookies")),
    lib.join("Preferences").join(format!("{id}.plist")),
    lib.join("Saved Application State").join(format!("{id}.savedState")),
  ];
  let mut reveal = None;
  if let Some(bundle) = own_bundle(exe, &id) {
    if writable(bundle.parent(), &id) {
      remove.push(bundle);
    } else {
      reveal = Some(bundle);
    }
  }
  Ok(Plan { remove, reveal })
}

/// 실행 파일이 들어 있는 .app (…/쌤드롭 사이드바.app/Contents/MacOS/실행 파일) — 이 프로그램의 것이 맞을 때만
#[cfg(target_os = "macos")]
fn own_bundle(exe: &Path, id: &str) -> Option<PathBuf> {
  let b = exe.ancestors().nth(3)?;
  let ok = b.extension().is_some_and(|e| e == "app")
    && b.components().count() > 2
    && std::fs::read(b.join("Contents/Info.plist")).is_ok_and(|p| p.windows(id.len()).any(|w| w == id.as_bytes()));
  ok.then(|| b.to_path_buf())
}

/// 그 폴더에 파일을 만들 수 있는지 (응용 프로그램 폴더 권한·읽기 전용 디스크 이미지)
#[cfg(target_os = "macos")]
fn writable(dir: Option<&Path>, id: &str) -> bool {
  let Some(dir) = dir else { return false };
  let probe = dir.join(format!(".{id}.uninstall-check"));
  let ok = std::fs::OpenOptions::new().write(true).create_new(true).open(&probe).is_ok();
  if ok {
    let _ = std::fs::remove_file(&probe);
  }
  ok
}

/// 프로그램(pid)이 끝나길 기다렸다가 1초 더(웹뷰 도우미가 기록을 마치도록) → 지움
#[cfg(target_os = "macos")]
const MAC_SCRIPT: &str = r#"p=$1; shift; while kill -0 "$p" 2>/dev/null; do sleep 0.2; done; sleep 1; rm -rf -- "$@""#;

#[cfg(target_os = "macos")]
impl Plan {
  fn start(&self) -> Result<(), String> {
    self.start_after(std::process::id())
  }

  fn start_after(&self, pid: u32) -> Result<(), String> {
    use std::os::unix::process::CommandExt;
    detached(
      Command::new("/bin/sh")
        .arg("-c")
        .arg(MAC_SCRIPT)
        .arg("sh")
        .arg(pid.to_string())
        .args(&self.remove)
        .process_group(0),
    )
    .spawn()
    .map_err(|_| "설치 제거를 시작하지 못했어요.".to_string())?;
    if let Some(b) = &self.reveal {
      let _ = detached(Command::new("/usr/bin/open").arg("-R").arg(b)).spawn();
    }
    Ok(())
  }
}

// ───────── 그 밖의 운영체제 (빌드만 되게) ─────────

#[cfg(not(any(windows, target_os = "macos")))]
struct Plan;

#[cfg(not(any(windows, target_os = "macos")))]
fn plan(_app: &AppHandle, _exe: &Path) -> Result<Plan, String> {
  Err("이 운영체제에서는 직접 지워 주세요.".into())
}

#[cfg(not(any(windows, target_os = "macos")))]
impl Plan {
  fn start(&self) -> Result<(), String> {
    Ok(())
  }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
  use super::*;

  const ID: &str = "kr.hwansang.ssamdrop.sidebar";

  #[test]
  fn removes_own_bundle_after_program_ends() {
    let root = std::env::temp_dir().join(format!("ssamdrop-uninstall-test-{}", std::process::id()));
    let app = root.join("쌤드롭 사이드바.app");
    let macos = app.join("Contents/MacOS");
    std::fs::create_dir_all(&macos).unwrap();
    std::fs::write(app.join("Contents/Info.plist"), format!("<key>CFBundleIdentifier</key><string>{ID}</string>")).unwrap();
    let exe = macos.join("ssamdrop-sidebar");
    std::fs::write(&exe, "").unwrap();
    let data = root.join("Application Support").join(ID);
    std::fs::create_dir_all(&data).unwrap();
    std::fs::write(data.join("settings.json"), "{}").unwrap();
    let other = root.join("다른 프로그램.app");
    std::fs::create_dir_all(&other).unwrap();

    // 이 프로그램의 .app만 찾음
    assert_eq!(own_bundle(&exe, ID), Some(app.clone()));
    assert_eq!(own_bundle(&exe, "com.example.other"), None);
    assert_eq!(own_bundle(&root.join("loose-binary"), ID), None);
    assert!(writable(Some(&root), ID));
    assert!(!writable(Some(Path::new("/System")), ID));

    // '프로그램'(sleep 1)이 끝날 때까지 기다렸다가 지움
    let mut prog = Command::new("/bin/sleep").arg("1").spawn().unwrap();
    let plan = Plan { remove: vec![app.clone(), data.clone()], reveal: None };
    plan.start_after(prog.id()).unwrap();
    std::thread::sleep(Duration::from_millis(500));
    assert!(app.exists() && data.exists(), "프로그램이 켜져 있는 동안은 지우지 않음");
    prog.wait().unwrap();
    std::thread::sleep(Duration::from_millis(2500));
    assert!(!app.exists() && !data.exists(), "끝난 뒤에는 지움");
    assert!(other.exists(), "다른 프로그램은 그대로");
    std::fs::remove_dir_all(&root).unwrap();
  }
}
