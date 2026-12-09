import {
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  ArrowUpToLine,
  BellRing,
  ChevronDown,
  ChevronUp,
  Columns2,
  Download,
  Ellipsis,
  ExternalLink,
  EyeOff,
  FileDown,
  Film,
  Globe,
  GripVertical,
  ImageIcon,
  Link2,
  Maximize2,
  MessageSquareText,
  Pencil,
  Pin,
  PinOff,
  Play,
  Trash2,
  UserRound,
} from 'lucide-react';
import { type DragEvent, type KeyboardEvent, memo, type ReactNode, type RefObject, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { MAX_TEXT, MAX_TITLE } from '../../shared/limits';
import type { Item, ItemPatch } from '../../shared/types';
import { fileUrl } from '../lib/api';
import { googlePreviewOf, youTubeEmbed, youTubeOf, youTubeThumb } from '../lib/embeds';
import { cls, formatBytes, formatTime, hostOf } from '../lib/format';
import { useSideOpen } from '../lib/view';
import { htmlFileSrc, isHtmlFile, itemHtmlSrc, looksLikeHtml } from '../lib/html';
import { FileBadge } from './FileBadge';
import { HtmlPreviewButton } from './HtmlPreview';
import { Lightbox } from './Lightbox';
import { RichText } from './RichText';
import { ConfirmButton, CopyButton, usePopover } from './ui';

export type ItemEdit = Pick<ItemPatch, 'text' | 'title'>;

export interface ItemActions {
  onPin: (item: Item) => void;
  onHide: (item: Item) => void;
  onDelete: (item: Item) => void;
  /** 링크 '열기 알림'을 연수생 화면에 띄움 */
  onPush: (item: Item) => void;
  onMove: (item: Item, dir: 'up' | 'down' | 'top' | 'bottom') => void;
  /** 글·제목 고치기 (저장되면 true) */
  onEdit: (item: Item, patch: ItemEdit) => Promise<boolean>;
  /** 끌어 놓기: 이 자료 바로 위로 옮기기 */
  onMoveBefore?: (item: Item, beforeId: string) => void;
  /** 손잡이를 잡아 끌기 시작·끝 (목록(Timeline)이 채워 넣음 — 없으면 손잡이를 보이지 않음) */
  onDragStart?: (item: Item) => void;
  onDragEnd?: () => void;
}

/** 끌어 놓기로 옮기는 자료의 id를 담는 종류 (파일 끌어 놓기·글 칸에 섞이지 않게 text/plain은 쓰지 않음) */
export const DRAG_TYPE = 'application/x-ssamdrop-item';

interface Props {
  item: Item;
  roomId: string;
  /** 처음 목록 이후에 새로 도착한 자료면 등장 효과 */
  animate: boolean;
  actions?: ItemActions;
  /** 목록의 맨 처음·맨 끝이면 위로·아래로 옮기기를 막음 */
  first?: boolean;
  last?: boolean;
  /** 지금 끌고 있는 자료 */
  dragging?: boolean;
}

export const ItemCard = memo(function ItemCard({ item, roomId, animate, actions, first, last, dragging }: Props) {
  // 처음 그려질 때의 값만 사용 (나중에 바뀌어도 효과를 다시 주지 않음)
  const [enter] = useState(animate);
  const [editing, setEditing] = useState(false);
  // 더 보기 메뉴가 열린 동안 이 카드를 이웃 카드보다 위에 그림 (등장 효과가 카드마다 따로 층을 만들어 아래 카드가 메뉴를 덮었음)
  const [menuOpen, setMenuOpen] = useState(false);
  const startEdit = useCallback(() => setEditing(true), []);
  const stopEdit = useCallback(() => setEditing(false), []);
  const drop = actions ? { 'data-drop-id': item.id } : undefined;

  if (item.kind === 'divider') {
    if (editing && actions) {
      return (
        <div id={`item-${item.id}`} className="divider is-editing">
          <span className="divider-line" />
          <ItemEditor item={item} actions={actions} onDone={stopEdit} />
          <span className="divider-line" />
        </div>
      );
    }
    return (
      <div
        id={`item-${item.id}`}
        className={cls('divider', enter && 'card-enter', menuOpen && 'is-menu-open', dragging && 'is-dragging')}
        role="separator"
        {...drop}
      >
        <span className="divider-line" />
        {item.title && <span className="divider-title">{item.title}</span>}
        <span className="divider-line" />
        {actions && (
          <AdminActions item={item} actions={actions} first={first} last={last} onEdit={startEdit} onMenu={setMenuOpen} />
        )}
      </div>
    );
  }

  const kind = kindOf(item);
  return (
    <article
      id={`item-${item.id}`}
      className={cls(
        'card',
        `card-${item.kind}`,
        `k-${kind.tone}`,
        item.from && 'k-from',
        enter && 'card-enter',
        item.pinned && 'is-pinned',
        menuOpen && 'is-menu-open',
        dragging && 'is-dragging',
      )}
      {...drop}
    >
      {!editing && (
        <div className="card-flags">
          <span className="card-kind">
            {kind.icon}
            {kind.label}
          </span>
          {item.pinned && (
            <span className="card-flag">
              <Pin size={12} /> 고정됨
            </span>
          )}
          {item.from && (
            <span className="card-flag is-from">
              <UserRound size={12} /> {item.from}님이 보냄
            </span>
          )}
        </div>
      )}
      {editing && actions ? (
        <ItemEditor item={item} actions={actions} onDone={stopEdit} />
      ) : (
        <>
          <Body item={item} roomId={roomId} />
          <footer className="card-foot">
            <time dateTime={new Date(item.createdAt).toISOString()}>{formatTime(item.createdAt)}</time>
            <div className="card-actions">
              <MainActions item={item} roomId={roomId} />
              {actions && (
                <AdminActions item={item} actions={actions} first={first} last={last} onEdit={startEdit} onMenu={setMenuOpen} />
              )}
            </div>
          </footer>
        </>
      )}
    </article>
  );
});

/** 자료 종류 이름표: 글(보라) · 링크(파랑) · 파일·사진·동영상(청록) — 연수생이 보낸 것은 주황 테두리 */
function kindOf(item: Item): { tone: 'text' | 'link' | 'file'; label: string; icon: ReactNode } {
  switch (item.kind) {
    case 'text':
      return {
        tone: 'text',
        label: looksLikeHtml(item.text) ? 'HTML 코드' : '글',
        icon: <MessageSquareText size={12} />,
      };
    case 'link':
      return { tone: 'link', label: youTubeOf(item.url ?? '') ? '영상 링크' : '링크', icon: <Link2 size={12} /> };
    case 'image':
      return { tone: 'file', label: '사진', icon: <ImageIcon size={12} /> };
    case 'video':
      return { tone: 'file', label: '동영상', icon: <Film size={12} /> };
    default:
      return { tone: 'file', label: '파일 받기', icon: <FileDown size={12} /> };
  }
}

function Body({ item, roomId }: { item: Item; roomId: string }) {
  switch (item.kind) {
    case 'text':
      return <TextBody text={item.text ?? ''} />;
    case 'link':
      return <LinkBody item={item} />;
    case 'image':
      return <ImageBody item={item} roomId={roomId} />;
    case 'video':
      return <VideoBody item={item} roomId={roomId} />;
    case 'file':
      return <FileBody item={item} roomId={roomId} />;
    default:
      return null;
  }
}

function Caption({ text }: { text?: string }) {
  if (!text) return null;
  return (
    <p className="card-caption">
      <RichText text={text} />
    </p>
  );
}

export function TextBody({ text }: { text: string }) {
  const long = text.length > 600 || text.split('\n').length > 12;
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className={cls('card-text', long && !open && 'is-clamped')}>
        <RichText text={text} />
      </div>
      {long && (
        <button type="button" className="more-btn" onClick={() => setOpen(!open)}>
          {open ? '접기' : '전체 보기'}
          {open ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
        </button>
      )}
    </>
  );
}

// 다른 사이트를 띄우는 틀: 우리 화면을 바꾸거나 몰래 내려받지 못하게 제한
const FRAME_SANDBOX = 'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-presentation';

function LinkBody({ item }: { item: Item }) {
  const url = item.url ?? '';
  const yt = useMemo(() => youTubeOf(url), [url]);
  const google = useMemo(() => (yt ? null : googlePreviewOf(url)), [url, yt]);
  const [playing, setPlaying] = useState(false);
  const [preview, setPreview] = useState(false);
  return (
    <>
      {yt && (
        <div className="media media-embed">
          {playing ? (
            <iframe
              src={youTubeEmbed(yt)}
              title={item.title ?? '유튜브 영상'}
              allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
              allowFullScreen
              referrerPolicy="strict-origin-when-cross-origin"
              sandbox={FRAME_SANDBOX}
            />
          ) : (
            <button type="button" className="yt-thumb" onClick={() => setPlaying(true)} aria-label="여기서 영상 재생">
              <img src={youTubeThumb(yt.id)} alt="" loading="lazy" decoding="async" />
              <span className="yt-play" aria-hidden="true">
                <Play size={24} fill="currentColor" />
              </span>
            </button>
          )}
        </div>
      )}
      <a className="link-card" href={url} target="_blank" rel="noopener noreferrer">
        <span className="link-icon">{yt ? <Play size={20} /> : <Globe size={20} />}</span>
        <span className="link-main">
          <span className="link-title">{item.title ?? (yt ? '유튜브 영상' : hostOf(url))}</span>
          <span className="link-url">{url}</span>
        </span>
        <ExternalLink size={16} className="link-go" />
      </a>
      {google && preview && (
        <div className="embed-box" style={{ aspectRatio: google.ratio }}>
          <iframe
            src={google.src}
            title={`${google.label} 미리 보기`}
            allow="fullscreen"
            allowFullScreen
            loading="lazy"
            referrerPolicy="strict-origin-when-cross-origin"
            sandbox={`${FRAME_SANDBOX} allow-forms`}
          />
        </div>
      )}
      {google && (
        <button type="button" className="more-btn" aria-expanded={preview} onClick={() => setPreview(!preview)}>
          {preview ? '미리 보기 닫기' : `${google.label} 여기서 미리 보기`}
          {preview ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
        </button>
      )}
      <Caption text={item.text} />
    </>
  );
}

function ImageBody({ item, roomId }: { item: Item; roomId: string }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const file = item.file;
  if (!file) return null;
  const shown = item.preview ?? file;
  const ratio = item.width && item.height ? `${item.width} / ${item.height}` : undefined;
  return (
    <>
      <button
        type="button"
        className="media media-image"
        style={{ aspectRatio: ratio }}
        onClick={() => setOpen(true)}
        aria-label={`${file.name} 크게 보기`}
      >
        <img src={fileUrl(roomId, shown)} alt={item.text ?? file.name} loading="lazy" decoding="async" />
        <span className="media-zoom" aria-hidden="true">
          <Maximize2 size={15} />
        </span>
      </button>
      <Caption text={item.text} />
      <div className="file-line">
        {file.name} · {formatBytes(file.size)}
      </div>
      {open && (
        <Lightbox
          src={fileUrl(roomId, file)}
          name={file.name}
          downloadHref={fileUrl(roomId, file, true)}
          onClose={close}
        />
      )}
    </>
  );
}

function VideoBody({ item, roomId }: { item: Item; roomId: string }) {
  const file = item.file;
  if (!file) return null;
  return (
    <>
      <div className="media media-video">
        <video src={fileUrl(roomId, file)} controls preload="metadata" playsInline />
      </div>
      <Caption text={item.text} />
      <div className="file-line">
        {file.name} · {formatBytes(file.size)}
      </div>
    </>
  );
}

function FileBody({ item, roomId }: { item: Item; roomId: string }) {
  const file = item.file;
  if (!file) return null;
  return (
    <>
      <div className="file-row">
        <FileBadge name={file.name} />
        <div className="file-info">
          <div className="file-name" title={file.name}>
            {file.name}
          </div>
          <div className="file-size">{formatBytes(file.size)}</div>
        </div>
        <a className="btn btn-primary file-get" href={fileUrl(roomId, file, true)} download={file.name}>
          <Download size={16} />
          받기
        </a>
      </div>
      <Caption text={item.text} />
    </>
  );
}

function MainActions({ item, roomId }: { item: Item; roomId: string }) {
  switch (item.kind) {
    case 'text':
      return (
        <>
          {looksLikeHtml(item.text) && (
            <HtmlPreviewButton src={itemHtmlSrc(roomId, item.id)} title={item.title ?? 'HTML 코드'} />
          )}
          <CopyButton text={item.text ?? ''} />
        </>
      );
    case 'link':
      return (
        <>
          <CopyButton text={item.url ?? ''} label="주소 복사" />
          <SideButton url={item.url ?? ''} />
          <a className="btn btn-sm btn-soft" href={item.url} target="_blank" rel="noopener noreferrer">
            <ExternalLink size={15} />
            열기
          </a>
        </>
      );
    case 'image':
    case 'video':
      return item.file ? (
        <a className="btn btn-sm" href={fileUrl(roomId, item.file, true)} download={item.file.name}>
          <Download size={15} />
          저장
        </a>
      ) : null;
    case 'file':
      if (isHtmlFile(item.file) && item.file) {
        return <HtmlPreviewButton src={htmlFileSrc(roomId, item.file)} title={item.file.name} className="btn-soft" />;
      }
      return item.file?.type === 'application/pdf' ? (
        <a className="btn btn-sm" href={fileUrl(roomId, item.file)} target="_blank" rel="noopener noreferrer">
          <ExternalLink size={15} />
          열어 보기
        </a>
      ) : null;
    default:
      return null;
  }
}

/** ◧ 나란히: 이 링크는 왼쪽 창, 자료는 오른쪽 창 (연수생 PC 화면에서만) */
function SideButton({ url }: { url: string }) {
  const side = useSideOpen();
  if (!side || !url) return null;
  return (
    <button
      type="button"
      className="btn btn-sm side-btn"
      onClick={() => side.open(url)}
      title={side.inPanel ? '이 링크를 왼쪽 실습 창에서 열어요' : '이 링크는 왼쪽 창, 자료창은 오른쪽에 나란히 열어요'}
    >
      <Columns2 size={15} />
      {side.inPanel ? '왼쪽에 열기' : '나란히'}
    </button>
  );
}

// ───────── 강사 전용 ─────────

function AdminActions({
  item,
  actions,
  first,
  last,
  onEdit,
  onMenu,
}: {
  item: Item;
  actions: ItemActions;
  first?: boolean;
  last?: boolean;
  onEdit: () => void;
  onMenu: (open: boolean) => void;
}) {
  const menu = usePopover();
  const pop = useRef<HTMLSpanElement>(null);
  // 첨부 메뉴처럼 기본은 위로 펼침. 위에 자리가 모자라면(위쪽 막대·안내판에 가리면) 아래로,
  // 위·아래 모두 모자라면(작은 창) ⋯ 단추 왼쪽에 보이는 칸 안으로 맞춤
  const [place, setPlace] = useState<{ mode: 'up' | 'down' | 'side'; top?: number; maxH?: number }>({ mode: 'up' });

  useLayoutEffect(() => {
    onMenu(menu.open);
    if (!menu.open) {
      setPlace({ mode: 'up' });
      return;
    }
    const wrap = menu.ref.current;
    const el = pop.current;
    if (!wrap || !el) return;
    const doc = wrap.ownerDocument;
    const win = doc.defaultView ?? window;
    const r = wrap.getBoundingClientRect();
    const h = el.scrollHeight;
    const dock = Number.parseFloat(win.getComputedStyle(doc.documentElement).getPropertyValue('--dock-h')) || 0;
    const minTop = Math.max(0, doc.querySelector('.topbar')?.getBoundingClientRect().bottom ?? 0) + 6;
    const maxBottom = win.innerHeight - dock - 6;
    if (r.top - 6 - h >= minTop) setPlace({ mode: 'up' });
    else if (r.bottom + 6 + h <= maxBottom) setPlace({ mode: 'down' });
    else {
      const room = Math.max(120, maxBottom - minTop);
      const top = Math.max(minTop, Math.min(r.top + r.height / 2 - h / 2, maxBottom - Math.min(h, room)));
      setPlace({ mode: 'side', top: top - r.top, maxH: h > room ? room : undefined });
    }
  }, [menu.open, menu.ref, onMenu]);

  const run = (fn: () => void) => () => {
    menu.setOpen(false);
    fn();
  };

  const onGrab = (e: DragEvent<HTMLButtonElement>) => {
    const card = e.currentTarget.closest<HTMLElement>('[data-drop-id]');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData(DRAG_TYPE, item.id);
    if (card) {
      // 손잡이만이 아니라 카드 전체가 따라오게
      const r = card.getBoundingClientRect();
      e.dataTransfer.setDragImage(card, e.clientX - r.left, e.clientY - r.top);
    }
    menu.setOpen(false);
    actions.onDragStart?.(item);
  };

  return (
    <span className="admin-actions">
      {actions.onDragStart && (
        <button
          type="button"
          className="icon-btn sm drag-handle"
          draggable
          title="끌어서 순서 바꾸기 (화면 위 '맨 위로' 칸에 놓으면 맨 위로)"
          aria-label="끌어서 순서 바꾸기"
          onDragStart={onGrab}
          onDragEnd={() => actions.onDragEnd?.()}
        >
          <GripVertical size={16} />
        </button>
      )}
      {item.kind === 'link' && (
        <ConfirmButton
          className="icon-btn sm push-btn"
          title="연수생 화면에 '이 링크 열기' 알림 띄우기"
          confirmLabel="알림 보낼까요?"
          onConfirm={() => actions.onPush(item)}
        >
          <BellRing size={16} />
        </ConfirmButton>
      )}
      <button
        type="button"
        className={cls('icon-btn sm', item.pinned && 'is-on')}
        title={item.pinned ? '고정 풀기' : '위에 고정'}
        aria-label={item.pinned ? '고정 풀기' : '위에 고정'}
        onClick={() => actions.onPin(item)}
      >
        {item.pinned ? <PinOff size={16} /> : <Pin size={16} />}
      </button>
      <span className="pop-wrap" ref={menu.ref}>
        <button
          type="button"
          className={cls('icon-btn sm', menu.open && 'is-on')}
          title="더 보기"
          aria-label="더 보기"
          aria-haspopup="menu"
          aria-expanded={menu.open}
          onClick={() => menu.setOpen(!menu.open)}
        >
          <Ellipsis size={17} />
        </button>
        {menu.open && (
          <span
            ref={pop}
            className={cls('popover menu', place.mode === 'up' && 'is-up', place.mode === 'side' && 'is-side')}
            style={place.mode === 'side' ? { top: place.top, maxHeight: place.maxH } : undefined}
            role="menu"
          >
            <button type="button" role="menuitem" onClick={run(onEdit)}>
              <Pencil size={15} />
              {item.kind === 'text' ? '글 고치기' : item.kind === 'divider' ? '제목 고치기' : '제목·설명 고치기'}
            </button>
            <button type="button" role="menuitem" disabled={first} onClick={run(() => actions.onMove(item, 'top'))}>
              <ArrowUpToLine size={15} />
              맨 위로 올리기
            </button>
            <button type="button" role="menuitem" disabled={first} onClick={run(() => actions.onMove(item, 'up'))}>
              <ArrowUp size={15} />위로 올리기
            </button>
            <button type="button" role="menuitem" disabled={last} onClick={run(() => actions.onMove(item, 'down'))}>
              <ArrowDown size={15} />
              아래로 내리기
            </button>
            <button type="button" role="menuitem" disabled={last} onClick={run(() => actions.onMove(item, 'bottom'))}>
              <ArrowDownToLine size={15} />
              맨 아래로 내리기
            </button>
            <button type="button" role="menuitem" onClick={run(() => actions.onHide(item))}>
              <EyeOff size={15} />
              거두기 (보낼 준비로)
            </button>
            <span className="menu-sep" />
            <ConfirmButton className="menu-danger" title="삭제" confirmLabel="한 번 더 누르면 삭제" onConfirm={run(() => actions.onDelete(item))}>
              <Trash2 size={15} />
              삭제
            </ConfirmButton>
          </span>
        )}
      </span>
    </span>
  );
}

function useAutoGrow(ref: RefObject<HTMLTextAreaElement | null>, value: string, max: number) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight + 2, max)}px`;
  }, [ref, value, max]);
}

/** 자료 고치기: 텍스트는 본문, 링크는 제목·설명, 파일은 설명, 구분선은 제목 */
function ItemEditor({ item, actions, onDone }: { item: Item; actions: ItemActions; onDone: () => void }) {
  const hasTitle = item.kind === 'link' || item.kind === 'divider';
  const hasText = item.kind !== 'divider';
  const [title, setTitle] = useState(item.title ?? '');
  const [text, setText] = useState(item.text ?? '');
  const [saving, setSaving] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  useAutoGrow(area, text, 360);

  const save = async () => {
    if (saving) return;
    if (item.kind === 'text' && !text.trim()) return;
    const patch: ItemEdit = {};
    if (hasTitle && title.trim() !== (item.title ?? '')) patch.title = title.trim();
    if (hasText && text.trim() !== (item.text ?? '').trim()) patch.text = text;
    if (Object.keys(patch).length === 0) {
      onDone();
      return;
    }
    setSaving(true);
    const ok = await actions.onEdit(item, patch);
    setSaving(false);
    if (ok) onDone();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onDone();
    } else if (e.key === 'Enter' && !e.nativeEvent.isComposing && (e.ctrlKey || e.metaKey || e.currentTarget.tagName === 'INPUT')) {
      e.preventDefault();
      void save();
    }
  };

  const label =
    item.kind === 'link' ? item.url : item.kind === 'image' || item.kind === 'video' || item.kind === 'file' ? item.file?.name : null;

  return (
    <div className={cls('editor', item.kind === 'divider' && 'editor-inline')}>
      {label && <div className="editor-label">{label}</div>}
      {hasTitle && (
        <input
          className="input"
          value={title}
          maxLength={MAX_TITLE}
          autoFocus
          placeholder={item.kind === 'link' ? '제목 (비우면 사이트 이름이 보여요)' : '구분선 제목 (비우면 선만 보여요)'}
          aria-label="제목"
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={onKeyDown}
        />
      )}
      {hasText && (
        <textarea
          ref={area}
          className="input"
          value={text}
          maxLength={MAX_TEXT}
          rows={item.kind === 'text' ? 3 : 2}
          autoFocus={!hasTitle}
          placeholder={item.kind === 'text' ? '내용' : '설명 (선택)'}
          aria-label={item.kind === 'text' ? '내용' : '설명'}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
        />
      )}
      <div className="editor-actions">
        <span className="editor-hint">{hasText ? 'Ctrl+Enter 저장 · Esc 취소' : 'Enter 저장 · Esc 취소'}</span>
        <button type="button" className="btn btn-sm" onClick={onDone} disabled={saving}>
          취소
        </button>
        <button
          type="button"
          className="btn btn-sm btn-primary"
          onClick={() => void save()}
          disabled={saving || (item.kind === 'text' && !text.trim())}
        >
          저장
        </button>
      </div>
    </div>
  );
}
