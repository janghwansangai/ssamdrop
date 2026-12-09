import {
  IMAGE_TYPES,
  MAX_NICKNAME,
  MAX_NOTICE,
  MAX_ROOM_NAME,
  MAX_TEXT,
  MAX_TITLE,
  MAX_URL,
  VIDEO_TYPES,
} from '../shared/limits';
import type { CopyPlan, FileRef, Item, ItemKind, RoomInfo, RoomPublic, SubmissionKind, TraineeMe } from '../shared/types';
import { WS_CLOSE } from '../shared/types';
import {
  ADMIN_COOKIE,
  clearCookie,
  getAdminSession,
  getTraineeSession,
  passwordMatches,
  requireAdmin,
  requireSecrets,
  setCookie,
  signToken,
  TRAINEE_COOKIE,
  type TraineeSession,
} from './auth';
import { checkDown, checkInfo, checkUp } from './check';
import { type Ctx, checkOrigin, clientIp, type Handler, registry, roomStub } from './context';
import { htmlPreview, plain, serveFile } from './files';
import { dist, getSettings, hello, live, putSettings } from './site';
import { errorResponse, HttpError, json, optString, positiveInt, readJson, reqString, validUrl } from './http';
import type { RoomPatch, StoredFile } from './registry';
import type { ImportItem, ItemData, SubData } from './room';
import {
  abortUpload,
  completeUpload,
  copyToRoom,
  createUpload,
  simpleUpload,
  toFileRef,
  type UploadAs,
  uploadPart,
} from './uploads';
import { storeOf } from './store';
import { CLIENT_ID, FILE_ID, fileKey, ITEM_ID, randomId, ROOM_ID, SUB_ID } from './util';

export { FileBlob } from './blob';
export { Registry } from './registry';
export { Room } from './room';

const DAY = 24 * 60 * 60 * 1000;
const TRAINEE_TTL = 14 * DAY;
const ADMIN_TTL = 7 * DAY;
/** 연수방 복제: 요청 한 번에 복사하는 자료 수 (무료 플랜의 요청당 내부 호출 한도 1000회 안에서 넉넉하게) */
const IMPORT_BATCH = 20;

/** 연수생 화면에 알려 줄 연수방 정보 */
function publicOf(room: RoomInfo): RoomPublic {
  const out: RoomPublic = { id: room.id, name: room.name };
  if (room.practiceUrl) out.practiceUrl = room.practiceUrl;
  if (room.archivedAt) out.archived = true;
  return out;
}

// ───────── 연수생 ─────────

async function join(c: Ctx): Promise<Response> {
  const { sessionSecret } = requireSecrets(c.env);
  const body = await readJson<{ code?: unknown; nickname?: unknown; clientId?: unknown }>(c.req, 2048);
  const nickname = reqString(body.nickname, { field: '닉네임', max: MAX_NICKNAME, line: true });
  const clientId = typeof body.clientId === 'string' && CLIENT_ID.test(body.clientId) ? body.clientId : randomId(16);
  const code = typeof body.code === 'string' ? body.code.trim() : '';

  const result = await registry(c.env).tryJoin(code, clientIp(c.req));
  if (!result.ok) {
    if (result.reason === 'limited') {
      throw new HttpError(429, 'rate_limited', '입장 시도가 너무 많아요. 10분 뒤에 다시 시도해 주세요.');
    }
    throw new HttpError(404, 'bad_code', '입장코드를 다시 확인해 주세요.');
  }
  const { room } = result;
  const token = await signToken(
    { k: 't', r: room.id, c: clientId, n: nickname, exp: Date.now() + TRAINEE_TTL },
    sessionSecret,
  );
  const me: TraineeMe = { room: publicOf(room), me: { clientId, nickname } };
  return json(me, { headers: { 'Set-Cookie': setCookie(TRAINEE_COOKIE, token, TRAINEE_TTL, c.req) } });
}

async function me(c: Ctx): Promise<Response> {
  const session = await getTraineeSession(c.req, c.env);
  if (!session) throw new HttpError(401, 'not_joined', '입장이 필요해요.');
  const room = await registry(c.env).getRoom(session.r);
  if (!room) {
    return json(
      { error: 'room_closed', message: '연수방이 닫혔어요.' },
      { status: 404, headers: { 'Set-Cookie': clearCookie(TRAINEE_COOKIE, c.req) } },
    );
  }
  const res: TraineeMe = { room: publicOf(room), me: { clientId: session.c, nickname: session.n } };
  return json(res);
}

async function leave(c: Ctx): Promise<Response> {
  return json({ ok: true }, { headers: { 'Set-Cookie': clearCookie(TRAINEE_COOKIE, c.req) } });
}

/** 이 연수방에 입장한 연수생인지 확인 */
async function requireTrainee(c: Ctx, roomId: string): Promise<TraineeSession> {
  const session = await getTraineeSession(c.req, c.env);
  if (!session || session.r !== roomId) throw new HttpError(401, 'not_joined', '연수방에 다시 입장해 주세요.');
  return session;
}

// ───────── 강사 로그인 ─────────

async function login(c: Ctx): Promise<Response> {
  const { adminPassword, sessionSecret } = requireSecrets(c.env);
  const body = await readJson<{ password?: unknown }>(c.req, 2048);
  const password = typeof body.password === 'string' ? body.password : '';
  const reg = registry(c.env);
  const ip = clientIp(c.req);
  if (!(await reg.loginAllowed(ip))) {
    throw new HttpError(429, 'rate_limited', '로그인 시도가 너무 많아요. 10분 뒤에 다시 시도해 주세요.');
  }
  if (!password || !(await passwordMatches(password, adminPassword))) {
    await reg.loginFailed(ip);
    throw new HttpError(401, 'bad_password', '비밀번호가 맞지 않아요.');
  }
  await reg.loginSucceeded(ip);
  const token = await signToken({ k: 'a', exp: Date.now() + ADMIN_TTL }, sessionSecret);
  return json({ ok: true }, { headers: { 'Set-Cookie': setCookie(ADMIN_COOKIE, token, ADMIN_TTL, c.req) } });
}

async function logout(c: Ctx): Promise<Response> {
  return json({ ok: true }, { headers: { 'Set-Cookie': clearCookie(ADMIN_COOKIE, c.req) } });
}

async function adminMe(c: Ctx): Promise<Response> {
  await requireAdmin(c.req, c.env);
  return json({ ok: true });
}

// ───────── 연수방 관리 ─────────

function roomIdParam(c: Ctx): string {
  const roomId = c.params.roomId ?? '';
  if (!ROOM_ID.test(roomId)) throw new HttpError(404, 'room_not_found', '연수방을 찾을 수 없어요.');
  return roomId;
}

/** 입장코드: 숫자 4자리, 또는 'random' (새로 뽑기) */
function codeParam(value: unknown, allowRandom: boolean): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (allowRandom && value === 'random') return 'random';
  if (typeof value === 'string' && /^\d{4}$/.test(value.trim())) return value.trim();
  throw new HttpError(400, 'bad_code', '입장코드는 숫자 4자리로 정해 주세요.');
}

async function listRooms(c: Ctx): Promise<Response> {
  await requireAdmin(c.req, c.env);
  return json(await registry(c.env).overview());
}

async function createRoom(c: Ctx): Promise<Response> {
  await requireAdmin(c.req, c.env);
  const body = await readJson<{ name?: unknown; code?: unknown }>(c.req, 4096);
  const name = reqString(body.name, { field: '연수방 이름', max: MAX_ROOM_NAME, line: true });
  const result = await registry(c.env).createRoom(name, codeParam(body.code, false));
  if ('error' in result) {
    if (result.error === 'too_many') throw new HttpError(400, 'too_many', '연수방은 100개까지 만들 수 있어요.');
    throw new HttpError(409, 'code_taken', '다른 연수방이 쓰고 있는 입장코드예요.');
  }
  return json({ room: result }, { status: 201 });
}

async function updateRoom(c: Ctx): Promise<Response> {
  await requireAdmin(c.req, c.env);
  const roomId = roomIdParam(c);
  const body = await readJson<{ name?: unknown; code?: unknown; practiceUrl?: unknown }>(c.req, 8192);
  const patch: RoomPatch = {
    name: optString(body.name, { field: '연수방 이름', max: MAX_ROOM_NAME, line: true }),
    code: codeParam(body.code, true),
  };
  // 실습 사이트 주소: '' 또는 null이면 지움
  if (body.practiceUrl === '' || body.practiceUrl === null) patch.practiceUrl = null;
  else if (body.practiceUrl !== undefined) patch.practiceUrl = validUrl(body.practiceUrl, MAX_URL);
  const result = await registry(c.env).updateRoom(roomId, patch);
  if ('error' in result) {
    if (result.error === 'not_found') throw new HttpError(404, 'room_not_found', '연수방을 찾을 수 없어요.');
    if (result.error === 'archived') {
      throw new HttpError(409, 'archived', '보관한 연수방은 입장코드를 바꿀 수 없어요. 먼저 다시 열어 주세요.');
    }
    throw new HttpError(409, 'code_taken', '다른 연수방이 쓰고 있는 입장코드예요.');
  }
  // 이름·실습 사이트가 바뀌면 접속한 연수생 화면에도 바로
  if (patch.name !== undefined || patch.practiceUrl !== undefined) {
    await roomStub(c.env, roomId).roomUpdated(publicOf(result));
  }
  return json({ room: result });
}

/** 보관: 입장코드가 풀리고, 이미 들어온 연수생은 자료 보기·받기만 */
async function archiveRoom(c: Ctx): Promise<Response> {
  await requireAdmin(c.req, c.env);
  const roomId = roomIdParam(c);
  const room = await registry(c.env).archiveRoom(roomId);
  if (!room) throw new HttpError(404, 'room_not_found', '연수방을 찾을 수 없어요.');
  await roomStub(c.env, roomId).roomUpdated(publicOf(room));
  return json({ room });
}

/** 다시 열기: 예전 입장코드가 비어 있으면 그대로 */
async function restoreRoom(c: Ctx): Promise<Response> {
  await requireAdmin(c.req, c.env);
  const roomId = roomIdParam(c);
  const result = await registry(c.env).restoreRoom(roomId);
  if (!result) throw new HttpError(404, 'room_not_found', '연수방을 찾을 수 없어요.');
  await roomStub(c.env, roomId).roomUpdated(publicOf(result.room));
  return json(result);
}

/** 연수방 복제 ① 복사할 수 있는 자료와 남은 저장 공간 */
async function copyPlan(c: Ctx): Promise<Response> {
  await requireAdmin(c.req, c.env);
  const roomId = roomIdParam(c);
  const reg = registry(c.env);
  if (!(await reg.getRoom(roomId))) throw new HttpError(404, 'room_not_found', '연수방을 찾을 수 없어요.');
  const plan: CopyPlan = { items: await roomStub(c.env, roomId).copyPlan(), usage: await reg.getUsage() };
  return json(plan);
}

/** 연수방 복제 ② 새 연수방 만들기 (실습 사이트 주소도 그대로, 입장코드는 새로) */
async function duplicateRoom(c: Ctx): Promise<Response> {
  await requireAdmin(c.req, c.env);
  const roomId = roomIdParam(c);
  const body = await readJson<{ name?: unknown }>(c.req, 4096);
  const name = reqString(body.name, { field: '연수방 이름', max: MAX_ROOM_NAME, line: true });
  const reg = registry(c.env);
  const src = await reg.getRoom(roomId);
  if (!src) throw new HttpError(404, 'room_not_found', '연수방을 찾을 수 없어요.');
  const result = await reg.createRoom(name, undefined, src.practiceUrl);
  if ('error' in result) throw new HttpError(400, 'too_many', '연수방은 100개까지 만들 수 있어요.');
  // 안내판도 그대로
  const notice = await roomStub(c.env, roomId).getNotice();
  if (notice) await roomStub(c.env, result.id).setNotice(notice.text);
  return json({ room: result }, { status: 201 });
}

/** 안내판 고치기: 강사가 쓰는 대로 연수생 화면에 바로 (빈 글이면 내림) */
async function setNotice(c: Ctx): Promise<Response> {
  await requireAdmin(c.req, c.env);
  const roomId = roomIdParam(c);
  const body = await readJson<{ text?: unknown }>(c.req, 16 * 1024);
  if (typeof body.text !== 'string') throw new HttpError(400, 'bad_input', '안내판 내용이 올바르지 않아요.');
  const text = optString(body.text, { field: '안내판', max: MAX_NOTICE }) ?? '';
  if (!(await registry(c.env).getRoom(roomId))) throw new HttpError(404, 'room_not_found', '연수방을 찾을 수 없어요.');
  const result = await roomStub(c.env, roomId).setNotice(text);
  if ('error' in result) throw new HttpError(404, 'room_not_found', '연수방을 찾을 수 없어요.');
  return json(result);
}

/** 연수방 복제 ③ 자료를 20개씩 복사해 넣기 (파일도 새로 복사 — 원래 방을 지워도 남음) */
async function importItems(c: Ctx): Promise<Response> {
  await requireAdmin(c.req, c.env);
  const roomId = roomIdParam(c);
  const body = await readJson<{ from?: unknown; ids?: unknown; queue?: unknown }>(c.req, 8192);
  const from = typeof body.from === 'string' && ROOM_ID.test(body.from) ? body.from : '';
  const ids = Array.isArray(body.ids) ? body.ids : [];
  if (
    !from ||
    from === roomId ||
    ids.length === 0 ||
    ids.length > IMPORT_BATCH ||
    !ids.every((id) => typeof id === 'string' && ITEM_ID.test(id))
  ) {
    throw new HttpError(400, 'bad_input', '복사할 자료 정보가 올바르지 않아요.');
  }
  const reg = registry(c.env);
  const [src, dst] = await Promise.all([reg.getRoom(from), reg.getRoom(roomId)]);
  if (!src || !dst) throw new HttpError(404, 'room_not_found', '연수방을 찾을 수 없어요.');

  const items = await roomStub(c.env, from).getItems(ids as string[]);
  const queue = body.queue === true;
  const copies: StoredFile[] = [];
  let skipped = ids.length - items.length;
  try {
    const list: ImportItem[] = [];
    for (const item of items) {
      const data: ItemData = compact({
        text: item.text,
        url: item.url,
        title: item.title,
        width: item.width,
        height: item.height,
        from: item.from,
      });
      if (item.file) {
        try {
          const copy = await copyToRoom(c.env, roomId, item.file, from);
          copies.push(copy);
          data.file = toFileRef(copy);
        } catch (e) {
          // 그 사이 원본 파일이 지워졌으면 그 자료만 건너뜀
          if (e instanceof HttpError && e.code === 'file_gone') {
            skipped++;
            continue;
          }
          throw e;
        }
      }
      if (item.preview) {
        try {
          const copy = await copyToRoom(c.env, roomId, item.preview, from);
          copies.push(copy);
          data.preview = toFileRef(copy);
        } catch (e) {
          if (e instanceof HttpError && e.code !== 'file_gone') throw e;
          // 미리보기는 없어도 원본으로 보여줄 수 있음
        }
      }
      list.push({ kind: item.kind, data, pinned: item.pinned, hidden: queue || item.hidden });
    }
    const added = list.length > 0 ? await roomStub(c.env, roomId).importItems(list) : [];
    if ('error' in added) {
      throw new HttpError(409, 'room_full', '새 연수방에 자료를 더 넣을 수 없어요. (최대 2000개)');
    }
    if (copies.length > 0) await reg.markUsed(copies.map((f) => f.id));
    return json({ added: added.length, skipped });
  } catch (e) {
    await removeStoredFiles(c.env, roomId, copies.map(toFileRef));
    throw e;
  }
}

async function deleteRoom(c: Ctx): Promise<Response> {
  await requireAdmin(c.req, c.env);
  const roomId = roomIdParam(c);
  // 장부에서 지우고, 이 방의 파일(연수생 제출 포함)은 장부가 곧바로 차례로 지움 (registry.ts 알람)
  const existed = await registry(c.env).deleteRoom(roomId);
  if (!existed) throw new HttpError(404, 'room_not_found', '연수방을 찾을 수 없어요.');
  await roomStub(c.env, roomId).destroy();
  // R2를 쓰면: 장부에 없는 남은 조각까지 이 방 칸을 통째로 지움 (1000개씩)
  const bucket = (c.env as Env & { FILES?: R2Bucket }).FILES;
  let cursor: string | undefined;
  while (bucket) {
    const list = await bucket.list({ prefix: `r/${roomId}/`, cursor, limit: 1000 });
    if (list.objects.length > 0) await bucket.delete(list.objects.map((o) => o.key));
    if (!list.truncated) break;
    cursor = list.cursor;
  }
  return json({ ok: true });
}

// ───────── 자료·제출 공통 ─────────

/** 요청에 들어 있는 파일 ID들 (원본·미리보기) */
function fileIdsOf(body: Record<string, unknown>): string[] {
  const ids: string[] = [];
  for (const v of [body.fileId, body.previewId]) {
    if (v === undefined) continue;
    if (typeof v !== 'string' || !FILE_ID.test(v)) throw new HttpError(400, 'bad_file', '파일 정보가 올바르지 않아요.');
    ids.push(v);
  }
  return ids;
}

/** 파일·이미지·영상 자료의 내용 만들기 (파일은 장부에서 확인한 것만) */
function fileData(
  kind: 'file' | 'image' | 'video',
  body: Record<string, unknown>,
  byId: Map<string, StoredFile>,
): SubData {
  const file = typeof body.fileId === 'string' ? byId.get(body.fileId) : undefined;
  if (!file) throw new HttpError(400, 'bad_file', '올린 파일을 찾을 수 없어요. 다시 올려 주세요.');
  if (kind === 'image' && !IMAGE_TYPES.includes(file.type)) {
    throw new HttpError(400, 'bad_file', '이미지로 보여줄 수 없는 형식이에요.');
  }
  if (kind === 'video' && !VIDEO_TYPES.includes(file.type)) {
    throw new HttpError(400, 'bad_file', '영상으로 보여줄 수 없는 형식이에요.');
  }
  const data: SubData = { file: toFileRef(file), text: optString(body.text, { field: '설명', max: MAX_TEXT }) };
  if (kind === 'image') {
    if (body.previewId !== undefined) {
      const preview = byId.get(body.previewId as string);
      if (!preview || !IMAGE_TYPES.includes(preview.type)) {
        throw new HttpError(400, 'bad_file', '미리보기 이미지를 찾을 수 없어요.');
      }
      data.preview = toFileRef(preview);
    }
    data.width = positiveInt(body.width);
    data.height = positiveInt(body.height);
  }
  return data;
}

/** 값이 없는 칸은 저장하지 않음 */
function compact<T extends object>(data: T): T {
  return Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined)) as T;
}

/** 파일을 저장소와 장부에서 지움 */
async function removeStoredFiles(env: Env, roomId: string, files: (FileRef | undefined)[]): Promise<void> {
  const list = files.filter((f): f is FileRef => f !== undefined);
  if (list.length === 0) return;
  await storeOf(env).delete(list.map((f) => fileKey(roomId, f.id, f.owner)));
  await registry(env).removeFiles(list.map((f) => f.id));
}

// ───────── 자료 ─────────

const KINDS: ItemKind[] = ['text', 'link', 'divider', 'file', 'image', 'video'];

async function createItem(c: Ctx): Promise<Response> {
  await requireAdmin(c.req, c.env);
  const roomId = roomIdParam(c);
  const body = await readJson<Record<string, unknown>>(c.req, 128 * 1024);
  const kind = body.kind as ItemKind;
  if (!KINDS.includes(kind)) throw new HttpError(400, 'bad_kind', '자료 종류가 올바르지 않아요.');

  const fileIds = fileIdsOf(body);
  const reg = registry(c.env);
  const { room, files } = await reg.lookup(roomId, fileIds);
  if (!room) throw new HttpError(404, 'room_not_found', '연수방을 찾을 수 없어요.');
  // 강사 자료에는 강사가 올린 파일만 (연수생 파일은 '공유'로 복사해서 씀)
  const byId = new Map(files.filter((f) => !f.owner).map((f) => [f.id, f]));

  let data: ItemData;
  switch (kind) {
    case 'text':
      data = { text: reqString(body.text, { field: '내용', max: MAX_TEXT }) };
      break;
    case 'link':
      data = {
        url: validUrl(body.url, MAX_URL),
        title: optString(body.title, { field: '제목', max: MAX_TITLE, line: true }),
        text: optString(body.text, { field: '설명', max: MAX_TEXT }),
      };
      break;
    case 'divider':
      data = { title: optString(body.title, { field: '구분선 제목', max: MAX_TITLE, line: true }) };
      break;
    default:
      data = fileData(kind, body, byId);
  }

  const result = await roomStub(c.env, roomId).addItem(kind, compact(data), body.hidden === true);
  if ('error' in result) {
    throw new HttpError(409, 'room_full', '이 연수방에는 자료를 더 올릴 수 없어요. (최대 2000개)');
  }
  if (fileIds.length > 0) await reg.markUsed(fileIds);
  return json({ item: result }, { status: 201 });
}

function itemIdParam(c: Ctx): string {
  const itemId = c.params.itemId ?? '';
  if (!ITEM_ID.test(itemId)) throw new HttpError(404, 'item_not_found', '자료를 찾을 수 없어요.');
  return itemId;
}

/** 고정·거두기·글 고치기·순서 바꾸기 */
async function updateItem(c: Ctx): Promise<Response> {
  await requireAdmin(c.req, c.env);
  const roomId = roomIdParam(c);
  const itemId = itemIdParam(c);
  const body = await readJson<Record<string, unknown>>(c.req, 64 * 1024);
  const stub = roomStub(c.env, roomId);
  const notFound = () => new HttpError(404, 'item_not_found', '자료를 찾을 수 없어요.');
  let item: Item | null = null;
  let touched = false;

  // 글·제목 고치기 ('' 또는 공백이면 지우기)
  const edit: { text?: string; title?: string } = {};
  if (body.text !== undefined) {
    if (typeof body.text !== 'string') throw new HttpError(400, 'bad_input', '내용이 올바르지 않아요.');
    edit.text = optString(body.text, { field: '내용', max: MAX_TEXT }) ?? '';
  }
  if (body.title !== undefined) {
    if (typeof body.title !== 'string') throw new HttpError(400, 'bad_input', '제목이 올바르지 않아요.');
    edit.title = optString(body.title, { field: '제목', max: MAX_TITLE, line: true }) ?? '';
  }
  if (Object.keys(edit).length > 0) {
    const r = await stub.editItem(itemId, edit);
    if ('error' in r) {
      if (r.error === 'not_found') throw notFound();
      if (r.error === 'empty_text') throw new HttpError(400, 'bad_input', '내용을 입력해 주세요.');
      throw new HttpError(400, 'bad_input', '이 자료에서는 고칠 수 없는 칸이에요.');
    }
    item = r;
    touched = true;
  }

  const flags: { pinned?: boolean; hidden?: boolean } = {};
  if (typeof body.pinned === 'boolean') flags.pinned = body.pinned;
  if (typeof body.hidden === 'boolean') flags.hidden = body.hidden;
  if (Object.keys(flags).length > 0) {
    item = await stub.updateItem(itemId, flags);
    if (!item) throw notFound();
    touched = true;
  }

  if (body.move === 'up' || body.move === 'down' || body.move === 'top' || body.move === 'bottom') {
    item = await stub.moveItem(itemId, body.move);
    if (!item) throw notFound();
    touched = true;
  }

  // 끌어 놓기: 고른 자료 바로 위로
  if (body.before !== undefined) {
    if (typeof body.before !== 'string' || !ITEM_ID.test(body.before)) throw new HttpError(400, 'bad_input', '옮길 자리가 올바르지 않아요.');
    const r = await stub.moveBefore(itemId, body.before);
    if ('error' in r) {
      if (r.error === 'not_found') throw notFound();
      throw new HttpError(400, 'bad_input', '같은 목록 안에서만 옮길 수 있어요.');
    }
    item = r;
    touched = true;
  }

  if (!touched) throw new HttpError(400, 'bad_input', '바꿀 내용이 없어요.');
  return json({ item });
}

async function deleteItem(c: Ctx): Promise<Response> {
  await requireAdmin(c.req, c.env);
  const roomId = roomIdParam(c);
  const itemId = itemIdParam(c);
  const item = await roomStub(c.env, roomId).deleteItem(itemId);
  if (!item) throw new HttpError(404, 'item_not_found', '자료를 찾을 수 없어요.');
  await removeStoredFiles(c.env, roomId, [item.file, item.preview]);
  return json({ ok: true });
}

/** 링크 '열기 알림' 보내기 */
async function pushItem(c: Ctx): Promise<Response> {
  await requireAdmin(c.req, c.env);
  const roomId = roomIdParam(c);
  const itemId = itemIdParam(c);
  const item = await roomStub(c.env, roomId).pushLink(itemId);
  if (!item) throw new HttpError(404, 'item_not_found', '보낸 링크 자료에만 열기 알림을 보낼 수 있어요.');
  return json({ ok: true });
}

// ───────── 연수생 → 강사 제출 ─────────

const SUB_KINDS: SubmissionKind[] = ['text', 'link', 'file', 'image', 'video'];

function subIdParam(c: Ctx): string {
  const subId = c.params.subId ?? '';
  if (!SUB_ID.test(subId)) throw new HttpError(404, 'sub_not_found', '보낸 것을 찾을 수 없어요.');
  return subId;
}

async function createSub(c: Ctx): Promise<Response> {
  const roomId = roomIdParam(c);
  const session = await requireTrainee(c, roomId);
  const body = await readJson<Record<string, unknown>>(c.req, 64 * 1024);
  const kind = body.kind as SubmissionKind;
  if (!SUB_KINDS.includes(kind)) throw new HttpError(400, 'bad_kind', '보내는 종류가 올바르지 않아요.');

  const fileIds = fileIdsOf(body);
  const reg = registry(c.env);
  const { room, files } = await reg.lookup(roomId, fileIds);
  if (!room) throw new HttpError(404, 'room_closed', '연수방이 닫혔어요.');
  if (room.archivedAt) {
    throw new HttpError(409, 'archived', '연수가 끝나 보관된 연수방이에요. 자료 보기·받기만 할 수 있어요.');
  }
  // 자기가 올린 파일만 붙일 수 있음
  const byId = new Map(files.filter((f) => f.owner === session.c).map((f) => [f.id, f]));

  let data: SubData;
  switch (kind) {
    case 'text':
      data = { text: reqString(body.text, { field: '내용', max: MAX_TEXT }) };
      break;
    case 'link':
      data = { url: validUrl(body.url, MAX_URL), text: optString(body.text, { field: '설명', max: MAX_TEXT }) };
      break;
    default:
      data = fileData(kind, body, byId);
  }

  const result = await roomStub(c.env, roomId).addSubmission(session.c, session.n, kind, compact(data));
  if ('error' in result) {
    // 보내지 못했으면 올린 파일은 바로 정리해서 용량을 돌려줌
    await removeStoredFiles(c.env, roomId, [data.file, data.preview]);
    switch (result.error) {
      case 'too_many':
        throw new HttpError(409, 'too_many', '한 연수방에 200개까지 보낼 수 있어요. 보낸 것을 지우면 더 보낼 수 있어요.');
      case 'room_full':
        throw new HttpError(409, 'room_full', '이 연수방은 더 받을 수 없어요. 강사님께 알려 주세요.');
      case 'too_fast':
        throw new HttpError(429, 'too_fast', '조금 천천히 보내 주세요. (1분에 20개까지)');
      default:
        throw new HttpError(404, 'room_closed', '연수방이 닫혔어요.');
    }
  }
  if (fileIds.length > 0) await reg.markUsed(fileIds);
  return json({ sub: result }, { status: 201 });
}

/** 강사는 모든 제출을, 연수생은 자기가 보낸 것만 지울 수 있음 */
async function deleteSub(c: Ctx): Promise<Response> {
  const roomId = roomIdParam(c);
  const subId = subIdParam(c);
  let owner: string | undefined;
  if (!(await getAdminSession(c.req, c.env))) owner = (await requireTrainee(c, roomId)).c;
  const sub = await roomStub(c.env, roomId).deleteSubmission(subId, owner);
  if (!sub) throw new HttpError(404, 'sub_not_found', '보낸 것을 찾을 수 없어요.');
  await removeStoredFiles(c.env, roomId, [sub.file, sub.preview]);
  return json({ ok: true });
}

/** 강사가 제출함에서 확인한 것 표시 */
async function readSubs(c: Ctx): Promise<Response> {
  await requireAdmin(c.req, c.env);
  const roomId = roomIdParam(c);
  const body = await readJson<{ ids?: unknown }>(c.req, 32 * 1024);
  const ids = Array.isArray(body.ids) ? body.ids : [];
  if (ids.length === 0 || ids.length > 1000 || !ids.every((id) => typeof id === 'string' && SUB_ID.test(id))) {
    throw new HttpError(400, 'bad_input', '확인할 목록이 올바르지 않아요.');
  }
  const count = await roomStub(c.env, roomId).markSubsRead(ids as string[]);
  return json({ ok: true, count });
}

/** 제출물을 모두에게 공유: 파일은 복사본을 만들어 강사 자료로 올림 */
async function shareSub(c: Ctx): Promise<Response> {
  await requireAdmin(c.req, c.env);
  const roomId = roomIdParam(c);
  const subId = subIdParam(c);
  const body = await readJson<{ showName?: unknown }>(c.req, 1024);
  const stub = roomStub(c.env, roomId);
  const sub = await stub.getSubmission(subId);
  if (!sub) throw new HttpError(404, 'sub_not_found', '보낸 것을 찾을 수 없어요.');

  const data: ItemData = { text: sub.text, url: sub.url, width: sub.width, height: sub.height };
  if (body.showName !== false) data.from = sub.nickname;
  const copies: StoredFile[] = [];
  try {
    if (sub.file) {
      const copy = await copyToRoom(c.env, roomId, sub.file);
      copies.push(copy);
      data.file = toFileRef(copy);
    }
    if (sub.preview) {
      try {
        const copy = await copyToRoom(c.env, roomId, sub.preview);
        copies.push(copy);
        data.preview = toFileRef(copy);
      } catch {
        // 미리보기는 없어도 원본으로 보여줄 수 있음
      }
    }
    const item = await stub.addItem(sub.kind, compact(data), false);
    if ('error' in item) {
      throw new HttpError(409, 'room_full', '이 연수방에는 자료를 더 올릴 수 없어요. (최대 2000개)');
    }
    await registry(c.env).markUsed(copies.map((f) => f.id));
    const updated = await stub.markShared(subId, item.id);
    return json({ item, sub: updated }, { status: 201 });
  } catch (e) {
    await removeStoredFiles(c.env, roomId, copies.map(toFileRef));
    throw e;
  }
}

// ───────── HTML 코드 미리 보기 (글로 보낸 HTML) ─────────

/** 붙여 넣은 글이 ```html … ``` 로 감싸져 있으면 안쪽 코드만 */
function stripFence(text: string): string {
  const m = /^\s*```[\w-]*[ \t]*\r?\n([\s\S]*?)\r?\n```\s*$/.exec(text);
  return m ? (m[1] ?? '') : text;
}

/** 미리 보기 틀 안에 보이는 것이라 오류도 JSON이 아닌 글자로 */
function plainErrors(handler: Handler): Handler {
  return async (c) => {
    try {
      return await handler(c);
    } catch (e) {
      if (e instanceof HttpError) return plain(e.status, e.message);
      throw e;
    }
  };
}

/** 자료(글)의 HTML 미리 보기: 강사, 또는 그 연수방 연수생(보낸 자료만) */
async function itemHtml(c: Ctx): Promise<Response> {
  const roomId = roomIdParam(c);
  const itemId = itemIdParam(c);
  const isAdmin = (await getAdminSession(c.req, c.env)) !== null;
  if (!isAdmin) await requireTrainee(c, roomId);
  const item = await roomStub(c.env, roomId).getItem(itemId);
  if (!item || item.kind !== 'text' || (item.hidden && !isAdmin)) {
    throw new HttpError(404, 'item_not_found', '자료를 찾을 수 없어요.');
  }
  return htmlPreview(c.req, stripFence(item.text ?? ''), 'text/html; charset=utf-8');
}

/** 제출(글)의 HTML 미리 보기: 강사, 또는 보낸 연수생 본인 */
async function subHtml(c: Ctx): Promise<Response> {
  const roomId = roomIdParam(c);
  const subId = subIdParam(c);
  let owner: string | undefined;
  if (!(await getAdminSession(c.req, c.env))) owner = (await requireTrainee(c, roomId)).c;
  const sub = await roomStub(c.env, roomId).getSubmission(subId);
  if (!sub || sub.kind !== 'text' || (owner !== undefined && sub.clientId !== owner)) {
    throw new HttpError(404, 'sub_not_found', '보낸 것을 찾을 수 없어요.');
  }
  return htmlPreview(c.req, stripFence(sub.text ?? ''), 'text/html; charset=utf-8');
}

// ───────── 실시간 연결 ─────────

/** 연결을 받아 준 뒤 바로 닫음 → 화면이 닫힘 코드로 이유를 알 수 있음 */
function wsReject(code: number, reason: string): Response {
  const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket];
  server.accept();
  server.close(code, reason);
  return new Response(null, { status: 101, webSocket: client });
}

async function connectWs(c: Ctx): Promise<Response> {
  if (c.req.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
    throw new HttpError(426, 'upgrade_required', '실시간 연결 주소예요.');
  }
  checkOrigin(c.req, c.url);
  const roomId = c.params.roomId ?? '';
  if (!ROOM_ID.test(roomId)) return wsReject(WS_CLOSE.roomClosed, 'room not found');

  const as = c.url.searchParams.get('as') === 'admin' ? 'admin' : 'trainee';
  let clientId: string;
  let nickname: string;
  if (as === 'admin') {
    if (!(await getAdminSession(c.req, c.env))) return wsReject(WS_CLOSE.unauthorized, 'login required');
    clientId = 'admin';
    nickname = '강사';
  } else {
    const session = await getTraineeSession(c.req, c.env);
    if (!session || session.r !== roomId) return wsReject(WS_CLOSE.unauthorized, 'join required');
    clientId = session.c;
    nickname = session.n;
  }
  if (!(await registry(c.env).getRoom(roomId))) return wsReject(WS_CLOSE.roomClosed, 'room closed');

  const headers = new Headers(c.req.headers);
  headers.set('X-SD-Role', as);
  headers.set('X-SD-Client', clientId);
  headers.set('X-SD-Nick', encodeURIComponent(nickname));
  return roomStub(c.env, roomId).fetch(new Request(c.req.url, { headers }));
}

// ───────── 주소 연결 ─────────

type Route = { method: string; pattern: RegExp; keys: string[]; handler: Handler };

function route(method: string, path: string, handler: Handler): Route {
  const keys: string[] = [];
  const source = path.replace(/:(\w+)/g, (_, key: string) => {
    keys.push(key);
    return '([^/]+)';
  });
  return { method, pattern: new RegExp(`^${source}/?$`), keys, handler };
}

/** 파일 올리기 주소: 강사는 /api/rooms/:roomId/…, 연수생은 /api/rooms/:roomId/sub/… */
function uploadRoutes(prefix: string, as: UploadAs): Route[] {
  return [
    route('POST', `${prefix}/files`, (c) => simpleUpload(c, as)),
    route('POST', `${prefix}/uploads`, (c) => createUpload(c, as)),
    route('PUT', `${prefix}/uploads/:fileId/parts/:part`, (c) => uploadPart(c, as)),
    route('POST', `${prefix}/uploads/:fileId/complete`, (c) => completeUpload(c, as)),
    route('DELETE', `${prefix}/uploads/:fileId`, (c) => abortUpload(c, as)),
  ];
}

const routes: Route[] = [
  route('GET', '/api/hello', hello),
  route('GET', '/api/dist', dist),
  route('GET', '/api/live', live),
  route('GET', '/api/admin/settings', getSettings),
  route('PUT', '/api/admin/settings', putSettings),
  route('POST', '/api/join', join),
  route('GET', '/api/me', me),
  route('POST', '/api/leave', leave),
  route('POST', '/api/admin/login', login),
  route('POST', '/api/admin/logout', logout),
  route('GET', '/api/admin/me', adminMe),
  route('GET', '/api/admin/rooms', listRooms),
  route('POST', '/api/admin/rooms', createRoom),
  route('PATCH', '/api/admin/rooms/:roomId', updateRoom),
  route('DELETE', '/api/admin/rooms/:roomId', deleteRoom),
  route('POST', '/api/admin/rooms/:roomId/archive', archiveRoom),
  route('POST', '/api/admin/rooms/:roomId/restore', restoreRoom),
  route('GET', '/api/admin/rooms/:roomId/copy-plan', copyPlan),
  route('POST', '/api/admin/rooms/:roomId/duplicate', duplicateRoom),
  route('POST', '/api/admin/rooms/:roomId/import', importItems),
  route('PUT', '/api/admin/rooms/:roomId/notice', setNotice),
  route('GET', '/api/rooms/:roomId/ws', connectWs),
  route('POST', '/api/rooms/:roomId/items', createItem),
  route('PATCH', '/api/rooms/:roomId/items/:itemId', updateItem),
  route('DELETE', '/api/rooms/:roomId/items/:itemId', deleteItem),
  route('POST', '/api/rooms/:roomId/items/:itemId/push', pushItem),
  route('GET', '/api/rooms/:roomId/items/:itemId/html', plainErrors(itemHtml)),
  route('POST', '/api/rooms/:roomId/subs', createSub),
  route('POST', '/api/rooms/:roomId/subs/read', readSubs),
  route('POST', '/api/rooms/:roomId/subs/:subId/share', shareSub),
  route('DELETE', '/api/rooms/:roomId/subs/:subId', deleteSub),
  route('GET', '/api/rooms/:roomId/subs/:subId/html', plainErrors(subHtml)),
  ...uploadRoutes('/api/rooms/:roomId', 'admin'),
  ...uploadRoutes('/api/rooms/:roomId/sub', 'trainee'),
  route('GET', '/api/check', async (c) => checkInfo(c)),
  route('GET', '/api/check/down', checkDown),
  route('POST', '/api/check/up', checkUp),
  route('GET', '/f/:roomId/u/:owner/:fileId', serveFile),
  route('GET', '/f/:roomId/u/:owner/:fileId/:name', serveFile),
  route('GET', '/f/:roomId/:fileId', serveFile),
  route('GET', '/f/:roomId/:fileId/:name', serveFile),
];

function decodeParam(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new HttpError(400, 'bad_path', '주소가 올바르지 않아요.');
  }
}

export default {
  async fetch(req, env, exec): Promise<Response> {
    const url = new URL(req.url);
    try {
      const method = req.method === 'HEAD' ? 'GET' : req.method;
      // 다른 사이트에서 몰래 보내는 요청(CSRF) 차단
      if (method !== 'GET') checkOrigin(req, url);
      for (const r of routes) {
        if (r.method !== method) continue;
        const match = r.pattern.exec(url.pathname);
        if (!match) continue;
        const params: Record<string, string> = {};
        r.keys.forEach((key, i) => {
          params[key] = decodeParam(match[i + 1] ?? '');
        });
        return await r.handler({ req, env, url, params, exec });
      }
      throw new HttpError(404, 'not_found', '요청한 주소를 찾을 수 없어요.');
    } catch (e) {
      return errorResponse(e);
    }
  },
} satisfies ExportedHandler<Env>;
