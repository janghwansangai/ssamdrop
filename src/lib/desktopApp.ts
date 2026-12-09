import type { DistFile, DistLatest } from '../../shared/types';

// 🖥 쌤드롭 사이드바 프로그램 설치 파일 정보.
// 설치 파일은 공용 배포 창구(shared/dist.ts)에 있고, 이 서버가 그 새 버전 정보를 대신 받아 알려 줌(/api/dist).

export type DesktopFile = DistFile;
export type DesktopLatest = DistLatest;

let cached: Promise<DesktopLatest | null> | null = null;

export function fetchLatest(): Promise<DesktopLatest | null> {
  cached ??= fetch('/api/dist', { cache: 'no-cache' })
    .then((r) => (r.ok ? (r.json() as Promise<Partial<DesktopLatest>>) : null))
    .then((l) => (l && typeof l.version === 'string' ? (l as DesktopLatest) : null))
    .catch(() => null);
  return cached;
}

/** a가 b보다 새 버전인지 ('0.2.0' > '0.1.3') */
export function isNewer(a: string, b: string): boolean {
  if (!a || !b) return false;
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}

export function downloadHref(f: DesktopFile): string {
  return f.url;
}

/**
 * 이미 설치한 사이드바 프로그램을 열면서 이 쌤드롭 주소를 넘겨 주는 링크.
 * 프로그램이 '이 주소에 연결할까요?'를 물어본 뒤 연결함 (설치 안 했으면 아무 일도 없음)
 */
export function sidebarLink(origin: string = window.location.origin): string {
  return `ssamdrop://connect?url=${encodeURIComponent(origin)}`;
}
