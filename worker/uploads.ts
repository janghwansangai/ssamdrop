import { MAX_FILE_NAME, PART_SIZE, SUB_MAX_FILE } from '../shared/limits';
import type { FileRef, UploadStart } from '../shared/types';
import { getTraineeSession, requireAdmin } from './auth';
import { type Ctx, registry } from './context';
import { HttpError, json, readJson } from './http';
import type { ReserveResult, StoredFile } from './registry';
import { storeOf } from './store';
import { cleanLine, FILE_ID, fileKey, randomId, ROOM_ID } from './util';

// 파일 올리기 — 강사(자료)와 연수생(제출)이 같은 방식을 씀.
// 작은 파일: 한 번에 / 큰 파일: 20MB 조각으로 나눠 동시에 올린 뒤 합침.
// 저장소는 store.ts가 정함 (기본 Durable Objects, R2를 연결했으면 R2).
// 연수생 파일은 저장소 안에서도 그 연수생 칸(u/연수생ID/)에만 쓸 수 있음 — 칸은 로그인 정보로 정해짐.

const MAX_PARTS = 10_000;

/** 누가 올리는지: 강사면 owner 없음, 연수생이면 그 연수생 ID */
export type UploadAs = 'admin' | 'trainee';

export function safeType(raw: unknown): string {
  const t = typeof raw === 'string' ? raw.split(';')[0]!.trim().toLowerCase() : '';
  return /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,99}$/.test(t)
    ? t
    : 'application/octet-stream';
}

export function safeName(raw: unknown): string {
  let name = typeof raw === 'string' ? cleanLine(raw).replace(/[\\/]/g, '_') : '';
  if (!name) name = 'file';
  if (name.length > MAX_FILE_NAME) {
    const dot = name.lastIndexOf('.');
    const ext = dot > 0 && name.length - dot <= 12 ? name.slice(dot) : '';
    name = name.slice(0, MAX_FILE_NAME - ext.length) + ext;
  }
  return name;
}

export function toFileRef(f: StoredFile): FileRef {
  const ref: FileRef = { id: f.id, name: f.name, size: f.size, type: f.type };
  if (f.owner) ref.owner = f.owner;
  return ref;
}

function ids(c: Ctx, withFile: boolean): { roomId: string; fileId: string } {
  const roomId = c.params.roomId ?? '';
  const fileId = c.params.fileId ?? '';
  if (!ROOM_ID.test(roomId) || (withFile && !FILE_ID.test(fileId))) {
    throw new HttpError(404, 'not_found', '요청한 주소를 찾을 수 없어요.');
  }
  return { roomId, fileId };
}

/** 올리는 사람 확인. 연수생이면 그 연수생 ID(=파일 주인)를 돌려줌 */
async function uploader(c: Ctx, roomId: string, as: UploadAs): Promise<string | undefined> {
  if (as === 'admin') {
    await requireAdmin(c.req, c.env);
    return undefined;
  }
  const session = await getTraineeSession(c.req, c.env);
  if (!session || session.r !== roomId) throw new HttpError(401, 'not_joined', '연수방에 다시 입장해 주세요.');
  return session.c;
}

function contentLength(req: Request): number {
  const raw = req.headers.get('Content-Length');
  const n = raw === null ? Number.NaN : Number(raw);
  if (!Number.isSafeInteger(n) || n < 0) throw new HttpError(411, 'length_required', '파일 크기를 알 수 없어요.');
  return n;
}

/** 요청 본문을 '길이를 아는 스트림'으로 (저장소에 바로 흘려보내기 위해, 메모리에 쌓지 않음) */
function sizedBody(req: Request, size: number): ReadableStream | null {
  if (size === 0) return null;
  if (!req.body) throw new HttpError(400, 'empty_body', '파일 내용이 비어 있어요.');
  return req.body.pipeThrough(new FixedLengthStream(size));
}

export function reserveError(reason: Exclude<ReserveResult, { ok: true }>['reason'], trainee: boolean): HttpError {
  switch (reason) {
    case 'no_room':
      return new HttpError(404, 'room_not_found', '연수방을 찾을 수 없어요.');
    case 'archived':
      return new HttpError(409, 'archived', '연수가 끝나 보관된 연수방이에요. 자료 보기·받기만 할 수 있어요.');
    case 'trainee_full':
      return new HttpError(
        507,
        'trainee_full',
        '보낼 수 있는 파일 용량(300MB)을 다 썼어요. 보낸 파일을 지우면 다시 보낼 수 있어요.',
      );
    case 'room_sub_full':
      return new HttpError(507, 'room_sub_full', '이 연수방에 보낼 수 있는 파일 용량이 다 찼어요. 강사님께 알려 주세요.');
    default:
      return new HttpError(
        507,
        'storage_full',
        trainee
          ? '저장 공간이 부족해요. 강사님께 알려 주세요.'
          : '저장 공간이 부족해요. 지난 자료나 연수방을 지운 뒤 다시 올려 주세요.',
      );
  }
}

async function reserve(c: Ctx, f: StoredFile): Promise<void> {
  const r = await registry(c.env).reserveFile(f);
  if (!r.ok) throw reserveError(r.reason, f.owner !== undefined);
}

function tooLarge(max: number): HttpError {
  return new HttpError(413, 'too_large', `파일 하나는 ${Math.floor(max / 1024 ** 2)}MB까지 올릴 수 있어요.`);
}

/** 조각 크기 이하 파일: 요청 한 번으로 올리기 */
export async function simpleUpload(c: Ctx, as: UploadAs): Promise<Response> {
  const { roomId } = ids(c, false);
  const owner = await uploader(c, roomId, as);
  const size = contentLength(c.req);
  if (size > PART_SIZE) throw new HttpError(413, 'too_large', '파일이 커서 나눠 올려야 해요.');
  let rawName = '';
  try {
    rawName = decodeURIComponent(c.req.headers.get('X-File-Name') ?? '');
  } catch {
    rawName = '';
  }
  const file: StoredFile = {
    id: randomId(16),
    roomId,
    name: safeName(rawName),
    type: safeType(c.req.headers.get('Content-Type')),
    size,
    owner,
  };
  await reserve(c, file);
  const key = fileKey(roomId, file.id, owner);
  const reg = registry(c.env);
  const store = storeOf(c.env);
  try {
    const stored = await store.put(key, sizedBody(c.req, size), size, file);
    const done = await reg.finishFile(file.id, roomId, stored);
    if (!done) {
      await store.delete([key]);
      throw new HttpError(400, 'size_mismatch', '파일이 제대로 올라가지 않았어요. 다시 올려 주세요.');
    }
    return json({ file: toFileRef(done) });
  } catch (e) {
    await reg.releaseFile(file.id);
    throw e;
  }
}

/** 큰 파일: 조각 올리기 시작 */
export async function createUpload(c: Ctx, as: UploadAs): Promise<Response> {
  const { roomId } = ids(c, false);
  const owner = await uploader(c, roomId, as);
  const body = await readJson<{ name?: unknown; size?: unknown; type?: unknown }>(c.req, 4096);
  const size = body.size;
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0 || size > PART_SIZE * MAX_PARTS) {
    throw new HttpError(400, 'bad_size', '파일 크기가 올바르지 않아요.');
  }
  if (owner && size > SUB_MAX_FILE) {
    throw new HttpError(413, 'too_large', '파일 하나에 100MB까지 보낼 수 있어요.');
  }
  const store = storeOf(c.env);
  if (size > store.maxFile) throw tooLarge(store.maxFile);
  const file: StoredFile = { id: randomId(16), roomId, name: safeName(body.name), type: safeType(body.type), size, owner };
  await reserve(c, file);
  try {
    const uploadId = await store.createUpload(fileKey(roomId, file.id, owner), file);
    const res: UploadStart = { fileId: file.id, uploadId, partSize: PART_SIZE };
    return json(res);
  } catch (e) {
    await registry(c.env).releaseFile(file.id);
    throw e;
  }
}

function uploadIdParam(c: Ctx): string {
  const uploadId = c.url.searchParams.get('uploadId') ?? '';
  if (!uploadId || uploadId.length > 1024) throw new HttpError(400, 'bad_upload', '업로드 정보가 올바르지 않아요.');
  return uploadId;
}

/** 큰 파일: 조각 하나 올리기 */
export async function uploadPart(c: Ctx, as: UploadAs): Promise<Response> {
  const { roomId, fileId } = ids(c, true);
  const owner = await uploader(c, roomId, as);
  const partNumber = Number(c.params.part);
  if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > MAX_PARTS) {
    throw new HttpError(400, 'bad_part', '조각 번호가 올바르지 않아요.');
  }
  const uploadId = uploadIdParam(c);
  const size = contentLength(c.req);
  if (size < 1 || size > PART_SIZE) throw new HttpError(413, 'too_large', '조각 크기가 올바르지 않아요.');
  try {
    const part = await storeOf(c.env).uploadPart(
      fileKey(roomId, fileId, owner),
      uploadId,
      partNumber,
      sizedBody(c.req, size)!,
      size,
    );
    return json({ partNumber: part.partNumber, etag: part.etag });
  } catch (e) {
    if (e instanceof HttpError) throw e;
    console.error('조각 올리기 실패', e);
    // 502: 화면이 자동으로 다시 시도함
    throw new HttpError(502, 'part_failed', '파일 조각을 올리지 못했어요.');
  }
}

/** 큰 파일: 조각 합치기 */
export async function completeUpload(c: Ctx, as: UploadAs): Promise<Response> {
  const { roomId, fileId } = ids(c, true);
  const owner = await uploader(c, roomId, as);
  const body = await readJson<{ uploadId?: unknown; parts?: unknown }>(c.req, 1024 * 1024);
  const uploadId = typeof body.uploadId === 'string' && body.uploadId.length <= 1024 ? body.uploadId : '';
  const parts = Array.isArray(body.parts) ? body.parts : [];
  if (!uploadId || parts.length === 0 || parts.length > MAX_PARTS) {
    throw new HttpError(400, 'bad_upload', '업로드 정보가 올바르지 않아요.');
  }
  const uploaded = parts.map((p: unknown) => {
    const part = p as { partNumber?: unknown; etag?: unknown };
    if (
      typeof part?.partNumber !== 'number' ||
      !Number.isInteger(part.partNumber) ||
      typeof part.etag !== 'string' ||
      part.etag.length > 200
    ) {
      throw new HttpError(400, 'bad_upload', '업로드 정보가 올바르지 않아요.');
    }
    return { partNumber: part.partNumber, etag: part.etag };
  });

  const key = fileKey(roomId, fileId, owner);
  const store = storeOf(c.env);
  let size: number;
  try {
    size = await store.completeUpload(key, uploadId, uploaded);
  } catch (e) {
    console.error('조각 합치기 실패', e);
    throw new HttpError(400, 'complete_failed', '파일을 합치지 못했어요. 다시 올려 주세요.');
  }
  const done = await registry(c.env).finishFile(fileId, roomId, size);
  if (!done || done.owner !== owner) {
    await store.delete([key]);
    throw new HttpError(400, 'size_mismatch', '파일이 제대로 올라가지 않았어요. 다시 올려 주세요.');
  }
  return json({ file: toFileRef(done) });
}

/** 큰 파일: 올리기 취소 */
export async function abortUpload(c: Ctx, as: UploadAs): Promise<Response> {
  const { roomId, fileId } = ids(c, true);
  const owner = await uploader(c, roomId, as);
  const uploadId = c.url.searchParams.get('uploadId');
  if (uploadId && uploadId.length <= 1024) {
    try {
      await storeOf(c.env).abortUpload(fileKey(roomId, fileId, owner), uploadId);
    } catch {
      // 이미 끝났거나 없는 업로드
    }
  }
  // 확정된 파일은 건드리지 않고, 예약만 풀어 줌
  await registry(c.env).releaseFile(fileId);
  return json({ ok: true });
}

/**
 * 파일을 강사 자료로 복사 — 연수생 제출물을 공유할 때, 연수방을 복제할 때.
 * 복사본은 연수방 모두가 받을 수 있고, 원본을 지워도 남음.
 */
export async function copyToRoom(env: Env, roomId: string, src: FileRef, fromRoomId = roomId): Promise<StoredFile> {
  const reg = registry(env);
  const file: StoredFile = { id: randomId(16), roomId, name: src.name, type: src.type, size: src.size };
  const r = await reg.reserveFile(file);
  if (!r.ok) throw reserveError(r.reason, false);
  const key = fileKey(roomId, file.id);
  const store = storeOf(env);
  try {
    const got = await store.get(fileKey(fromRoomId, src.id, src.owner));
    if (got.kind !== 'body') throw new HttpError(404, 'file_gone', '원본 파일을 찾을 수 없어요.');
    const size = got.meta.size;
    const body = got.body && size > 0 ? got.body.pipeThrough(new FixedLengthStream(size)) : null;
    const stored = await store.put(key, body, size, file);
    const done = await reg.finishFile(file.id, roomId, stored);
    if (!done) {
      await store.delete([key]);
      throw new HttpError(500, 'copy_failed', '파일을 복사하지 못했어요. 다시 시도해 주세요.');
    }
    return done;
  } catch (e) {
    await reg.releaseFile(file.id);
    throw e;
  }
}
