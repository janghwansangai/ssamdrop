import { ArrowDown, ChevronsUp, Pin } from 'lucide-react';
import { type DragEvent, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Item } from '../../shared/types';
import type { ConnState } from '../lib/realtime';
import { cls, dayKey, formatDay, itemLabel } from '../lib/format';
import { useViewWindow } from '../lib/view';
import { DRAG_TYPE, type ItemActions, ItemCard } from './ItemCard';

// 스크롤은 타임라인이 지금 그려진 창 기준 ('항상 위에 띄우기' 창으로 옮겨 가도 그대로)

function isNearBottom(win: Window): boolean {
  return win.innerHeight + win.scrollY >= win.document.documentElement.scrollHeight - 160;
}

function scrollToBottom(win: Window, smooth: boolean): void {
  win.scrollTo({ top: win.document.documentElement.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
}

/** 고정 목록 등에서 자료를 눌렀을 때 그 자료로 이동하고 잠깐 강조 */
export function jumpTo(id: string, doc: Document = document): void {
  const el = doc.getElementById(`item-${id}`);
  if (!el) return;
  scrollIntoClearView(el, doc);
  el.classList.remove('flash');
  void el.offsetWidth;
  el.classList.add('flash');
  window.setTimeout(() => el.classList.remove('flash'), 1800);
}

/** 위쪽 고정 줄(안내판·고정 칩이 들어 있어 작은 창에서는 꽤 큼)과 아래 입력칸 사이의 '보이는 칸' 가운데로 옮김.
 *  scrollIntoView(center)는 고정 줄 높이를 몰라서, 자료창처럼 낮은 창에서는 자료가 고정 줄 뒤에 가려졌음 */
function scrollIntoClearView(el: HTMLElement, doc: Document): void {
  const win = doc.defaultView ?? window;
  for (let p = el.parentElement; p && p !== doc.body; p = p.parentElement) {
    const oy = win.getComputedStyle(p).overflowY;
    if ((oy === 'auto' || oy === 'scroll') && p.scrollHeight > p.clientHeight) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
  }
  const top = doc.querySelector('.topbar')?.getBoundingClientRect().bottom ?? 0;
  const bottom = doc.querySelector('.dock')?.getBoundingClientRect().top ?? win.innerHeight;
  const r = el.getBoundingClientRect();
  const room = bottom - top;
  const at = r.height + 24 < room ? top + (room - r.height) / 2 : top + 12;
  win.scrollBy({ top: r.top - at, behavior: 'smooth' });
}

interface TimelineProps {
  items: Item[];
  roomId: string;
  loaded: boolean;
  /** always: 새 자료가 오면 항상 아래로 / near: 맨 아래를 보고 있을 때만 */
  follow: 'always' | 'near';
  actions?: ItemActions;
  empty: ReactNode;
}

/** 끌어 놓을 자리: before = 그 자료 바로 위 (null = 맨 아래), top = '맨 위로' 칸 */
type DropAt = { before: string | null; top?: boolean };

export function Timeline({ items, roomId, loaded, follow, actions, empty }: TimelineProps) {
  const win = useViewWindow();
  const [ready, setReady] = useState(false);
  const [unseen, setUnseen] = useState(0);
  const seen = useRef(new Set<string>());
  const nearBottom = useRef(true);

  // ── 끌어서 순서 바꾸기 (강사 화면) ──
  const listRef = useRef<HTMLDivElement>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const dragRef = useRef<string | null>(null);
  const dropAt = useRef<DropAt | null>(null);
  /** 놓을 자리 표시 선 (목록 위쪽에서 잰 y) */
  const [line, setLine] = useState<number | null>(null);
  const [overTop, setOverTop] = useState(false);
  /** '맨 위로' 칸 자리 (위쪽 막대 바로 아래) */
  const [zone, setZone] = useState<{ top: number; left: number; width: number } | null>(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;

  const endDrag = useCallback(() => {
    dragRef.current = null;
    dropAt.current = null;
    setDragId(null);
    setLine(null);
    setOverTop(false);
    setZone(null);
  }, []);

  const canDrag = !!actions?.onMoveBefore;
  const cardActions = useMemo<ItemActions | undefined>(
    () =>
      actions && canDrag
        ? {
            ...actions,
            onDragStart: (item) => {
              dragRef.current = item.id;
              dropAt.current = null;
              const doc = win.document;
              const lr = listRef.current?.getBoundingClientRect();
              const top = Math.max(0, doc.querySelector('.topbar')?.getBoundingClientRect().bottom ?? 0) + 8;
              // 끌기가 시작된 다음에 화면을 바꿈 (dragstart 안에서 바꾸면 크롬이 끌기를 취소하기도 함)
              win.setTimeout(() => {
                if (dragRef.current !== item.id) return;
                setDragId(item.id);
                if (lr) setZone({ top, left: lr.left, width: lr.width });
              }, 0);
            },
            onDragEnd: endDrag,
          }
        : actions,
    [actions, canDrag, win, endDrag],
  );

  /** 놓기: 제자리면 아무것도 안 함 */
  const finishDrop = () => {
    const id = dragRef.current;
    const at = dropAt.current;
    endDrag();
    const list = itemsRef.current;
    const idx = list.findIndex((i) => i.id === id);
    const item = list[idx];
    if (!item || !at || !actions) return;
    if (at.top) {
      if (idx > 0) actions.onMove(item, 'top');
    } else if (at.before === null) {
      if (idx < list.length - 1) actions.onMove(item, 'bottom');
    } else if (at.before !== item.id && list[idx + 1]?.id !== at.before) {
      actions.onMoveBefore?.(item, at.before);
    }
  };

  const onListDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!dragRef.current || !e.dataTransfer.types.includes(DRAG_TYPE)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const card = (e.target as HTMLElement).closest<HTMLElement>('[data-drop-id]');
    const list = listRef.current;
    if (!card || !list) return; // 카드 사이 빈 곳·날짜 줄: 마지막 자리 그대로
    const r = card.getBoundingClientRect();
    const after = e.clientY > r.top + r.height / 2;
    const id = card.dataset.dropId ?? '';
    const all = itemsRef.current;
    const idx = all.findIndex((i) => i.id === id);
    if (idx < 0) return;
    dropAt.current = { before: after ? (all[idx + 1]?.id ?? null) : id };
    setLine((after ? r.bottom + 6 : r.top - 6) - list.getBoundingClientRect().top);
    setOverTop(false);
  };

  // 끄는 동안 화면 위·아래 끝 가까이 가면 저절로 스크롤 (긴 목록에서도 맨 위까지 빨리)
  useEffect(() => {
    if (!dragId) return;
    const doc = win.document;
    let y = -1;
    let raf = 0;
    const onOver = (e: globalThis.DragEvent) => {
      y = e.clientY;
    };
    const tick = () => {
      if (y >= 0) {
        const topEdge = (zone?.top ?? 0) + 52;
        const dock = Number.parseFloat(win.getComputedStyle(doc.documentElement).getPropertyValue('--dock-h')) || 0;
        const bottomEdge = win.innerHeight - dock;
        if (y > topEdge && y < topEdge + 70) win.scrollBy(0, -Math.ceil((topEdge + 70 - y) / 3));
        else if (y > bottomEdge - 70) win.scrollBy(0, Math.ceil((y - (bottomEdge - 70)) / 3));
      }
      raf = win.requestAnimationFrame(tick);
    };
    // 카드가 다른 곳에서 지워지는 등으로 끌기 끝 소식을 못 받아도 정리
    const onEnd = () => win.setTimeout(() => dragRef.current === dragId && endDrag(), 0);
    doc.addEventListener('dragover', onOver, true);
    doc.addEventListener('dragend', onEnd, true);
    doc.addEventListener('drop', onEnd, true);
    raf = win.requestAnimationFrame(tick);
    return () => {
      win.cancelAnimationFrame(raf);
      doc.removeEventListener('dragover', onOver, true);
      doc.removeEventListener('dragend', onEnd, true);
      doc.removeEventListener('drop', onEnd, true);
    };
  }, [dragId, zone, win, endDrag]);

  useEffect(() => {
    const onScroll = () => {
      nearBottom.current = isNearBottom(win);
      if (nearBottom.current) setUnseen(0);
    };
    win.addEventListener('scroll', onScroll, { passive: true });
    return () => win.removeEventListener('scroll', onScroll);
  }, [win]);

  // 아래 입력창이 커지거나 위에 고정 목록이 생겨 화면 높이가 바뀌어도,
  // 맨 아래를 보고 있었다면 가장 최근 자료가 가려지지 않게 계속 맨 아래로
  useEffect(() => {
    if (!ready) return;
    const ro = new win.ResizeObserver(() => {
      if (nearBottom.current) scrollToBottom(win, false);
    });
    ro.observe(win.document.body);
    return () => ro.disconnect();
  }, [ready, win]);

  // 처음 목록을 받으면 맨 아래(가장 최근 자료)로
  useLayoutEffect(() => {
    if (!loaded || ready) return;
    for (const item of items) seen.current.add(item.id);
    scrollToBottom(win, false);
    nearBottom.current = true;
    setReady(true);
  }, [loaded, ready, items, win]);

  // 다른 창으로 옮겨 가면(항상 위에 띄우기) 그 창에서 가장 최근 자료부터
  const shownIn = useRef(win);
  useLayoutEffect(() => {
    if (shownIn.current === win) return;
    shownIn.current = win;
    nearBottom.current = true;
    setUnseen(0);
    scrollToBottom(win, false);
  }, [win]);

  // 새 자료가 도착하면
  useEffect(() => {
    if (!ready) return;
    let added = 0;
    for (const item of items) {
      if (!seen.current.has(item.id)) {
        seen.current.add(item.id);
        added++;
      }
    }
    if (added === 0) return;
    if (follow === 'always' || nearBottom.current) {
      // 보이는 창의 프레임에 맞춰 (원래 탭이 뒤에 숨어 있어도 띄운 창에서는 움직이게)
      win.requestAnimationFrame(() => scrollToBottom(win, true));
    } else {
      setUnseen((n) => n + added);
    }
  }, [items, ready, follow, win]);

  if (!loaded) {
    return (
      <div className="timeline" aria-busy="true">
        <div className="skeleton" />
        <div className="skeleton short" />
        <div className="skeleton" />
      </div>
    );
  }

  if (items.length === 0) return <div className="empty">{empty}</div>;

  const rows: ReactNode[] = [];
  let lastDay = '';
  items.forEach((item, index) => {
    const day = dayKey(item.createdAt);
    if (day !== lastDay) {
      rows.push(
        <div key={`day-${item.id}`} className="day-sep">
          <span>{formatDay(item.createdAt)}</span>
        </div>,
      );
      lastDay = day;
    }
    rows.push(
      <ItemCard
        key={item.id}
        item={item}
        roomId={roomId}
        animate={ready}
        actions={cardActions}
        first={index === 0}
        last={index === items.length - 1}
        dragging={item.id === dragId}
      />,
    );
  });

  return (
    <div
      ref={listRef}
      className={cls('timeline', dragId && 'is-sorting')}
      onDragOver={canDrag ? onListDragOver : undefined}
      onDrop={
        canDrag
          ? (e) => {
              if (!dragRef.current) return;
              e.preventDefault();
              finishDrop();
            }
          : undefined
      }
    >
      {dragId && zone && (
        <div
          className={cls('drop-top', overTop && 'is-over')}
          style={{ top: zone.top, left: zone.left, width: zone.width }}
          onDragOver={(e) => {
            e.preventDefault();
            e.stopPropagation();
            e.dataTransfer.dropEffect = 'move';
            dropAt.current = { before: null, top: true };
            setOverTop(true);
            setLine(null);
          }}
          onDragLeave={() => setOverTop(false)}
          onDrop={(e) => {
            e.preventDefault();
            e.stopPropagation();
            finishDrop();
          }}
        >
          <ChevronsUp size={18} />
          여기에 놓으면 맨 위로
        </div>
      )}
      {line !== null && <div className="drop-line" style={{ top: line }} aria-hidden="true" />}
      {rows}
      {unseen > 0 && (
        <button
          type="button"
          className="new-pill"
          onClick={() => {
            scrollToBottom(win, true);
            setUnseen(0);
          }}
        >
          <ArrowDown size={16} />새 자료 {unseen}개
        </button>
      )}
    </div>
  );
}

export function PinnedBar({ items }: { items: Item[] }) {
  const win = useViewWindow();
  if (items.length === 0) return null;
  return (
    <div className="pinned-bar">
      <span className="pinned-label">
        <Pin size={13} />
        고정
      </span>
      <div className="pinned-list">
        {items.map((item) => (
          <button key={item.id} type="button" className="pinned-chip" onClick={() => jumpTo(item.id, win.document)}>
            {itemLabel(item)}
          </button>
        ))}
      </div>
    </div>
  );
}

export function ConnBadge({ conn, online }: { conn: ConnState; online: number }) {
  const label = conn === 'open' ? `${online}명` : conn === 'connecting' ? '연결 중' : '다시 연결 중';
  const title =
    conn === 'open' ? `지금 ${online}명이 보고 있어요` : '실시간 연결을 기다리는 중이에요';
  return (
    <span className={cls('conn', `conn-${conn}`)} title={title}>
      <span className="conn-dot" aria-hidden="true" />
      {label}
    </span>
  );
}
