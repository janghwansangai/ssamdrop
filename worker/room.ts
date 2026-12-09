import { DurableObject } from 'cloudflare:workers';
import { MAX_ITEMS_PER_ROOM, SUB_MAX_PER_ROOM, SUB_MAX_PER_TRAINEE, SUB_PER_MINUTE } from '../shared/limits';
import type {
  CopyPlanItem,
  Item,
  ItemKind,
  Member,
  Notice,
  Role,
  RoomPublic,
  ServerEvent,
  Submission,
  SubmissionKind,
} from '../shared/types';
import { randomId } from './util';

// 연수방 하나 = Durable Object 하나.
// 자료 목록과 연수생 제출을 SQLite에 보관하고, 접속한 화면에 WebSocket으로 즉시 알림.
// Hibernation API를 써서 아무 일이 없을 때는 잠들어 무료 사용량을 아낌.

type ItemRow = {
  id: string;
  kind: string;
  data: string;
  pos: number;
  pinned: number;
  hidden: number;
  created_at: number;
  updated_at: number;
};

type SubRow = {
  id: string;
  client_id: string;
  nickname: string;
  kind: string;
  data: string;
  read: number;
  shared_item_id: string | null;
  created_at: number;
};

export type ItemData = Pick<Item, 'text' | 'url' | 'title' | 'file' | 'preview' | 'width' | 'height' | 'from'>;
export type SubData = Pick<Submission, 'text' | 'url' | 'file' | 'preview' | 'width' | 'height'>;

export type EditResult = Item | { error: 'not_found' | 'empty_text' | 'no_title' };
export type MoveResult = Item | { error: 'not_found' | 'bad_target' };

/** 연수방 복제로 들여오는 자료 */
export interface ImportItem {
  kind: ItemKind;
  data: ItemData;
  pinned: boolean;
  hidden: boolean;
}
export type AddSubResult = Submission | { error: 'closed' | 'too_many' | 'room_full' | 'too_fast' };

interface Attachment {
  role: Role;
  clientId: string;
  nickname: string;
  since: number;
}

/** 접속 직후 보내는 목록을 이 크기(글자 수)마다 나눠 보냄 */
const CHUNK_CHARS = 200_000;

/** 제목을 쓸 수 있는 자료 / 설명(text)을 쓸 수 있는 자료 */
const TITLE_KINDS = new Set(['link', 'divider']);
const TEXT_KINDS = new Set(['text', 'link', 'file', 'image', 'video']);

function toItem(r: ItemRow): Item {
  const data = JSON.parse(r.data) as ItemData;
  return {
    id: r.id,
    kind: r.kind as ItemKind,
    ...data,
    pinned: r.pinned === 1,
    hidden: r.hidden === 1,
    pos: r.pos,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function toSub(r: SubRow): Submission {
  const data = JSON.parse(r.data) as SubData;
  const sub: Submission = {
    id: r.id,
    clientId: r.client_id,
    nickname: r.nickname,
    kind: r.kind as SubmissionKind,
    ...data,
    read: r.read === 1,
    createdAt: r.created_at,
  };
  if (r.shared_item_id) sub.sharedItemId = r.shared_item_id;
  return sub;
}

/** 연수생 한 명의 연결만 고르는 꼬리표 */
const clientTag = (clientId: string) => `c:${clientId}`;

export class Room extends DurableObject<Env> {
  private sql: SqlStorage;
  private closed = false;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS items (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, data TEXT NOT NULL, pos REAL NOT NULL,
        pinned INTEGER NOT NULL DEFAULT 0, hidden INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS items_pos ON items(pos);
      CREATE TABLE IF NOT EXISTS subs (
        id TEXT PRIMARY KEY, client_id TEXT NOT NULL, nickname TEXT NOT NULL, kind TEXT NOT NULL,
        data TEXT NOT NULL, read INTEGER NOT NULL DEFAULT 0, shared_item_id TEXT, created_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS subs_client ON subs(client_id, created_at);
      CREATE INDEX IF NOT EXISTS subs_time ON subs(created_at);
      CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
    `);
    // 화면이 25초마다 보내는 'ping'에는 잠을 깨지 않고 자동으로 'pong' 응답
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  // ───────── 실시간 연결 ─────────

  async fetch(req: Request): Promise<Response> {
    if (this.closed) return new Response('closed', { status: 410 });
    if (req.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('websocket only', { status: 426 });
    }
    const role: Role = req.headers.get('X-SD-Role') === 'admin' ? 'admin' : 'trainee';
    let nickname = '';
    try {
      nickname = decodeURIComponent(req.headers.get('X-SD-Nick') ?? '');
    } catch {
      nickname = '';
    }
    const attachment: Attachment = {
      role,
      clientId: req.headers.get('X-SD-Client') ?? '',
      nickname,
      since: Date.now(),
    };

    const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket];
    this.ctx.acceptWebSocket(server, [role, clientTag(attachment.clientId)]);
    server.serializeAttachment(attachment);
    this.sendSnapshot(server, attachment);
    this.broadcastPresence();
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    // 화면 → 서버 메시지는 쓰지 않음('ping'은 자동 응답). 비정상적으로 크면 연결을 끊음
    const size = typeof message === 'string' ? message.length : message.byteLength;
    if (size > 1024) ws.close(1009, 'too big');
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    try {
      ws.close(1000, 'bye');
    } catch {
      // 이미 닫힘
    }
    this.broadcastPresence(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.broadcastPresence(ws);
  }

  private sendSnapshot(ws: WebSocket, who: Attachment): void {
    const admin = who.role === 'admin';
    const presence = this.presence();
    this.send(ws, {
      t: 'hello',
      role: who.role,
      online: presence.members.length,
      members: admin ? presence.members : undefined,
      room: this.roomInfo(),
      notice: this.noticeInfo() ?? undefined,
    });
    this.sendChunked(ws, this.listItems(admin), (items, done) => ({ t: 'items', items, done }));
    this.sendChunked(ws, this.listSubs(admin ? undefined : who.clientId), (subs, done) => ({ t: 'subs', subs, done }));
  }

  /** 긴 목록은 여러 메시지로 나눠 보냄 (마지막에 done: true) */
  private sendChunked<T>(ws: WebSocket, list: T[], make: (batch: T[], done: boolean) => ServerEvent): void {
    let batch: T[] = [];
    let size = 0;
    for (const x of list) {
      const len = JSON.stringify(x).length;
      if (batch.length > 0 && size + len > CHUNK_CHARS) {
        this.send(ws, make(batch, false));
        batch = [];
        size = 0;
      }
      batch.push(x);
      size += len;
    }
    this.send(ws, make(batch, true));
  }

  private send(ws: WebSocket, event: ServerEvent): void {
    try {
      ws.send(JSON.stringify(event));
    } catch {
      // 끊긴 연결은 무시
    }
  }

  /** to: 'admin' | 'trainee' | 연수생 꼬리표(c:ID) — 비우면 모두에게 */
  private broadcast(event: ServerEvent, to?: string, exclude?: WebSocket): void {
    const msg = JSON.stringify(event);
    for (const ws of this.ctx.getWebSockets(to)) {
      if (ws === exclude) continue;
      try {
        ws.send(msg);
      } catch {
        // 끊긴 연결은 무시
      }
    }
  }

  /** 자료가 바뀌면 강사에게, 보낸 자료라면 연수생에게도 */
  private broadcastItemUpdate(item: Item): void {
    this.broadcast({ t: 'item:update', item }, 'admin');
    if (!item.hidden) this.broadcast({ t: 'item:update', item }, 'trainee');
  }

  /** 제출 소식은 강사와 보낸 연수생에게만 */
  private broadcastSub(event: ServerEvent, clientId: string): void {
    this.broadcast(event, 'admin');
    this.broadcast(event, clientTag(clientId));
  }

  /** 접속 중인 연수생 (같은 브라우저의 탭 여러 개는 한 명으로) */
  private presence(exclude?: WebSocket): { members: Member[] } {
    const byClient = new Map<string, Member>();
    for (const ws of this.ctx.getWebSockets('trainee')) {
      if (ws === exclude) continue;
      const a = ws.deserializeAttachment() as Attachment | null;
      if (!a) continue;
      const prev = byClient.get(a.clientId);
      if (!prev || a.since > prev.since) {
        byClient.set(a.clientId, { clientId: a.clientId, nickname: a.nickname, since: a.since });
      }
    }
    return { members: [...byClient.values()].sort((x, y) => x.since - y.since) };
  }

  /** 지금 접속한 연수생 수 (서버를 새 버전으로 바꾸기 전에 확인) */
  liveCount(): number {
    return this.presence().members.length;
  }

  private broadcastPresence(exclude?: WebSocket): void {
    const { members } = this.presence(exclude);
    this.broadcast({ t: 'presence', online: members.length, members }, 'admin', exclude);
    this.broadcast({ t: 'presence', online: members.length }, 'trainee', exclude);
  }

  // ───────── 연수방 정보 (이름·실습 사이트·보관 여부) ─────────

  private roomInfo(): RoomPublic | undefined {
    const row = this.sql.exec<{ v: string }>("SELECT v FROM meta WHERE k = 'room'").toArray()[0];
    if (!row) return undefined;
    try {
      return JSON.parse(row.v) as RoomPublic;
    } catch {
      return undefined;
    }
  }

  /** 강사가 연수방 정보를 바꾸면 접속한 모두에게 알림 (다시 연결할 때도 hello로 받음) */
  roomUpdated(room: RoomPublic): void {
    if (this.closed) return;
    this.sql.exec("INSERT OR REPLACE INTO meta (k, v) VALUES ('room', ?)", JSON.stringify(room));
    this.broadcast({ t: 'room:update', room });
  }

  // ───────── 안내판 (강사가 고치는 대로 모두에게) ─────────

  private noticeInfo(): Notice | null {
    const row = this.sql.exec<{ v: string }>("SELECT v FROM meta WHERE k = 'notice'").toArray()[0];
    if (!row) return null;
    try {
      return JSON.parse(row.v) as Notice;
    } catch {
      return null;
    }
  }

  getNotice(): Notice | null {
    return this.closed ? null : this.noticeInfo();
  }

  /** 빈 글이면 안내판을 내림 */
  setNotice(text: string): { notice: Notice | null } | { error: 'closed' } {
    if (this.closed) return { error: 'closed' };
    if (!text) {
      this.sql.exec("DELETE FROM meta WHERE k = 'notice'");
      this.broadcast({ t: 'notice', notice: null });
      return { notice: null };
    }
    const notice: Notice = { text, updatedAt: Date.now() };
    this.sql.exec("INSERT OR REPLACE INTO meta (k, v) VALUES ('notice', ?)", JSON.stringify(notice));
    this.broadcast({ t: 'notice', notice });
    return { notice };
  }

  // ───────── 자료 (Worker가 관리자 확인 뒤 호출) ─────────

  private listItems(includeHidden: boolean): Item[] {
    const query = includeHidden
      ? 'SELECT * FROM items ORDER BY pos'
      : 'SELECT * FROM items WHERE hidden = 0 ORDER BY pos';
    return this.sql.exec<ItemRow>(query).toArray().map(toItem);
  }

  private getRow(id: string): ItemRow | undefined {
    return this.sql.exec<ItemRow>('SELECT * FROM items WHERE id = ?', id).toArray()[0];
  }

  private nextPos(): number {
    return this.sql.exec<{ p: number }>('SELECT COALESCE(MAX(pos), 0) + 1 AS p FROM items').one().p;
  }

  addItem(kind: ItemKind, data: ItemData, hidden: boolean): Item | { error: 'full' | 'closed' } {
    if (this.closed) return { error: 'closed' };
    const count = this.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM items').one().n;
    if (count >= MAX_ITEMS_PER_ROOM) return { error: 'full' };
    const now = Date.now();
    const row: ItemRow = {
      id: randomId(12),
      kind,
      data: JSON.stringify(data),
      pos: this.nextPos(),
      pinned: 0,
      hidden: hidden ? 1 : 0,
      created_at: now,
      updated_at: now,
    };
    this.sql.exec(
      'INSERT INTO items (id, kind, data, pos, pinned, hidden, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      row.id,
      row.kind,
      row.data,
      row.pos,
      row.pinned,
      row.hidden,
      row.created_at,
      row.updated_at,
    );
    const item = toItem(row);
    this.broadcast({ t: 'item:add', item }, hidden ? 'admin' : undefined);
    return item;
  }

  updateItem(id: string, patch: { pinned?: boolean; hidden?: boolean }): Item | null {
    if (this.closed) return null;
    const row = this.getRow(id);
    if (!row) return null;
    const before = toItem(row);
    const now = Date.now();
    const item: Item = {
      ...before,
      pinned: patch.pinned ?? before.pinned,
      hidden: patch.hidden ?? before.hidden,
      updatedAt: now,
    };
    const revealed = before.hidden && !item.hidden;
    if (revealed) {
      // '보낼 준비'에 있던 자료는 보내는 순간 맨 아래(가장 최근)로
      item.pos = this.nextPos();
      item.createdAt = now;
    }
    this.sql.exec(
      'UPDATE items SET pinned = ?, hidden = ?, pos = ?, created_at = ?, updated_at = ? WHERE id = ?',
      item.pinned ? 1 : 0,
      item.hidden ? 1 : 0,
      item.pos,
      item.createdAt,
      item.updatedAt,
      id,
    );
    this.broadcast({ t: 'item:update', item }, 'admin');
    if (revealed) this.broadcast({ t: 'item:add', item }, 'trainee');
    else if (item.hidden && !before.hidden) this.broadcast({ t: 'item:remove', id }, 'trainee');
    else if (!item.hidden) this.broadcast({ t: 'item:update', item }, 'trainee');
    return item;
  }

  /** 글·제목 고치기 (undefined: 그대로, '': 지우기) */
  editItem(id: string, patch: { text?: string; title?: string }): EditResult {
    if (this.closed) return { error: 'not_found' };
    const row = this.getRow(id);
    if (!row) return { error: 'not_found' };
    const data = JSON.parse(row.data) as ItemData;
    if (patch.text !== undefined) {
      if (!TEXT_KINDS.has(row.kind)) return { error: 'no_title' };
      if (patch.text) data.text = patch.text;
      else if (row.kind === 'text') return { error: 'empty_text' };
      else delete data.text;
    }
    if (patch.title !== undefined) {
      if (!TITLE_KINDS.has(row.kind)) return { error: 'no_title' };
      if (patch.title) data.title = patch.title;
      else delete data.title;
    }
    const now = Date.now();
    const next: ItemRow = { ...row, data: JSON.stringify(data), updated_at: now };
    this.sql.exec('UPDATE items SET data = ?, updated_at = ? WHERE id = ?', next.data, now, id);
    const item = toItem(next);
    this.broadcastItemUpdate(item);
    return item;
  }

  /** 순서 바꾸기 (보낸 자료끼리, 준비함 자료끼리): 한 칸 위·아래는 이웃과 자리를 바꾸고, 맨 위·맨 아래는 그 끝으로 */
  moveItem(id: string, dir: 'up' | 'down' | 'top' | 'bottom'): Item | null {
    if (this.closed) return null;
    const row = this.getRow(id);
    if (!row) return null;
    if (dir === 'top' || dir === 'bottom') {
      const edge = this.sql
        .exec<{ p: number | null }>(
          dir === 'top'
            ? 'SELECT MIN(pos) AS p FROM items WHERE hidden = ? AND id != ?'
            : 'SELECT MAX(pos) AS p FROM items WHERE hidden = ? AND id != ?',
          row.hidden,
          id,
        )
        .one().p;
      // 혼자이거나 이미 그 끝이면 그대로
      if (edge === null || (dir === 'top' ? row.pos < edge : row.pos > edge)) return toItem(row);
      return this.setPos(row, dir === 'top' ? edge - 1 : edge + 1);
    }
    const other = this.sql
      .exec<ItemRow>(
        dir === 'up'
          ? 'SELECT * FROM items WHERE hidden = ? AND pos < ? ORDER BY pos DESC LIMIT 1'
          : 'SELECT * FROM items WHERE hidden = ? AND pos > ? ORDER BY pos ASC LIMIT 1',
        row.hidden,
        row.pos,
      )
      .toArray()[0];
    if (!other) return toItem(row);
    const now = Date.now();
    this.sql.exec('UPDATE items SET pos = ?, updated_at = ? WHERE id = ?', other.pos, now, row.id);
    this.sql.exec('UPDATE items SET pos = ?, updated_at = ? WHERE id = ?', row.pos, now, other.id);
    const moved = toItem({ ...row, pos: other.pos, updated_at: now });
    this.broadcastItemUpdate(moved);
    this.broadcastItemUpdate(toItem({ ...other, pos: row.pos, updated_at: now }));
    return moved;
  }

  /** 끌어 놓기: beforeId 자료 바로 위로 (같은 목록 안에서만). 두 자료 사이 값으로 자기 자리만 바꾼다 */
  moveBefore(id: string, beforeId: string): MoveResult {
    if (this.closed) return { error: 'not_found' };
    const row = this.getRow(id);
    if (!row) return { error: 'not_found' };
    if (beforeId === id) return toItem(row);
    let target = this.getRow(beforeId);
    if (!target || target.hidden !== row.hidden) return { error: 'bad_target' };
    const prevOf = (t: ItemRow) =>
      this.sql
        .exec<{ pos: number }>('SELECT pos FROM items WHERE hidden = ? AND pos < ? AND id != ? ORDER BY pos DESC LIMIT 1', row.hidden, t.pos, id)
        .toArray()[0]?.pos;
    let prev = prevOf(target);
    // 이미 그 자리
    if (row.pos < target.pos && (prev === undefined || prev < row.pos)) return toItem(row);
    if (prev !== undefined && target.pos - prev < 1e-6) {
      // 같은 곳에 여러 번 끼워 넣어 사이 값이 너무 촘촘해지면 번호를 1, 2, 3…으로 다시 매김 (드묾)
      this.renumber();
      target = this.getRow(beforeId)!;
      prev = prevOf(target);
    }
    const fresh = this.getRow(id)!;
    return this.setPos(fresh, prev === undefined ? target.pos - 1 : (prev + target.pos) / 2);
  }

  private setPos(row: ItemRow, pos: number): Item {
    const now = Date.now();
    this.sql.exec('UPDATE items SET pos = ?, updated_at = ? WHERE id = ?', pos, now, row.id);
    const item = toItem({ ...row, pos, updated_at: now });
    this.broadcastItemUpdate(item);
    return item;
  }

  /** 순서는 그대로 두고 pos를 1부터 다시 매김 (바뀐 자료만 알림) */
  private renumber(): void {
    const rows = this.sql.exec<ItemRow>('SELECT * FROM items ORDER BY pos').toArray();
    const now = Date.now();
    rows.forEach((r, i) => {
      if (r.pos === i + 1) return;
      this.sql.exec('UPDATE items SET pos = ?, updated_at = ? WHERE id = ?', i + 1, now, r.id);
      this.broadcastItemUpdate(toItem({ ...r, pos: i + 1, updated_at: now }));
    });
  }

  /** 링크 '열기 알림': 연수생 화면에 새 탭 열기 알림창을 띄움 */
  pushLink(id: string): Item | null {
    if (this.closed) return null;
    const row = this.getRow(id);
    if (!row || row.kind !== 'link' || row.hidden === 1) return null;
    const item = toItem(row);
    this.broadcast({ t: 'link:push', item }, 'trainee');
    return item;
  }

  getItem(id: string): Item | null {
    const row = this.getRow(id);
    return row ? toItem(row) : null;
  }

  /** 연수방 복제: 복사할 수 있는 자료 목록 (순서대로, 보낼 준비 포함) */
  copyPlan(): CopyPlanItem[] {
    return this.listItems(true).map((item) => ({
      id: item.id,
      kind: item.kind,
      bytes: (item.file?.size ?? 0) + (item.preview?.size ?? 0),
      shared: item.from !== undefined,
    }));
  }

  /** 연수방 복제: 고른 자료를 고른 순서대로 (없어진 것은 건너뜀) */
  getItems(ids: string[]): Item[] {
    const out: Item[] = [];
    for (const id of ids) {
      const row = this.getRow(id);
      if (row) out.push(toItem(row));
    }
    return out;
  }

  /** 연수방 복제: 자료를 순서대로 맨 아래에 붙임 */
  importItems(list: ImportItem[]): Item[] | { error: 'full' | 'closed' } {
    if (this.closed) return { error: 'closed' };
    const count = this.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM items').one().n;
    if (count + list.length > MAX_ITEMS_PER_ROOM) return { error: 'full' };
    const now = Date.now();
    const added: Item[] = [];
    for (const x of list) {
      const row: ItemRow = {
        id: randomId(12),
        kind: x.kind,
        data: JSON.stringify(x.data),
        pos: this.nextPos(),
        pinned: x.pinned ? 1 : 0,
        hidden: x.hidden ? 1 : 0,
        created_at: now,
        updated_at: now,
      };
      this.sql.exec(
        'INSERT INTO items (id, kind, data, pos, pinned, hidden, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        row.id,
        row.kind,
        row.data,
        row.pos,
        row.pinned,
        row.hidden,
        row.created_at,
        row.updated_at,
      );
      const item = toItem(row);
      this.broadcast({ t: 'item:add', item }, x.hidden ? 'admin' : undefined);
      added.push(item);
    }
    return added;
  }

  deleteItem(id: string): Item | null {
    if (this.closed) return null;
    const row = this.getRow(id);
    if (!row) return null;
    this.sql.exec('DELETE FROM items WHERE id = ?', id);
    this.broadcast({ t: 'item:remove', id }, row.hidden ? 'admin' : undefined);
    return toItem(row);
  }

  // ───────── 연수생 제출 (Worker가 입장·강사 확인 뒤 호출) ─────────

  private listSubs(clientId?: string): Submission[] {
    const rows = clientId
      ? this.sql.exec<SubRow>('SELECT * FROM subs WHERE client_id = ? ORDER BY created_at', clientId)
      : this.sql.exec<SubRow>('SELECT * FROM subs ORDER BY created_at');
    return rows.toArray().map(toSub);
  }

  private getSubRow(id: string): SubRow | undefined {
    return this.sql.exec<SubRow>('SELECT * FROM subs WHERE id = ?', id).toArray()[0];
  }

  private count(query: string, ...args: (string | number)[]): number {
    return this.sql.exec<{ n: number }>(query, ...args).one().n;
  }

  addSubmission(clientId: string, nickname: string, kind: SubmissionKind, data: SubData): AddSubResult {
    if (this.closed) return { error: 'closed' };
    if (this.count('SELECT COUNT(*) AS n FROM subs WHERE client_id = ?', clientId) >= SUB_MAX_PER_TRAINEE) {
      return { error: 'too_many' };
    }
    if (this.count('SELECT COUNT(*) AS n FROM subs') >= SUB_MAX_PER_ROOM) return { error: 'room_full' };
    const now = Date.now();
    const recent = this.count(
      'SELECT COUNT(*) AS n FROM subs WHERE client_id = ? AND created_at > ?',
      clientId,
      now - 60_000,
    );
    if (recent >= SUB_PER_MINUTE) return { error: 'too_fast' };
    const row: SubRow = {
      id: randomId(12),
      client_id: clientId,
      nickname,
      kind,
      data: JSON.stringify(data),
      read: 0,
      shared_item_id: null,
      created_at: now,
    };
    this.sql.exec(
      'INSERT INTO subs (id, client_id, nickname, kind, data, read, shared_item_id, created_at) VALUES (?, ?, ?, ?, ?, 0, NULL, ?)',
      row.id,
      row.client_id,
      row.nickname,
      row.kind,
      row.data,
      row.created_at,
    );
    const sub = toSub(row);
    this.broadcastSub({ t: 'sub:add', sub }, clientId);
    return sub;
  }

  getSubmission(id: string): Submission | null {
    const row = this.getSubRow(id);
    return row ? toSub(row) : null;
  }

  /** 강사가 확인함 → 보낸 연수생 화면에 '강사님 확인' 표시 */
  markSubsRead(ids: string[]): number {
    let changed = 0;
    for (const id of ids) {
      const row = this.getSubRow(id);
      if (!row || row.read === 1) continue;
      this.sql.exec('UPDATE subs SET read = 1 WHERE id = ?', id);
      this.broadcastSub({ t: 'sub:update', sub: toSub({ ...row, read: 1 }) }, row.client_id);
      changed++;
    }
    return changed;
  }

  markShared(id: string, itemId: string): Submission | null {
    const row = this.getSubRow(id);
    if (!row) return null;
    this.sql.exec('UPDATE subs SET shared_item_id = ?, read = 1 WHERE id = ?', itemId, id);
    const sub = toSub({ ...row, shared_item_id: itemId, read: 1 });
    this.broadcastSub({ t: 'sub:update', sub }, row.client_id);
    return sub;
  }

  /** owner를 주면 그 연수생이 보낸 것만 지울 수 있음 */
  deleteSubmission(id: string, owner?: string): Submission | null {
    const row = this.getSubRow(id);
    if (!row || (owner !== undefined && row.client_id !== owner)) return null;
    this.sql.exec('DELETE FROM subs WHERE id = ?', id);
    this.broadcastSub({ t: 'sub:remove', id }, row.client_id);
    return toSub(row);
  }

  /** 연수방 삭제: 접속자에게 알리고 연결을 끊은 뒤 저장 내용을 모두 지움 */
  async destroy(): Promise<void> {
    this.broadcast({ t: 'room:closed' });
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.close(4404, 'room closed');
      } catch {
        // 이미 닫힘
      }
    }
    this.closed = true;
    await this.ctx.storage.deleteAll();
  }
}
