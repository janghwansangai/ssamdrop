import { useCallback, useEffect, useRef, useState } from 'react';
import { allowLeave } from '../lib/install';
import { practiceSettled } from './split';

// 큰 화면 → 작은 창으로 넘기기 (선생님 요청 2026-12-06: "큰 화면은 닫혀도 괜찮으니 쌤드롭이 1개만 있도록").
// 작은 창(강사 작은 창·자료창)을 띄우면 큰 화면은 스스로 닫음. 큰 화면이 필요하면 작은 창의 [화면 배치 ▾ → 큰 화면으로].
// 브라우저는 '사람이 직접 연 창'을 스크립트가 닫는 것을, 그 창에서 다른 화면으로 옮긴 적이 없을 때만 허락함
// (Chrome 153으로 확인: 처음 연 화면 그대로면 닫힘, 화면을 옮긴 뒤에는 막힘). 막히면 '작은 창에서 쓰는 중' 안내를 덮어 둠.

/** off: 이 창을 씀 / moving: 작은 창으로 넘기는 중(곧 닫힘) / stay: 닫지 못해 안내만 덮어 둠 */
export type HandOffState = 'off' | 'moving' | 'stay';
/** stay가 된 까닭 — blocked: 브라우저가 막음 / typing: 이 창에 쓰던 글이 있어 닫지 않음 */
export type StayReason = 'blocked' | 'typing';

const sleep = (ms: number) => new Promise((r) => window.setTimeout(r, ms));

/** 이 창에 아직 보내지 않은 글이 있는지 (닫으면 사라지므로 닫지 않음) */
function hasTyping(): boolean {
  const fields = document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
    'textarea, input:not([type]), input[type="text"], input[type="url"], input[type="search"]',
  );
  for (const f of fields) {
    if (!f.readOnly && !f.disabled && f.value.trim() && f.offsetParent !== null) return true;
  }
  return false;
}

export function useHandOff(): {
  state: HandOffState;
  reason: StayReason;
  /** 넘기는 중이거나 넘겼는지 (이때는 창을 닫아도 '나가시겠어요?'를 묻지 않음) */
  handed: () => boolean;
  /** 작은 창을 띄운 뒤 부름. practice: 실습 창도 새로 열었는지 */
  handOff: (panel: Window, practice: boolean) => void;
  /** 여기서 크게 쓰기: 작은 창을 닫고 이 창을 다시 씀 */
  takeBack: () => void;
} {
  const [state, setState] = useState<HandOffState>('off');
  const [reason, setReason] = useState<StayReason>('blocked');
  const stateRef = useRef<HandOffState>('off');
  const panelRef = useRef<Window | null>(null);
  const set = useCallback((s: HandOffState) => {
    stateRef.current = s;
    setState(s);
  }, []);

  const handOff = useCallback(
    (panel: Window, practice: boolean) => {
      panelRef.current = panel;
      set('moving');
      void (async () => {
        // 실습 창 연결 확인이 끝난 뒤에 닫음 (split.ts practiceSettled)
        await practiceSettled(practice ? 10000 : 0);
        await sleep(500);
        if (stateRef.current !== 'moving' || panel.closed) return;
        if (hasTyping()) {
          setReason('typing');
          set('stay');
          return;
        }
        window.close();
        await sleep(400);
        // 아직 여기 있으면 브라우저가 막은 것 → 안내만
        if (stateRef.current === 'moving') {
          setReason('blocked');
          set('stay');
        }
      })();
    },
    [set],
  );

  // 작은 창이 닫히면([큰 화면으로] / 직접 닫음) 안내를 거두고 이 창을 다시 씀
  useEffect(() => {
    if (state === 'off') return;
    const t = window.setInterval(() => {
      const p = panelRef.current;
      if (!p || p.closed) set('off');
    }, 700);
    return () => window.clearInterval(t);
  }, [state, set]);

  const takeBack = useCallback(() => {
    const p = panelRef.current;
    if (p && !p.closed) {
      // 작은 창이 '나가시겠어요?'를 묻지 않게
      allowLeave(p);
      try {
        p.close();
      } catch {
        // 무시
      }
    }
    set('off');
  }, [set]);

  const handed = useCallback(() => stateRef.current !== 'off', []);
  return { state, reason, handed, handOff, takeBack };
}
