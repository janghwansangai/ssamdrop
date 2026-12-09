import {
  Archive,
  ArchiveRestore,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  ExternalLink,
  FileText,
  FolderDown,
  Image,
  Link2,
  Minus,
  SendHorizontal,
  Shuffle,
  Trash2,
  Users,
  Video,
  X,
} from 'lucide-react';
import { type CSSProperties, type FormEvent, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MAX_ROOM_NAME } from '../../shared/limits';
import type { Item, ItemKind, Member, RoomInfo } from '../../shared/types';
import { QrCode } from '../components/QrCode';
import { useToast } from '../components/Toaster';
import { ConfirmButton, copyText, usePopover } from '../components/ui';
import { api, errorMessage } from '../lib/api';
import { cls, formatTime, itemLabel } from '../lib/format';
import { useSiteAddress } from '../lib/site';
import { useViewWindow } from '../lib/view';
import type { ConnState } from '../lib/realtime';
import { normalizeUrl } from '../trainee/split';

const KIND_ICON: Record<ItemKind, typeof FileText> = {
  text: FileText,
  link: Link2,
  divider: Minus,
  file: FileText,
  image: Image,
  video: Video,
};

/** 보낼 준비(아직 연수생에게 안 보이는 자료) */
export function QueuePanel({
  items,
  onSend,
  onDelete,
}: {
  items: Item[];
  onSend: (item: Item) => void;
  onDelete: (item: Item) => void;
}) {
  const [open, setOpen] = useState(true);
  return (
    <div className="queue">
      <button type="button" className="queue-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <Clock size={15} />
        <span>
          보낼 준비 <b>{items.length}</b>
        </span>
        <span className="queue-note">연수생에게는 아직 안 보여요</span>
        {open ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
      </button>
      {open && (
        <ul className="queue-list">
          {items.map((item) => {
            const Icon = KIND_ICON[item.kind];
            return (
              <li key={item.id} className="queue-item">
                <Icon size={16} className="queue-icon" />
                <span className="queue-label" title={itemLabel(item)}>
                  {itemLabel(item)}
                </span>
                <button type="button" className="btn btn-sm btn-primary" onClick={() => onSend(item)}>
                  <SendHorizontal size={14} />
                  보내기
                </button>
                <ConfirmButton
                  className="icon-btn sm danger"
                  title="삭제"
                  confirmLabel="삭제?"
                  onConfirm={() => onDelete(item)}
                >
                  <Trash2 size={16} />
                </ConfirmButton>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** 접속한 연수생 목록 */
export function MembersButton({ conn, online, members }: { conn: ConnState; online: number; members: Member[] }) {
  const pop = usePopover();
  return (
    <div className="pop-wrap" ref={pop.ref}>
      <button
        type="button"
        className={cls('chip', `conn-${conn}`)}
        onClick={() => pop.setOpen(!pop.open)}
        aria-expanded={pop.open}
        title={conn === 'open' ? '접속한 연수생 보기' : '실시간 연결을 기다리는 중'}
      >
        <span className="conn-dot" aria-hidden="true" />
        <Users size={15} />
        {online}명
      </button>
      {pop.open && (
        <div className="popover members-pop">
          <div className="pop-title">지금 접속한 연수생 {online}명</div>
          {members.length === 0 ? (
            <p className="pop-empty">아직 아무도 들어오지 않았어요.</p>
          ) : (
            <ul>
              {members.map((m) => (
                <li key={m.clientId}>
                  <span className="avatar">{m.nickname.slice(0, 1)}</span>
                  <span className="member-name">{m.nickname}</span>
                  <time>{formatTime(m.since)}</time>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

/** 좁은 화면에서 주소가 줄바꿈될 때 단어 가운데가 아니라 '/'·'.' 뒤에서만 끊기게 */
function BreakAddress({ text }: { text: string }) {
  const parts = text.split(/(?<=[/.])/);
  return (
    <>
      {parts.map((part, i) => (
        <span key={i}>
          {part}
          {i < parts.length - 1 && <wbr />}
        </span>
      ))}
    </>
  );
}

/** 주소 길이에 맞춰 글자 크기를 정함 (긴 workers.dev 주소도 한 줄에 들어가게) */
function urlStyle(label: string): CSSProperties {
  return { '--len': Math.max(14, label.length) } as CSSProperties;
}

/** 접속 주소 크게 보기: 연수 시작할 때 화면에 띄워 선생님들이 이 서버(또는 짧은 주소)로 들어오게 함 */
export function AddressShow({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const win = useViewWindow();
  const addr = useSiteAddress();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    win.addEventListener('keydown', onKey);
    return () => win.removeEventListener('keydown', onKey);
  }, [onClose, win]);

  return createPortal(
    <div className="join-info" role="dialog" aria-modal="true" aria-label="쌤드롭 접속 주소" onClick={onClose}>
      <button type="button" className="icon-btn on-dark join-info-close" aria-label="닫기" onClick={onClose}>
        <X size={26} />
      </button>
      <div className="join-info-inner" onClick={(e) => e.stopPropagation()}>
        <p className="join-info-room">쌤드롭 접속 주소</p>
        <p className="join-info-label">인터넷 주소창(맨 위)에 입력하세요</p>
        <p className="join-info-url is-short" style={urlStyle(addr.label)}>
          <BreakAddress text={addr.label} />
        </p>
        {addr.short && <p className="join-info-alt">또는 {addr.ownLabel}</p>}
        <p className="join-info-hint">들어가면 강사가 알려 주는 입장코드 4자리를 넣어요</p>
        <figure className="join-info-qr">
          <QrCode text={addr.url} label="쌤드롭 접속 주소 QR 코드" />
          <figcaption>휴대폰·태블릿은 카메라로 찍으면 바로 들어와요</figcaption>
        </figure>
        <div className="join-info-actions">
          <button
            type="button"
            className="btn"
            onClick={async () => {
              if (await copyText(addr.url)) toast('접속 주소를 복사했어요. 메신저에 붙여 넣어 보내세요.', 'success');
            }}
          >
            <Copy size={16} />
            주소 복사
          </button>
          <a className="btn" href={addr.url} target="_blank" rel="noopener noreferrer">
            <ExternalLink size={16} />
            열어 보기
          </a>
        </div>
      </div>
    </div>,
    win.document.body,
  );
}

export function JoinInfo({ room, onClose }: { room: RoomInfo; onClose: () => void }) {
  const toast = useToast();
  const link = `${location.origin}/?code=${room.code}`;
  const win = useViewWindow();
  const addr = useSiteAddress();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    win.addEventListener('keydown', onKey);
    return () => win.removeEventListener('keydown', onKey);
  }, [onClose, win]);

  return createPortal(
    <div className="join-info" role="dialog" aria-modal="true" aria-label="입장 안내" onClick={onClose}>
      <button type="button" className="icon-btn on-dark join-info-close" aria-label="닫기" onClick={onClose}>
        <X size={26} />
      </button>
      <div className="join-info-inner" onClick={(e) => e.stopPropagation()}>
        <p className="join-info-room">{room.name}</p>
        <p className="join-info-label">① 인터넷 주소창에 입력</p>
        <p className="join-info-url" style={urlStyle(addr.label)}>
          <BreakAddress text={addr.label} />
        </p>
        <p className="join-info-label">② 입장코드</p>
        <p className="join-info-code">
          {room.code.split('').map((d, i) => (
            <span key={i}>{d}</span>
          ))}
        </p>
        <figure className="join-info-qr">
          <QrCode text={link} label="입장 링크 QR 코드" />
          <figcaption>휴대폰·태블릿은 카메라로 찍으면 바로 들어와요</figcaption>
        </figure>
        <div className="join-info-actions">
          <button
            type="button"
            className="btn"
            onClick={async () => {
              if (await copyText(link)) toast('입장 링크를 복사했어요. 메신저에 붙여 넣어 보내세요.', 'success');
            }}
          >
            <Copy size={16} />
            입장 링크 복사
          </button>
          <a className="btn" href={link} target="_blank" rel="noopener noreferrer">
            <ExternalLink size={16} />
            연수생 화면 열어 보기
          </a>
        </div>
      </div>
    </div>,
    win.document.body,
  );
}

/** 연수방 이름·입장코드 바꾸기, 연수방 삭제 */
/** 연수방 설정의 실습 사이트 빠른 선택 */
const PRACTICE_SITES = [
  { label: 'ChatGPT', url: 'https://chatgpt.com/' },
  { label: 'Gemini', url: 'https://gemini.google.com/' },
  { label: 'Claude', url: 'https://claude.ai/' },
];

type RoomBody = { name?: string; code?: string; practiceUrl?: string };

export function RoomSettings({
  room,
  onClose,
  onSaved,
  onDeleted,
  onExport,
}: {
  room: RoomInfo;
  onClose: () => void;
  onSaved: (room: RoomInfo) => void;
  onDeleted: () => void;
  /** 연수방 내용 내려받기 창 열기 (좁은 화면·자료창에서도 찾을 수 있게) */
  onExport?: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const toast = useToast();
  const [name, setName] = useState(room.name);
  const [code, setCode] = useState(room.code);
  const [practice, setPractice] = useState(room.practiceUrl ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const archived = !!room.archivedAt;

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  const patch = async (body: RoomBody) => {
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ room: RoomInfo }>(`/api/admin/rooms/${room.id}`, { method: 'PATCH', body });
      onSaved(res.room);
      setCode(res.room.code);
      setName(res.room.name);
      setPractice(res.room.practiceUrl ?? '');
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const practiceUrl = practice.trim() ? normalizeUrl(practice) : '';
  const badPractice = practiceUrl === null;

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (badPractice) return;
    const body: RoomBody = {};
    if (name.trim() && name.trim() !== room.name) body.name = name.trim();
    if (!archived && code !== room.code) body.code = code;
    if ((practiceUrl ?? '') !== (room.practiceUrl ?? '')) body.practiceUrl = practiceUrl ?? '';
    if (Object.keys(body).length === 0) {
      dialog.current?.close();
      return;
    }
    if (await patch(body)) {
      toast('저장했어요.', 'success');
      dialog.current?.close();
    }
  };

  const toggleArchive = async () => {
    setBusy(true);
    setError(null);
    try {
      if (archived) {
        const res = await api<{ room: RoomInfo; sameCode: boolean }>(`/api/admin/rooms/${room.id}/restore`, {
          method: 'POST',
        });
        onSaved(res.room);
        toast(
          res.sameCode
            ? `다시 열었어요. 입장코드 ${res.room.code} 그대로예요.`
            : `다시 열었어요. 새 입장코드는 ${res.room.code}예요.`,
          'success',
        );
      } else {
        const res = await api<{ room: RoomInfo }>(`/api/admin/rooms/${room.id}/archive`, { method: 'POST' });
        onSaved(res.room);
        toast('보관했어요. 연수생은 이제 자료 보기·받기만 할 수 있어요.', 'success');
      }
      dialog.current?.close();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    try {
      await api(`/api/admin/rooms/${room.id}`, { method: 'DELETE' });
      toast('연수방을 삭제했어요.', 'success');
      onDeleted();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <dialog ref={dialog} className="dialog" onClose={onClose}>
      <form onSubmit={save}>
        <div className="dialog-head">
          <h2>연수방 설정</h2>
          <button type="button" className="icon-btn" aria-label="닫기" onClick={() => dialog.current?.close()}>
            <X size={20} />
          </button>
        </div>
        <label className="field">
          <span className="field-label">연수방 이름</span>
          <input className="input" value={name} maxLength={MAX_ROOM_NAME} onChange={(e) => setName(e.target.value)} />
        </label>
        <div className="field">
          <span className="field-label">입장코드</span>
          <div className="row">
            <input
              className="input code-small"
              inputMode="numeric"
              maxLength={4}
              value={code}
              aria-label="입장코드"
              disabled={archived}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 4))}
            />
            <button
              type="button"
              className="btn"
              disabled={busy || archived}
              onClick={() => void patch({ code: 'random' })}
            >
              <Shuffle size={15} />
              새로 뽑기
            </button>
          </div>
          <span className="field-help">
            {archived
              ? '보관한 연수방은 입장코드가 풀려 있어요. 다시 열면 예전 코드(비어 있으면)를 그대로 써요.'
              : '코드를 바꿔도 이미 들어온 연수생은 그대로 있어요.'}
          </span>
        </div>
        <div className="field">
          <span className="field-label">실습 사이트 (선택)</span>
          <input
            className="input"
            type="url"
            inputMode="url"
            placeholder="예) chatgpt.com"
            value={practice}
            aria-invalid={badPractice}
            onChange={(e) => setPractice(e.target.value)}
          />
          <div className="site-chips">
            {PRACTICE_SITES.map((site) => (
              <button
                key={site.url}
                type="button"
                className={cls('site-chip', practiceUrl === site.url && 'is-on')}
                onClick={() => setPractice(site.url)}
              >
                {site.label}
              </button>
            ))}
            {practice && (
              <button type="button" className="site-chip is-clear" onClick={() => setPractice('')}>
                지우기
              </button>
            )}
          </div>
          <span className={cls('field-help', badPractice && 'is-error')}>
            {badPractice
              ? '주소가 올바르지 않아요. 예) https://chatgpt.com'
              : '연수생이 ‘나란히 열기’를 누르면 화면 왼쪽에 이 사이트, 오른쪽에 자료창이 열려요.'}
          </span>
        </div>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={() => dialog.current?.close()}>
            닫기
          </button>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={busy || (!archived && code.length !== 4) || !name.trim() || badPractice}
          >
            저장
          </button>
        </div>
        {onExport && (
          <div className="archive-zone">
            <div>
              <b>연수방 내용 내려받기</b>
              <p>자료·글·링크(+제출물)를 ZIP 하나로 받아 두거나 글·링크만 복사해요.</p>
            </div>
            <button
              type="button"
              className="btn"
              onClick={() => {
                dialog.current?.close();
                onExport();
              }}
            >
              <FolderDown size={15} />
              내려받기
            </button>
          </div>
        )}
        <div className="archive-zone">
          <div>
            <b>{archived ? '보관한 연수방' : '연수가 끝났나요?'}</b>
            <p>
              {archived
                ? '다시 열면 입장코드를 받고 연수생이 다시 보낼 수 있어요.'
                : '보관하면 입장코드가 풀리고, 연수생은 자료 보기·받기만 할 수 있어요. 자료·제출함은 그대로예요.'}
            </p>
          </div>
          {archived ? (
            <button type="button" className="btn" disabled={busy} onClick={() => void toggleArchive()}>
              <ArchiveRestore size={15} />
              다시 열기
            </button>
          ) : (
            <ConfirmButton className="btn" confirmLabel="보관할까요?" onConfirm={() => void toggleArchive()}>
              <Archive size={15} />
              보관하기
            </ConfirmButton>
          )}
        </div>
        <div className="danger-zone">
          <div>
            <b>연수방 삭제</b>
            <p>자료와 파일이 모두 지워지고 되돌릴 수 없어요.</p>
          </div>
          <ConfirmButton className="btn btn-danger" confirmLabel="정말 삭제할까요?" onConfirm={() => void remove()}>
            <Trash2 size={15} />
            삭제
          </ConfirmButton>
        </div>
      </form>
    </dialog>
  );
}
