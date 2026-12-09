import { useEffect, useRef } from 'react';

/**
 * 다른 탭을 보고 있을 때 새것이 오면 탭 제목 앞에 개수를 표시
 * 예: "(3) 새 자료 · 12월 연수 · 쌤드롭"
 */
export function useUnreadTitle(list: readonly { id: string }[], loaded: boolean, base: string, noun: string): void {
  const seen = useRef<Set<string> | null>(null);
  const count = useRef(0);

  useEffect(() => {
    const show = () => {
      document.title = count.current > 0 ? `(${count.current}) ${noun} · ${base}` : base;
    };
    show();
    const onVisible = () => {
      if (!document.hidden) {
        count.current = 0;
        show();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      document.title = '쌤드롭';
    };
  }, [base, noun]);

  useEffect(() => {
    if (!loaded) return;
    if (!seen.current) {
      seen.current = new Set(list.map((x) => x.id));
      return;
    }
    let added = 0;
    for (const x of list) {
      if (!seen.current.has(x.id)) {
        seen.current.add(x.id);
        added++;
      }
    }
    if (added > 0 && document.hidden) {
      count.current += added;
      document.title = `(${count.current}) ${noun} · ${base}`;
    }
  }, [list, loaded, base, noun]);
}
