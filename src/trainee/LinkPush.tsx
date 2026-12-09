import { BellRing, Columns2, ExternalLink, Globe, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { youTubeOf } from '../lib/embeds';
import { hostOf } from '../lib/format';
import type { LinkPush } from '../lib/realtime';
import { useViewWindow } from '../lib/view';

/** 강사님이 '이 링크 열기'를 눌렀을 때 연수생 화면에 뜨는 알림 (브라우저가 막지 않도록 연수생이 직접 눌러 엶) */
export function LinkPushPopup({
  push,
  onClose,
  onLeft,
}: {
  push: LinkPush;
  onClose: () => void;
  /** 나란히 열기로 연 자료창: 왼쪽 실습 창에 열기 */
  onLeft?: (url: string) => void;
}) {
  const win = useViewWindow();
  const open = useRef<HTMLAnchorElement & HTMLButtonElement>(null);
  const url = push.item.url ?? '';

  useEffect(() => {
    open.current?.focus({ preventScroll: true });
  }, [push.at]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    win.addEventListener('keydown', onKey);
    return () => win.removeEventListener('keydown', onKey);
  }, [onClose, win]);

  return createPortal(
    <div className="push-backdrop" onClick={onClose}>
      <div
        key={push.at}
        className="push-card"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="push-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="push-head">
          <span className="push-bell" aria-hidden="true">
            <BellRing size={20} />
          </span>
          <b id="push-title">강사님이 이 링크를 열어 달라고 해요</b>
          <button type="button" className="icon-btn sm" aria-label="닫기" onClick={onClose}>
            <X size={17} />
          </button>
        </div>
        <div className="push-link">
          <span className="link-icon">
            <Globe size={20} />
          </span>
          <span className="link-main">
            <span className="link-title">{push.item.title ?? (youTubeOf(url) ? '유튜브 영상' : hostOf(url))}</span>
            <span className="link-url">{url}</span>
          </span>
        </div>
        <div className="push-actions">
          <button type="button" className="btn" onClick={onClose}>
            나중에
          </button>
          {onLeft ? (
            <>
              <a className="btn" href={url} target="_blank" rel="noopener noreferrer" onClick={onClose}>
                <ExternalLink size={16} />새 탭
              </a>
              <button
                ref={open}
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  onLeft(url);
                  onClose();
                }}
              >
                <Columns2 size={16} />
                왼쪽 창에서 열기
              </button>
            </>
          ) : (
            <a ref={open} className="btn btn-primary" href={url} target="_blank" rel="noopener noreferrer" onClick={onClose}>
              <ExternalLink size={16} />새 탭에서 열기
            </a>
          )}
        </div>
      </div>
    </div>,
    win.document.body,
  );
}
