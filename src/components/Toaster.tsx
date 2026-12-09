import { createContext, type ReactNode, useCallback, useContext, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

type ToastKind = 'info' | 'success' | 'error';
interface Toast {
  id: number;
  message: string;
  kind: ToastKind;
}

type ShowToast = (message: string, kind?: ToastKind) => void;
/** 알림을 보여 줄 자리 (null = 원래 화면). '항상 위에 띄우기' 창이 열리면 그 창으로 */
type SetToastHost = (el: HTMLElement | null) => void;

const ToastContext = createContext<ShowToast>(() => undefined);
const ToastHostContext = createContext<SetToastHost>(() => undefined);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const nextId = useRef(1);

  const show = useCallback<ShowToast>((message, kind = 'info') => {
    const id = nextId.current++;
    setToasts((list) => [...list.slice(-2), { id, message, kind }]);
    window.setTimeout(() => setToasts((list) => list.filter((t) => t.id !== id)), kind === 'error' ? 5000 : 2600);
  }, []);

  const box = (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.kind}`}>
          {t.message}
        </div>
      ))}
    </div>
  );

  return (
    <ToastContext.Provider value={show}>
      <ToastHostContext.Provider value={setHost}>
        {children}
        {host ? createPortal(box, host) : box}
      </ToastHostContext.Provider>
    </ToastContext.Provider>
  );
}

export function useToast(): ShowToast {
  return useContext(ToastContext);
}

export function useToastHost(): SetToastHost {
  return useContext(ToastHostContext);
}
