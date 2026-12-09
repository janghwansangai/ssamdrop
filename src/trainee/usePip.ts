import { type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { useToastHost } from '../components/Toaster';
import { loadFlag, saveFlag } from '../lib/storage';
import type { ViewWindow } from '../lib/view';

// 📌 항상 위에 띄우기 (Document Picture-in-Picture, Edge·Chrome 116 이상)
// 화면 전체를 작은 창으로 '옮김' → 한글·엑셀·PPT를 눌러도 그 창은 계속 위에 떠 있음.
// 화면을 새로 그리지 않고 같은 화면(묶음 div)을 옮기므로 쓰던 글·올리던 파일이 그대로 이어짐.
// 브라우저 규칙: 띄운 창의 위치는 웹페이지가 정할 수 없고(사용자가 옮기면 기억함),
// 크기는 그 창 안을 클릭했을 때만 바꿀 수 있음 → '접기'는 버튼을 눌러서.

interface DocumentPiP {
  requestWindow(options?: { width?: number; height?: number }): Promise<Window>;
  readonly window: Window | null;
}

function pipApi(): DocumentPiP | null {
  const api = (window as unknown as { documentPictureInPicture?: DocumentPiP }).documentPictureInPicture;
  return api && window.isSecureContext ? api : null;
}

export function pipSupported(): boolean {
  return pipApi() !== null;
}

/** 이 화면의 디자인(글꼴·색)을 띄운 창에 그대로 옮김 */
function copyStyles(to: Document): void {
  const base = to.createElement('base');
  base.href = document.baseURI;
  to.head.append(base);
  for (const node of document.head.querySelectorAll('link[rel="stylesheet"], style')) {
    to.head.append(node.cloneNode(true));
  }
}

/** 접었을 때 막대 크기 (창 안쪽, 글자 배율 1 기준) */
const MINI_W = 320;
const MINI_H = 64;
/** 접은 창을 사용자가 이보다 크게 늘리면 펼친 것으로 봄 */
const UNFOLD_AT = 200;

/** 띄운 창 글자 크기 (사용자가 고름, 원래 창 배율에 곱함) */
export const TEXT_SCALES = [
  { value: 0.9, label: '작게' },
  { value: 1, label: '보통' },
  { value: 1.15, label: '크게' },
  { value: 1.3, label: '아주 크게' },
] as const;

function loadTextScale(): number {
  const n = Number(loadFlag('pipText'));
  return TEXT_SCALES.some((s) => s.value === n) ? n : 1;
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** 원래 창의 브라우저 배율 짐작 (띄운 창을 열기 전, 창 폭을 정할 때만) */
function guessZoom(): number {
  const r = window.outerWidth > 0 && window.innerWidth > 0 ? window.outerWidth / window.innerWidth : 1;
  return clamp(Math.round(r * 20) / 20, 0.5, 2.5);
}

const darkQuery = () => window.matchMedia('(prefers-color-scheme: dark)');

export interface Pip {
  supported: boolean;
  /** 띄운 창 (없으면 null) */
  win: ViewWindow | null;
  open: () => Promise<boolean>;
  close: () => void;
  /** 작은 막대로 접혀 있는지 */
  folded: boolean;
  /** 접기·펼치기 (띄운 창 안의 버튼을 눌렀을 때만 됨) — 실패하면 false */
  fold: () => boolean;
  unfold: () => void;
  /** 띄운 창 글자 크기 */
  textScale: number;
  setTextScale: (scale: number) => void;
}

/**
 * host: 옮겨 다닐 화면 묶음 / home: 원래 자리
 * 띄운 창이 닫히면(× 또는 '되돌리기') 원래 자리로 되돌려 놓음.
 */
export function usePip(host: HTMLElement, home: RefObject<HTMLElement | null>, title: string, width = 360): Pip {
  const [supported] = useState(pipSupported);
  const [win, setWin] = useState<ViewWindow | null>(null);
  const [folded, setFolded] = useState(false);
  const [textScale, setScale] = useState(loadTextScale);
  /** 원래 창 배율 ÷ 띄운 창 배율 — 띄운 창은 원래 창의 브라우저 배율(Ctrl +)을 이어받지 못해 글자가 작아 보임 */
  const autoZoom = useRef(1);
  const current = useRef<Window | null>(null);
  const before = useRef<{ w: number; h: number } | null>(null);
  const titleRef = useRef(title);
  titleRef.current = title;

  const open = useCallback(async () => {
    const api = pipApi();
    if (!api) return false;
    if (current.current) {
      current.current.focus();
      return true;
    }
    let pw: Window;
    const guess = guessZoom() * loadTextScale();
    try {
      pw = await api.requestWindow({
        width: Math.round(clamp(width * guess, width, window.screen.availWidth * 0.6)),
        height: Math.max(420, Math.min(760, window.screen.availHeight - 120)),
      });
    } catch {
      return false;
    }
    const doc = pw.document;
    const root = doc.documentElement;
    root.lang = 'ko';
    // 원래 창과 같은 화면: 강사·연수생 바탕색, 밝은/어두운 화면
    if (document.documentElement.dataset.app) root.dataset.app = document.documentElement.dataset.app;
    const dark = darkQuery();
    const syncTheme = () => {
      root.dataset.theme = dark.matches ? 'dark' : 'light';
    };
    syncTheme();
    dark.addEventListener('change', syncTheme);
    autoZoom.current = clamp(
      window.devicePixelRatio && pw.devicePixelRatio ? window.devicePixelRatio / pw.devicePixelRatio : 1,
      0.75,
      2.5,
    );
    root.style.zoom = String(autoZoom.current * loadTextScale());
    doc.title = titleRef.current;
    copyStyles(doc);
    doc.body.classList.add('pip-body');
    doc.body.append(host);
    pw.addEventListener(
      'pagehide',
      () => {
        dark.removeEventListener('change', syncTheme);
        home.current?.append(host);
        if (current.current === pw) current.current = null;
        before.current = null;
        setFolded(false);
        setWin(null);
      },
      { once: true },
    );
    current.current = pw;
    setWin(pw as ViewWindow);
    return true;
  }, [host, home, width]);

  const close = useCallback(() => current.current?.close(), []);

  const fold = useCallback(() => {
    const pw = current.current;
    if (!pw) return false;
    const chromeW = Math.max(0, pw.outerWidth - pw.innerWidth);
    const chromeH = Math.max(0, pw.outerHeight - pw.innerHeight);
    const prev = { w: pw.outerWidth, h: pw.outerHeight };
    const z = Number(pw.document.documentElement.style.zoom) || 1;
    try {
      pw.resizeTo(Math.round(MINI_W * z) + chromeW, Math.round(MINI_H * z) + chromeH);
    } catch {
      return false;
    }
    before.current = prev;
    setFolded(true);
    return true;
  }, []);

  const unfold = useCallback(() => {
    const pw = current.current;
    const prev = before.current;
    setFolded(false);
    before.current = null;
    if (!pw || !prev) return;
    try {
      pw.resizeTo(prev.w, prev.h);
    } catch {
      // 크기를 못 바꿔도 내용은 다시 보임 (모서리를 끌어 늘리면 됨)
    }
  }, []);

  // 접은 창을 사용자가 모서리를 끌어 크게 늘리면 펼친 화면으로
  useEffect(() => {
    if (!win || !folded) return;
    const onResize = () => {
      if (win.innerHeight >= UNFOLD_AT) {
        before.current = null;
        setFolded(false);
      }
    };
    win.addEventListener('resize', onResize);
    return () => win.removeEventListener('resize', onResize);
  }, [win, folded]);

  useEffect(() => {
    if (win) win.document.title = title;
  }, [win, title]);

  const setTextScale = useCallback((scale: number) => {
    setScale(scale);
    saveFlag('pipText', String(scale));
    const pw = current.current;
    if (pw) pw.document.documentElement.style.zoom = String(autoZoom.current * scale);
  }, []);

  // 화면을 떠나면 띄운 창도 닫음
  useEffect(() => () => current.current?.close(), []);

  return { supported, win, open, close, folded, fold, unfold, textScale, setTextScale };
}

/**
 * 연수생·강사 연수방 화면 공용: 화면 전체를 '묶음 div'에 그려 두고, 위에 띄우기를 누르면 그 div를 작은 창으로 옮김.
 * 알림 메시지도 지금 보이는 창에 뜨게 함.
 */
export function useMovableView(title: string, width?: number) {
  const [host] = useState(() => {
    const div = document.createElement('div');
    div.className = 'room-host';
    return div;
  });
  const home = useRef<HTMLDivElement | null>(null);
  const attachHome = useCallback(
    (el: HTMLDivElement | null) => {
      home.current = el;
      if (el && !host.isConnected) el.append(host);
    },
    [host],
  );
  const pip = usePip(host, home, title, width);
  const view = pip.win ?? (window as ViewWindow);

  const setToastHost = useToastHost();
  useEffect(() => {
    if (!pip.win) return;
    setToastHost(pip.win.document.body);
    return () => setToastHost(null);
  }, [pip.win, setToastHost]);

  return { host, attachHome, pip, view };
}
