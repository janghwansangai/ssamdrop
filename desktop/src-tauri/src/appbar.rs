// 윈도우 '자리 차지': 작업 표시줄처럼 화면 오른쪽을 사이드바 몫으로 떼어 둠 (AppBar).
// 다른 창을 최대화하면 사이드바 왼쪽까지만 커짐. 맥은 운영체제가 허용하지 않아 아무것도 하지 않음.
//
// 지키는 것 (0.1.2):
// - 한 번 등록하면 프로그램을 끝낼 때까지 등록을 유지. 자동 숨김으로 바꿀 때는 지우지 않고 폭을 0으로 줄임.
//   (지웠다 다시 등록하면 윈도우가 예전 자리를 계속 비워 둔 채 그 왼쪽에 붙이는 일이 있었음)
// - 사이드바 자리는 윈도우가 알려 주는 '작업 영역' 대신 모니터에서 작업 표시줄만 뺀 영역으로 직접 계산.
//   작업 영역에는 사이드바 자신이 차지한 자리가 빠져 있어서(또는 늦게 갱신돼서) 한 폭만큼 밀릴 수 있음.
// - 강제로 꺼진 뒤(업데이트 설치 등) 남은 자리는 다음에 켤 때 돌려줌.
// - 모든 자리 잡기는 화면 스레드에서만 (dock.rs가 보장).
//
// 0.1.4: 고정인 동안 dock.rs가 '정말 그 폭만큼 비워 두었는지'(reserved_at)를 확인해 어긋나면 다시 잡음.
// 작업 표시줄(탐색기)이 다시 켜져 등록이 사라졌으면 다시 등록 (이미 등록돼 있으면 아무 일도 없음).

use crate::dock::Rect;
use tauri::{AppHandle, WebviewWindow};

#[cfg(windows)]
mod imp {
  use super::*;
  use std::path::PathBuf;
  use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
  use std::sync::{Mutex, OnceLock};
  use tauri::Manager;
  use windows::core::{w, PCWSTR};
  use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
  use windows::Win32::Graphics::Gdi::{
    GetMonitorInfoW, MonitorFromPoint, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
  };
  use windows::Win32::UI::Shell::{
    DefSubclassProc, RemoveWindowSubclass, SHAppBarMessage, SetWindowSubclass, ABE_RIGHT, ABM_ACTIVATE, ABM_GETSTATE,
    ABM_NEW, ABM_REMOVE, ABM_SETPOS, ABM_WINDOWPOSCHANGED, ABN_FULLSCREENAPP, ABS_AUTOHIDE, APPBARDATA,
  };
  use windows::Win32::UI::WindowsAndMessaging::{
    FindWindowExW, FindWindowW, GetForegroundWindow, GetWindowRect, IsWindow, IsWindowVisible, SetWindowPos,
    HWND_BOTTOM, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, WM_ACTIVATE, WM_APP, WM_WINDOWPOSCHANGED,
  };

  const CALLBACK: u32 = WM_APP + 0x5D;
  const SUBCLASS_ID: usize = 0x5D5D;
  /// 등록한 창 (0: 없음)
  static REGISTERED: AtomicIsize = AtomicIsize::new(0);
  /// 지금 폭만큼 자리를 차지하고 있는지 (자동 숨김이면 등록은 유지한 채 폭 0)
  static RESERVING: AtomicBool = AtomicBool::new(false);
  /// 마지막으로 잡은 자리 (폭 0으로 줄일 때 씀)
  static LAST: Mutex<Option<Rect>> = Mutex::new(None);
  /// 등록한 창 번호를 적어 두는 파일 (강제로 꺼진 뒤 남은 자리 돌려주기용)
  static MARK: OnceLock<PathBuf> = OnceLock::new();

  fn data(hwnd: HWND) -> APPBARDATA {
    APPBARDATA {
      cbSize: std::mem::size_of::<APPBARDATA>() as u32,
      hWnd: hwnd,
      uCallbackMessage: CALLBACK,
      uEdge: ABE_RIGHT,
      ..Default::default()
    }
  }

  fn to_rect(r: Rect) -> RECT {
    RECT { left: r.x, top: r.y, right: r.x + r.w, bottom: r.y + r.h }
  }

  fn set_pos(hwnd: HWND, r: Rect) {
    let mut d = data(hwnd);
    d.rc = to_rect(r);
    unsafe {
      SHAppBarMessage(ABM_SETPOS, &mut d);
    }
  }

  pub fn init(app: &AppHandle) {
    let Ok(dir) = app.path().app_config_dir() else {
      return;
    };
    let mark = dir.join("appbar.txt");
    // 지난번에 강제로 꺼져서(업데이트 설치 등) 남아 있는 자리를 돌려줌
    if let Some(old) = std::fs::read_to_string(&mark).ok().and_then(|s| s.trim().parse::<isize>().ok()) {
      let hwnd = HWND(old as _);
      if old != 0 && !unsafe { IsWindow(Some(hwnd)) }.as_bool() {
        unsafe {
          let mut d = data(hwnd);
          SHAppBarMessage(ABM_REMOVE, &mut d);
        }
      }
      let _ = std::fs::remove_file(&mark);
    }
    let _ = MARK.set(mark);
  }

  /// 모니터에서 작업 표시줄만 뺀 영역 (사이드바가 차지한 자리는 빼지 않음)
  pub fn usable(mon: Rect, _work: Rect) -> Rect {
    let mut r = RECT { left: mon.x, top: mon.y, right: mon.x + mon.w, bottom: mon.y + mon.h };
    // 작업 표시줄 자동 숨기기를 켰으면 자리를 차지하지 않음
    let state = unsafe {
      let mut d = APPBARDATA { cbSize: std::mem::size_of::<APPBARDATA>() as u32, ..Default::default() };
      SHAppBarMessage(ABM_GETSTATE, &mut d) as u32
    };
    if state & ABS_AUTOHIDE != 0 {
      return mon;
    }
    let mut bars = Vec::new();
    unsafe {
      if let Ok(h) = FindWindowW(w!("Shell_TrayWnd"), PCWSTR::null()) {
        bars.push(h);
      }
      let mut after: Option<HWND> = None;
      while let Ok(h) = FindWindowExW(None, after, w!("Shell_SecondaryTrayWnd"), PCWSTR::null()) {
        if h.0.is_null() || bars.len() > 16 {
          break;
        }
        bars.push(h);
        after = Some(h);
      }
    }
    let thin = 8;
    for h in bars {
      if h.0.is_null() || !unsafe { IsWindowVisible(h) }.as_bool() {
        continue;
      }
      let mut t = RECT::default();
      if unsafe { GetWindowRect(h, &mut t) }.is_err() {
        continue;
      }
      // 이 모니터와 겹치는 부분
      let left = t.left.max(mon.x);
      let top = t.top.max(mon.y);
      let right = t.right.min(mon.x + mon.w);
      let bottom = t.bottom.min(mon.y + mon.h);
      if right <= left || bottom <= top {
        continue;
      }
      let (bw, bh) = (right - left, bottom - top);
      if bw >= mon.w - 2 && bh > thin {
        // 가로 막대: 위 또는 아래
        if top <= mon.y + 2 {
          r.top = r.top.max(bottom);
        } else if bottom >= mon.y + mon.h - 2 {
          r.bottom = r.bottom.min(top);
        }
      } else if bh >= mon.h - 2 && bw > thin {
        // 세로 막대: 왼쪽 또는 오른쪽 (윈도우 10)
        if left <= mon.x + 2 {
          r.left = r.left.max(right);
        } else if right >= mon.x + mon.w - 2 {
          r.right = r.right.min(left);
        }
      }
    }
    if r.right - r.left < 200 || r.bottom - r.top < 200 {
      return mon;
    }
    Rect { x: r.left, y: r.top, w: r.right - r.left, h: r.bottom - r.top }
  }

  /// 영역(usable) 오른쪽에 폭 w(실제 픽셀)만큼 자리를 잡고, 사이드바가 놓일 자리를 돌려줌
  pub fn dock(win: &WebviewWindow, _mon: Rect, area: Rect, w: i32) -> Option<Rect> {
    let hwnd = win.hwnd().ok()?;
    let hwnd = HWND(hwnd.0 as _);
    let rect = Rect { x: area.x + area.w - w, y: area.y, w, h: area.h };
    unsafe {
      if REGISTERED.load(Ordering::SeqCst) != hwnd.0 as isize {
        let mut d = data(hwnd);
        if SHAppBarMessage(ABM_NEW, &mut d) == 0 {
          // 이미 등록되어 있다고 함 → 지우고 새로 등록
          let mut r = data(hwnd);
          SHAppBarMessage(ABM_REMOVE, &mut r);
          let mut d = data(hwnd);
          if SHAppBarMessage(ABM_NEW, &mut d) == 0 {
            return None;
          }
        }
        REGISTERED.store(hwnd.0 as isize, Ordering::SeqCst);
        let _ = SetWindowSubclass(hwnd, Some(subclass), SUBCLASS_ID, 0);
        if let Some(mark) = MARK.get() {
          let _ = std::fs::write(mark, (hwnd.0 as isize).to_string());
        }
      } else {
        // 탐색기가 다시 켜지면 등록이 사라짐 → 다시 등록 (이미 등록돼 있으면 FALSE만 돌려주고 아무 일도 없음)
        let mut d = data(hwnd);
        SHAppBarMessage(ABM_NEW, &mut d);
      }
    }
    set_pos(hwnd, rect);
    RESERVING.store(true, Ordering::SeqCst);
    *LAST.lock().unwrap_or_else(|e| e.into_inner()) = Some(rect);
    // 윈도우가 자리를 조금 다르게 잡았더라도, 사이드바는 계산한 자리(오른쪽 끝)에 둠
    Some(rect)
  }

  /// 자리 비우기 (자동 숨김으로 바꿀 때): 등록은 그대로 두고 폭만 0으로
  pub fn release() {
    let raw = REGISTERED.load(Ordering::SeqCst);
    if raw == 0 || !RESERVING.swap(false, Ordering::SeqCst) {
      return;
    }
    let last = *LAST.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(r) = last {
      set_pos(HWND(raw as _), Rect { x: r.x + r.w, y: r.y, w: 0, h: r.h });
    }
  }

  /// 끝낼 때: 자리를 비우고 등록도 지움
  pub fn undock() {
    release();
    let raw = REGISTERED.swap(0, Ordering::SeqCst);
    if raw == 0 {
      return;
    }
    let hwnd = HWND(raw as _);
    unsafe {
      let _ = RemoveWindowSubclass(hwnd, Some(subclass), SUBCLASS_ID);
      let mut d = data(hwnd);
      SHAppBarMessage(ABM_REMOVE, &mut d);
    }
    if let Some(mark) = MARK.get() {
      let _ = std::fs::remove_file(mark);
    }
  }

  pub fn active() -> bool {
    REGISTERED.load(Ordering::SeqCst) != 0 && RESERVING.load(Ordering::SeqCst)
  }

  /// 윈도우가 사이드바 자리(r)만큼 정말 비워 두었는지: 그 모니터 작업 영역의 오른쪽 끝 = 사이드바 왼쪽 끝
  /// (자리를 잡지 않는 중이면 확인할 것이 없으므로 true)
  pub fn reserved_at(r: Rect) -> bool {
    if !active() {
      return true;
    }
    unsafe {
      let mon = MonitorFromPoint(POINT { x: r.x + r.w / 2, y: r.y + r.h / 2 }, MONITOR_DEFAULTTONEAREST);
      let mut mi = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
      if !GetMonitorInfoW(mon, &mut mi).as_bool() {
        return true;
      }
      (mi.rcWork.right - r.x).abs() <= 2
    }
  }

  unsafe extern "system" fn subclass(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _id: usize,
    _data: usize,
  ) -> LRESULT {
    unsafe {
      if msg == CALLBACK {
        // 작업 표시줄이 옮겨지는 것은 dock.rs가 2초마다 확인해서 다시 붙임 (알림에 반응하면 서로 주고받다 멈추지 않을 수 있어서)
        if wparam.0 as u32 == ABN_FULLSCREENAPP && RESERVING.load(Ordering::SeqCst) {
          // 같은 모니터에서 PPT 슬라이드 쇼 같은 전체 화면이 켜지면 뒤로 물러나고, 끝나면 다시 위로
          let opening = lparam.0 != 0;
          let same_monitor = {
            let fg = GetForegroundWindow();
            fg.0.is_null()
              || MonitorFromWindow(fg, MONITOR_DEFAULTTONEAREST) == MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST)
          };
          if !opening || same_monitor {
            let after = if opening { HWND_BOTTOM } else { HWND_TOPMOST };
            let _ = SetWindowPos(hwnd, Some(after), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
          }
        }
      } else if msg == WM_ACTIVATE || msg == WM_WINDOWPOSCHANGED {
        let mut d = data(hwnd);
        let m = if msg == WM_ACTIVATE { ABM_ACTIVATE } else { ABM_WINDOWPOSCHANGED };
        SHAppBarMessage(m, &mut d);
      }
      DefSubclassProc(hwnd, msg, wparam, lparam)
    }
  }
}

#[cfg(not(windows))]
mod imp {
  use super::*;
  pub fn init(_app: &AppHandle) {}
  /// 맥: 운영체제가 알려 주는 영역(메뉴 막대·Dock 제외) 그대로
  pub fn usable(_mon: Rect, work: Rect) -> Rect {
    work
  }
  pub fn dock(_win: &WebviewWindow, _mon: Rect, _area: Rect, _w: i32) -> Option<Rect> {
    None
  }
  pub fn release() {}
  pub fn undock() {}
  pub fn active() -> bool {
    false
  }
  pub fn reserved_at(_r: Rect) -> bool {
    true
  }
}

pub use imp::{active, dock, init, release, reserved_at, undock, usable};
