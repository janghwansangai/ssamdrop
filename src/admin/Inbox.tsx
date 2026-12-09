import {
  CheckCheck,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  FolderArchive,
  Globe,
  Inbox as InboxIcon,
  Maximize2,
  Share2,
  Trash2,
  X,
} from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Member, Submission } from '../../shared/types';
import { FileBadge } from '../components/FileBadge';
import { HtmlPreviewButton } from '../components/HtmlPreview';
import { TextBody } from '../components/ItemCard';
import { Lightbox } from '../components/Lightbox';
import { RichText } from '../components/RichText';
import { jumpTo } from '../components/Timeline';
import { useToast } from '../components/Toaster';
import { ConfirmButton, CopyButton } from '../components/ui';
import { fileUrl } from '../lib/api';
import { useViewWindow } from '../lib/view';
import { cls, formatBytes, formatTime, hostOf } from '../lib/format';
import { htmlFileSrc, isHtmlFile, looksLikeHtml, subHtmlSrc } from '../lib/html';
import { saveSubsZip, zipFileName, type ZipProgress } from '../lib/zip';

// 강사 제출함: 연수생이 '강사님께만 보내기'로 보낸 것을 모아 보고, 골라서 모두에게 공유

export function InboxButton({ unread, open, onToggle }: { unread: number; open: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      className={cls('inbox-btn', open && 'is-open')}
      aria-pressed={open}
      aria-label={unread > 0 ? `제출함, 새로 온 것 ${unread}개` : '제출함'}
      title="연수생이 보낸 것 (제출함)"
      onClick={onToggle}
    >
      <InboxIcon size={17} />
      <span className="inbox-btn-label">제출함</span>
      {unread > 0 && (
        <span key={unread} className="inbox-badge">
          {unread > 99 ? '99+' : unread}
        </span>
      )}
    </button>
  );
}

interface Person {
  clientId: string;
  nickname: string;
  count: number;
  unread: number;
}

const PAGE = 60;

export function InboxDrawer({
  roomId,
  roomName,
  subs,
  loaded,
  members,
  liveItemIds,
  onClose,
  onRead,
  onShare,
  onDelete,
}: {
  roomId: string;
  roomName: string;
  subs: Submission[];
  loaded: boolean;
  /** 지금 접속 중인 연수생 (아직 안 보낸 사람 확인용) */
  members: Member[];
  /** 타임라인에 남아 있는 자료 ID (공유한 자료가 아직 있는지) */
  liveItemIds: Set<string>;
  onClose: () => void;
  onRead: (ids: string[]) => void;
  onShare: (sub: Submission, showName: boolean) => Promise<void>;
  onDelete: (sub: Submission) => void;
}) {
  const [filter, setFilter] = useState<'all' | 'unread'>('all');
  const [person, setPerson] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [showMissing, setShowMissing] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  // 위에 띄운 작은 창으로 옮겨 가도 그 창 기준으로 동작
  const win = useViewWindow();
  // '새로 온 것'만 볼 때, 읽음으로 바뀌어도 바로 사라지지 않게 붙잡아 둠
  const keep = useRef(new Set<string>());

  const people = useMemo(() => {
    const map = new Map<string, Person>();
    for (const s of subs) {
      const p = map.get(s.clientId) ?? { clientId: s.clientId, nickname: s.nickname, count: 0, unread: 0 };
      p.nickname = s.nickname;
      p.count++;
      if (!s.read) p.unread++;
      map.set(s.clientId, p);
    }
    return [...map.values()].sort((a, b) => a.nickname.localeCompare(b.nickname, 'ko'));
  }, [subs]);

  const unreadTotal = useMemo(() => subs.filter((s) => !s.read).length, [subs]);

  const missing = useMemo(() => {
    const sent = new Set(people.map((p) => p.clientId));
    return members.filter((m) => !sent.has(m.clientId));
  }, [people, members]);

  // 고른 사람이 보낸 것이 모두 지워지면 전체 보기로
  useEffect(() => {
    if (person && !people.some((p) => p.clientId === person)) setPerson('');
  }, [person, people]);

  const shown = useMemo(() => {
    const list: Submission[] = [];
    for (let i = subs.length - 1; i >= 0; i--) {
      const s = subs[i]!;
      if (person && s.clientId !== person) continue;
      if (filter === 'unread') {
        if (!s.read) keep.current.add(s.id);
        if (!keep.current.has(s.id)) continue;
      }
      list.push(s);
    }
    return list;
  }, [subs, filter, person]);

  const changeFilter = (f: 'all' | 'unread') => {
    keep.current.clear();
    setFilter(f);
    setLimit(PAGE);
    body.current?.scrollTo({ top: 0 });
  };

  // 화면에 절반 이상 보인 새 제출은 1.2초 뒤 '확인함'으로
  const onReadRef = useRef(onRead);
  onReadRef.current = onRead;
  const [observer, setObserver] = useState<IntersectionObserver | null>(null);
  useEffect(() => {
    const visible = new Set<string>();
    let timer = 0;
    const doc = win.document;
    const flush = () => {
      timer = 0;
      if (doc.visibilityState !== 'visible' || visible.size === 0) return;
      onReadRef.current([...visible]);
      visible.clear();
    };
    const schedule = () => {
      if (visible.size > 0 && !timer) timer = window.setTimeout(flush, 1200);
    };
    const io = new win.IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const id = (e.target as HTMLElement).dataset.subId;
          if (!id) continue;
          if (e.isIntersecting) visible.add(id);
          else visible.delete(id);
        }
        schedule();
      },
      { root: body.current, threshold: 0.5 },
    );
    const onVisible = () => {
      if (doc.visibilityState === 'visible') schedule();
    };
    doc.addEventListener('visibilitychange', onVisible);
    setObserver(io);
    return () => {
      io.disconnect();
      window.clearTimeout(timer);
      doc.removeEventListener('visibilitychange', onVisible);
    };
  }, [win]);

  // Esc로 닫기 (사진 크게 보기가 열려 있으면 그것만 닫힘)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || win.document.querySelector('.lightbox, .hp-backdrop')) return;
      onClose();
    };
    win.addEventListener('keydown', onKey);
    return () => win.removeEventListener('keydown', onKey);
  }, [onClose, win]);

  const markAll = () => {
    const ids = subs.filter((s) => !s.read).map((s) => s.id);
    for (let i = 0; i < ids.length; i += 1000) onRead(ids.slice(i, i + 1000));
  };

  return (
    <aside className="drawer" role="dialog" aria-label="제출함">
      <div className="drawer-head">
        <InboxIcon size={18} />
        <h2>제출함</h2>
        <span className="drawer-count">
          {subs.length > 0 ? `보낸 사람 ${people.length}명 · ${subs.length}개` : ''}
        </span>
        {unreadTotal > 0 && (
          <button type="button" className="btn btn-sm btn-ghost" onClick={markAll} title="모두 확인함으로 표시">
            <CheckCheck size={15} />
            모두 확인
          </button>
        )}
        <button type="button" className="icon-btn" aria-label="제출함 닫기" title="닫기 (Esc)" onClick={onClose}>
          <X size={19} />
        </button>
      </div>

      <div className="drawer-tools">
        <div className="seg" role="group" aria-label="보기">
          <button type="button" aria-pressed={filter === 'all'} onClick={() => changeFilter('all')}>
            전체 {subs.length}
          </button>
          <button type="button" aria-pressed={filter === 'unread'} onClick={() => changeFilter('unread')}>
            새로 온 것 {unreadTotal}
          </button>
        </div>
        {people.length > 1 && (
          <select
            className="select-sm"
            value={person}
            aria-label="보낸 사람 고르기"
            onChange={(e) => {
              setPerson(e.target.value);
              setLimit(PAGE);
              body.current?.scrollTo({ top: 0 });
            }}
          >
            <option value="">모든 사람</option>
            {people.map((p) => (
              <option key={p.clientId} value={p.clientId}>
                {p.nickname} ({p.count}){p.unread > 0 ? ` · 새 ${p.unread}` : ''}
              </option>
            ))}
          </select>
        )}
        {subs.length > 0 && (
          <ZipButton
            roomId={roomId}
            roomName={roomName}
            subs={person ? subs.filter((s) => s.clientId === person) : subs}
            who={person ? people.find((p) => p.clientId === person)?.nickname : undefined}
          />
        )}
        {subs.length > 0 && missing.length > 0 && (
          <button
            type="button"
            className="link-btn missing-btn"
            aria-expanded={showMissing}
            onClick={() => setShowMissing(!showMissing)}
          >
            접속 중 안 보낸 사람 {missing.length}명
            {showMissing ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
        )}
        {showMissing && missing.length > 0 && (
          <div className="missing-list">
            {missing.map((m) => (
              <span key={m.clientId} className="missing-chip">
                {m.nickname}
              </span>
            ))}
          </div>
        )}
      </div>

      <div className="drawer-body" ref={body}>
        {!loaded ? (
          <>
            <div className="skeleton" />
            <div className="skeleton short" />
          </>
        ) : subs.length === 0 ? (
          <div className="empty">
            <strong>아직 받은 것이 없어요</strong>
            <span>연수생이 화면 아래 ‘강사님께만 보내기’로 보낸 글·링크·파일이 여기에 모여요.</span>
          </div>
        ) : shown.length === 0 ? (
          <div className="empty">
            <strong>새로 온 것이 없어요</strong>
            <span>모두 확인했어요.</span>
          </div>
        ) : (
          <>
            {shown.slice(0, limit).map((sub) => (
              <SubCard
                key={sub.id}
                sub={sub}
                roomId={roomId}
                observer={observer}
                sharedLive={!!sub.sharedItemId && liveItemIds.has(sub.sharedItemId)}
                onShare={onShare}
                onDelete={onDelete}
              />
            ))}
            {shown.length > limit && (
              <button type="button" className="btn btn-block" onClick={() => setLimit(limit + PAGE)}>
                더 보기 ({shown.length - limit}개 더 있어요)
              </button>
            )}
          </>
        )}
      </div>
    </aside>
  );
}

const SubCard = memo(function SubCard({
  sub,
  roomId,
  observer,
  sharedLive,
  onShare,
  onDelete,
}: {
  sub: Submission;
  roomId: string;
  observer: IntersectionObserver | null;
  sharedLive: boolean;
  onShare: (sub: Submission, showName: boolean) => Promise<void>;
  onDelete: (sub: Submission) => void;
}) {
  const win = useViewWindow();
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);

  // 아직 확인하지 않은 것만 '보였는지' 지켜봄
  const ref = useCallback(
    (el: HTMLElement | null) => {
      if (!el || !observer || sub.read) return;
      observer.observe(el);
      return () => observer.unobserve(el);
    },
    [observer, sub.read],
  );

  const share = async (showName: boolean) => {
    setBusy(true);
    await onShare(sub, showName);
    setBusy(false);
    setPicking(false);
  };

  return (
    <article ref={ref} data-sub-id={sub.id} className={cls('sub-card', !sub.read && 'is-new')}>
      <header className="sub-head">
        <span className="avatar" aria-hidden="true">
          {[...sub.nickname][0] ?? '?'}
        </span>
        <b className="sub-name">{sub.nickname}</b>
        {!sub.read && <span className="sub-new">새로 옴</span>}
        <time dateTime={new Date(sub.createdAt).toISOString()}>{formatTime(sub.createdAt)}</time>
      </header>
      <SubBody sub={sub} roomId={roomId} />
      <footer className="sub-foot">
        {sharedLive && sub.sharedItemId ? (
          <button
            type="button"
            className="btn btn-sm btn-soft"
            title="타임라인에서 공유한 자료 보기"
            onClick={() => jumpTo(sub.sharedItemId!, win.document)}
          >
            <Share2 size={14} />
            공유됨 · 보기
          </button>
        ) : picking ? (
          <span className="share-pick">
            <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={() => void share(true)}>
              이름과 함께 공유
            </button>
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void share(false)}>
              이름 없이
            </button>
            <button
              type="button"
              className="icon-btn sm"
              aria-label="공유 취소"
              title="취소"
              disabled={busy}
              onClick={() => setPicking(false)}
            >
              <X size={15} />
            </button>
          </span>
        ) : (
          <button type="button" className="btn btn-sm" onClick={() => setPicking(true)}>
            <Share2 size={14} />
            모두에게 공유
          </button>
        )}
        <span className="spacer" />
        <SubMainAction sub={sub} roomId={roomId} />
        <ConfirmButton
          className="icon-btn sm danger"
          title="지우기"
          confirmLabel="지울까요?"
          onConfirm={() => onDelete(sub)}
        >
          <Trash2 size={15} />
        </ConfirmButton>
      </footer>
    </article>
  );
});

function SubBody({ sub, roomId }: { sub: Submission; roomId: string }) {
  switch (sub.kind) {
    case 'text':
      return <TextBody text={sub.text ?? ''} />;
    case 'link': {
      const url = sub.url ?? '';
      return (
        <>
          <a className="link-card" href={url} target="_blank" rel="noopener noreferrer">
            <span className="link-icon">
              <Globe size={18} />
            </span>
            <span className="link-main">
              <span className="link-title">{hostOf(url)}</span>
              <span className="link-url">{url}</span>
            </span>
            <ExternalLink size={15} className="link-go" />
          </a>
          {sub.text && (
            <p className="card-caption">
              <RichText text={sub.text} />
            </p>
          )}
        </>
      );
    }
    case 'image':
      return <SubImage sub={sub} roomId={roomId} />;
    case 'video':
      return sub.file ? (
        <>
          <div className="media media-video">
            <video src={fileUrl(roomId, sub.file)} controls preload="metadata" playsInline />
          </div>
          <div className="file-line">
            {sub.file.name} · {formatBytes(sub.file.size)}
          </div>
        </>
      ) : null;
    default:
      return sub.file ? (
        <div className="file-row">
          <FileBadge name={sub.file.name} size={40} />
          <div className="file-info">
            <div className="file-name" title={sub.file.name}>
              {sub.file.name}
            </div>
            <div className="file-size">{formatBytes(sub.file.size)}</div>
          </div>
        </div>
      ) : null;
  }
}

function SubImage({ sub, roomId }: { sub: Submission; roomId: string }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const file = sub.file;
  if (!file) return null;
  const shown = sub.preview ?? file;
  const ratio = sub.width && sub.height ? `${sub.width} / ${sub.height}` : undefined;
  return (
    <>
      <button
        type="button"
        className="media media-image"
        style={{ aspectRatio: ratio }}
        onClick={() => setOpen(true)}
        aria-label={`${file.name} 크게 보기`}
      >
        <img src={fileUrl(roomId, shown)} alt={file.name} loading="lazy" decoding="async" />
        <span className="media-zoom" aria-hidden="true">
          <Maximize2 size={15} />
        </span>
      </button>
      <div className="file-line">
        {file.name} · {formatBytes(file.size)}
      </div>
      {open && (
        <Lightbox src={fileUrl(roomId, file)} name={file.name} downloadHref={fileUrl(roomId, file, true)} onClose={close} />
      )}
    </>
  );
}

function SubMainAction({ sub, roomId }: { sub: Submission; roomId: string }) {
  if (sub.kind === 'text') {
    return (
      <>
        {looksLikeHtml(sub.text) && <HtmlPreviewButton src={subHtmlSrc(roomId, sub.id)} title={`${sub.nickname}님의 HTML`} />}
        <CopyButton text={sub.text ?? ''} />
      </>
    );
  }
  if (sub.kind === 'link') return <CopyButton text={sub.url ?? ''} label="주소 복사" />;
  if (!sub.file) return null;
  return (
    <>
      {isHtmlFile(sub.file) && <HtmlPreviewButton src={htmlFileSrc(roomId, sub.file)} title={sub.file.name} />}
      <a className="btn btn-sm" href={fileUrl(roomId, sub.file, true)} download={sub.file.name}>
        <Download size={15} />
        받기
      </a>
    </>
  );
}

/** 제출물 ZIP 받기 (사람을 고르면 그 사람 것만) */
function ZipButton({ roomId, roomName, subs, who }: { roomId: string; roomName: string; subs: Submission[]; who?: string }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<ZipProgress | null>(null);
  const ctl = useRef<AbortController | null>(null);

  const start = async () => {
    const c = new AbortController();
    ctl.current = c;
    setBusy(true);
    let latest: ZipProgress | null = null;
    let frame = 0;
    try {
      const result = await saveSubsZip({
        roomId,
        fileName: zipFileName(roomName, who),
        subs,
        signal: c.signal,
        onProgress: (p) => {
          latest = p;
          if (!frame) {
            frame = window.requestAnimationFrame(() => {
              frame = 0;
              setProgress(latest);
            });
          }
        },
      });
      if (result.status === 'saved') {
        toast(
          result.failed > 0 ? `ZIP을 저장했어요. 그 사이 지워진 파일 ${result.failed}개는 빠졌어요.` : 'ZIP을 저장했어요.',
          'success',
        );
      } else if (c.signal.aborted) {
        toast('ZIP 받기를 취소했어요.');
      }
    } catch {
      toast('ZIP을 만들지 못했어요. 잠시 뒤 다시 해 주세요.', 'error');
    } finally {
      window.cancelAnimationFrame(frame);
      ctl.current = null;
      setProgress(null);
      setBusy(false);
    }
  };

  if (progress) {
    const pct = progress.totalBytes
      ? Math.round((progress.bytes / progress.totalBytes) * 100)
      : progress.totalFiles
        ? Math.round((progress.files / progress.totalFiles) * 100)
        : 100;
    return (
      <div className="zip-progress" role="status">
        <FolderArchive size={16} />
        <div className="zip-progress-main">
          <span>
            ZIP 만드는 중 · 파일 {progress.files}/{progress.totalFiles}
            {progress.totalBytes > 0 && ` · ${formatBytes(progress.bytes)} / ${formatBytes(progress.totalBytes)}`}
          </span>
          <div className="progress">
            <span style={{ width: `${Math.min(100, pct)}%` }} />
          </div>
        </div>
        <button type="button" className="btn btn-sm btn-ghost" onClick={() => ctl.current?.abort()}>
          취소
        </button>
      </div>
    );
  }

  return (
    <button
      type="button"
      className="btn btn-sm zip-btn"
      disabled={busy}
      onClick={() => void start()}
      title={
        who
          ? `${who}님이 보낸 파일과 글·링크를 ZIP 하나로 받아요`
          : '보낸 사람별 폴더로 나눠 ZIP 하나로 받아요 (제출 목록.csv 포함)'
      }
    >
      <FolderArchive size={15} />
      {who ? `${who} ZIP` : 'ZIP 받기'}
    </button>
  );
}
