import { IMAGE_TYPES, VIDEO_TYPES } from '../shared/limits';
import { getAdminSession, getTraineeSession } from './auth';
import type { Ctx } from './context';
import { CLIENT_ID, decodeName, FILE_ID, fileKey, ROOM_ID } from './util';

// 파일 내려받기 / 바로 보기.
// R2는 내려받기 트래픽 요금이 없음. Range 요청을 지원해서 영상 건너뛰기·이어받기가 됨.

/** 브라우저 안에서 바로 열어도 안전한 형식 (SVG·HTML 등은 항상 내려받기로) */
const INLINE_TYPES = new Set([
  ...IMAGE_TYPES,
  ...VIDEO_TYPES,
  'audio/mpeg',
  'audio/mp4',
  'audio/ogg',
  'audio/wav',
  'audio/webm',
  'application/pdf',
]);

export function plain(status: number, message: string): Response {
  return new Response(message, {
    status,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

// ───────── HTML 미리 보기 ─────────
// 연수생이 만든 웹페이지(.html)나 HTML 코드를 그 자리에서 실행해 보는 기능.
// ① sandbox(다른 출처로 취급) → 쿠키·로그인 정보·쌤드롭 화면에 손댈 수 없음
// ② 쌤드롭 화면 안의 틀(iframe)에서만 열림 → 우리 사이트 주소로 가짜 화면(로그인 흉내 등)을 띄울 수 없음

const PREVIEW_SANDBOX = 'sandbox allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox';
/** 이보다 큰 HTML은 받아서 열도록 안내 */
const MAX_PREVIEW_BYTES = 20 * 1024 * 1024;

export function isHtmlFile(name: string, type: string): boolean {
  return type === 'text/html' || /\.html?$/i.test(name);
}

/** 브라우저가 붙이는 Sec-Fetch-Dest는 페이지 스크립트가 바꿀 수 없음 */
function fromFrame(req: Request): boolean {
  return req.headers.get('Sec-Fetch-Dest') === 'iframe';
}

export function htmlPreview(req: Request, body: BodyInit, contentType: string): Response {
  if (!fromFrame(req)) return plain(403, '미리 보기는 쌤드롭 화면 안에서만 열 수 있어요.');
  return new Response(body, {
    headers: {
      'Content-Type': contentType,
      'Content-Security-Policy': `${PREVIEW_SANDBOX}; frame-ancestors 'self'`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    },
  });
}

/** 문서 앞부분에 글자 방식(charset)이 적혀 있지 않으면 UTF-8로 알려 줌 (한글이 깨지지 않게) */
function htmlType(head: Uint8Array): string {
  if (head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) return 'text/html';
  const text = new TextDecoder('latin1').decode(head);
  return /<meta[^>]+charset\s*=/i.test(text) ? 'text/html' : 'text/html; charset=utf-8';
}

async function servePreview(c: Ctx, key: string): Promise<Response> {
  if (!fromFrame(c.req)) return plain(403, '미리 보기는 쌤드롭 화면 안에서만 열 수 있어요.');
  const obj = await c.env.FILES.get(key);
  if (!obj) return plain(404, '파일을 찾을 수 없어요.');
  const name = decodeName(obj.customMetadata?.name);
  if (!isHtmlFile(name, obj.httpMetadata?.contentType ?? '') || obj.size > MAX_PREVIEW_BYTES) {
    await obj.body.cancel();
    return plain(415, obj.size > MAX_PREVIEW_BYTES ? '파일이 커서 미리 볼 수 없어요. 받아서 열어 주세요.' : 'HTML 파일만 미리 볼 수 있어요.');
  }
  const buf = new Uint8Array(await obj.arrayBuffer());
  return htmlPreview(c.req, buf, htmlType(buf.subarray(0, 2048)));
}

function encodeRFC5987(s: string): string {
  return encodeURIComponent(s).replace(/['()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** 한글 파일 이름이 깨지지 않게 (filename* = UTF-8) */
function contentDisposition(kind: 'inline' | 'attachment', name: string): string {
  const fallback = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'file';
  return `${kind}; filename="${fallback}"; filename*=UTF-8''${encodeRFC5987(name)}`;
}

function rangeOf(r: R2Range, size: number): { start: number; end: number } {
  if ('suffix' in r && typeof r.suffix === 'number') {
    return { start: Math.max(0, size - r.suffix), end: size - 1 };
  }
  const offset = 'offset' in r && typeof r.offset === 'number' ? r.offset : 0;
  const length = 'length' in r && typeof r.length === 'number' ? r.length : size - offset;
  return { start: offset, end: Math.min(size, offset + length) - 1 };
}

function setFileHeaders(h: Headers, obj: R2Object, url: URL): void {
  const type = obj.httpMetadata?.contentType ?? 'application/octet-stream';
  const inline = INLINE_TYPES.has(type) && url.searchParams.get('dl') !== '1';
  h.set('Content-Type', type);
  h.set('Content-Disposition', contentDisposition(inline ? 'inline' : 'attachment', decodeName(obj.customMetadata?.name)));
  h.set('ETag', obj.httpEtag);
  h.set('Last-Modified', obj.uploaded.toUTCString());
  h.set('Accept-Ranges', 'bytes');
  // 같은 주소의 파일 내용은 절대 바뀌지 않으므로 브라우저에 오래 저장
  h.set('Cache-Control', 'private, max-age=31536000, immutable');
  h.set('X-Content-Type-Options', 'nosniff');
  h.set('Cross-Origin-Resource-Policy', 'same-origin');
  if (type !== 'application/pdf') {
    // PDF는 크롬 내장 뷰어가 막히지 않도록 제외. 나머지는 스크립트 실행 차단
    h.set(
      'Content-Security-Policy',
      inline
        ? "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'"
        : "default-src 'none'; sandbox",
    );
  }
}

/**
 * 강사 자료: 그 연수방에 입장한 연수생과 강사.
 * 연수생 제출 파일(owner 있음): 올린 연수생 본인과 강사만.
 */
async function canRead(req: Request, env: Env, roomId: string, owner?: string): Promise<boolean> {
  const trainee = await getTraineeSession(req, env);
  if (trainee && trainee.r === roomId && (!owner || trainee.c === owner)) return true;
  return (await getAdminSession(req, env)) !== null;
}

export async function serveFile(c: Ctx): Promise<Response> {
  const roomId = c.params.roomId ?? '';
  const fileId = c.params.fileId ?? '';
  const owner = c.params.owner;
  if (!ROOM_ID.test(roomId) || !FILE_ID.test(fileId) || (owner !== undefined && !CLIENT_ID.test(owner))) {
    return plain(404, '파일을 찾을 수 없어요.');
  }
  if (!(await canRead(c.req, c.env, roomId, owner))) {
    return plain(403, owner ? '보낸 사람과 강사님만 받을 수 있어요.' : '연수방에 입장한 뒤에 받을 수 있어요.');
  }

  const key = fileKey(roomId, fileId, owner);
  if (c.req.method === 'GET' && c.url.searchParams.get('view') === 'html') return servePreview(c, key);
  const headers = new Headers();

  if (c.req.method === 'HEAD') {
    const head = await c.env.FILES.head(key);
    if (!head) return plain(404, '파일을 찾을 수 없어요.');
    setFileHeaders(headers, head, c.url);
    headers.set('Content-Length', String(head.size));
    return new Response(null, { headers });
  }

  let obj: R2ObjectBody | R2Object | null;
  try {
    obj = await c.env.FILES.get(key, { range: c.req.headers, onlyIf: c.req.headers });
  } catch {
    // 파일 크기를 벗어난 Range 요청
    const head = await c.env.FILES.head(key);
    if (!head) return plain(404, '파일을 찾을 수 없어요.');
    return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${head.size}` } });
  }
  if (!obj) return plain(404, '파일을 찾을 수 없어요.');
  setFileHeaders(headers, obj, c.url);

  if (!('body' in obj)) {
    // 브라우저에 이미 같은 파일이 있음
    const conditionalGet = c.req.headers.has('If-None-Match') || c.req.headers.has('If-Modified-Since');
    return new Response(null, { status: conditionalGet ? 304 : 412, headers });
  }

  if (c.req.headers.has('Range') && obj.range) {
    const { start, end } = rangeOf(obj.range, obj.size);
    headers.set('Content-Range', `bytes ${start}-${end}/${obj.size}`);
    headers.set('Content-Length', String(end - start + 1));
    return new Response(obj.body, { status: 206, headers });
  }
  headers.set('Content-Length', String(obj.size));
  return new Response(obj.body, { headers });
}
