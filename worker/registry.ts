import { DurableObject } from 'cloudflare:workers';
import { SUB_MAX_BYTES_PER_ROOM, SUB_MAX_BYTES_PER_TRAINEE } from '../shared/limits';
import type { AdminOverview, RoomInfo, StorageUsage } from '../shared/types';
import { fileKey, randomId } from './util';
import { storeOf } from './store';

// 전체에 하나뿐인 관리 장부: 연수방 목록·입장코드, 파일 용량 장부, 로그인/입장 시도 횟수.

type RoomRow = {
  id: string;
  name: string;
  code: string;
  created_at: number;
  archived_at: number | null;
  last_code: string | null;
  practice_url: string | null;
};
type FileRow = {
  id: string;
  room_id: string;
  name: string;
  type: string;
  size: number;
  status: string;
  created_at: number;
  owner: string | null;
};

export interface StoredFile {
  id: string;
  roomId: string;
  name: string;
  type: string;
  size: number;
  /** 연수생이 올린 파일이면 그 연수생 ID */
  owner?: string;
}

export type JoinResult = { ok: true; room: RoomInfo } | { ok: false; reason: 'limited' | 'bad_code' };
export type ReserveResult =
  | { ok: true }
  | { ok: false; reason: 'no_room' | 'archived' | 'full' | 'trainee_full' | 'room_sub_full' };

export type RoomPatch = { name?: string; code?: string; practiceUrl?: string | null };

const MAX_ROOMS = 100;
/** 올리다 멈춘 파일·올리고 쓰지 않은 파일은 하루 뒤 정리 */
const PENDING_TTL = 24 * 60 * 60 * 1000;
/** 정리 작업을 다시 확인하는 간격 */
const CLEANUP_EVERY = 6 * 60 * 60 * 1000;
/** 알람 한 번에 저장소에서 지우는 파일 수 (요청 한도 안에서) */
const TRASH_BATCH = 100;
const WINDOW = 10 * 60 * 1000;
/** 입장코드 틀림 허용: 10분에 30번 */
const JOIN_LIMIT = 30;
/**
 * 연수장은 30명이 공유기 하나(같은 IP)로 들어와서, 오타가 쌓이면 반 전체가 막힐 수 있음.
 * 그래서 그 IP에서 입장에 성공한 사람이 있을수록(최근 1시간, 1명당 2번) 허용을 늘림 — 최대 120번.
 * 코드를 모르는 곳은 늘어나지 않으므로 무작위 대입 차단은 그대로.
 */
const JOIN_BONUS_PER_OK = 2;
const JOIN_LIMIT_MAX = 120;
const LOGIN_LIMIT = 10;
/** 연결 점검(속도 재기)은 IP마다 10분에 60번까지 (한 번 점검에 2~4번 씀) */
const CHECK_LIMIT = 60;

const ROOM_COLS = 'id, name, code, created_at, archived_at, last_code, practice_url';

function toRoom(r: RoomRow): RoomInfo {
  const room: RoomInfo = {
    id: r.id,
    name: r.name,
    code: r.archived_at ? (r.last_code ?? '') : r.code,
    createdAt: r.created_at,
  };
  if (r.archived_at) room.archivedAt = r.archived_at;
  if (r.practice_url) room.practiceUrl = r.practice_url;
  return room;
}

/** 보관한 연수방의 코드 칸에 넣는 값 — 숫자 4자리가 아니라 입장에 쓰일 수 없고, 다른 방이 원래 코드를 쓸 수 있게 됨 */
const archivedCode = (id: string) => `~${id}`;

function toFile(f: FileRow): StoredFile {
  const file: StoredFile = { id: f.id, roomId: f.room_id, name: f.name, type: f.type, size: f.size };
  if (f.owner) file.owner = f.owner;
  return file;
}

/** 1111, 1234 같은 쉬운 코드는 자동으로 만들지 않음 */
function isEasyCode(code: string): boolean {
  return new Set(code).size === 1 || '0123456789'.includes(code) || '9876543210'.includes(code);
}

export class Registry extends DurableObject<Env> {
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS rooms (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, code TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS files (
        id TEXT PRIMARY KEY, room_id TEXT NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL,
        size INTEGER NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS files_room ON files(room_id);
      CREATE TABLE IF NOT EXISTS attempts (k TEXT NOT NULL, ts INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS attempts_k ON attempts(k, ts);
      CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS trash (key TEXT PRIMARY KEY);
    `);
    // 2단계: 연수생이 올린 파일의 주인 칸 추가 (이미 있으면 그대로)
    const cols = this.sql.exec<{ name: string }>('PRAGMA table_info(files)').toArray();
    if (!cols.some((c) => c.name === 'owner')) this.sql.exec('ALTER TABLE files ADD COLUMN owner TEXT');
    // 3단계: 보관·실습 사이트 칸 추가
    const roomCols = new Set(this.sql.exec<{ name: string }>('PRAGMA table_info(rooms)').toArray().map((c) => c.name));
    if (!roomCols.has('archived_at')) this.sql.exec('ALTER TABLE rooms ADD COLUMN archived_at INTEGER');
    if (!roomCols.has('last_code')) this.sql.exec('ALTER TABLE rooms ADD COLUMN last_code TEXT');
    if (!roomCols.has('practice_url')) this.sql.exec('ALTER TABLE rooms ADD COLUMN practice_url TEXT');
  }

  // ───────── 연수방 ─────────

  overview(): AdminOverview {
    const bytes = new Map(
      this.sql
        .exec<{ room_id: string; bytes: number }>(
          "SELECT room_id, COALESCE(SUM(size), 0) AS bytes FROM files WHERE (status <> 'pending' OR created_at > ?) GROUP BY room_id",
          Date.now() - PENDING_TTL,
        )
        .toArray()
        .map((r) => [r.room_id, r.bytes]),
    );
    const rooms = this.sql
      .exec<RoomRow>(`SELECT ${ROOM_COLS} FROM rooms ORDER BY created_at DESC`)
      .toArray()
      .map((r) => ({ ...toRoom(r), bytes: bytes.get(r.id) ?? 0 }));
    return { rooms, usage: this.getUsage() };
  }

  private getRow(id: string): RoomRow | undefined {
    return this.sql.exec<RoomRow>(`SELECT ${ROOM_COLS} FROM rooms WHERE id = ?`, id).toArray()[0];
  }

  getRoom(id: string): RoomInfo | null {
    const row = this.getRow(id);
    return row ? toRoom(row) : null;
  }

  createRoom(name: string, code?: string, practiceUrl?: string): RoomInfo | { error: 'too_many' | 'code_taken' } {
    const count = this.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM rooms').one().n;
    if (count >= MAX_ROOMS) return { error: 'too_many' };
    if (code && this.codeTaken(code)) return { error: 'code_taken' };
    const row: RoomRow = {
      id: randomId(10),
      name,
      code: code ?? this.newCode(),
      created_at: Date.now(),
      archived_at: null,
      last_code: null,
      practice_url: practiceUrl ?? null,
    };
    this.sql.exec(
      'INSERT INTO rooms (id, name, code, created_at, practice_url) VALUES (?, ?, ?, ?, ?)',
      row.id,
      row.name,
      row.code,
      row.created_at,
      row.practice_url,
    );
    return toRoom(row);
  }

  /** code: '1234' 처럼 직접 지정하거나 'random'이면 새로 뽑음. practiceUrl: null이면 지움 */
  updateRoom(id: string, patch: RoomPatch): RoomInfo | { error: 'not_found' | 'code_taken' | 'archived' } {
    const row = this.getRow(id);
    if (!row) return { error: 'not_found' };
    if (patch.name) row.name = patch.name;
    if (patch.practiceUrl !== undefined) row.practice_url = patch.practiceUrl;
    if (patch.code !== undefined && (patch.code === 'random' || patch.code !== row.code)) {
      // 보관한 연수방은 입장코드가 없음 (다시 열 때 정해짐)
      if (row.archived_at) return { error: 'archived' };
      if (patch.code === 'random') row.code = this.newCode();
      else {
        if (this.codeTaken(patch.code)) return { error: 'code_taken' };
        row.code = patch.code;
      }
    }
    this.sql.exec(
      'UPDATE rooms SET name = ?, code = ?, practice_url = ? WHERE id = ?',
      row.name,
      row.code,
      row.practice_url,
      id,
    );
    return toRoom(row);
  }

  /** 보관: 입장코드를 풀어 새로 들어올 수 없게 함 (자료·제출함은 그대로) */
  archiveRoom(id: string): RoomInfo | null {
    const row = this.getRow(id);
    if (!row) return null;
    if (!row.archived_at) {
      row.archived_at = Date.now();
      row.last_code = row.code;
      row.code = archivedCode(id);
      this.sql.exec(
        'UPDATE rooms SET archived_at = ?, last_code = ?, code = ? WHERE id = ?',
        row.archived_at,
        row.last_code,
        row.code,
        id,
      );
    }
    return toRoom(row);
  }

  /** 다시 열기: 예전 코드가 비어 있으면 그대로, 아니면 새 코드 */
  restoreRoom(id: string): { room: RoomInfo; sameCode: boolean } | null {
    const row = this.getRow(id);
    if (!row) return null;
    if (!row.archived_at) return { room: toRoom(row), sameCode: true };
    const old = row.last_code ?? '';
    const sameCode = /^\d{4}$/.test(old) && !this.codeTaken(old);
    row.code = sameCode ? old : this.newCode();
    row.archived_at = null;
    row.last_code = null;
    this.sql.exec('UPDATE rooms SET archived_at = NULL, last_code = NULL, code = ? WHERE id = ?', row.code, id);
    return { room: toRoom(row), sameCode };
  }

  /** 보관하지 않은(연수생이 들어올 수 있는) 연수방 ID */
  openRoomIds(): string[] {
    return this.sql
      .exec<{ id: string }>('SELECT id FROM rooms WHERE archived_at IS NULL ORDER BY created_at DESC')
      .toArray()
      .map((r) => r.id);
  }

  /** 연수방 지우기: 장부에서 빼고, 그 방 파일은 버릴 목록(trash)에 넣어 곧 지움 */
  async deleteRoom(id: string): Promise<boolean> {
    const existed = this.getRoom(id) !== null;
    const files = this.sql.exec<FileRow>('SELECT * FROM files WHERE room_id = ?', id).toArray();
    this.sql.exec('DELETE FROM rooms WHERE id = ?', id);
    this.sql.exec('DELETE FROM files WHERE room_id = ?', id);
    await this.discard(files);
    return existed;
  }

  /** 파일을 버릴 목록에 넣고 알람을 1초 뒤로 당김 (한 번에 많이 지우면 요청 한도를 넘으므로 나눠서) */
  private async discard(files: FileRow[]): Promise<void> {
    if (files.length === 0) return;
    for (const f of files) {
      this.sql.exec('INSERT OR IGNORE INTO trash (key) VALUES (?)', fileKey(f.room_id, f.id, f.owner ?? undefined));
    }
    const soon = Date.now() + 1000;
    const at = await this.ctx.storage.getAlarm();
    if (at === null || at > soon) await this.ctx.storage.setAlarm(soon);
  }

  private codeTaken(code: string): boolean {
    return this.sql.exec('SELECT 1 FROM rooms WHERE code = ?', code).toArray().length > 0;
  }

  private newCode(): string {
    for (;;) {
      const n = crypto.getRandomValues(new Uint32Array(1))[0] ?? 0;
      const code = String(1000 + (n % 9000));
      if (!isEasyCode(code) && !this.codeTaken(code)) return code;
    }
  }

  // ───────── 서버 설정 (짧은 주소 등) ─────────

  getSetting(k: string): string | null {
    return this.sql.exec<{ v: string }>('SELECT v FROM settings WHERE k = ?', k).toArray()[0]?.v ?? null;
  }

  /** null이면 지움 */
  setSetting(k: string, v: string | null): void {
    if (v === null) this.sql.exec('DELETE FROM settings WHERE k = ?', k);
    else this.sql.exec('INSERT INTO settings (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v', k, v);
  }

  // ───────── 입장·로그인 (무작위 대입 막기) ─────────

  tryJoin(code: string, ip: string): JoinResult {
    const key = `join:${ip}`;
    const okKey = `joinok:${ip}`;
    const oks = this.countSince(okKey, Date.now() - 6 * WINDOW);
    const limit = Math.min(JOIN_LIMIT_MAX, JOIN_LIMIT + JOIN_BONUS_PER_OK * oks);
    if (this.isLimited(key, limit)) return { ok: false, reason: 'limited' };
    const row = /^\d{4}$/.test(code)
      ? this.sql
          .exec<RoomRow>(`SELECT ${ROOM_COLS} FROM rooms WHERE code = ? AND archived_at IS NULL`, code)
          .toArray()[0]
      : undefined;
    if (!row) {
      this.record(key);
      return { ok: false, reason: 'bad_code' };
    }
    // 성공 기록은 최대치를 채울 만큼만 (그 이상은 쌓지 않음)
    if (JOIN_LIMIT + JOIN_BONUS_PER_OK * oks < JOIN_LIMIT_MAX) this.record(okKey);
    return { ok: true, room: toRoom(row) };
  }

  loginAllowed(ip: string): boolean {
    return !this.isLimited(`login:${ip}`, LOGIN_LIMIT);
  }

  loginFailed(ip: string): void {
    this.record(`login:${ip}`);
  }

  loginSucceeded(ip: string): void {
    this.sql.exec('DELETE FROM attempts WHERE k = ?', `login:${ip}`);
  }

  /** 연결 점검 요청: 너무 잦으면 막고, 아니면 기록 */
  checkAllowed(ip: string): boolean {
    const key = `check:${ip}`;
    if (this.isLimited(key, CHECK_LIMIT)) return false;
    this.record(key);
    return true;
  }

  private countSince(key: string, since: number): number {
    return this.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM attempts WHERE k = ? AND ts > ?', key, since).one()
      .n;
  }

  private isLimited(key: string, limit: number): boolean {
    return this.countSince(key, Date.now() - WINDOW) >= limit;
  }

  private record(key: string): void {
    const now = Date.now();
    this.sql.exec('INSERT INTO attempts (k, ts) VALUES (?, ?)', key, now);
    this.sql.exec('DELETE FROM attempts WHERE ts < ?', now - 6 * WINDOW);
  }

  // ───────── 파일 용량 장부 ─────────

  /** 올리는 중(하루가 안 지난 것)·올린 것·쓰는 것 모두 용량에 넣음 */
  private sumSize(where: string, ...args: (string | number)[]): number {
    return this.sql
      .exec<{ used: number }>(
        `SELECT COALESCE(SUM(size), 0) AS used FROM files WHERE (status <> 'pending' OR created_at > ?)${where}`,
        Date.now() - PENDING_TTL,
        ...args,
      )
      .one().used;
  }

  getUsage(): StorageUsage {
    return { used: this.sumSize(''), cap: storeOf(this.env).cap };
  }

  /** 올리기 전에 용량을 먼저 잡아 둠 (여러 파일을 동시에 올려도 상한을 넘지 않게) */
  async reserveFile(f: StoredFile): Promise<ReserveResult> {
    const room = this.getRoom(f.roomId);
    if (!room) return { ok: false, reason: 'no_room' };
    // 보관한 연수방에는 연수생이 더 보낼 수 없음
    if (f.owner && room.archivedAt) return { ok: false, reason: 'archived' };
    this.sql.exec("DELETE FROM files WHERE status = 'pending' AND created_at <= ?", Date.now() - PENDING_TTL);
    const usage = this.getUsage();
    if (usage.used + f.size > usage.cap) return { ok: false, reason: 'full' };
    if (f.owner) {
      const mine = this.sumSize(' AND room_id = ? AND owner = ?', f.roomId, f.owner);
      if (mine + f.size > SUB_MAX_BYTES_PER_TRAINEE) return { ok: false, reason: 'trainee_full' };
      const subs = this.sumSize(' AND room_id = ? AND owner IS NOT NULL', f.roomId);
      if (subs + f.size > SUB_MAX_BYTES_PER_ROOM) return { ok: false, reason: 'room_sub_full' };
    }
    this.sql.exec(
      "INSERT INTO files (id, room_id, name, type, size, status, created_at, owner) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)",
      f.id,
      f.roomId,
      f.name,
      f.type,
      f.size,
      Date.now(),
      f.owner ?? null,
    );
    // 올리고 끝내 쓰지 않은 파일을 나중에 정리하도록 예약
    if ((await this.ctx.storage.getAlarm()) === null) {
      await this.ctx.storage.setAlarm(Date.now() + CLEANUP_EVERY);
    }
    return { ok: true };
  }

  /** 다 올라간 파일 확정. 실제 크기가 예약과 다르면 거절 */
  finishFile(id: string, roomId: string, actualSize: number): StoredFile | null {
    const row = this.sql
      .exec<FileRow>("SELECT * FROM files WHERE id = ? AND room_id = ? AND status = 'pending'", id, roomId)
      .toArray()[0];
    if (!row || row.size !== actualSize) {
      this.sql.exec("DELETE FROM files WHERE id = ? AND status = 'pending'", id);
      return null;
    }
    this.sql.exec("UPDATE files SET status = 'done' WHERE id = ?", id);
    return toFile(row);
  }

  releaseFile(id: string): void {
    this.sql.exec("DELETE FROM files WHERE id = ? AND status = 'pending'", id);
  }

  /** 자료·제출 만들기 전 확인: 연수방이 있는지, 파일이 이 방에 올라와 있고 아직 안 쓰였는지 */
  lookup(roomId: string, fileIds: string[]): { room: RoomInfo | null; files: StoredFile[] } {
    const room = this.getRoom(roomId);
    if (!room || fileIds.length === 0) return { room, files: [] };
    const marks = fileIds.map(() => '?').join(', ');
    const files = this.sql
      .exec<FileRow>(
        `SELECT * FROM files WHERE room_id = ? AND status = 'done' AND id IN (${marks})`,
        roomId,
        ...fileIds,
      )
      .toArray()
      .map(toFile);
    return { room, files };
  }

  /** 파일 하나는 자료(또는 제출) 하나에만 쓰이게 표시 (지울 때 다른 것이 깨지지 않도록) */
  markUsed(fileIds: string[]): void {
    for (const id of fileIds) this.sql.exec("UPDATE files SET status = 'used' WHERE id = ?", id);
  }

  removeFiles(fileIds: string[]): void {
    for (const id of fileIds) this.sql.exec('DELETE FROM files WHERE id = ?', id);
  }

  /**
   * 예약 알람
   * ① 올리다 멈췄거나 올리고 끝내 쓰지 않은 파일을 버릴 목록에 넣어 용량을 돌려줌
   * ② 버릴 목록의 파일을 저장소에서 지움 (한 번에 TRASH_BATCH개씩, 남으면 1초 뒤 이어서)
   */
  async alarm(): Promise<void> {
    const cutoff = Date.now() - PENDING_TTL;
    const stale = this.sql
      .exec<FileRow>("SELECT * FROM files WHERE status IN ('pending', 'done') AND created_at <= ?", cutoff)
      .toArray();
    for (const f of stale) {
      this.sql.exec('INSERT OR IGNORE INTO trash (key) VALUES (?)', fileKey(f.room_id, f.id, f.owner ?? undefined));
      this.sql.exec('DELETE FROM files WHERE id = ?', f.id);
    }
    const batch = this.sql
      .exec<{ key: string }>('SELECT key FROM trash LIMIT ?', TRASH_BATCH)
      .toArray()
      .map((r) => r.key);
    if (batch.length > 0) {
      await storeOf(this.env).delete(batch);
      for (const key of batch) this.sql.exec('DELETE FROM trash WHERE key = ?', key);
    }
    const trashLeft = this.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM trash').one().n;
    const left = this.sql
      .exec<{ n: number }>("SELECT COUNT(*) AS n FROM files WHERE status IN ('pending', 'done')")
      .one().n;
    if (trashLeft > 0) await this.ctx.storage.setAlarm(Date.now() + 1000);
    else if (left > 0) await this.ctx.storage.setAlarm(Date.now() + CLEANUP_EVERY);
  }
}
