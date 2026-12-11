import { useEffect, useRef, useState } from 'react';

// 🖥 쌤드롭 사이드바 프로그램(PC에 설치하는 실행 프로그램) 안에서 열렸을 때 프로그램과 주고받는 값.
// 프로그램은 이 웹사이트를 화면 오른쪽에 붙은 창에 그대로 띄우고, 창을 붙이고·숨기는 일만 맡음.
// (프로그램이 페이지가 그려지기 전에 window.__SSAMDROP_DESK__를 넣어 줌 — 일반 브라우저에는 없음)

export type DeskMode = 'pinned' | 'autohide';

export interface DeskMonitor {
  label: string;
  primary: boolean;
}

export interface DeskState {
  /** pinned: 항상 보임 · autohide: 마우스가 오른쪽 끝에 닿을 때만 나옴 */
  mode: DeskMode;
  /** 사이드바 폭 (화면 배율 반영 전 px) */
  width: number;
  /** 지금 펼쳐져 있는지 (자동 숨김에서 숨으면 false) */
  shown: boolean;
  monitors: DeskMonitor[];
  monitor: number;
  /** 윈도우: 화면 오른쪽 자리를 차지해 다른 창이 비켜 감 */
  appbar: boolean;
}

export interface DeskDownload {
  name: string;
  path: string;
  ok: boolean;
}

interface DeskGlobal {
  version: string;
  os: 'windows' | 'mac' | 'other';
  state: DeskState | null;
  listeners: Array<(s: DeskState) => void>;
  onDownload?: (d: DeskDownload) => void;
}

interface TauriInternals {
  invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
}

declare global {
  interface Window {
    __SSAMDROP_DESK__?: DeskGlobal;
    __TAURI_INTERNALS__?: TauriInternals;
  }
}

function g(): DeskGlobal | undefined {
  return window.__SSAMDROP_DESK__;
}

/** 사이드바 프로그램 안에서 열렸는지 */
export function isDesk(): boolean {
  return !!g() && !!window.__TAURI_INTERNALS__;
}

export function deskOS(): 'windows' | 'mac' | 'other' {
  return g()?.os ?? 'other';
}

export function deskVersion(): string {
  return g()?.version ?? '';
}

/** 0.2.0부터: 연결할 쌤드롭 주소 고르기 · 내 연수 서버 만들기 (그 전 프로그램에는 없는 명령) */
export function deskCanSwitch(): boolean {
  const v = deskVersion().split('.').map(Number);
  return (v[0] ?? 0) > 0 || (v[1] ?? 0) >= 2;
}

/** 0.2.2부터: 이 PC에서 지우기 (설치 제거) */
export function deskCanUninstall(): boolean {
  return isDesk() && atLeast(deskVersion(), '0.2.2');
}

function atLeast(v: string, min: string): boolean {
  const a = v.split('.').map(Number);
  const b = min.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const x = a[i] || 0;
    const y = b[i] || 0;
    if (x !== y) return x > y;
  }
  return true;
}

async function call<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T | null> {
  const t = window.__TAURI_INTERNALS__;
  if (!t) return null;
  try {
    return (await t.invoke(cmd, args)) as T;
  } catch {
    return null;
  }
}

export const desk = {
  state: () => call<DeskState>('desk_state'),
  setMode: (mode: DeskMode) => call('desk_set_mode', { mode }),
  /** live: 끄는 중 (윈도우 '자리 차지'는 손을 뗄 때 한 번만 다시 잡음) */
  setWidth: (width: number, live = false) => call('desk_set_width', { width, live }),
  /** 자동 숨김: 지금 바로 숨기기 */
  hide: () => call('desk_hide'),
  /** 다른 사이트 주소 → 기본 브라우저(크롬·엣지·사파리)로 */
  openUrl: (url: string) => call('desk_open_url', { url }),
  /** 쌤드롭 주소(파일 미리 보기 등) → 프로그램 안 새 창으로 (로그인 정보 그대로) */
  openWindow: (url: string) => call('desk_open_window', { url }),
  /** 숨어 있을 때 오른쪽 끝 손잡이에 보여 줄 새 소식 */
  setBadge: (count: number, text: string, accent: string) => call('desk_set_badge', { count, text, accent }),
  /** 글을 쓰는 중: 마우스가 잠깐 밖으로 나가도 숨지 않음 */
  setHold: (hold: boolean) => call('desk_set_hold', { hold }),
  /** 파일 고르기 창 등: ms 동안 숨지 않음 */
  pause: (ms: number) => call('desk_pause', { ms }),
  setMonitor: (index: number) => call('desk_set_monitor', { index }),
  showFile: (path: string) => call('desk_show_file', { path }),
  /** 연결할 쌤드롭 주소 고르기 화면으로 (프로그램 안 화면) */
  connectScreen: () => call('desk_connect_screen'),
  /** 내 연수 서버 만들기 · 새 버전으로 바꾸기 화면으로 (프로그램 안 화면) */
  setupScreen: () => call('desk_setup_screen'),
  quit: () => call('desk_quit'),
  /** 0.2부터: 뒤에서 받아 둔 사이드바 새 버전 (없으면 null) */
  updateReady: () => call<string | null>('desk_update_ready'),
  /** 받아 둔 새 버전을 설치하고 다시 켜기 */
  updateRestart: () => call('desk_update_restart'),
  /** 0.2.2부터: 이 PC에서 지우기 — 시작하면 프로그램이 끝남(null). 못 지우면 그 까닭 */
  uninstall: async (): Promise<string | null> => {
    const t = window.__TAURI_INTERNALS__;
    if (!t) return '사이드바 프로그램에서만 할 수 있어요.';
    try {
      await t.invoke('desk_uninstall');
      return null;
    } catch (e) {
      return typeof e === 'string' && e ? e : '지우지 못했어요. 다시 해 주세요.';
    }
  },
};

/** 프로그램이 알려 주는 지금 상태 (사이드바 프로그램이 아니면 null) */
export function useDeskState(): DeskState | null {
  const [state, setState] = useState<DeskState | null>(() => g()?.state ?? null);
  useEffect(() => {
    const d = g();
    if (!d || !isDesk()) return;
    const fn = (s: DeskState) => setState(s);
    d.listeners.push(fn);
    void desk.state().then((s) => s && setState(s));
    return () => {
      d.listeners = d.listeners.filter((x) => x !== fn);
    };
  }, []);
  return state;
}

/**
 * 숨어 있는 동안 새로 온 것 (펼치면 다시 0).
 * 손잡이에 '새 자료 3'처럼 보여 주려고 프로그램에 알려 줌.
 */
export function useDeskBadge<T extends { id: string }>(
  state: DeskState | null,
  list: T[],
  label: (x: T) => string,
  countLabel: string,
): void {
  const hidden = !!state && !state.shown;
  const base = useRef<Set<string> | null>(null);
  const accent = document.documentElement.dataset.app === 'admin' ? 'admin' : 'trainee';
  if (!hidden) base.current = null;
  else base.current ??= new Set(list.map((x) => x.id));
  const seen = base.current;
  const fresh = seen ? list.filter((x) => !seen.has(x.id)) : [];
  const count = fresh.length;
  const last = fresh[fresh.length - 1];
  const text = last ? `${countLabel} ${count}개 — ${label(last)}` : '';
  useEffect(() => {
    if (!isDesk()) return;
    void desk.setBadge(count, text, accent);
  }, [count, text, accent]);
}

const EDITABLE = 'textarea, input:not([type]), input[type=text], input[type=url], input[type=search], [contenteditable=true]';

/**
 * 사이드바 프로그램에서만: 링크·새 창·파일 고르기를 프로그램에 맞게 바꿈 (시작할 때 한 번)
 * - 다른 사이트 링크 → 기본 브라우저로 (사이드바 안에서 다른 사이트가 열리지 않게)
 * - 글을 쓰는 중이거나 파일 고르기 창이 떠 있으면 자동 숨김을 잠깐 멈춤
 */
export function installDeskHooks(): void {
  if (!isDesk()) return;
  document.documentElement.dataset.desk = deskOS();

  const here = window.location.origin;
  const route = (href: string): boolean => {
    let u: URL;
    try {
      u = new URL(href, window.location.href);
    } catch {
      return false;
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    if (u.origin === here) void desk.openWindow(u.href);
    else void desk.openUrl(u.href);
    return true;
  };

  // 링크 누르기: 새 탭(_blank)이나 다른 사이트로 가는 링크를 가로챔 (내려받기 링크는 그대로)
  document.addEventListener(
    'click',
    (e) => {
      if (e.defaultPrevented || e.button !== 0) return;
      const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!a || a.hasAttribute('download')) return;
      const href = a.getAttribute('href') ?? '';
      if (href.startsWith('#') || href.startsWith('blob:') || href.startsWith('data:')) return;
      let other = false;
      try {
        other = new URL(a.href).origin !== here;
      } catch {
        return;
      }
      if (a.target === '_blank' || other) {
        if (route(a.href)) e.preventDefault();
      }
    },
    true,
  );

  // window.open도 같은 규칙 (사이드바 프로그램에서는 창 나누기 기능을 쓰지 않음)
  window.open = ((url?: string | URL) => {
    if (url) route(String(url));
    return null;
  }) as typeof window.open;

  // 파일 고르기 창이 떠 있는 동안에는 숨지 않음
  const shortly = () => void desk.pause(1500);
  document.addEventListener(
    'click',
    (e) => {
      const t = e.target as HTMLInputElement | null;
      if (t?.tagName === 'INPUT' && t.type === 'file') {
        void desk.pause(120_000);
        t.addEventListener('change', shortly, { once: true });
        t.addEventListener('cancel', shortly, { once: true });
      }
    },
    true,
  );
  window.addEventListener('focus', shortly);
  const w = window as unknown as Record<string, unknown>;
  for (const name of ['showSaveFilePicker', 'showOpenFilePicker', 'showDirectoryPicker']) {
    const orig = w[name];
    if (typeof orig !== 'function') continue;
    w[name] = (...args: unknown[]) => {
      void desk.pause(120_000);
      return (orig as (...a: unknown[]) => Promise<unknown>).apply(window, args).finally(shortly);
    };
  }

  // 글을 쓰는 중(입력칸에 글이 있음)이면 마우스가 밖으로 나가도 숨지 않음
  let held = false;
  const check = () => {
    const el = document.activeElement as HTMLElement | null;
    let hold = false;
    if (el?.matches?.(EDITABLE)) {
      const v = (el as HTMLInputElement).value ?? el.textContent ?? '';
      hold = v.trim().length > 0;
    }
    if (hold !== held) {
      held = hold;
      void desk.setHold(hold);
    }
  };
  document.addEventListener('focusin', check);
  document.addEventListener('focusout', () => window.setTimeout(check, 0));
  document.addEventListener('input', check);
}
