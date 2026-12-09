import { DurableObject } from 'cloudflare:workers';

// 파일 하나를 담는 저장 상자 — R2(결제 수단 필요) 없이 무료 플랜에서 파일을 보관하려고 만듦.
// 파일 하나 = Durable Object 하나. 내용은 1MB 조각으로 나눠 이 상자의 SQLite에 넣음.
// 큰 파일은 20MB 묶음(part)으로 나뉘어 동시에 올라오고, 다 올라오면 합쳐서(finish) 확정함.
// 같은 묶음을 다시 올리면(재시도) 새로 올린 것으로 바꾸고 예전 것은 지움.
// 파일을 지우면 상자를 통째로 비움(deleteAll) → 저장 공간이 바로 돌아옴.

/** SQLite 한 줄에 넣는 조각 크기 (한 줄 최대 8MB보다 넉넉히 작게) */
export const CHUNK = 1024 * 1024;

export interface BlobMeta {
  name: string;
  type: string;
  size: number;
  /** 따옴표를 붙인 ETag ("abc…") */
  etag: string;
  /** 올린 시각 (ms) */
  uploaded: number;
}

/** 내려받기 요청에서 필요한 머리글만 */
export interface ReadOpts {
  range?: string | null;
  ifNoneMatch?: string | null;
  ifModifiedSince?: string | null;
  ifRange?: string | null;
}

export type ReadResult =
  | { kind: 'missing' }
  | { kind: 'unsatisfiable'; size: number }
  | { kind: 'not_modified'; meta: BlobMeta }
  | { kind: 'body'; meta: BlobMeta; start: number; end: number; partial: boolean; body: ReadableStream | null };

export interface PartRef {
  partNumber: number;
  etag: string;
}

interface Info {
  name: string;
  type: string;
  state: 'uploading' | 'done';
  uploadId: string;
  size: number;
  etag: string;
  uploaded: number;
}

type PartRow = {
  part: number;
  attempt: string;
  size: number;
};

function randomId(): string {
  const b = crypto.getRandomValues(new Uint8Array(12));
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

/** 'bytes=0-99' · 'bytes=100-' · 'bytes=-100' 하나만 받음. 모양이 이상하면 전체를 보냄(null) */
export function parseRange(h: string, size: number): { start: number; end: number } | 'unsatisfiable' | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(h.trim());
  if (!m) return null;
  const [, a = '', b = ''] = m;
  if (a === '' && b === '') return null;
  if (a === '') {
    const n = Number(b);
    if (n === 0 || size === 0) return 'unsatisfiable';
    return { start: Math.max(0, size - n), end: size - 1 };
  }
  const start = Number(a);
  if (b !== '' && Number(b) < start) return null;
  if (start >= size) return 'unsatisfiable';
  return { start, end: b === '' ? size - 1 : Math.min(Number(b), size - 1) };
}

/** 브라우저가 이미 같은 파일을 갖고 있는지 */
export function notModified(o: ReadOpts, meta: BlobMeta): boolean {
  if (o.ifNoneMatch) {
    return o.ifNoneMatch.split(',').some((t) => {
      const tag = t.trim();
      return tag === '*' || tag.replace(/^W\//, '') === meta.etag;
    });
  }
  if (o.ifModifiedSince) {
    const t = Date.parse(o.ifModifiedSince);
    return Number.isFinite(t) && Math.floor(meta.uploaded / 1000) * 1000 <= t;
  }
  return false;
}

/** If-Range: 받다 만 파일이 그사이 바뀌지 않았을 때만 이어받기 */
function rangeStillValid(ifRange: string, meta: BlobMeta): boolean {
  const v = ifRange.trim();
  if (v.startsWith('"') || v.startsWith('W/')) return v === meta.etag;
  const t = Date.parse(v);
  return Number.isFinite(t) && Math.floor(meta.uploaded / 1000) * 1000 <= t;
}

export class FileBlob extends DurableObject<Env> {
  private sql: SqlStorage;
  /** 표가 있는지 (상자를 비운 뒤에는 없음) */
  private ready: boolean;
  /** 합친 파일의 묶음 순서·시작 위치 (확정 뒤에는 바뀌지 않아 기억해 둠) */
  private layout: { parts: PartRow[]; starts: number[] } | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.ready = this.sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'info'").toArray().length > 0;
  }

  private info(): Info | null {
    if (!this.ready) return null;
    const raw = this.sql.exec<{ v: string }>("SELECT v FROM info WHERE k = 'file'").toArray()[0]?.v;
    return raw ? (JSON.parse(raw) as Info) : null;
  }

  private saveInfo(i: Info): void {
    this.sql.exec(
      "INSERT INTO info (k, v) VALUES ('file', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v",
      JSON.stringify(i),
    );
  }

  private meta(i: Info): BlobMeta {
    return { name: i.name, type: i.type, size: i.size, etag: `"${i.etag}"`, uploaded: i.uploaded };
  }

  /** 올리기 시작: 이 상자에 파일 이름·형식을 적고 올리기 번호를 돌려줌 */
  begin(name: string, type: string): string {
    if (this.info()) throw new Error('이미 쓰고 있는 파일 자리예요.');
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS info (k TEXT PRIMARY KEY, v TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS parts (part INTEGER PRIMARY KEY, attempt TEXT NOT NULL, size INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS chunks (attempt TEXT NOT NULL, idx INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (attempt, idx));
    `);
    this.ready = true;
    const uploadId = randomId();
    this.saveInfo({ name, type, state: 'uploading', uploadId, size: 0, etag: '', uploaded: 0 });
    return uploadId;
  }

  private uploading(uploadId: string): boolean {
    const i = this.info();
    return i?.state === 'uploading' && i.uploadId === uploadId;
  }

  /** 묶음 하나 받기: 흘러 들어오는 내용을 1MB씩 잘라 저장 (메모리에 쌓지 않음) */
  async writePart(uploadId: string, part: number, body: ReadableStream<Uint8Array>, size: number): Promise<PartRef> {
    if (!this.uploading(uploadId)) {
      await body.cancel().catch(() => {});
      throw new Error('올리기 정보를 찾을 수 없어요.');
    }
    const attempt = randomId();
    const reader = body.getReader();
    let buf = new Uint8Array(CHUNK);
    let fill = 0;
    let idx = 0;
    let total = 0;
    let saved = false;
    const flush = (bytes: Uint8Array) => {
      this.sql.exec('INSERT INTO chunks (attempt, idx, data) VALUES (?, ?, ?)', attempt, idx++, bytes.buffer);
    };
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > size) throw new Error('보낸 크기가 달라요.');
        let off = 0;
        while (off < value.byteLength) {
          const n = Math.min(CHUNK - fill, value.byteLength - off);
          buf.set(value.subarray(off, off + n), fill);
          fill += n;
          off += n;
          if (fill === CHUNK) {
            flush(buf);
            buf = new Uint8Array(CHUNK);
            fill = 0;
          }
        }
      }
      if (fill > 0) flush(buf.slice(0, fill));
      if (total !== size) throw new Error('보낸 크기가 달라요.');
      // 받는 사이에 취소·확정됐으면 버림
      if (!this.uploading(uploadId)) throw new Error('올리기가 이미 끝났어요.');
      const old = this.sql.exec<{ attempt: string }>('SELECT attempt FROM parts WHERE part = ?', part).toArray()[0];
      this.sql.exec(
        'INSERT INTO parts (part, attempt, size) VALUES (?, ?, ?) ON CONFLICT(part) DO UPDATE SET attempt = excluded.attempt, size = excluded.size',
        part,
        attempt,
        size,
      );
      if (old) this.sql.exec('DELETE FROM chunks WHERE attempt = ?', old.attempt);
      saved = true;
      return { partNumber: part, etag: attempt };
    } finally {
      if (!saved) {
        await reader.cancel().catch(() => {});
        if (this.ready) this.sql.exec('DELETE FROM chunks WHERE attempt = ?', attempt);
      }
    }
  }

  /** 묶음들을 합쳐 파일을 확정하고 전체 크기를 돌려줌 */
  finish(uploadId: string, parts: PartRef[]): number {
    const i = this.info();
    if (!i || i.state !== 'uploading' || i.uploadId !== uploadId) throw new Error('올리기 정보를 찾을 수 없어요.');
    const rows = this.sql.exec<PartRow>('SELECT part, attempt, size FROM parts').toArray();
    const byPart = new Map(rows.map((r) => [r.part, r]));
    let prev = 0;
    let size = 0;
    for (const p of parts) {
      const row = byPart.get(p.partNumber);
      if (p.partNumber <= prev || !row || row.attempt !== p.etag) throw new Error('묶음 정보가 맞지 않아요.');
      prev = p.partNumber;
      size += row.size;
    }
    const keep = new Set(parts.map((p) => p.partNumber));
    for (const r of rows) if (!keep.has(r.part)) this.sql.exec('DELETE FROM parts WHERE part = ?', r.part);
    this.sql.exec('DELETE FROM chunks WHERE attempt NOT IN (SELECT attempt FROM parts)');
    this.saveInfo({ ...i, state: 'done', uploadId: '', size, etag: randomId(), uploaded: Date.now() });
    this.layout = null;
    return size;
  }

  /** 올리다 그만두기 (확정된 파일은 그대로) */
  async abort(uploadId: string): Promise<void> {
    if (this.uploading(uploadId)) await this.destroy();
  }

  /** 상자를 통째로 비움 */
  async destroy(): Promise<void> {
    await this.ctx.storage.deleteAll();
    this.ready = false;
    this.layout = null;
  }

  head(): BlobMeta | null {
    const i = this.info();
    return i?.state === 'done' ? this.meta(i) : null;
  }

  read(o: ReadOpts): ReadResult {
    const i = this.info();
    if (!i || i.state !== 'done') return { kind: 'missing' };
    const meta = this.meta(i);
    if (notModified(o, meta)) return { kind: 'not_modified', meta };
    let start = 0;
    let end = i.size - 1;
    let partial = false;
    if (o.range && (!o.ifRange || rangeStillValid(o.ifRange, meta))) {
      const r = parseRange(o.range, i.size);
      if (r === 'unsatisfiable') return { kind: 'unsatisfiable', size: i.size };
      if (r) {
        start = r.start;
        end = r.end;
        partial = true;
      }
    }
    if (i.size === 0) return { kind: 'body', meta, start: 0, end: -1, partial: false, body: null };
    return { kind: 'body', meta, start, end, partial, body: this.stream(start, end) };
  }

  private loadLayout(): { parts: PartRow[]; starts: number[] } {
    if (!this.layout) {
      const parts = this.sql.exec<PartRow>('SELECT part, attempt, size FROM parts ORDER BY part').toArray();
      const starts: number[] = [];
      let at = 0;
      for (const p of parts) {
        starts.push(at);
        at += p.size;
      }
      this.layout = { parts, starts };
    }
    return this.layout;
  }

  /** start~end(포함) 내용을 조각 하나씩 꺼내 보냄 — 받는 쪽이 읽는 만큼만 꺼냄 */
  private stream(start: number, end: number): ReadableStream {
    const { parts, starts } = this.loadLayout();
    let pos = start;
    return new ReadableStream({
      type: 'bytes',
      pull: (controller) => {
        if (pos > end) {
          controller.close();
          return;
        }
        let p = 0;
        while (p + 1 < parts.length && starts[p + 1]! <= pos) p++;
        const part = parts[p]!;
        const idx = Math.floor((pos - starts[p]!) / CHUNK);
        const row = this.ready
          ? this.sql
              .exec<{ data: ArrayBuffer }>('SELECT data FROM chunks WHERE attempt = ? AND idx = ?', part.attempt, idx)
              .toArray()[0]
          : undefined;
        const chunkStart = starts[p]! + idx * CHUNK;
        const from = pos - chunkStart;
        const to = row ? Math.min(row.data.byteLength, end - chunkStart + 1) : 0;
        if (!row || to <= from) {
          controller.error(new Error('파일 내용을 찾을 수 없어요.'));
          return;
        }
        controller.enqueue(new Uint8Array(row.data, from, to - from));
        pos = chunkStart + to;
        if (pos > end) controller.close();
      },
    });
  }
}
