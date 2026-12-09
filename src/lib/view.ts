import { createContext, useContext } from 'react';

// 화면 일부를 '항상 위에 띄우기' 창(다른 문서)으로 옮겨도 그대로 동작하도록,
// 그 부분이 지금 어느 창(window)에 그려져 있는지 알려 주는 값.
// 스크롤·단축키·끌어다 놓기·떠 있는 창(사진 크게 보기 등)은 이 창을 기준으로 함.

/** ResizeObserver 같은 그 창의 기능까지 쓸 수 있는 창 */
export type ViewWindow = Window & typeof globalThis;

const ViewContext = createContext<ViewWindow>(window);

export const ViewProvider = ViewContext.Provider;

export function useViewWindow(): ViewWindow {
  return useContext(ViewContext);
}

/** 링크 자료의 [나란히] 버튼이 할 일 (null이면 버튼을 숨김 — 강사 화면·휴대폰·위에 띄운 창) */
export interface SideOpen {
  open: (url: string) => void;
  /** 나란히 열기로 연 자료창 안 (링크가 왼쪽 창에 바로 열림) */
  inPanel: boolean;
}

const SideOpenContext = createContext<SideOpen | null>(null);

export const SideOpenProvider = SideOpenContext.Provider;

export function useSideOpen(): SideOpen | null {
  return useContext(SideOpenContext);
}
