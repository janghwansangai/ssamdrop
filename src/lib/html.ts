import type { FileRef } from '../../shared/types';
import { fileUrl } from './api';

// HTML 미리 보기: 격리된 틀(sandbox) 안에서만 실행 (서버도 같은 규칙으로 막음)

const FENCE = /^\s*```[\w-]*[ \t]*\r?\n([\s\S]*?)\r?\n```\s*$/;

export function isHtmlFile(file: FileRef | undefined): boolean {
  return !!file && (/\.html?$/i.test(file.name) || file.type === 'text/html');
}

/** 글이 HTML 코드처럼 보이는지 (``` 로 감싼 것도) */
export function looksLikeHtml(text: string | undefined): boolean {
  if (!text) return false;
  const body = (FENCE.exec(text)?.[1] ?? text).trim();
  if (body.length < 15 || !body.startsWith('<')) return false;
  if (/^<!doctype html/i.test(body) || /<html[\s>]/i.test(body)) return true;
  return /<\/(body|div|main|section|script|style|svg|canvas|table|form|button|h[1-6]|p|ul)>/i.test(body);
}

export function htmlFileSrc(roomId: string, file: FileRef): string {
  return `${fileUrl(roomId, file)}?view=html`;
}

export function itemHtmlSrc(roomId: string, itemId: string): string {
  return `/api/rooms/${roomId}/items/${itemId}/html`;
}

export function subHtmlSrc(roomId: string, subId: string): string {
  return `/api/rooms/${roomId}/subs/${subId}/html`;
}
