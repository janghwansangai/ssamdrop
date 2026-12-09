import type { ApiErrorBody, FileRef } from '../../shared/types';

/** 서버가 알려준 오류 (message는 화면에 그대로 보여줄 수 있는 한국어) */
export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

interface ApiOptions {
  method?: string;
  body?: unknown;
  signal?: AbortSignal;
}

export async function api<T>(path: string, opts: ApiOptions = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: opts.method ?? 'GET',
      headers: opts.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      credentials: 'same-origin',
      signal: opts.signal,
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw e;
    throw new ApiError(0, 'network', '인터넷 연결을 확인해 주세요.');
  }
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const err = data as Partial<ApiErrorBody> | null;
    throw new ApiError(
      res.status,
      err?.error ?? 'http_error',
      err?.message ?? '서버와 연결하지 못했어요. 잠시 후 다시 시도해 주세요.',
    );
  }
  return data as T;
}

export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  return '문제가 생겼어요. 잠시 후 다시 시도해 주세요.';
}

export function isUnauthorized(e: unknown): boolean {
  return e instanceof ApiError && e.status === 401;
}

/**
 * 파일 주소 (주소 끝에 파일 이름을 붙여 두면 저장할 때 이름이 정확해짐).
 * 연수생이 보낸 파일은 /f/방/u/연수생/파일 — 강사와 보낸 본인만 받을 수 있음.
 */
export function fileUrl(roomId: string, file: FileRef, download = false): string {
  const base = file.owner ? `/f/${roomId}/u/${file.owner}/${file.id}` : `/f/${roomId}/${file.id}`;
  return `${base}/${encodeURIComponent(file.name)}${download ? '?dl=1' : ''}`;
}
