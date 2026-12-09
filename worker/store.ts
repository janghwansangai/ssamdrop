import { MAX_FILE_DO, PART_SIZE, STORAGE_CAP_DO, STORAGE_CAP_R2 } from '../shared/limits';
import type { BlobMeta, PartRef, ReadOpts, ReadResult } from './blob';
import { decodeName } from './util';

// 파일 저장소 — 두 가지 중 하나를 씀.
// ① 기본: Durable Objects (FileBlob) — 결제 수단 없이 무료 플랜에서 됨. 전체 약 4GB.
// ② R2: 결제 수단을 등록한 선생님이 wrangler.jsonc에 FILES(R2) 연결을 넣으면 R2를 씀 (더 큰 공간).
// 화면·주소는 어느 쪽이든 같음.

export type { BlobMeta as FileMeta, PartRef, ReadOpts, ReadResult };

export interface NewFile {
  name: string;
  type: string;
}

export interface Store {
  readonly kind: 'r2' | 'do';
  /** 전체 저장 상한 */
  readonly cap: number;
  /** 파일 하나의 최대 크기 */
  readonly maxFile: number;
  /** 한 번에 올리기 (조각 크기 이하) — 실제로 저장된 크기를 돌려줌 */
  put(key: string, body: ReadableStream | null, size: number, file: NewFile): Promise<number>;
  createUpload(key: string, file: NewFile): Promise<string>;
  uploadPart(key: string, uploadId: string, part: number, body: ReadableStream, size: number): Promise<PartRef>;
  completeUpload(key: string, uploadId: string, parts: PartRef[]): Promise<number>;
  abortUpload(key: string, uploadId: string): Promise<void>;
  head(key: string): Promise<BlobMeta | null>;
  get(key: string, opts?: ReadOpts): Promise<ReadResult>;
  delete(keys: string[]): Promise<void>;
}

/** 요청 머리글 → 내려받기에 쓰는 값 */
export function readOpts(h: Headers): ReadOpts {
  return {
    range: h.get('Range'),
    ifNoneMatch: h.get('If-None-Match'),
    ifModifiedSince: h.get('If-Modified-Since'),
    ifRange: h.get('If-Range'),
  };
}

// ───────── R2 ─────────

function r2Meta(o: R2Object): BlobMeta {
  return {
    name: decodeName(o.customMetadata?.name),
    type: o.httpMetadata?.contentType ?? 'application/octet-stream',
    size: o.size,
    etag: o.httpEtag,
    uploaded: o.uploaded.getTime(),
  };
}

function r2Options(file: NewFile): R2PutOptions {
  return { httpMetadata: { contentType: file.type }, customMetadata: { name: encodeURIComponent(file.name) } };
}

function r2Range(r: R2Range, size: number): { start: number; end: number } {
  if ('suffix' in r && typeof r.suffix === 'number') return { start: Math.max(0, size - r.suffix), end: size - 1 };
  const offset = 'offset' in r && typeof r.offset === 'number' ? r.offset : 0;
  const length = 'length' in r && typeof r.length === 'number' ? r.length : size - offset;
  return { start: offset, end: Math.min(size, offset + length) - 1 };
}

class R2Store implements Store {
  readonly kind = 'r2';
  readonly cap = STORAGE_CAP_R2;
  readonly maxFile = PART_SIZE * 10_000;
  constructor(private bucket: R2Bucket) {}

  async put(key: string, body: ReadableStream | null, _size: number, file: NewFile): Promise<number> {
    return (await this.bucket.put(key, body, r2Options(file))).size;
  }
  async createUpload(key: string, file: NewFile): Promise<string> {
    return (await this.bucket.createMultipartUpload(key, r2Options(file))).uploadId;
  }
  async uploadPart(key: string, uploadId: string, part: number, body: ReadableStream): Promise<PartRef> {
    const p = await this.bucket.resumeMultipartUpload(key, uploadId).uploadPart(part, body);
    return { partNumber: p.partNumber, etag: p.etag };
  }
  async completeUpload(key: string, uploadId: string, parts: PartRef[]): Promise<number> {
    return (await this.bucket.resumeMultipartUpload(key, uploadId).complete(parts)).size;
  }
  async abortUpload(key: string, uploadId: string): Promise<void> {
    await this.bucket.resumeMultipartUpload(key, uploadId).abort();
  }
  async head(key: string): Promise<BlobMeta | null> {
    const o = await this.bucket.head(key);
    return o ? r2Meta(o) : null;
  }
  async get(key: string, opts: ReadOpts = {}): Promise<ReadResult> {
    const h = new Headers();
    if (opts.range) h.set('Range', opts.range);
    if (opts.ifNoneMatch) h.set('If-None-Match', opts.ifNoneMatch);
    if (opts.ifModifiedSince) h.set('If-Modified-Since', opts.ifModifiedSince);
    if (opts.ifRange) h.set('If-Range', opts.ifRange);
    let o: R2ObjectBody | R2Object | null;
    try {
      o = await this.bucket.get(key, { range: h, onlyIf: h });
    } catch {
      // 파일 크기를 벗어난 Range 요청
      const head = await this.bucket.head(key);
      return head ? { kind: 'unsatisfiable', size: head.size } : { kind: 'missing' };
    }
    if (!o) return { kind: 'missing' };
    const meta = r2Meta(o);
    if (!('body' in o)) return { kind: 'not_modified', meta };
    if (opts.range && o.range) {
      const { start, end } = r2Range(o.range, o.size);
      return { kind: 'body', meta, start, end, partial: true, body: o.body };
    }
    return { kind: 'body', meta, start: 0, end: o.size - 1, partial: false, body: o.body };
  }
  async delete(keys: string[]): Promise<void> {
    for (let i = 0; i < keys.length; i += 1000) await this.bucket.delete(keys.slice(i, i + 1000));
  }
}

// ───────── Durable Objects ─────────

class DoStore implements Store {
  readonly kind = 'do';
  readonly cap = STORAGE_CAP_DO;
  readonly maxFile = MAX_FILE_DO;
  constructor(private ns: DurableObjectNamespace<import('./blob').FileBlob>) {}

  private box(key: string) {
    // 연수방·연수생처럼 아시아·태평양에 둠 (context.ts PLACE)
    return this.ns.get(this.ns.idFromName(key), { locationHint: 'apac' });
  }

  async put(key: string, body: ReadableStream | null, size: number, file: NewFile): Promise<number> {
    const box = this.box(key);
    const uploadId = await box.begin(file.name, file.type);
    try {
      const parts = body && size > 0 ? [await box.writePart(uploadId, 1, body, size)] : [];
      return await box.finish(uploadId, parts);
    } catch (e) {
      await box.abort(uploadId).catch(() => {});
      throw e;
    }
  }
  async createUpload(key: string, file: NewFile): Promise<string> {
    return this.box(key).begin(file.name, file.type);
  }
  async uploadPart(key: string, uploadId: string, part: number, body: ReadableStream, size: number): Promise<PartRef> {
    return this.box(key).writePart(uploadId, part, body, size);
  }
  async completeUpload(key: string, uploadId: string, parts: PartRef[]): Promise<number> {
    return this.box(key).finish(uploadId, parts);
  }
  async abortUpload(key: string, uploadId: string): Promise<void> {
    await this.box(key).abort(uploadId);
  }
  async head(key: string): Promise<BlobMeta | null> {
    return this.box(key).head();
  }
  async get(key: string, opts: ReadOpts = {}): Promise<ReadResult> {
    return (await this.box(key).read(opts)) as ReadResult;
  }
  async delete(keys: string[]): Promise<void> {
    // 한 요청에서 너무 많이 부르지 않게 20개씩
    for (let i = 0; i < keys.length; i += 20) {
      await Promise.all(keys.slice(i, i + 20).map((k) => this.box(k).destroy()));
    }
  }
}

/** 이 서버가 쓰는 저장소: R2를 연결해 두었으면 R2, 아니면 Durable Objects */
export function storeOf(env: Env): Store {
  const bucket = (env as Env & { FILES?: R2Bucket }).FILES;
  return bucket ? new R2Store(bucket) : new DoStore(env.BLOBS);
}
