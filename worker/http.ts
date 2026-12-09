import { cleanLine, cleanMultiline } from './util';

/** 사용자에게 보여줄 한국어 메시지를 담은 오류 */
export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

export function json(data: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set('Content-Type', 'application/json; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  headers.set('X-Content-Type-Options', 'nosniff');
  return new Response(JSON.stringify(data), { ...init, headers });
}

/** 내부 오류 내용은 로그에만 남기고, 사용자에게는 일반 메시지만 보냄 */
export function errorResponse(e: unknown): Response {
  if (e instanceof HttpError) {
    return json({ error: e.code, message: e.message }, { status: e.status });
  }
  console.error('처리되지 않은 오류', e);
  return json(
    { error: 'server_error', message: '서버에서 문제가 생겼어요. 잠시 후 다시 시도해 주세요.' },
    { status: 500 },
  );
}

export async function readJson<T>(req: Request, maxBytes = 64 * 1024): Promise<T> {
  const type = req.headers.get('Content-Type') ?? '';
  if (!type.includes('application/json')) {
    throw new HttpError(415, 'bad_content_type', '요청 형식이 올바르지 않아요.');
  }
  const declared = Number(req.headers.get('Content-Length') ?? '0');
  if (declared > maxBytes) throw new HttpError(413, 'too_large', '요청이 너무 커요.');
  const text = await req.text();
  if (text.length > maxBytes) throw new HttpError(413, 'too_large', '요청이 너무 커요.');
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    return parsed as T;
  } catch {
    throw new HttpError(400, 'bad_json', '요청 내용을 읽을 수 없어요.');
  }
}

interface StringRule {
  field: string;
  max: number;
  /** true면 한 줄로 정리 (이름·제목 등) */
  line?: boolean;
}

export function reqString(value: unknown, rule: StringRule): string {
  if (typeof value !== 'string') throw new HttpError(400, 'bad_input', `${rule.field}을(를) 입력해 주세요.`);
  const s = rule.line ? cleanLine(value) : cleanMultiline(value).trim();
  if (!s) throw new HttpError(400, 'bad_input', `${rule.field}을(를) 입력해 주세요.`);
  if (s.length > rule.max) throw new HttpError(400, 'bad_input', `${rule.field}이(가) 너무 길어요. (최대 ${rule.max}자)`);
  return s;
}

export function optString(value: unknown, rule: StringRule): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'string' && !value.trim()) return undefined;
  return reqString(value, rule);
}

export function validUrl(value: unknown, max: number): string {
  if (typeof value !== 'string' || value.length > max) {
    throw new HttpError(400, 'bad_url', '링크 주소가 올바르지 않아요.');
  }
  try {
    const u = new URL(value.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('scheme');
    return u.href;
  } catch {
    throw new HttpError(400, 'bad_url', '링크 주소가 올바르지 않아요. (http:// 또는 https:// 로 시작)');
  }
}

export function positiveInt(value: unknown, max = 100_000): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= max ? value : undefined;
}
