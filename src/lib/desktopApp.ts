// 🖥 쌤드롭 사이드바 프로그램 설치 파일 정보 (public/download/latest.json — 설치 파일을 새로 만들 때 함께 바뀜)

export interface DesktopFile {
  file: string;
  size: number;
}

export interface DesktopLatest {
  version: string;
  windows?: DesktopFile;
  mac?: DesktopFile;
}

let cached: Promise<DesktopLatest | null> | null = null;

export function fetchLatest(): Promise<DesktopLatest | null> {
  cached ??= fetch('/download/latest.json', { cache: 'no-cache' })
    .then((r) => (r.ok ? (r.json() as Promise<DesktopLatest>) : null))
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
  return `/download/${encodeURIComponent(f.file)}`;
}
