export type OS = 'windows' | 'mac' | 'chromeos' | 'other';

export function detectOS(): OS {
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const platform = nav.userAgentData?.platform ?? navigator.platform ?? '';
  const ua = navigator.userAgent;
  if (/CrOS/.test(ua) || /chrome ?os/i.test(platform)) return 'chromeos';
  if (/win/i.test(platform) || /Windows/.test(ua)) return 'windows';
  if (/mac/i.test(platform) || /Macintosh/.test(ua)) return 'mac';
  return 'other';
}

/** 휴대폰·태블릿인지 (창을 나란히 놓을 수 없는 기기) */
export function isMobile(): boolean {
  const nav = navigator as Navigator & { userAgentData?: { mobile?: boolean } };
  if (nav.userAgentData?.mobile) return true;
  const ua = navigator.userAgent;
  // 아이패드 사파리는 맥처럼 보이므로 터치 지원 여부로 구분
  return /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

/**
 * 화면이 화면 폭의 62% 이하면 이미 나눠 보고 있다고 봄.
 * (창 크기 대신 보이는 칸 크기로 재야 브라우저 '분할 보기'로 한 창을 나눈 것도 알아챔)
 */
export function looksSplit(): boolean {
  const avail = window.screen.availWidth || window.screen.width;
  const shown = Math.min(window.outerWidth || window.innerWidth, window.innerWidth);
  return avail > 0 && shown / avail <= 0.62;
}

export type BrowserName = 'edge' | 'chrome' | 'whale' | 'other';

export function detectBrowser(): BrowserName {
  const ua = navigator.userAgent;
  if (/Edg\//.test(ua)) return 'edge';
  if (/Whale\//.test(ua)) return 'whale';
  if (/Chrome\//.test(ua) && !/OPR\//.test(ua)) return 'chrome';
  return 'other';
}

/** Chrome·Edge 주 버전 (모르면 0) */
export function browserVersion(): number {
  const m = /(?:Edg|Chrome)\/(\d+)/.exec(navigator.userAgent);
  return m ? Number(m[1]) : 0;
}

/** 앱으로 설치해 전용 창에서 열려 있는지 */
export function isInstalledApp(): boolean {
  return ['standalone', 'window-controls-overlay', 'minimal-ui'].some(
    (m) => window.matchMedia(`(display-mode: ${m})`).matches,
  );
}
