import { APP_VERSION } from '../../shared/version';
import { desk, isDesk } from './desk';

// 🐞 오류 신고 — 쌤드롭 개발자의 오류 취합 센터(구글 앱스 스크립트)를 새 창으로 엶.
// 신고 화면은 그쪽에서 열리고, 이 사이트에는 스크립트를 넣지 않음 (보안 정책·사용량 한도 때문).
// 주소에는 프로그램 이름·버전·화면 이름만 붙임 — 비밀번호·입장코드·이름 같은 개인정보는 절대 넣지 않음.

const REPORT_URL =
  'https://script.google.com/macros/s/AKfycbxsRD7vRlEP9oKlvlDDPww8cYaDadTTIp1KrqYWSVU5qE5_gUh3bNUskBhHDlXH6FskvA/exec';

export function reportUrl(where: string): string {
  const q = new URLSearchParams({ app: 'ssamdrop', v: APP_VERSION });
  if (where) q.set('where', where);
  return `${REPORT_URL}?${q.toString()}`;
}

export function openReport(where: string): void {
  const url = reportUrl(where);
  // 사이드바 프로그램 안: 기본 브라우저(크롬·엣지·사파리)로
  if (isDesk()) {
    void desk.openUrl(url);
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}
