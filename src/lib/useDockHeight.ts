import { type RefObject, useLayoutEffect } from 'react';
import { useViewWindow, type ViewWindow } from './view';

/** 아래에 붙은 입력창 높이만큼 타임라인 아래 여백을 확보 (--dock-h, 입력창이 있는 창 기준) */
export function useDockHeight(ref: RefObject<HTMLElement | null>, target?: ViewWindow): void {
  const viewWin = useViewWindow();
  const win = target ?? viewWin;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const root = el.ownerDocument.documentElement;
    const ro = new win.ResizeObserver(() => root.style.setProperty('--dock-h', `${el.offsetHeight}px`));
    ro.observe(el);
    return () => {
      ro.disconnect();
      root.style.removeProperty('--dock-h');
    };
  }, [ref, win]);
}
