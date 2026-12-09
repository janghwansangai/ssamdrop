import { Code2, Monitor, Play, RotateCw, ShieldCheck, Smartphone, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { cls } from '../lib/format';
import { useViewWindow } from '../lib/view';

// 받은 HTML을 큰 창에서 바로 실행해 보기.
// 다른 출처로 취급되는 격리된 틀이라 쌤드롭 로그인 정보·다른 자료에는 손댈 수 없음.
const SANDBOX = 'allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox';

export function HtmlPreview({ src, title, onClose }: { src: string; title: string; onClose: () => void }) {
  const win = useViewWindow();
  const [phone, setPhone] = useState(false);
  const [run, setRun] = useState(0);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    win.addEventListener('keydown', onKey);
    const body = win.document.body;
    const prev = body.style.overflow;
    body.style.overflow = 'hidden';
    return () => {
      win.removeEventListener('keydown', onKey);
      body.style.overflow = prev;
    };
  }, [onClose, win]);

  return createPortal(
    <div className="hp-backdrop" onClick={onClose}>
      <div
        className="hp-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={`${title} 미리 보기`}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="hp-head">
          <span className="hp-icon" aria-hidden="true">
            <Code2 size={18} />
          </span>
          <div className="hp-title">
            <b title={title}>{title}</b>
            <span>
              <ShieldCheck size={12} /> 격리된 미리 보기 — 로그인 정보·다른 자료에는 접근할 수 없어요
            </span>
          </div>
          <div className="seg" role="group" aria-label="화면 폭">
            <button
              type="button"
              aria-pressed={!phone}
              className={cls(!phone && 'is-on')}
              onClick={() => setPhone(false)}
              title="PC 화면 폭"
            >
              <Monitor size={14} />
              <span className="hp-seg-label">PC</span>
            </button>
            <button
              type="button"
              aria-pressed={phone}
              className={cls(phone && 'is-on')}
              onClick={() => setPhone(true)}
              title="휴대폰 화면 폭"
            >
              <Smartphone size={14} />
              <span className="hp-seg-label">휴대폰</span>
            </button>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={() => setRun(run + 1)}
            title="처음부터 다시 실행"
            aria-label="다시 실행"
          >
            <RotateCw size={17} />
          </button>
          <button type="button" className="icon-btn" onClick={onClose} title="닫기 (Esc)" aria-label="닫기">
            <X size={19} />
          </button>
        </header>
        <div className={cls('hp-stage', phone && 'is-phone')}>
          <iframe key={run} src={src} title={`${title} 미리 보기`} sandbox={SANDBOX} referrerPolicy="no-referrer" />
        </div>
      </div>
    </div>,
    win.document.body,
  );
}

/** [▶ 미리 보기] 버튼 + 창 */
export function HtmlPreviewButton({ src, title, className }: { src: string; title: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      <button
        type="button"
        className={cls('btn btn-sm', className)}
        onClick={() => setOpen(true)}
        title="이 HTML을 바로 실행해 봐요 (격리된 창)"
      >
        <Play size={14} />
        미리 보기
      </button>
      {open && <HtmlPreview src={src} title={title} onClose={close} />}
    </>
  );
}
