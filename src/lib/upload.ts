import { PART_SIZE, UPLOAD_CONCURRENCY } from '../../shared/limits';
import type { FileRef, UploadedPart, UploadStart } from '../../shared/types';
import { api, ApiError } from './api';

// 파일 올리기: 20MB 이하는 한 번에, 더 크면 20MB 조각 4개씩 동시에 올리고 서버에서 합침.
// 조각이 실패하면 최대 4번까지 자동으로 다시 시도.

export interface UploadProgress {
  loaded: number;
  total: number;
}

export interface UploadTask {
  promise: Promise<FileRef>;
  cancel: () => void;
}

export class UploadCancelled extends Error {
  constructor() {
    super('cancelled');
  }
}

function send(
  method: string,
  url: string,
  body: Blob,
  headers: Record<string, string>,
  onProgress: (loaded: number) => void,
  signal: AbortSignal,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new UploadCancelled());
      return;
    }
    const xhr = new XMLHttpRequest();
    xhr.open(method, url);
    xhr.responseType = 'json';
    for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => onProgress(e.loaded);
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress(body.size);
        resolve(xhr.response);
        return;
      }
      const r = xhr.response as { error?: string; message?: string } | null;
      reject(new ApiError(xhr.status, r?.error ?? 'http_error', r?.message ?? '파일을 올리지 못했어요.'));
    };
    xhr.onerror = () => reject(new ApiError(0, 'network', '인터넷 연결이 불안정해요.'));
    xhr.onabort = () => reject(new UploadCancelled());
    signal.addEventListener('abort', () => xhr.abort(), { once: true });
    xhr.send(body);
  });
}

function retryable(e: unknown): boolean {
  return e instanceof ApiError && (e.status === 0 || e.status === 429 || e.status >= 500);
}

async function withRetry<T>(fn: () => Promise<T>, signal: AbortSignal, tries = 4): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      if (signal.aborted) throw new UploadCancelled();
      if (attempt >= tries || !retryable(e)) throw e;
      await new Promise((r) => setTimeout(r, 1000 * 2 ** (attempt - 1)));
    }
  }
}

/** base: 강사는 /api/rooms/방ID, 연수생은 /api/rooms/방ID/sub */
export function uploadFile(
  base: string,
  blob: Blob,
  name: string,
  onProgress: (p: UploadProgress) => void,
): UploadTask {
  const controller = new AbortController();
  return {
    promise: run(base, blob, name, onProgress, controller.signal),
    cancel: () => controller.abort(),
  };
}

async function run(
  apiBase: string,
  blob: Blob,
  name: string,
  onProgress: (p: UploadProgress) => void,
  signal: AbortSignal,
): Promise<FileRef> {
  const total = blob.size;
  const type = blob.type || 'application/octet-stream';

  if (total <= PART_SIZE) {
    const res = (await withRetry(
      () =>
        send(
          'POST',
          `${apiBase}/files`,
          blob,
          { 'Content-Type': type, 'X-File-Name': encodeURIComponent(name) },
          (loaded) => onProgress({ loaded, total }),
          signal,
        ),
      signal,
    )) as { file: FileRef };
    return res.file;
  }

  const start = await api<UploadStart>(`${apiBase}/uploads`, {
    method: 'POST',
    body: { name, size: total, type },
    signal,
  });
  const base = `${apiBase}/uploads/${start.fileId}`;
  const query = `?uploadId=${encodeURIComponent(start.uploadId)}`;
  // 한 조각이 끝내 실패하면 나머지 조각도 멈추게 함
  const inner = new AbortController();
  const stop = () => inner.abort();
  signal.addEventListener('abort', stop, { once: true });

  try {
    const count = Math.ceil(total / start.partSize);
    const loaded = new Array<number>(count).fill(0);
    const parts = new Array<UploadedPart>(count);
    const report = () => onProgress({ loaded: loaded.reduce((a, b) => a + b, 0), total });
    let next = 0;

    const worker = async () => {
      while (next < count && !inner.signal.aborted) {
        const i = next++;
        const chunk = blob.slice(i * start.partSize, Math.min(total, (i + 1) * start.partSize));
        parts[i] = (await withRetry(() => {
          loaded[i] = 0;
          return send(
            'PUT',
            `${base}/parts/${i + 1}${query}`,
            chunk,
            { 'Content-Type': 'application/octet-stream' },
            (n) => {
              loaded[i] = n;
              report();
            },
            inner.signal,
          );
        }, inner.signal)) as UploadedPart;
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(UPLOAD_CONCURRENCY, count) }, () =>
        worker().catch((e: unknown) => {
          inner.abort();
          throw e;
        }),
      ),
    );
    const res = await withRetry(
      () => api<{ file: FileRef }>(`${base}/complete`, { method: 'POST', body: { uploadId: start.uploadId, parts } }),
      signal,
    );
    return res.file;
  } catch (e) {
    // 올리다 만 조각 정리 (실패해도 서버가 나중에 정리함)
    void fetch(`${base}${query}`, { method: 'DELETE', credentials: 'same-origin' }).catch(() => undefined);
    throw signal.aborted ? new UploadCancelled() : e;
  } finally {
    signal.removeEventListener('abort', stop);
  }
}
