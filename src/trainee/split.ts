import { useEffect, useState } from 'react';
import { allowLeave } from '../lib/install';
import { loadFlag, saveFlag } from '../lib/storage';

// ◧ 나란히 열기 — 웹페이지는 이미 열린 창을 옮길 수 없지만, 스스로 '새로 연 창'은 위치·크기를 정할 수 있음.
// 그래서 실습 사이트 창(왼쪽)과 자료창(오른쪽)을 새 창 두 개로 열어 화면에 맞춰 놓음.
// 브라우저는 클릭 한 번에 새 창을 하나만 허락하므로, 두 번째 창이 막히면 자료창에서 한 번 더 누르게 함.

export interface Rect {
  l: number;
  t: number;
  w: number;
  h: number;
}

/** 자료창에 넘겨주는 값 (주소 # 뒤에 담음) */
export interface PanelParams {
  /** 실습 사이트 주소 */
  u?: string;
  /** 자료창 자리 */
  s?: Rect;
  /** 실습 창 자리 */
  p?: Rect;
  /** 실습 창이 막혔음 → 자료창에서 다시 누르도록 안내 */
  b?: boolean;
  /** 실습 창이 이미 있어 새로 열지 않았음 → 직접 옮기거나 [새로 열기] 안내 */
  k?: boolean;
}

/** 자료창 폭 (화면 폭에 대한 비율). 좁게가 기본 — 실습 창을 넓게 써야 사이트가 덜 잘림 */
export const RATIOS = [
  { value: 0.2, label: '좁게', flag: 'narrow', title: '화면의 약 1/5 (최소 360px)' },
  { value: 1 / 3, label: '보통', flag: 'third', title: '화면의 1/3' },
  { value: 1 / 2, label: '넓게', flag: 'half', title: '화면의 1/2' },
] as const;

/** 자료창이 이보다 좁으면 글자가 너무 촘촘해짐 */
const MIN_PANEL = 360;
/** 실습 창은 이만큼은 남김 */
const MIN_PRACTICE = 480;

export function loadRatio(): number {
  const flag = loadFlag('splitRatio');
  return RATIOS.find((r) => r.flag === flag)?.value ?? RATIOS[0].value;
}

export function saveRatio(ratio: number): void {
  const r = RATIOS.find((x) => x.value === ratio);
  if (r) saveFlag('splitRatio', r.flag);
}

/** 작업 표시줄을 뺀 화면을 실습 창(왼쪽)과 자료창(오른쪽)으로 나눔 */
export function splitRects(ratio: number): { practice: Rect; panel: Rect } {
  const s = window.screen as Screen & { availLeft?: number; availTop?: number };
  const L = s.availLeft ?? 0;
  const T = s.availTop ?? 0;
  const W = s.availWidth;
  const H = s.availHeight;
  const pw = Math.max(Math.min(MIN_PANEL, W), Math.min(W - MIN_PRACTICE, Math.round(W * ratio)));
  return { practice: { l: L, t: T, w: W - pw, h: H }, panel: { l: L + W - pw, t: T, w: pw, h: H } };
}

const features = (r: Rect) => `popup=yes,left=${r.l},top=${r.t},width=${r.w},height=${r.h}`;

/** window.open으로 연 창은 바깥 크기·위치를 정확히 맞출 수 있음 (직접 연 창·탭은 브라우저가 무시) */
export function placeWindow(win: Window, r: Rect | undefined): void {
  if (!r || !r.w || !r.h) return;
  try {
    win.resizeTo(r.w, r.h);
    win.moveTo(r.l, r.t);
  } catch {
    // 아직 다른 사이트를 보여 주는 중이거나 지원하지 않는 브라우저
  }
}

/** http·https 주소만 (주소창처럼 'chatgpt.com'만 써도 됨) */
export function normalizeUrl(raw: string): string | null {
  let s = raw.trim();
  if (!s) return null;
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  try {
    const u = new URL(s);
    return (u.protocol === 'https:' || u.protocol === 'http:') && u.hostname.includes('.') ? u.href : null;
  } catch {
    return null;
  }
}

/**
 * 실습 사이트 창(왼쪽) 기억: 쌤드롭이 연 실습 창이 아직 있을 수 있는지.
 * ChatGPT·Gemini·Claude·Padlet·Canva 같은 사이트는 보안 설정(Cross-Origin-Opener-Policy) 때문에
 * 사이트가 뜨는 순간 브라우저가 쌤드롭과의 연결을 끊음 → 그 뒤로는 이름으로 찾지도, 옮기지도, 닫지도 못함.
 * 그래서 '연결이 끊긴 창(cut)'을 기억해 두고, 같은 사이트를 또 누르면 새 창을 만들지 않음.
 */
interface PracticeRecord {
  url: string;
  at: number;
  /** true: 연결이 끊겨 찾을 수 없음 / false: 이름으로 찾아 다시 맞출 수 있음 / 없음: 아직 확인 중 */
  cut?: boolean;
}

const PRACTICE_KEY = 'practiceWin';
/** 이보다 오래된 기억은 '창이 없다'고 봄 (다음 날 연수 등) */
const PRACTICE_TTL = 6 * 60 * 60 * 1000;

function loadPractice(): PracticeRecord | null {
  try {
    const r = JSON.parse(loadFlag(PRACTICE_KEY) ?? 'null') as PracticeRecord | null;
    return r && typeof r.url === 'string' && typeof r.at === 'number' && Date.now() - r.at < PRACTICE_TTL ? r : null;
  } catch {
    return null;
  }
}

function savePractice(r: PracticeRecord): void {
  saveFlag(PRACTICE_KEY, JSON.stringify(r));
}

/** 연 뒤 1초마다 살펴서 '연결이 끊겼는지(cut)' / '계속 찾을 수 있는지'를 기억 (최대 30초) */
function watchPractice(w: Window, at: number): void {
  let tries = 0;
  const timer = window.setInterval(() => {
    tries += 1;
    const rec = loadPractice();
    if (!rec || rec.at !== at) {
      // 그 사이 다른 실습 창을 열었음
      window.clearInterval(timer);
      return;
    }
    if (w.closed) {
      // 사이트가 뜨면서 연결이 끊김 (아주 빨리 직접 닫은 경우도 여기로 — 그때는 [새로 열기])
      savePractice({ ...rec, cut: true });
      window.clearInterval(timer);
      return;
    }
    let loaded = false;
    try {
      loaded = w.location.href !== 'about:blank';
    } catch {
      // 다른 사이트가 떴는데 연결이 살아 있음 → 다음에 이름으로 찾아 다시 맞출 수 있음
      loaded = true;
    }
    if (loaded || tries >= 30) {
      savePractice({ ...rec, cut: false });
      window.clearInterval(timer);
    }
  }, 1000);
}

/**
 * 방금 연 실습 창의 연결 확인(watchPractice)이 끝날 때까지 기다림 (최대 ms).
 * 확인은 실습 창을 연 창에서 돌아서, 그 창(큰 화면)이 먼저 닫히면 '연결이 끊긴 창'을 기억하지 못함
 * → 작은 창에서 같은 사이트를 또 누를 때 실습 창이 하나 더 생김. 그래서 큰 화면은 확인이 끝난 뒤에 닫음.
 */
export async function practiceSettled(ms: number): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const rec = loadPractice();
    if (!rec || rec.cut !== undefined) return;
    await new Promise((r) => window.setTimeout(r, 300));
  }
}

/** 같은 사이트 실습 창이 이미 있는데, 쌤드롭이 찾거나 옮길 수 없는 창인지 */
export function practiceKept(url: string): boolean {
  const rec = loadPractice();
  return !!rec?.cut && rec.url === url;
}

/**
 * - opened: 새 실습 창을 열었음
 * - arranged: 열려 있던 실습 창을 찾아 왼쪽 자리에 다시 맞췄음
 * - kept: 같은 사이트 실습 창이 이미 있지만 옮길 수 없는 사이트라 새로 열지 않았음
 * - blocked: 브라우저가 새 창을 막았음
 */
export type PracticeResult = 'opened' | 'arranged' | 'kept' | 'blocked';

/**
 * 실습 사이트 창(왼쪽): 빈 창을 먼저 열어 자리를 맞춘 뒤 사이트로 이동.
 * (다른 사이트로 넘어간 창은 더 옮길 수 없어서 순서가 중요)
 * 실습 창이 이미 있으면 새로 만들지 않음: 찾을 수 있으면 그 창을 다시 맞추고, 못 찾는 사이트면 'kept'.
 */
export function openPractice(
  url: string,
  r: Rect,
  /** true: 이미 있어도 새로 엶 ([새로 열기] — 실습 창을 닫았거나 못 찾을 때) */
  force = false,
): PracticeResult {
  if (!force && practiceKept(url)) return 'kept';

  // 이름으로 실습 창 찾기 — 없으면(닫았으면) 빈 새 창이 생김
  const found = window.open('', 'sd-practice', features(r));
  if (!found) return 'blocked';
  let existing = false;
  try {
    existing = found.location.href !== 'about:blank';
  } catch {
    // 다른 사이트를 보여 주는 중인 기존 창
    existing = true;
  }

  // 다른 사이트를 보여 주는 창은 옮길 수 없어서, 빈 페이지로 바꿔 자리를 맞춘 뒤 사이트로 (기존 창도 같은 방법)
  const w = window.open('about:blank', 'sd-practice', features(r)) ?? found;
  placeWindow(w, r);
  try {
    // 실습 사이트가 이 창을 거꾸로 조작하지 못하게 연결을 끊음
    w.opener = null;
  } catch {
    // 무시
  }
  window.setTimeout(() => {
    placeWindow(w, r);
    try {
      w.location.replace(url);
    } catch {
      // 창이 이미 닫힘
    }
  }, 120);
  try {
    w.focus();
  } catch {
    // 무시
  }
  const at = Date.now();
  savePractice({ url, at });
  watchPractice(w, at);
  return existing ? 'arranged' : 'opened';
}

/** 원래 큰 화면(일반 탭)의 창 이름 — 작은 창에서 '큰 화면으로'를 누르면 이 이름으로 그 탭을 찾음 */
function mainName(who: 'trainee' | 'admin', roomId?: string): string {
  return who === 'admin' ? `sd-admin-main-${roomId ?? ''}` : 'sd-main';
}

/** 큰 화면(일반 탭)으로 열린 연수방이 자기 이름을 적어 둠 */
export function markMainWindow(who: 'trainee' | 'admin', roomId?: string): void {
  try {
    window.name = mainName(who, roomId);
  } catch {
    // 무시
  }
}

/**
 * 작은 창 → 큰 화면으로: 원래 탭이 남아 있으면 그 탭을 앞으로, 없으면 새 탭에 연수방을 엶.
 * 실패(새 탭 차단)하면 false.
 */
export function openMainWindow(who: 'trainee' | 'admin', path: string, roomId?: string): boolean {
  let w: Window | null = null;
  try {
    w = window.open('', mainName(who, roomId));
  } catch {
    w = null;
  }
  if (!w) return false;
  try {
    // 이름으로 못 찾으면 빈 새 탭이 생김 / 찾은 탭이 다른 화면이면 연수방으로
    if (w.location.href === 'about:blank' || w.location.pathname !== path) {
      allowLeave(w);
      w.location.replace(path);
    }
  } catch {
    // 다른 사이트로 바뀐 탭이면 새 탭으로
    w = window.open(path, '_blank');
    if (!w) return false;
  }
  try {
    w.focus();
  } catch {
    // 무시
  }
  return true;
}

function rectText(r: Rect): string {
  return [r.l, r.t, r.w, r.h].map((n) => Math.round(n)).join(',');
}

function readRect(raw: string | null): Rect | undefined {
  const n = (raw ?? '').split(',').map(Number);
  if (n.length !== 4 || n.some((x) => !Number.isFinite(x))) return undefined;
  const [l = 0, t = 0, w = 0, h = 0] = n;
  return w > 0 && h > 0 ? { l, t, w, h } : undefined;
}

export function panelHash(p: PanelParams): string {
  const q = new URLSearchParams();
  if (p.u) q.set('u', p.u);
  if (p.s) q.set('s', rectText(p.s));
  if (p.p) q.set('p', rectText(p.p));
  if (p.b) q.set('b', '1');
  if (p.k) q.set('k', '1');
  // 안내를 닫은 뒤 다시 눌러도 또 보이게 (주소 뒤 # 이 매번 달라야 바뀜을 알아챔)
  if (p.b || p.k) q.set('n', Date.now().toString(36));
  return q.toString();
}

export function readPanelParams(hash: string): PanelParams {
  const q = new URLSearchParams(hash.replace(/^#/, ''));
  const u = normalizeUrl(q.get('u') ?? '') ?? undefined;
  return { u, s: readRect(q.get('s')), p: readRect(q.get('p')), b: q.get('b') === '1', k: q.get('k') === '1' };
}

/** 자료창의 자리·주소 정보: 원래 탭에서 다시 '나란히'를 누르면 새로 고침 없이 #만 바뀌므로 그때마다 다시 읽음 */
export function usePanelParams(panelMode: boolean): PanelParams {
  const [params, setParams] = useState<PanelParams>(() => (panelMode ? readPanelParams(window.location.hash) : {}));
  useEffect(() => {
    if (!panelMode) return;
    const onHash = () => setParams(readPanelParams(window.location.hash));
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, [panelMode]);
  return params;
}

/** 이 창이 '나란히 열기'로 연 자료창인지 */
export function isPanelView(): boolean {
  return new URLSearchParams(window.location.search).get('view') === 'panel';
}

export type SplitResult = 'both' | 'panel-only' | 'panel' | 'kept' | 'blocked';

/**
 * 나란히 열기: 자료창(오른쪽)을 먼저 열고 실습 창(왼쪽)을 이어서 엶.
 * url이 없으면 자료창만 (실습할 프로그램은 왼쪽에 직접 놓기).
 */
export function startSplit(
  url: string | null,
  ratio: number,
  /** 자료창으로 열 화면 (연수생 '/', 강사 '/admin/r/<방>') */
  path = '/',
): { result: SplitResult; panel: Window | null } {
  const { practice, panel } = splitRects(ratio);
  const params: PanelParams = { u: url ?? undefined, s: panel, p: practice };
  const target = (p: PanelParams) => `${path}?view=panel#${panelHash(p)}`;
  // 강사 자료창은 연수생 자료창과 다른 창 이름 (같은 PC에서 둘 다 열 때 서로 덮어쓰지 않게)
  const name = path === '/' ? 'sd-panel' : 'sd-admin-panel';
  // 빈 주소로 먼저 열어 창만 잡음: 이미 열린 자료창이면 그 창을 그대로 돌려받음 (바로 이동하지 않음)
  const pw = window.open('', name, features(panel));
  if (!pw) return { result: 'blocked', panel: null };
  // 이미 열린 자료창이면 새로 고치지 않고(쓰던 글 그대로, '나가시겠어요?' 없이) 주소 뒤 정보(#)만 바꾸고 자리만 맞춤
  let reused = false;
  try {
    reused = pw.location.pathname === path && new URLSearchParams(pw.location.search).get('view') === 'panel';
  } catch {
    reused = false;
  }
  const show = (p: PanelParams) => {
    try {
      if (reused) {
        pw.location.hash = panelHash(p);
      } else {
        allowLeave(pw);
        pw.location.replace(target(p));
      }
    } catch {
      // 무시
    }
  };
  show(params);
  if (reused) {
    placeWindow(pw, panel);
    try {
      pw.focus();
    } catch {
      // 무시
    }
  }
  if (!url) return { result: 'panel', panel: pw };
  const left = openPractice(url, practice);
  if (left === 'opened' || left === 'arranged') return { result: 'both', panel: pw };
  if (left === 'kept') {
    // 자료창에 '실습 창은 그대로 — 직접 옮기거나 [새로 열기]' 안내
    show({ ...params, k: true });
    return { result: 'kept', panel: pw };
  }
  show({ ...params, b: true });
  return { result: 'panel-only', panel: pw };
}

export const SPLIT_MESSAGE: Record<SplitResult, string> = {
  both: '실습 창과 자료창을 나란히 놓았어요.',
  panel: '자료창을 오른쪽에 열었어요. 왼쪽에는 한글·엑셀 등 실습할 프로그램을 놓으세요.',
  kept: '자료창을 오른쪽에 맞췄어요. 실습 창은 이미 열려 있어서 새로 열지 않았어요 — 자료창의 안내를 봐 주세요.',
  'panel-only':
    '자료창만 열렸어요. 브라우저가 두 번째 창을 막았어요 — 자료창 위쪽의 [실습 사이트 열기]를 한 번 더 눌러 주세요.',
  blocked: '브라우저가 새 창을 막았어요. 주소창 오른쪽의 팝업 차단 아이콘을 눌러 ‘항상 허용’을 고른 뒤 다시 눌러 주세요.',
};
