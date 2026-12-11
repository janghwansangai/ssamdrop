// 사이드바 창을 화면 오른쪽에 붙이고, 고정 / 자동 숨김을 맡는 부분.
//
// - 고정: 늘 보임. 윈도우는 화면 오른쪽 자리를 차지(appbar.rs), 맥은 다른 창 위에 떠 있음.
// - 자동 숨김: 마우스가 사이드바를 떠나면 숨고, 화면 오른쪽 끝(또는 손잡이)에 잠깐 머물면 다시 나옴.
//   숨어 있는 동안에는 오른쪽 끝에 얇은 손잡이(handle 창)가 보이고, 새 자료가 오면 '새 자료 3'처럼 넓어짐.
//
// 숨길 때 윈도우는 창을 화면 밖으로 옮기고(다시 보일 때 다른 프로그램의 입력을 뺏지 않게),
// 맥은 창을 감춤(맥은 감췄다 보여도 입력을 뺏지 않음).
//
// 윈도우에서 브라우저 등이 전체 화면이면(0.1.3): 손잡이를 계속 맨 위로 올리고, 오른쪽 끝에 마우스를 대면
// 사이드바를 앞으로 불러옴(front.rs). 숨을 때는 입력을 그 프로그램에 돌려줌.
//
// 윈도우 고정(0.1.4): 모니터 2대에서 자동 숨김 → 고정으로 바꾸면 오른쪽 끝에 붙지 않는 일이 있었음.
// 창을 먼저 그 모니터로 옮긴 뒤 자리를 잡고, 고정인 동안 0.5초마다 사이드바가 제자리에 있는지·
// 윈도우가 그 폭만큼 자리를 비워 두었는지 확인해 어긋나면 다시 붙임(keep_pinned).

use crate::appbar;
use crate::front;
use crate::settings::{self, Mode, Settings, MAX_W, MIN_W};
use serde::Serialize;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};

pub const MAIN: &str = "main";
pub const HANDLE: &str = "handle";

const TICK: Duration = Duration::from_millis(70);
/// 오른쪽 끝에 이만큼 머물면 나옴 (스크롤 막대를 잡으려다 튀어나오지 않게)
const SHOW_DWELL: Duration = Duration::from_millis(210);
/// 사이드바를 떠난 뒤 이만큼 지나면 숨음
const HIDE_DELAY: Duration = Duration::from_millis(650);
/// 메뉴·손잡이 클릭으로 꺼냈을 때는 마우스가 멀리 있어도 잠깐 기다려 줌
const GRACE: Duration = Duration::from_millis(2500);

/// (윈도우 고정) 제자리 확인 간격(감시 70ms × 7)과, 계속 어긋날 때 다시 붙여 보는 최대 횟수
const PIN_CHECK_TICKS: u32 = 7;
const PIN_FIX_MAX: u8 = 4;

/// 손잡이 크기 (배율 반영 전 px)
const HANDLE_W: f64 = 6.0;
const HANDLE_W_BADGE: f64 = 30.0;
const HANDLE_H: f64 = 132.0;
const HANDLE_H_BADGE: f64 = 150.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rect {
  pub x: i32,
  pub y: i32,
  pub w: i32,
  pub h: i32,
}

impl Rect {
  fn right(&self) -> i32 {
    self.x + self.w
  }
  fn bottom(&self) -> i32 {
    self.y + self.h
  }
  fn contains(&self, x: f64, y: f64, margin: f64) -> bool {
    x >= self.x as f64 - margin
      && x <= self.right() as f64 + margin
      && y >= self.y as f64 - margin
      && y <= self.bottom() as f64 + margin
  }
}

#[derive(Clone, Debug)]
pub struct Area {
  pub mon: Rect,
  pub work: Rect,
  pub scale: f64,
  pub name: String,
  pub primary: bool,
}

pub struct Dock {
  pub settings: Settings,
  /// 연결한 쌤드롭 주소 (아직 고르지 않았으면 없음)
  pub base: Option<url::Url>,
  /// 이번에 켠 뒤 사이드바 명령을 허용한 주소가 있는지 (있으면 주소를 바꿀 때 프로그램을 다시 켬)
  pub allowed_once: bool,
  /// [사이드바로 열기] 링크로 받은, 아직 확인을 기다리는 주소
  pub pending: Option<String>,
  /// 이번에 /api/hello로 쌤드롭 서버임을 확인한 주소들
  pub verified: std::collections::HashSet<String>,
  pub shown: bool,
  pub hold: bool,
  pub focused: bool,
  pub pause_until: Instant,
  pub grace_until: Instant,
  /// [지금 숨기기] 뒤: 마우스가 오른쪽 끝을 한 번 떠나야 다시 나옴 (끝에 둔 채 숨겼을 때 바로 튀어나오지 않게)
  pub need_leave: bool,
  /// (윈도우) 전체 화면 프로그램 위로 사이드바를 불러왔을 때, 숨으면서 입력을 돌려줄 창 (0: 없음)
  pub return_to: isize,
  /// (윈도우 고정) 제자리가 아니어서 연달아 다시 붙인 횟수 — 제자리면 0, 설정을 바꿔도 0
  pub pin_fixes: u8,
  /// 폭을 끄는 동안에는 제자리 확인을 쉼 (자리 차지는 손을 뗄 때 한 번만 바꾸므로)
  pub resizing_until: Instant,
  pub badge_count: u32,
  pub badge_text: String,
  pub accent: String,
  pub downloads: HashMap<String, PathBuf>,
  /// (0.2.2) 설정 화면에서 Cloudflare 페이지를 열 때 잠깐 비켜 준 동안, 원래 방식(고정).
  /// 그동안 settings.mode는 자동 숨김이지만 저장할 때는 원래 방식으로 저장함(to_save).
  pub aside: Option<Mode>,
}

pub struct DockState(pub Mutex<Dock>);

impl Dock {
  pub fn new(settings: Settings, base: Option<url::Url>) -> Self {
    let now = Instant::now();
    Self {
      settings,
      base,
      allowed_once: false,
      pending: None,
      verified: Default::default(),
      shown: true,
      hold: false,
      focused: false,
      pause_until: now,
      grace_until: now + GRACE,
      need_leave: false,
      return_to: 0,
      pin_fixes: 0,
      resizing_until: now,
      badge_count: 0,
      badge_text: String::new(),
      accent: "trainee".into(),
      downloads: HashMap::new(),
      aside: None,
    }
  }

  /// 파일에 저장할 설정 — 잠깐 비켜 준 동안의 자동 숨김은 저장하지 않음
  pub fn to_save(&self) -> Settings {
    let mut s = self.settings.clone();
    if let Some(m) = self.aside {
      s.mode = m;
    }
    s
  }
}

pub fn with<T>(app: &AppHandle, f: impl FnOnce(&mut Dock) -> T) -> T {
  let st = app.state::<DockState>();
  let mut d = st.0.lock().unwrap_or_else(|e| e.into_inner());
  f(&mut d)
}

// ───────── 모니터 ─────────

/// 모니터 목록 (왼쪽부터)
pub fn areas(app: &AppHandle) -> Vec<Area> {
  let primary = app.primary_monitor().ok().flatten().map(|m| *m.position());
  let mut list: Vec<Area> = app
    .available_monitors()
    .unwrap_or_default()
    .iter()
    .map(|m| {
      let p = m.position();
      let s = m.size();
      let wa = m.work_area();
      let mon = Rect { x: p.x, y: p.y, w: s.width as i32, h: s.height as i32 };
      let work = Rect { x: wa.position.x, y: wa.position.y, w: wa.size.width as i32, h: wa.size.height as i32 };
      Area {
        mon,
        // 윈도우: 작업 표시줄만 뺀 영역 (사이드바 자신이 차지한 자리 때문에 한 폭 밀리지 않게)
        work: appbar::usable(mon, work),
        scale: m.scale_factor(),
        name: m.name().cloned().unwrap_or_default(),
        primary: primary == Some(*p),
      }
    })
    .collect();
  list.sort_by_key(|a| (a.mon.x, a.mon.y));
  list
}

/// 붙일 모니터: 메뉴에서 고른 모니터, 고른 적이 없거나 그 모니터가 빠졌으면 바탕화면 맨 오른쪽 모니터
/// (오른쪽 끝이 같으면 주 모니터, 그다음 위쪽). 주 모니터가 왼쪽이면 그 오른쪽 끝은 두 화면 사이라서.
fn pick(list: &[Area], name: &Option<String>) -> Option<(usize, Area)> {
  let i = name
    .as_ref()
    .and_then(|n| list.iter().position(|a| &a.name == n))
    .or_else(|| list.iter().enumerate().max_by_key(|(_, a)| (a.mon.right(), a.primary, -a.mon.y)).map(|(i, _)| i))?;
  Some((i, list[i].clone()))
}

/// 모니터 구성 (꽂거나 빼거나 해상도·배율·작업 표시줄 위치가 바뀌면 달라짐)
fn monitor_key(list: &[Area]) -> String {
  list.iter().map(|a| format!("{}:{:?}{:?}@{}", a.name, a.mon, a.work, a.scale)).collect::<Vec<_>>().join("|")
}

fn current_area(app: &AppHandle) -> Option<(usize, Area, Vec<Area>)> {
  let list = areas(app);
  let name = with(app, |d| d.settings.monitor.clone());
  let (i, a) = pick(&list, &name)?;
  Some((i, a, list))
}

/// 펼친 사이드바 자리 (작업 표시줄·Dock을 뺀 영역의 오른쪽 끝)
fn shown_rect(a: &Area, width: f64) -> Rect {
  let w = (width * a.scale).round() as i32;
  Rect { x: a.work.right() - w, y: a.work.y, w, h: a.work.h }
}

fn handle_rect(a: &Area, badge: bool) -> Rect {
  let (w, h) = if badge { (HANDLE_W_BADGE, HANDLE_H_BADGE) } else { (HANDLE_W, HANDLE_H) };
  let w = (w * a.scale).round() as i32;
  let h = (h * a.scale).round() as i32;
  Rect { x: a.work.right() - w, y: a.work.y + (a.work.h - h) / 2, w, h }
}

// ───────── 창 옮기기 ─────────

fn set_rect(win: &WebviewWindow, r: Rect) {
  let _ = win.set_position(PhysicalPosition::new(r.x, r.y));
  let _ = win.set_size(PhysicalSize::new(r.w.max(1) as u32, r.h.max(1) as u32));
  // 배율이 다른 모니터로 옮길 때 크기가 바뀌며 자리가 밀릴 수 있어 한 번 더
  let _ = win.set_position(PhysicalPosition::new(r.x, r.y));
}

/// 화면에 보이게 (윈도우: 감출 때 화면 밖으로 옮겨 두었으므로 자리만 잡으면 됨)
fn reveal_window(win: &WebviewWindow, r: Rect) {
  set_rect(win, r);
  if !win.is_visible().unwrap_or(false) {
    let _ = win.show();
  }
}

/// 감추기: 윈도우는 화면 밖으로 (다시 보일 때 다른 프로그램에서 입력을 뺏지 않게), 맥은 감춤
fn conceal_window(win: &WebviewWindow, list: &[Area]) {
  if cfg!(windows) {
    let left = list.iter().map(|a| a.mon.x).min().unwrap_or(0);
    let top = list.iter().map(|a| a.mon.y).min().unwrap_or(0);
    let w = win.outer_size().map(|s| s.width as i32).unwrap_or(400);
    let _ = win.set_position(PhysicalPosition::new(left - w - 200, top));
    if !win.is_visible().unwrap_or(false) {
      let _ = win.show();
    }
  } else {
    let _ = win.hide();
  }
}

/// 지금 설정대로 사이드바·손잡이를 놓음 (설정이 바뀔 때마다)
pub fn apply(app: &AppHandle) {
  let Some((_, area, list)) = current_area(app) else {
    return;
  };
  let (mode, width, shown, badge) = with(app, |d| (d.settings.mode, d.settings.width, d.shown, d.badge_count > 0));
  let (Some(main), handle) = (app.get_webview_window(MAIN), app.get_webview_window(HANDLE)) else {
    return;
  };
  match mode {
    Mode::Pinned => {
      let w = (width * area.scale).round() as i32;
      let want = shown_rect(&area, width);
      let _ = main.set_always_on_top(true);
      // 창을 먼저 그 모니터 오른쪽 끝으로 옮긴 뒤 자리를 잡음 — 자동 숨김으로 화면 밖(맨 왼쪽 모니터 옆)에
      // 숨어 있던 창으로 바로 자리를 잡으면, 배율·모니터가 엉뚱하게 잡혀 오른쪽에 붙지 않는 일이 있었음
      reveal_window(&main, want);
      let rect = appbar::dock(&main, area.mon, area.work, w).unwrap_or(want);
      // 자리를 잡느라 다른 창들이 움직인 뒤 한 번 더
      set_rect(&main, rect);
      if let Some(h) = &handle {
        conceal_window(h, &list);
      }
    }
    Mode::Autohide => {
      // 차지했던 자리를 비움 (등록은 유지 — 다시 고정할 때 같은 자리로)
      appbar::release();
      let _ = main.set_always_on_top(true);
      if shown {
        reveal_window(&main, shown_rect(&area, width));
        front::raise(&main);
        if let Some(h) = &handle {
          conceal_window(h, &list);
        }
      } else {
        conceal_window(&main, &list);
        if let Some(h) = &handle {
          let _ = h.set_always_on_top(true);
          reveal_window(h, handle_rect(&area, badge));
          front::raise(h);
        }
      }
    }
  }
  push_state(app);
  crate::tray::refresh(app);
}

/// 창이 그 자리·크기에 실제로 있는지 (2px까지는 같다고 봄)
fn placed_at(win: &WebviewWindow, r: Rect) -> bool {
  let (Ok(p), Ok(s)) = (win.outer_position(), win.inner_size()) else {
    return true;
  };
  let near = |a: i32, b: i32| (a - b).abs() <= 2;
  win.is_visible().unwrap_or(true)
    && near(p.x, r.x)
    && near(p.y, r.y)
    && near(s.width as i32, r.w)
    && near(s.height as i32, r.h)
}

/// (윈도우 고정) 사이드바가 오른쪽 끝에서 벗어났거나, 윈도우가 그 폭만큼 자리를 비워 두지 않았으면 다시 붙임.
/// 배율이 다른 모니터를 오갈 때, 윈도우가 자리를 늦게 바꿀 때, 작업 표시줄(탐색기)이 다시 켜질 때를 위해.
/// 다른 프로그램과 다투듯 계속 어긋나면 PIN_FIX_MAX번까지만 하고 멈춤 (설정을 바꾸면 다시 시작).
fn keep_pinned(app: &AppHandle) {
  let (mode, width, fixes, resizing) =
    with(app, |d| (d.settings.mode, d.settings.width, d.pin_fixes, Instant::now() < d.resizing_until));
  if mode != Mode::Pinned || resizing || fixes >= PIN_FIX_MAX {
    return;
  }
  let (Some((_, area, _)), Some(main)) = (current_area(app), app.get_webview_window(MAIN)) else {
    return;
  };
  let want = shown_rect(&area, width);
  if placed_at(&main, want) && appbar::reserved_at(want) {
    if fixes > 0 {
      with(app, |d| d.pin_fixes = 0);
    }
    return;
  }
  with(app, |d| d.pin_fixes += 1);
  apply(app);
}

/// 폭을 끄는 동안: 자리 잡기(윈도우 '자리 차지')는 손을 뗄 때 한 번만 — 다른 창이 계속 출렁이지 않게
pub fn resize_live(app: &AppHandle) {
  let Some((_, area, _)) = current_area(app) else {
    return;
  };
  let width = with(app, |d| d.settings.width);
  // 차지한 자리는 손을 뗄 때 바꾸고, 끄는 동안에는 창만 오른쪽 끝에 붙인 채 폭을 바꿈
  if let Some(main) = app.get_webview_window(MAIN) {
    set_rect(&main, shown_rect(&area, width));
  }
}

// ───────── 보이기·숨기기 ─────────

/// 사이드바 꺼내기. explicit: 메뉴·손잡이 클릭·다시 실행 → 입력도 사이드바로
/// 다른 프로그램이 전체 화면이면(윈도우) 마우스로 꺼낼 때도 입력을 가져옴 — 그래야 그 위에 확실히 보임
pub fn reveal(app: &AppHandle, explicit: bool) {
  // 비켜 준 동안 오른쪽 끝으로 다시 꺼내면 입력도 사이드바로 — 바로 ⌘V로 열쇠를 붙여 넣게
  let explicit = explicit || with(app, |d| d.aside.is_some());
  let full = with(app, |d| d.settings.mode == Mode::Autohide)
    .then(|| current_area(app).and_then(|(_, a, _)| front::fullscreen_on(a.mon)))
    .flatten();
  with(app, |d| {
    d.shown = true;
    d.need_leave = false;
    if explicit {
      d.grace_until = Instant::now() + GRACE;
    }
    if let Some(h) = full {
      d.return_to = h;
    }
  });
  apply(app);
  if let Some(main) = app.get_webview_window(MAIN) {
    if explicit {
      let _ = main.set_focus();
    } else if full.is_some() {
      front::activate(&main);
    }
  }
}

/// [지금 숨기기]
pub fn hide_now(app: &AppHandle) {
  with(app, |d| d.need_leave = true);
  conceal(app);
}

pub fn conceal(app: &AppHandle) {
  let (changed, back) = with(app, |d| {
    let c = d.settings.mode == Mode::Autohide && d.shown;
    d.shown = false;
    (c, std::mem::take(&mut d.return_to))
  });
  if changed {
    // 전체 화면 프로그램에서 불러왔으면 입력을 돌려줌 (사이드바를 쓰는 동안 다른 데로 옮겼으면 그대로)
    if let Some(main) = app.get_webview_window(MAIN) {
      front::give_back(&main, back);
    }
    apply(app);
  }
}

/// (0.2.2) 설정 화면에서 Cloudflare 페이지(가입·열쇠 만들기)를 열 때 사이드바가 비켜 줌.
/// - 맥 고정: 맥은 화면 자리를 비워 둘 수 없어 브라우저 오른쪽(계정 메뉴 등)을 가림 → 잠깐 자동 숨김으로
///   바꾸고(저장하지 않음) 숨김. 오른쪽 끝(손잡이)에 마우스를 대면 다시 나옴.
/// - 자동 숨김: 바로 숨김. 윈도우 고정: 자리를 비워 두므로 그대로.
pub fn step_aside(app: &AppHandle) {
  let go = with(app, |d| {
    if d.settings.mode == Mode::Pinned {
      if !cfg!(target_os = "macos") {
        return false;
      }
      d.aside = Some(Mode::Pinned);
      d.settings.mode = Mode::Autohide;
      d.pin_fixes = 0;
    }
    true
  });
  if go {
    hide_now(app);
  }
}

/// 비켜 준 사이드바를 원래대로 (열쇠를 넣었을 때, 설정 화면을 떠날 때)
pub fn step_back(app: &AppHandle) {
  let back = with(app, |d| {
    let Some(m) = d.aside.take() else {
      return false;
    };
    d.settings.mode = m;
    d.shown = true;
    d.need_leave = false;
    d.pin_fixes = 0;
    d.grace_until = Instant::now() + GRACE;
    true
  });
  if back {
    apply(app);
  }
}

/// (윈도우) 지금 보이는 쪽(손잡이 또는 사이드바)을 맨 위로
fn raise_visible(app: &AppHandle) {
  let (mode, shown) = with(app, |d| (d.settings.mode, d.shown));
  if mode != Mode::Autohide {
    return;
  }
  if let Some(w) = app.get_webview_window(if shown { MAIN } else { HANDLE }) {
    front::raise(&w);
  }
}

/// 자동 숨김 감시: 70ms마다 마우스 위치를 봄. 창 옮기기는 모두 화면 스레드에서 (서로 겹쳐 엉뚱한 자리에 붙지 않게)
pub fn watch(app: AppHandle) {
  std::thread::spawn(move || {
    let mut dwell = Duration::ZERO;
    let mut away = Duration::ZERO;
    let mut tick: u32 = 0;
    let mut cache: Option<Area> = None;
    let mut mon_key = String::new();
    let mut fg = front::key();
    loop {
      std::thread::sleep(TICK);
      tick = tick.wrapping_add(1);
      // 프로젝터·모니터를 꽂거나 빼면 자리를 다시 잡음 (약 2초마다 확인)
      if tick.is_multiple_of(25) {
        let key = monitor_key(&areas(&app));
        if !mon_key.is_empty() && key != mon_key {
          cache = None;
          with(&app, |d| d.pin_fixes = 0);
          let a = app.clone();
          let _ = app.run_on_main_thread(move || apply(&a));
        }
        mon_key = key;
      }
      let (mode, shown, width, hold, focused, pause_until, grace_until, badge) = with(&app, |d| {
        (d.settings.mode, d.shown, d.settings.width, d.hold, d.focused, d.pause_until, d.grace_until, d.badge_count > 0)
      });
      if mode != Mode::Autohide {
        dwell = Duration::ZERO;
        away = Duration::ZERO;
        cache = None;
        // (윈도우) 고정: 0.5초마다 제자리 확인
        if cfg!(windows) && mode == Mode::Pinned && tick.is_multiple_of(PIN_CHECK_TICKS) {
          let a = app.clone();
          let _ = app.run_on_main_thread(move || keep_pinned(&a));
        }
        continue;
      }
      // (윈도우) 다른 프로그램이 앞으로 오거나 전체 화면으로 바뀌면 손잡이·사이드바를 다시 맨 위로 (2초마다 한 번 더)
      if cfg!(windows) {
        let k = front::key();
        if k != fg || tick.is_multiple_of(25) {
          fg = k;
          let a = app.clone();
          let _ = app.run_on_main_thread(move || raise_visible(&a));
        }
      }
      if cache.is_none() || tick.is_multiple_of(25) {
        cache = current_area(&app).map(|(_, a, _)| a);
      }
      let Some(area) = &cache else { continue };
      let Ok(c) = app.cursor_position() else {
        continue;
      };

      if !shown {
        let near = |x: i32| c.x >= x as f64 - 3.0 * area.scale && c.x <= x as f64 + 1.0;
        let in_mon = c.y >= area.mon.y as f64 && c.y <= area.mon.bottom() as f64;
        // 전체 화면이면 작업 표시줄이 오른쪽에 있어도 화면 맨 끝에서 나오게
        let edge =
          in_mon && (near(area.work.right()) || (near(area.mon.right()) && front::fullscreen_on(area.mon).is_some()));
        let on_handle = handle_rect(area, badge).contains(c.x, c.y, 2.0 * area.scale);
        let need_leave = with(&app, |d| {
          if !(edge || on_handle) {
            d.need_leave = false;
          }
          d.need_leave
        });
        if need_leave {
          dwell = Duration::ZERO;
        } else if edge || on_handle {
          dwell += TICK;
          if dwell >= SHOW_DWELL {
            dwell = Duration::ZERO;
            away = Duration::ZERO;
            let a = app.clone();
            let _ = app.run_on_main_thread(move || reveal(&a, false));
          }
        } else {
          dwell = Duration::ZERO;
        }
      } else {
        let r = shown_rect(area, width);
        if r.contains(c.x, c.y, 8.0 * area.scale) {
          away = Duration::ZERO;
          continue;
        }
        away += TICK;
        let now = Instant::now();
        let blocked = (hold && focused) || now < pause_until || now < grace_until;
        if away >= HIDE_DELAY && !blocked {
          away = Duration::ZERO;
          let a = app.clone();
          let _ = app.run_on_main_thread(move || conceal(&a));
        }
      }
    }
  });
}

// ───────── 페이지(쌤드롭 화면)에 알려 주기 ─────────

#[derive(Serialize, Clone)]
pub struct MonitorInfo {
  label: String,
  primary: bool,
}

#[derive(Serialize, Clone)]
pub struct DeskState {
  mode: Mode,
  width: f64,
  shown: bool,
  monitors: Vec<MonitorInfo>,
  monitor: usize,
  appbar: bool,
}

pub fn state(app: &AppHandle) -> DeskState {
  let (i, list) = current_area(app).map(|(i, _, l)| (i, l)).unwrap_or((0, vec![]));
  let (mode, width, shown) = with(app, |d| (d.settings.mode, d.settings.width, d.shown));
  DeskState {
    mode,
    width,
    shown: shown || mode == Mode::Pinned,
    monitors: list
      .iter()
      .enumerate()
      .map(|(n, a)| MonitorInfo {
        label: format!(
          "모니터 {} · {}×{}",
          n + 1,
          (a.mon.w as f64 / a.scale).round(),
          (a.mon.h as f64 / a.scale).round()
        ),
        primary: a.primary,
      })
      .collect(),
    monitor: i,
    appbar: appbar::active(),
  }
}

pub fn push_state(app: &AppHandle) {
  let Some(main) = app.get_webview_window(MAIN) else {
    return;
  };
  if let Ok(json) = serde_json::to_string(&state(app)) {
    let _ = main.eval(format!("window.__sdDeskPush && window.__sdDeskPush({json})"));
  }
}

pub fn push_badge(app: &AppHandle) {
  let Some(h) = app.get_webview_window(HANDLE) else {
    return;
  };
  let (count, text, accent) = with(app, |d| (d.badge_count, d.badge_text.clone(), d.accent.clone()));
  let payload = serde_json::json!({ "count": count, "text": text, "accent": accent });
  let _ = h.eval(format!("window.setBadge && window.setBadge({payload})"));
}

// ───────── 설정 바꾸기 ─────────

pub fn set_mode(app: &AppHandle, mode: Mode) {
  let s = with(app, |d| {
    d.aside = None;
    d.settings.mode = mode;
    d.shown = true;
    d.return_to = 0;
    d.pin_fixes = 0;
    d.grace_until = Instant::now() + GRACE;
    d.settings.clone()
  });
  settings::save(app, &s);
  apply(app);
}

pub fn set_width(app: &AppHandle, width: f64, live: bool) {
  let s = with(app, |d| {
    d.settings.width = width.clamp(MIN_W, MAX_W).round();
    d.resizing_until = if live { Instant::now() + Duration::from_millis(1500) } else { Instant::now() };
    if !live {
      d.pin_fixes = 0;
    }
    d.to_save()
  });
  if live {
    resize_live(app);
    push_state(app);
  } else {
    settings::save(app, &s);
    apply(app);
  }
}

pub fn set_monitor(app: &AppHandle, index: usize) {
  let list = areas(app);
  let Some(a) = list.get(index) else { return };
  let s = with(app, |d| {
    d.settings.monitor = Some(a.name.clone());
    d.shown = true;
    d.pin_fixes = 0;
    d.grace_until = Instant::now() + GRACE;
    d.to_save()
  });
  // 고정 중이면 새 모니터로 자리를 옮김 (등록 하나가 자리 하나)
  settings::save(app, &s);
  apply(app);
}

/// 지금 보는 화면 주소를 기억 (다음에 켜면 그 화면으로)
pub fn remember(app: &AppHandle, url: &url::Url) {
  let s = with(app, |d| {
    if d.base.as_ref().is_none_or(|b| url.origin() != b.origin()) {
      return None;
    }
    let path = url.path().to_string();
    if d.settings.path == path {
      return None;
    }
    d.settings.path = path;
    Some(d.to_save())
  });
  if let Some(s) = s {
    settings::save(app, &s);
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  fn area(name: &str, x: i32, y: i32, w: i32, h: i32, primary: bool) -> Area {
    let r = Rect { x, y, w, h };
    Area { mon: r, work: r, scale: 1.0, name: name.into(), primary }
  }

  #[test]
  fn stepping_aside_is_not_saved() {
    let mut s = Settings::default();
    s.mode = Mode::Pinned;
    let mut d = Dock::new(s, None);
    d.aside = Some(Mode::Pinned);
    d.settings.mode = Mode::Autohide;
    d.settings.width = 420.0;
    let saved = d.to_save();
    assert!(saved.mode == Mode::Pinned, "잠깐 비켜 준 자동 숨김은 저장하지 않음");
    assert_eq!(saved.width, 420.0, "다른 설정은 그대로 저장");
    d.aside = None;
    assert!(d.to_save().mode == Mode::Autohide, "직접 고른 자동 숨김은 저장");
  }

  #[test]
  fn picks_rightmost_monitor_by_default() {
    // 주 모니터가 왼쪽, 보조 모니터가 오른쪽
    let list = vec![area("A", 0, 0, 1920, 1080, true), area("B", 1920, 0, 1920, 1080, false)];
    assert_eq!(pick(&list, &None).unwrap().1.name, "B");
    // 보조 모니터가 왼쪽(음수 좌표)
    let list = vec![area("B", -1280, 0, 1280, 1024, false), area("A", 0, 0, 1920, 1080, true)];
    assert_eq!(pick(&list, &None).unwrap().1.name, "A");
    // 위아래로 놓여 오른쪽 끝이 같으면 주 모니터
    let list = vec![area("A", 0, 0, 1920, 1080, true), area("B", 0, -1080, 1920, 1080, false)];
    assert_eq!(pick(&list, &None).unwrap().1.name, "A");
  }

  #[test]
  fn keeps_chosen_monitor_and_falls_back_when_missing() {
    let list = vec![area("A", 0, 0, 1920, 1080, true), area("B", 1920, 0, 1920, 1080, false)];
    assert_eq!(pick(&list, &Some("A".into())).unwrap().0, 0);
    assert_eq!(pick(&list, &Some("빠진 모니터".into())).unwrap().1.name, "B");
    assert!(pick(&[], &None).is_none());
  }
}
