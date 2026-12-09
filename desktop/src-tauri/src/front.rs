// 윈도우: 자동 숨김일 때 손잡이·사이드바를 늘 맨 위에 두기 (0.1.3).
//
// - 다른 프로그램이 앞으로 오거나 전체 화면(F11, 동영상 전체 화면)으로 바뀌면 손잡이를 다시 맨 위로 올림.
// - 앞에 있는 프로그램이 사이드바 모니터를 전체 화면으로 덮고 있으면, 오른쪽 끝에 마우스를 댔을 때
//   사이드바를 앞으로 불러옴(입력도 사이드바로 — 그래야 전체 화면 위에 확실히 보임). 숨을 때는 입력을 돌려줌.
// 맥은 아무것도 하지 않음.

use crate::dock::Rect;
use tauri::WebviewWindow;

/// 맨 앞 프로그램 (창 번호, 자리) — 바뀌면 손잡이를 다시 올림
pub type Key = (isize, i32, i32, i32, i32);

#[cfg(windows)]
mod imp {
  use super::*;
  use windows::Win32::Foundation::{HWND, RECT};
  use windows::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
  use windows::Win32::UI::WindowsAndMessaging::{
    GetClassNameW, GetForegroundWindow, GetWindowRect, GetWindowThreadProcessId, IsWindow, IsWindowVisible, IsZoomed,
    SetForegroundWindow, SetWindowPos, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOOWNERZORDER, SWP_NOSIZE,
  };

  fn hwnd_of(win: &WebviewWindow) -> Option<HWND> {
    win.hwnd().ok().map(|h| HWND(h.0 as _))
  }

  fn ours(h: HWND) -> bool {
    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(h, Some(&mut pid as *mut u32)) };
    pid == std::process::id()
  }

  fn rect_of(h: HWND) -> Option<RECT> {
    let mut r = RECT::default();
    unsafe { GetWindowRect(h, &mut r) }.ok().map(|_| r)
  }

  /// 맨 위로 (입력은 뺏지 않음). 타우리의 '항상 위'는 이미 켜져 있으면 다시 올리지 않아서 직접 부름
  pub fn raise(win: &WebviewWindow) {
    let Some(h) = hwnd_of(win) else { return };
    unsafe {
      let _ =
        SetWindowPos(h, Some(HWND_TOPMOST), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER);
    }
  }

  pub fn key() -> Key {
    let h = unsafe { GetForegroundWindow() };
    if h.0.is_null() {
      return (0, 0, 0, 0, 0);
    }
    let r = rect_of(h).unwrap_or_default();
    (h.0 as isize, r.left, r.top, r.right, r.bottom)
  }

  /// 다른 프로그램이 이 모니터를 전체 화면으로 덮고 앞에 있으면 그 창 번호
  /// (바탕화면·최대화한 창은 빼고: 최대화는 작업 표시줄을 남기고, 바탕화면은 전체 화면이 아니므로)
  pub fn fullscreen_on(mon: Rect) -> Option<isize> {
    let h = unsafe { GetForegroundWindow() };
    if h.0.is_null() || ours(h) || !unsafe { IsWindowVisible(h) }.as_bool() || unsafe { IsZoomed(h) }.as_bool() {
      return None;
    }
    let mut buf = [0u16; 32];
    let n = unsafe { GetClassNameW(h, &mut buf) } as usize;
    let class = String::from_utf16_lossy(&buf[..n.min(buf.len())]);
    if class == "Progman" || class == "WorkerW" {
      return None;
    }
    let r = rect_of(h)?;
    let covers = r.left <= mon.x && r.top <= mon.y && r.right >= mon.x + mon.w && r.bottom >= mon.y + mon.h;
    covers.then_some(h.0 as isize)
  }

  /// 사이드바를 맨 앞으로 (입력도 사이드바로). 타우리의 방법은 Alt 키를 대신 눌러서
  /// 전체 화면 브라우저의 메뉴가 잡힐 수 있어, 앞 프로그램과 입력을 잠깐 묶는 방법을 씀
  pub fn activate(win: &WebviewWindow) {
    let Some(h) = hwnd_of(win) else { return };
    unsafe {
      let fg = GetForegroundWindow();
      if fg == h || SetForegroundWindow(h).as_bool() {
        return;
      }
      let theirs = GetWindowThreadProcessId(fg, None);
      let me = GetCurrentThreadId();
      if theirs != 0 && theirs != me && AttachThreadInput(me, theirs, true).as_bool() {
        let _ = SetForegroundWindow(h);
        let _ = AttachThreadInput(me, theirs, false);
      }
    }
  }

  /// 사이드바가 아직 입력을 받고 있으면 원래 프로그램에 돌려줌
  pub fn give_back(win: &WebviewWindow, to: isize) {
    if to == 0 {
      return;
    }
    let to = HWND(to as _);
    unsafe {
      let fg = GetForegroundWindow();
      let mine = hwnd_of(win).is_some_and(|h| h == fg);
      if mine && IsWindow(Some(to)).as_bool() {
        let _ = SetForegroundWindow(to);
      }
    }
  }
}

#[cfg(not(windows))]
mod imp {
  use super::*;
  pub fn raise(_win: &WebviewWindow) {}
  pub fn key() -> Key {
    (0, 0, 0, 0, 0)
  }
  pub fn fullscreen_on(_mon: Rect) -> Option<isize> {
    None
  }
  pub fn activate(win: &WebviewWindow) {
    let _ = win.set_focus();
  }
  pub fn give_back(_win: &WebviewWindow, _to: isize) {}
}

pub use imp::{activate, fullscreen_on, give_back, key, raise};
