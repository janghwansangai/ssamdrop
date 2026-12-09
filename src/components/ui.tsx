import { Check, Copy, LoaderCircle } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { cls } from '../lib/format';
import { useToast } from './Toaster';

export function Logo({ size = 28, withName = true }: { size?: number; withName?: boolean }) {
  return (
    <span className="logo">
      <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
        <rect width="64" height="64" rx="16" fill="var(--accent)" />
        <path
          d="M32 15v22m0 0-8.5-8.5M32 37l8.5-8.5M18 41v4a4 4 0 0 0 4 4h20a4 4 0 0 0 4-4v-4"
          fill="none"
          stroke="#fff"
          strokeWidth="5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      {withName && <span className="logo-name">쌤드롭</span>}
    </span>
  );
}

export function Splash() {
  return (
    <div className="splash" aria-busy="true">
      <Logo size={44} withName={false} />
      <LoaderCircle className="spin" size={22} aria-label="불러오는 중" />
    </div>
  );
}

/** win: 버튼이 있는 창 ('항상 위에 띄우기' 창에서 누르면 그 창 기준으로 복사해야 함) */
export async function copyText(text: string, win: Window = window): Promise<boolean> {
  try {
    if (win.navigator.clipboard && win.isSecureContext) {
      await win.navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 아래 예전 방식으로 다시 시도
  }
  const doc = win.document;
  const ta = doc.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  doc.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = doc.execCommand('copy');
  } catch {
    ok = false;
  }
  ta.remove();
  return ok;
}

export function CopyButton({ text, label = '복사', className }: { text: string; label?: string; className?: string }) {
  const [done, setDone] = useState(false);
  const toast = useToast();
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return (
    <button
      type="button"
      className={cls('btn btn-sm', done && 'is-done', className)}
      onClick={async (e) => {
        if (await copyText(text, e.currentTarget.ownerDocument.defaultView ?? window)) {
          setDone(true);
          window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => setDone(false), 1600);
        } else {
          toast('복사하지 못했어요. 직접 선택해서 복사해 주세요.', 'error');
        }
      }}
    >
      {done ? <Check size={15} /> : <Copy size={15} />}
      <span>{done ? '복사됨' : label}</span>
    </button>
  );
}

/** 한 번 누르면 '정말?'으로 바뀌고, 3초 안에 한 번 더 누르면 실행 */
export function ConfirmButton({
  onConfirm,
  children,
  confirmLabel,
  className,
  title,
}: {
  onConfirm: () => void;
  children: ReactNode;
  confirmLabel: string;
  className?: string;
  title?: string;
}) {
  const [armed, setArmed] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return (
    <button
      type="button"
      title={title}
      aria-label={armed ? confirmLabel : title}
      className={cls(className, armed && 'is-armed')}
      onClick={() => {
        if (armed) {
          window.clearTimeout(timer.current);
          setArmed(false);
          onConfirm();
          return;
        }
        setArmed(true);
        timer.current = window.setTimeout(() => setArmed(false), 3000);
      }}
    >
      {armed ? <span className="armed-label">{confirmLabel}</span> : children}
    </button>
  );
}

/** 바깥을 누르거나 Esc를 누르면 닫히는 작은 팝업 */
export function usePopover() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    // 팝업이 그려진 창(문서) 기준
    const doc = ref.current?.ownerDocument ?? document;
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    doc.addEventListener('pointerdown', onDown);
    doc.addEventListener('keydown', onKey);
    return () => {
      doc.removeEventListener('pointerdown', onDown);
      doc.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return { open, setOpen, ref };
}
