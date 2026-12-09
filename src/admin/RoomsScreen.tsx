import {
  Archive,
  ArchiveRestore,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CopyPlus,
  Ellipsis,
  Gauge,
  HardDrive,
  LogOut,
  Plus,
  Presentation,
  Settings,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { MAX_ROOM_NAME } from '../../shared/limits';
import type { AdminOverview, RoomInfo, ServerSettings, StorageUsage } from '../../shared/types';
import { DesktopAppButton } from '../components/DesktopApp';
import { useToast } from '../components/Toaster';
import { ConfirmButton, Logo, usePopover } from '../components/ui';
import { api, errorMessage, isUnauthorized } from '../lib/api';
import { isNewer } from '../lib/desktopApp';
import { cls, formatBytes, formatDate } from '../lib/format';
import { DuplicateDialog } from './DuplicateDialog';
import { AddressShow } from './panels';
import { ServerDialog } from './ServerDialog';

export function StorageBar({ usage }: { usage: StorageUsage }) {
  const ratio = usage.cap > 0 ? usage.used / usage.cap : 0;
  const level = ratio >= 0.95 ? 'danger' : ratio >= 0.8 ? 'warn' : 'ok';
  return (
    <div className={cls('storage', `is-${level}`)}>
      <div className="storage-top">
        <HardDrive size={16} />
        <span>저장 공간</span>
        <b>
          {formatBytes(usage.used)} / {formatBytes(usage.cap)}
        </b>
      </div>
      <div className="progress">
        <span style={{ width: `${Math.max(1, Math.min(100, ratio * 100))}%` }} />
      </div>
      <p className="storage-note">
        Cloudflare 무료 범위 안에서만 쓰도록 {formatBytes(usage.cap)}에서 막혀요. 지난 연수방을 지우면 공간이 돌아와요.
      </p>
    </div>
  );
}

export function RoomsScreen({ navigate, onAuthLost }: { navigate: (to: string) => void; onAuthLost: () => void }) {
  const toast = useToast();
  const [data, setData] = useState<AdminOverview | null>(null);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dup, setDup] = useState<RoomInfo | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  /** 접속 주소 크게 보기 */
  const [showAddress, setShowAddress] = useState(false);
  /** ⚙ 서버 설정 (짧은 주소·새 버전 안내) */
  const [showServer, setShowServer] = useState(false);
  const [server, setServer] = useState<ServerSettings | null>(null);

  const load = useCallback(() => {
    api<AdminOverview>('/api/admin/rooms')
      .then(setData)
      .catch((e: unknown) => (isUnauthorized(e) ? onAuthLost() : toast(errorMessage(e), 'error')));
  }, [onAuthLost, toast]);

  useEffect(() => {
    load();
  }, [load]);

  // 새 버전이 나왔는지 (사이드바 프로그램 없이 브라우저만 쓰는 선생님도 알 수 있게)
  useEffect(() => {
    api<ServerSettings>('/api/admin/settings')
      .then(setServer)
      .catch(() => undefined);
  }, []);
  const update = server?.latest && isNewer(server.latest, server.version) ? server.latest : null;

  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const { room } = await api<{ room: RoomInfo }>('/api/admin/rooms', {
        method: 'POST',
        body: { name: name.trim(), code: code || undefined },
      });
      navigate(`/admin/r/${room.id}`);
    } catch (err) {
      if (isUnauthorized(err)) onAuthLost();
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  const logout = async () => {
    await api('/api/admin/logout', { method: 'POST' }).catch(() => undefined);
    onAuthLost();
  };

  const fail = (e: unknown) => (isUnauthorized(e) ? onAuthLost() : toast(errorMessage(e), 'error'));

  const archive = async (room: RoomInfo) => {
    try {
      await api(`/api/admin/rooms/${room.id}/archive`, { method: 'POST' });
      toast(`‘${room.name}’을 보관했어요. 입장코드 ${room.code}가 풀렸어요.`, 'success');
      load();
    } catch (e) {
      fail(e);
    }
  };

  const restore = async (room: RoomInfo) => {
    try {
      const res = await api<{ room: RoomInfo; sameCode: boolean }>(`/api/admin/rooms/${room.id}/restore`, {
        method: 'POST',
      });
      toast(
        res.sameCode
          ? `다시 열었어요. 입장코드 ${res.room.code} 그대로예요.`
          : `다시 열었어요. 예전 코드를 다른 연수방이 써서 새 입장코드 ${res.room.code}를 받았어요.`,
        'success',
      );
      load();
    } catch (e) {
      fail(e);
    }
  };

  const remove = async (room: RoomInfo) => {
    try {
      await api(`/api/admin/rooms/${room.id}`, { method: 'DELETE' });
      toast(`‘${room.name}’을 삭제했어요.`, 'success');
      load();
    } catch (e) {
      fail(e);
    }
  };

  const active = data?.rooms.filter((r) => !r.archivedAt) ?? [];
  const archived = data?.rooms.filter((r) => r.archivedAt) ?? [];

  return (
    <div className="app admin">
      <header className="topbar">
        <div className="topbar-inner">
          <Logo size={26} />
          <span className="topbar-badge">강사</span>
          <span className="spacer" />
          <button
            type="button"
            className="btn btn-sm btn-soft address-btn"
            onClick={() => setShowAddress(true)}
            title="연수생이 들어올 주소를 화면에 크게 띄워요"
          >
            <Presentation size={15} />
            <span className="address-btn-label">접속 주소 크게</span>
          </button>
          <a className="btn btn-sm btn-ghost" href="/check" title="연결 점검 — 연수 장소 인터넷이 충분히 빠른지 확인">
            <Gauge size={15} />
            <span className="topbar-label">연결 점검</span>
          </a>
          <DesktopAppButton />
          <button
            type="button"
            className={cls('icon-btn', update && 'has-dot')}
            aria-label="서버 설정"
            title="서버 설정 — 접속 주소 · 짧은 주소 · 버전"
            onClick={() => setShowServer(true)}
          >
            <Settings size={18} />
          </button>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => void logout()} title="로그아웃">
            <LogOut size={15} />
            <span className="topbar-label">로그아웃</span>
          </button>
        </div>
      </header>

      <main className="page">
        <form className="panel create-room" onSubmit={create}>
          <h2>새 연수방 만들기</h2>
          <div className="create-row">
            <label className="field grow">
              <span className="field-label">연수방 이름</span>
              <input
                className="input"
                placeholder="예) 12월 AI 활용 연수 1기"
                maxLength={MAX_ROOM_NAME}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label className="field code-field">
              <span className="field-label">입장코드</span>
              <input
                className="input code-small"
                inputMode="numeric"
                placeholder="자동"
                maxLength={4}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 4))}
              />
            </label>
            <button
              type="submit"
              className="btn btn-primary create-btn"
              disabled={!name.trim() || busy || (code.length > 0 && code.length !== 4)}
            >
              <Plus size={17} />
              만들기
            </button>
          </div>
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
        </form>

        {update && (
          <button type="button" className="server-update-bar" onClick={() => setShowServer(true)}>
            <Sparkles size={16} />
            <span>
              <b>쌤드롭 새 버전 {update}</b> · 사이드바 프로그램 ⋯ 메뉴의 [내 서버도 새 버전으로]로 바꿔요. 연수가 없는 시간에 해 주세요.
            </span>
          </button>
        )}

        {data && <StorageBar usage={data.usage} />}

        <section className="rooms">
          <h2>내 연수방</h2>
          {!data ? (
            <div className="skeleton" />
          ) : active.length === 0 ? (
            <p className="empty-small">
              {archived.length > 0 ? '진행 중인 연수방이 없어요. 위에서 새로 만들거나 보관한 연수방을 복제해 보세요.' : '아직 연수방이 없어요. 위에서 하나 만들어 보세요.'}
            </p>
          ) : (
            <ul className="room-list">
              {active.map((room) => (
                <li key={room.id} className="room-item">
                  <button type="button" className="room-card" onClick={() => navigate(`/admin/r/${room.id}`)}>
                    <span className="room-main">
                      <span className="room-name">{room.name}</span>
                      <span className="room-date">
                        {formatDate(room.createdAt)} 만듦{room.bytes ? ` · ${formatBytes(room.bytes)}` : ''}
                      </span>
                    </span>
                    <span className="room-code">
                      <span>입장코드</span>
                      <b>{room.code}</b>
                    </span>
                    <ChevronRight size={18} className="room-go" />
                  </button>
                  <RoomMenu room={room} onDuplicate={() => setDup(room)} onArchive={() => void archive(room)} />
                </li>
              ))}
            </ul>
          )}
        </section>

        {archived.length > 0 && (
          <section className="rooms archived-rooms">
            <button
              type="button"
              className="archived-toggle"
              aria-expanded={showArchived}
              onClick={() => setShowArchived(!showArchived)}
            >
              <Archive size={16} />
              <h2>보관한 연수방</h2>
              <span className="archived-count">{archived.length}</span>
              {showArchived ? <ChevronUp size={17} /> : <ChevronDown size={17} />}
            </button>
            {showArchived && (
              <ul className="archived-list">
                {archived.map((room) => (
                  <li key={room.id} className="archived-row">
                    <button
                      type="button"
                      className="archived-main"
                      onClick={() => navigate(`/admin/r/${room.id}`)}
                      title="자료·제출함 보기"
                    >
                      <span className="room-name">{room.name}</span>
                      <span className="room-date">
                        {formatDate(room.archivedAt ?? room.createdAt)} 보관
                        {room.bytes ? ` · ${formatBytes(room.bytes)}` : ''}
                      </span>
                    </button>
                    <div className="archived-actions">
                      <button type="button" className="btn btn-sm" onClick={() => void restore(room)} title="입장코드를 다시 받아 연수방을 열어요">
                        <ArchiveRestore size={15} />
                        다시 열기
                      </button>
                      <button type="button" className="btn btn-sm" onClick={() => setDup(room)} title="강사 자료를 새 연수방으로 복사">
                        <CopyPlus size={15} />
                        복제
                      </button>
                      <ConfirmButton
                        className="icon-btn sm danger"
                        title="삭제 (자료·파일이 모두 지워져요)"
                        confirmLabel="영구 삭제?"
                        onConfirm={() => void remove(room)}
                      >
                        <Trash2 size={15} />
                      </ConfirmButton>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </main>

      {showAddress && <AddressShow onClose={() => setShowAddress(false)} />}
      {showServer && <ServerDialog onClose={() => setShowServer(false)} onAuthLost={onAuthLost} onLoaded={setServer} />}
      {dup && (
        <DuplicateDialog
          room={dup}
          onClose={() => {
            setDup(null);
            load();
          }}
          onDone={(room) => navigate(`/admin/r/${room.id}`)}
          onAuthLost={onAuthLost}
        />
      )}
    </div>
  );
}

function RoomMenu({ room, onDuplicate, onArchive }: { room: RoomInfo; onDuplicate: () => void; onArchive: () => void }) {
  const menu = usePopover();
  const run = (fn: () => void) => () => {
    menu.setOpen(false);
    fn();
  };
  return (
    <span className="pop-wrap room-menu" ref={menu.ref}>
      <button
        type="button"
        className={cls('icon-btn sm', menu.open && 'is-on')}
        title="더 보기"
        aria-label={`${room.name} 더 보기`}
        aria-haspopup="menu"
        aria-expanded={menu.open}
        onClick={() => menu.setOpen(!menu.open)}
      >
        <Ellipsis size={17} />
      </button>
      {menu.open && (
        <span className="popover menu" role="menu">
          <button type="button" role="menuitem" onClick={run(onDuplicate)}>
            <CopyPlus size={15} />
            복제해서 새 연수방
          </button>
          <span className="menu-sep" />
          <ConfirmButton className="menu-archive" title="보관" confirmLabel="한 번 더 누르면 보관" onConfirm={run(onArchive)}>
            <Archive size={15} />
            연수 끝 · 보관하기
          </ConfirmButton>
        </span>
      )}
    </span>
  );
}
