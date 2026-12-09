import type { Item } from '../../shared/types';

export function formatBytes(n: number): string {
  if (n < 1024) return `${n}B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)}${units[i]}`;
}

const timeFmt = new Intl.DateTimeFormat('ko-KR', { hour: 'numeric', minute: '2-digit' });
const dayFmt = new Intl.DateTimeFormat('ko-KR', { month: 'long', day: 'numeric', weekday: 'short' });
const dateFmt = new Intl.DateTimeFormat('ko-KR', { year: 'numeric', month: 'long', day: 'numeric' });

/** 오후 2:31 */
export function formatTime(ts: number): string {
  return timeFmt.format(ts);
}

/** 2026년 12월 3일 */
export function formatDate(ts: number): string {
  return dateFmt.format(ts);
}

export function dayKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

/** 오늘 · 12월 3일 (수) */
export function formatDay(ts: number): string {
  const label = dayFmt.format(ts);
  const today = new Date();
  if (dayKey(ts) === dayKey(today.getTime())) return `오늘 · ${label}`;
  if (dayKey(ts) === dayKey(today.getTime() - 86_400_000)) return `어제 · ${label}`;
  return label;
}

export function formatEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  if (seconds < 60) return `${Math.ceil(seconds)}초`;
  const m = Math.floor(seconds / 60);
  if (m < 60) return `${m}분`;
  return `${Math.floor(m / 60)}시간 ${m % 60}분`;
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

export function extOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/** 고정 목록·준비함 등에 보여줄 짧은 이름 */
export function itemLabel(item: Item): string {
  switch (item.kind) {
    case 'text':
      return (item.text ?? '').split('\n').find((l) => l.trim())?.trim() ?? '텍스트';
    case 'link':
      return item.title ?? hostOf(item.url ?? '');
    case 'divider':
      return item.title ?? '구분선';
    default:
      return item.file?.name ?? '파일';
  }
}

export function cls(...names: (string | false | null | undefined)[]): string {
  return names.filter(Boolean).join(' ');
}
