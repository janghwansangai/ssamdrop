import { Ellipsis, Maximize2, Minimize2, Undo2 } from 'lucide-react';
import { useRef } from 'react';
import { cls } from '../lib/format';
import { TEXT_SCALES } from '../trainee/usePip';
import { Logo, usePopover } from './ui';

// 📌 위에 띄운 창을 '접은' 모습: 작은 막대에 새로 온 것만 알려 주고, 누르면 다시 펼침.

/** 접은 뒤 새로 생긴 것 (펼치면 다시 셈) */
export function useSinceFold<T extends { id: string }>(folded: boolean, list: T[]): T[] {
  const base = useRef<Set<string> | null>(null);
  if (!folded) {
    base.current = null;
    return [];
  }
  base.current ??= new Set(list.map((x) => x.id));
  const seen = base.current;
  return list.filter((x) => !seen.has(x.id));
}

export function PipMini({
  title,
  count,
  countLabel,
  latest,
  onUnfold,
}: {
  title: string;
  count: number;
  /** '새 자료', '새 제출' */
  countLabel: string;
  /** 가장 최근에 온 것 한 줄 */
  latest?: string;
  onUnfold: () => void;
}) {
  return (
    <button
      type="button"
      className={cls('pip-mini', count > 0 && 'has-new')}
      onClick={onUnfold}
      title="눌러서 펼치기"
    >
      <Logo size={24} withName={false} />
      <span className="pip-mini-text">
        <b>{title}</b>
        <small>{latest ?? '새로 오면 여기에 알려 줘요 · 누르면 펼쳐요'}</small>
      </span>
      {count > 0 && (
        <span className="pip-mini-badge">
          {countLabel} {count}
        </span>
      )}
      <Maximize2 size={16} className="pip-mini-open" />
    </button>
  );
}

/** 띄운 창 위쪽 줄의 '작게 숨기기' 버튼 (withLabel: 글자도 함께) */
export function FoldButton({ onFold, withLabel }: { onFold: () => void; withLabel?: boolean }) {
  return (
    <button
      type="button"
      className={cls(withLabel ? 'fold-btn' : 'icon-btn')}
      title="작게 숨기기 — 작은 막대로 줄여 두고, 새로 오면 알려 줘요"
      aria-label="작게 숨기기"
      onClick={onFold}
    >
      <Minimize2 size={16} />
      {withLabel && <span>숨기기</span>}
    </button>
  );
}

/** 띄운 창 위쪽 줄의 ⋯: 글자 크기 · 원래 탭으로 되돌리기 */
export function PipMenu({
  textScale,
  onTextScale,
  onReturn,
}: {
  textScale: number;
  onTextScale: (scale: number) => void;
  onReturn: () => void;
}) {
  const menu = usePopover();
  return (
    <span className="pop-wrap" ref={menu.ref}>
      <button
        type="button"
        className={cls('icon-btn', menu.open && 'is-on')}
        aria-label="글자 크기 · 되돌리기"
        title="글자 크기 · 원래 탭으로 되돌리기"
        aria-haspopup="menu"
        aria-expanded={menu.open}
        onClick={() => menu.setOpen(!menu.open)}
      >
        <Ellipsis size={18} />
      </button>
      {menu.open && (
        <span className="popover menu pip-menu" role="menu">
          <span className="pip-menu-label">글자 크기</span>
          <span className="pip-text-scales" role="group" aria-label="글자 크기">
            {TEXT_SCALES.map((t, i) => (
              <button
                key={t.value}
                type="button"
                className={cls(textScale === t.value && 'is-on')}
                aria-pressed={textScale === t.value}
                title={t.label}
                aria-label={t.label}
                onClick={() => onTextScale(t.value)}
              >
                <span style={{ fontSize: 12 + i * 3 }}>가</span>
              </button>
            ))}
          </span>
          <span className="menu-sep" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              menu.setOpen(false);
              onReturn();
            }}
          >
            <Undo2 size={15} />
            원래 탭으로 되돌리기
          </button>
        </span>
      )}
    </span>
  );
}
