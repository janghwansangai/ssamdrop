import { useCallback, useEffect, useState } from 'react';
import { loadFlag, saveFlag } from './storage';

// 연수생 알림음: 다른 창을 보고 있을 때 새 자료가 오면 짧게 '띵동'.
// 브라우저는 사용자가 화면을 한 번 누르기 전에는 소리를 막으므로, 첫 클릭·키 입력 때 소리를 켬.
// 소리 파일 없이 Web Audio로 만들어 가볍고 빠름.

let ctx: AudioContext | null = null;
let lastPlayed = 0;

function audio(): AudioContext | null {
  if (ctx) return ctx;
  const AC = window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AC) return null;
  try {
    ctx = new AC();
  } catch {
    return null;
  }
  return ctx;
}

async function unlock(): Promise<boolean> {
  const c = audio();
  if (!c) return false;
  if (c.state === 'suspended') {
    try {
      await c.resume();
    } catch {
      return false;
    }
  }
  return c.state === 'running';
}

/** item: 새 자료 (두 음) / push: 링크 열기 알림 (세 음, 조금 더 또렷하게) */
export function playChime(kind: 'item' | 'push' = 'item'): void {
  const c = ctx;
  if (!c || c.state !== 'running') return;
  const nowMs = performance.now();
  if (kind === 'item' && nowMs - lastPlayed < 1500) return;
  lastPlayed = nowMs;
  const notes = kind === 'push' ? [784, 1047, 1319] : [880, 1319];
  const start = c.currentTime + 0.02;
  notes.forEach((freq, i) => {
    const t = start + i * 0.14;
    const osc = c.createOscillator();
    const gain = c.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(kind === 'push' ? 0.22 : 0.16, t + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.7);
    osc.connect(gain);
    gain.connect(c.destination);
    osc.start(t);
    osc.stop(t + 0.75);
  });
}

export type SoundState = 'on' | 'off' | 'blocked';

/** 알림음 켜기·끄기 (이 브라우저에 기억). blocked = 켜 두었지만 화면을 한 번 눌러야 소리가 남 */
export function useSound() {
  const [enabled, setEnabled] = useState(() => loadFlag('sound') !== 'off');
  const [running, setRunning] = useState(false);

  useEffect(() => {
    let alive = true;
    const tryUnlock = () => {
      void unlock().then((ok) => {
        if (!alive) return;
        setRunning(ok);
        if (ok) {
          window.removeEventListener('pointerdown', tryUnlock, true);
          window.removeEventListener('keydown', tryUnlock, true);
        }
      });
    };
    window.addEventListener('pointerdown', tryUnlock, true);
    window.addEventListener('keydown', tryUnlock, true);
    // 이미 이 화면을 누른 적이 있으면(입장 직후 등) 바로 켤 수 있음
    const ua = (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation;
    if (ua?.hasBeenActive) tryUnlock();
    return () => {
      alive = false;
      window.removeEventListener('pointerdown', tryUnlock, true);
      window.removeEventListener('keydown', tryUnlock, true);
    };
  }, []);

  const toggle = useCallback(() => {
    // 켜 두었지만 아직 소리가 막혀 있으면, 이 클릭으로 소리를 켬
    if (enabled && !running) {
      void unlock().then((ok) => {
        setRunning(ok);
        if (ok) playChime('item');
      });
      return;
    }
    const next = !enabled;
    setEnabled(next);
    saveFlag('sound', next ? 'on' : 'off');
    if (next) {
      // 켤 때 어떤 소리인지 한 번 들려줌
      void unlock().then((ok) => {
        setRunning(ok);
        if (ok) playChime('item');
      });
    }
  }, [enabled, running]);

  const state: SoundState = !enabled ? 'off' : running ? 'on' : 'blocked';
  return { enabled, state, toggle };
}
