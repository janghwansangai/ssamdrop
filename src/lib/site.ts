import { useEffect, useState } from 'react';
import type { Hello } from '../../shared/types';

// 연수생이 들어올 주소 — 늘 '지금 이 쌤드롭 서버'의 주소.
// 선생님이 ⚙ 서버 설정에 짧은 주소(예: hwansang.kr/s/drop)를 넣었을 때만 그 주소를 크게 보여 줌.

export interface SiteAddress {
  /** 실제로 여는 주소 (QR·복사·열어 보기) */
  url: string;
  /** 화면에 크게 보여 줄 때 (https:// 없이 — 주소창에 이것만 쳐도 들어와요) */
  label: string;
  /** 짧은 주소를 쓰는 중인지 */
  short: boolean;
  /** 이 서버 자체 주소 (짧은 주소를 쓸 때 작게 같이 보여 줌) */
  ownLabel: string;
}

/** 'https://ssamdrop.kim.workers.dev/' → 'ssamdrop.kim.workers.dev' */
export function addressLabel(url: string): string {
  return url.replace(/^https?:\/\//i, '').replace(/\/$/, '');
}

function ownAddress(): SiteAddress {
  const url = window.location.origin;
  const label = addressLabel(url);
  return { url, label, short: false, ownLabel: label };
}

function toAddress(hello: Hello | null): SiteAddress {
  const own = ownAddress();
  if (!hello?.shortUrl) return own;
  return { url: hello.shortUrl, label: addressLabel(hello.shortUrl), short: true, ownLabel: own.label };
}

let cached: Promise<Hello | null> | null = null;
const listeners = new Set<(h: Hello | null) => void>();

export function fetchHello(): Promise<Hello | null> {
  cached ??= fetch('/api/hello', { cache: 'no-store', credentials: 'same-origin' })
    .then((r) => (r.ok ? (r.json() as Promise<Hello>) : null))
    .catch(() => null);
  return cached;
}

/** ⚙ 서버 설정에서 짧은 주소를 바꾼 뒤: 이미 열린 화면에도 바로 반영 */
export function setShortUrl(shortUrl: string | undefined): void {
  cached = fetchHello().then((h) => {
    const next: Hello | null = h ? { ...h, shortUrl } : null;
    if (next && !shortUrl) delete next.shortUrl;
    for (const f of listeners) f(next);
    return next;
  });
}

/** 입장 안내 화면에 보여 줄 주소 (불러오기 전에는 이 서버 주소) */
export function useSiteAddress(): SiteAddress {
  const [addr, setAddr] = useState<SiteAddress>(ownAddress);
  useEffect(() => {
    let alive = true;
    const apply = (h: Hello | null) => {
      if (alive) setAddr(toAddress(h));
    };
    listeners.add(apply);
    void fetchHello().then(apply);
    return () => {
      alive = false;
      listeners.delete(apply);
    };
  }, []);
  return addr;
}
