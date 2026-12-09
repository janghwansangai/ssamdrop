import { Download, X } from 'lucide-react';
import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useViewWindow } from '../lib/view';

export function Lightbox({
  src,
  name,
  downloadHref,
  onClose,
}: {
  src: string;
  name: string;
  downloadHref: string;
  onClose: () => void;
}) {
  const win = useViewWindow();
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
    <div className="lightbox" role="dialog" aria-modal="true" aria-label={name} onClick={onClose}>
      <div className="lightbox-bar" onClick={(e) => e.stopPropagation()}>
        <span className="lightbox-name">{name}</span>
        <a className="btn btn-sm" href={downloadHref} download={name}>
          <Download size={15} />
          원본 저장
        </a>
        <button type="button" className="icon-btn on-dark" onClick={onClose} aria-label="닫기">
          <X size={20} />
        </button>
      </div>
      <img src={src} alt={name} onClick={(e) => e.stopPropagation()} />
    </div>,
    win.document.body,
  );
}
