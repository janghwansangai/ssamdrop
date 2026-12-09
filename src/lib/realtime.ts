import { type Dispatch, useCallback, useEffect, useReducer } from 'react';
import type { Item, Member, Notice, Role, RoomPublic, ServerEvent, Submission } from '../../shared/types';
import { WS_CLOSE } from '../../shared/types';

// 연수방 실시간 연결.
// 끊기면 0.5초 → 1초 → 2초 … (최대 10초) 간격으로 자동 재연결하고,
// 다시 연결되면 서버가 보내는 전체 목록으로 화면을 맞춤 (그 사이 놓친 자료 없음).

export type ConnState = 'connecting' | 'open' | 'reconnecting';
export type EndReason = 'unauthorized' | 'room_closed';

/** 강사가 '열기 알림'을 보낸 링크 */
export interface LinkPush {
  item: Item;
  at: number;
}

export interface FeedState {
  items: Item[];
  loaded: boolean;
  /** 제출: 강사는 모두의 것, 연수생은 자기가 보낸 것 (오래된 것부터) */
  subs: Submission[];
  subsLoaded: boolean;
  push: LinkPush | null;
  /** 연수방 이름·실습 사이트·보관 여부 (강사가 바꾸면 바로 반영) */
  room: RoomPublic | null;
  /** 안내판 (강사가 고치는 대로 바뀜, 없으면 null) */
  notice: Notice | null;
  online: number;
  members: Member[];
  conn: ConnState;
  ended: EndReason | null;
}

type Action =
  | { type: 'snapshot'; items: Item[] }
  | { type: 'upsert'; item: Item }
  | { type: 'remove'; id: string }
  | { type: 'subs'; subs: Submission[] }
  | { type: 'sub:upsert'; sub: Submission }
  | { type: 'sub:remove'; id: string }
  | { type: 'push'; item: Item }
  | { type: 'clearPush' }
  | { type: 'room'; room: RoomPublic }
  | { type: 'notice'; notice: Notice | null }
  | { type: 'presence'; online: number; members?: Member[] }
  | { type: 'conn'; conn: ConnState }
  | { type: 'ended'; reason: EndReason };

const initial: FeedState = {
  items: [],
  loaded: false,
  subs: [],
  subsLoaded: false,
  push: null,
  room: null,
  notice: null,
  online: 0,
  members: [],
  conn: 'connecting',
  ended: null,
};

const byPos = (a: Item, b: Item) => a.pos - b.pos;
const byTime = (a: Submission, b: Submission) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1);

/** '확인함'·'공유됨'은 되돌아가지 않으므로, 늦게 도착한 옛 소식이 덮어쓰지 않게 합침 */
function mergeSub(old: Submission | undefined, sub: Submission): Submission {
  if (!old) return sub;
  return { ...sub, read: old.read || sub.read, sharedItemId: sub.sharedItemId ?? old.sharedItemId };
}

function reducer(s: FeedState, a: Action): FeedState {
  switch (a.type) {
    case 'snapshot':
      return { ...s, items: [...a.items].sort(byPos), loaded: true };
    case 'upsert': {
      const i = s.items.findIndex((x) => x.id === a.item.id);
      if (i >= 0 && s.items[i]!.updatedAt > a.item.updatedAt) return s;
      const items = i >= 0 ? s.items.map((x, j) => (j === i ? a.item : x)) : [...s.items, a.item];
      return { ...s, items: items.sort(byPos) };
    }
    case 'remove':
      return s.items.some((x) => x.id === a.id) ? { ...s, items: s.items.filter((x) => x.id !== a.id) } : s;
    case 'subs':
      return { ...s, subs: [...a.subs].sort(byTime), subsLoaded: true };
    case 'sub:upsert': {
      const i = s.subs.findIndex((x) => x.id === a.sub.id);
      if (i < 0) return { ...s, subs: [...s.subs, a.sub].sort(byTime) };
      const merged = mergeSub(s.subs[i], a.sub);
      return { ...s, subs: s.subs.map((x, j) => (j === i ? merged : x)) };
    }
    case 'sub:remove':
      return s.subs.some((x) => x.id === a.id) ? { ...s, subs: s.subs.filter((x) => x.id !== a.id) } : s;
    case 'push':
      return { ...s, push: { item: a.item, at: Date.now() } };
    case 'clearPush':
      return s.push ? { ...s, push: null } : s;
    case 'room':
      return { ...s, room: a.room };
    case 'notice':
      // 늦게 도착한 옛 소식이 새 내용을 덮어쓰지 않게
      if (a.notice && s.notice && s.notice.updatedAt > a.notice.updatedAt) return s;
      return { ...s, notice: a.notice };
    case 'presence':
      return { ...s, online: a.online, members: a.members ?? s.members };
    case 'conn':
      return s.conn === a.conn ? s : { ...s, conn: a.conn };
    case 'ended':
      return { ...s, ended: a.reason };
  }
}

const PING_EVERY = 25_000;
const PONG_TIMEOUT = 8_000;

class FeedSocket {
  private ws: WebSocket | null = null;
  private attempt = 0;
  private stopped = false;
  private retryTimer = 0;
  private pingTimer = 0;
  private pongTimer = 0;
  private pending: Item[] = [];
  private pendingSubs: Submission[] = [];

  constructor(
    private roomId: string,
    private role: Role,
    private dispatch: Dispatch<Action>,
  ) {}

  start(): void {
    window.addEventListener('online', this.wake);
    document.addEventListener('visibilitychange', this.onVisible);
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    window.clearTimeout(this.retryTimer);
    this.stopHeartbeat();
    window.removeEventListener('online', this.wake);
    document.removeEventListener('visibilitychange', this.onVisible);
    const ws = this.ws;
    this.ws = null;
    ws?.close(1000);
  }

  private connect = (): void => {
    if (this.stopped) return;
    window.clearTimeout(this.retryTimer);
    this.dispatch({ type: 'conn', conn: this.attempt === 0 ? 'connecting' : 'reconnecting' });
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/api/rooms/${this.roomId}/ws?as=${this.role}`);
    this.ws = ws;
    ws.onopen = () => {
      if (ws !== this.ws) return;
      this.attempt = 0;
      this.dispatch({ type: 'conn', conn: 'open' });
      this.startHeartbeat();
    };
    ws.onmessage = (ev: MessageEvent) => {
      if (ws === this.ws) this.onMessage(ev.data);
    };
    ws.onclose = (ev: CloseEvent) => this.onClose(ws, ev);
  };

  private onMessage(data: unknown): void {
    window.clearTimeout(this.pongTimer);
    if (typeof data !== 'string' || data === 'pong') return;
    let ev: ServerEvent;
    try {
      ev = JSON.parse(data) as ServerEvent;
    } catch {
      return;
    }
    switch (ev.t) {
      case 'hello':
        this.pending = [];
        this.pendingSubs = [];
        this.dispatch({ type: 'presence', online: ev.online, members: ev.members });
        if (ev.room) this.dispatch({ type: 'room', room: ev.room });
        // 끊긴 사이에 내렸을 수도 있으니 없으면 비움
        this.dispatch({ type: 'notice', notice: ev.notice ?? null });
        break;
      case 'items':
        this.pending.push(...ev.items);
        if (ev.done) {
          this.dispatch({ type: 'snapshot', items: this.pending });
          this.pending = [];
        }
        break;
      case 'item:add':
      case 'item:update':
        this.dispatch({ type: 'upsert', item: ev.item });
        break;
      case 'item:remove':
        this.dispatch({ type: 'remove', id: ev.id });
        break;
      case 'subs':
        this.pendingSubs.push(...ev.subs);
        if (ev.done) {
          this.dispatch({ type: 'subs', subs: this.pendingSubs });
          this.pendingSubs = [];
        }
        break;
      case 'sub:add':
      case 'sub:update':
        this.dispatch({ type: 'sub:upsert', sub: ev.sub });
        break;
      case 'sub:remove':
        this.dispatch({ type: 'sub:remove', id: ev.id });
        break;
      case 'link:push':
        this.dispatch({ type: 'push', item: ev.item });
        break;
      case 'presence':
        this.dispatch({ type: 'presence', online: ev.online, members: ev.members });
        break;
      case 'room:update':
        this.dispatch({ type: 'room', room: ev.room });
        break;
      case 'notice':
        this.dispatch({ type: 'notice', notice: ev.notice });
        break;
      case 'room:closed':
        this.end('room_closed');
        break;
    }
  }

  private onClose(ws: WebSocket, ev: CloseEvent): void {
    if (ws !== this.ws) return;
    this.ws = null;
    this.stopHeartbeat();
    if (this.stopped) return;
    if (ev.code === WS_CLOSE.unauthorized) return this.end('unauthorized');
    if (ev.code === WS_CLOSE.roomClosed) return this.end('room_closed');
    this.scheduleReconnect();
  }

  private scheduleReconnect(delay?: number): void {
    this.dispatch({ type: 'conn', conn: 'reconnecting' });
    const wait = delay ?? Math.min(10_000, 500 * 2 ** this.attempt) * (0.7 + Math.random() * 0.6);
    this.attempt++;
    window.clearTimeout(this.retryTimer);
    this.retryTimer = window.setTimeout(this.connect, wait);
  }

  /** 응답이 없는 연결은 버리고 바로 새로 연결 */
  private dropAndReconnect(): void {
    const dead = this.ws;
    this.ws = null;
    this.stopHeartbeat();
    try {
      dead?.close(4000, 'timeout');
    } catch {
      // 무시
    }
    if (!this.stopped) this.scheduleReconnect(0);
  }

  private end(reason: EndReason): void {
    this.stopped = true;
    this.stopHeartbeat();
    window.clearTimeout(this.retryTimer);
    const ws = this.ws;
    this.ws = null;
    ws?.close(1000);
    this.dispatch({ type: 'ended', reason });
  }

  private ping = (timeout = PONG_TIMEOUT): void => {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send('ping');
    window.clearTimeout(this.pongTimer);
    this.pongTimer = window.setTimeout(() => {
      if (ws === this.ws) this.dropAndReconnect();
    }, timeout);
  };

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.pingTimer = window.setInterval(() => this.ping(), PING_EVERY);
  }

  private stopHeartbeat(): void {
    window.clearInterval(this.pingTimer);
    window.clearTimeout(this.pongTimer);
  }

  /** 인터넷이 다시 연결됐거나 노트북을 다시 열었을 때 */
  private wake = (): void => {
    if (this.stopped) return;
    if (!this.ws) {
      this.attempt = 0;
      this.connect();
    } else if (this.ws.readyState === WebSocket.OPEN) {
      this.ping(4_000);
    }
  };

  private onVisible = (): void => {
    if (document.visibilityState === 'visible') this.wake();
  };
}

export function useRoomFeed(roomId: string, role: Role) {
  const [state, dispatch] = useReducer(reducer, initial);

  useEffect(() => {
    const socket = new FeedSocket(roomId, role, dispatch);
    socket.start();
    return () => socket.stop();
  }, [roomId, role]);

  /** 내가 방금 만든 자료를 실시간 소식보다 먼저 화면에 반영 */
  const upsert = useCallback((item: Item) => dispatch({ type: 'upsert', item }), []);
  const remove = useCallback((id: string) => dispatch({ type: 'remove', id }), []);
  const upsertSub = useCallback((sub: Submission) => dispatch({ type: 'sub:upsert', sub }), []);
  const removeSub = useCallback((id: string) => dispatch({ type: 'sub:remove', id }), []);
  const clearPush = useCallback(() => dispatch({ type: 'clearPush' }), []);
  /** 강사가 방금 저장한 안내판을 바로 반영 */
  const setNotice = useCallback((notice: Notice | null) => dispatch({ type: 'notice', notice }), []);

  return { ...state, upsert, remove, upsertSub, removeSub, clearPush, setNotice };
}
