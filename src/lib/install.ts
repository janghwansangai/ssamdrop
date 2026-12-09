import { useCallback, useEffect, useState } from 'react';
import { isDesk } from './desk';
import { isInstalledApp } from './platform';
import { loadFlag, saveFlag } from './storage';

// 📲 앱으로 설치: 바탕화면·시작 메뉴에 쌤드롭 아이콘이 생기고, 주소창 없는 전용 창으로 열림.
// 브라우저가 '설치할 수 있다'고 알려 주면(beforeinstallprompt) 그 신호를 붙잡아 두었다가 버튼으로 띄움.
// (신호가 화면이 그려지기 전에 올 수 있어서 시작할 때 바로 듣기 시작함)

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let deferred: InstallPromptEvent | null = null;
let installed = false;
const listeners = new Set<() => void>();
const emit = () => {
  for (const fn of listeners) fn();
};

export function startInstallListener(): void {
  window.addEventListener('beforeinstallprompt', (e) => {
    // 휴대폰의 자동 안내 띠는 막고, 우리 버튼으로 띄움 (PC 주소창의 설치 아이콘은 그대로)
    e.preventDefault();
    deferred = e as InstallPromptEvent;
    emit();
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    installed = true;
    emit();
  });
}

/** 닫은 페이지에 다시 빨리 들어오기 위한 정보 */
export function useInstall(): {
  /** 버튼 한 번으로 설치 창을 띄울 수 있음 */
  canPrompt: boolean;
  /** 이미 설치한 앱 창에서 열려 있거나 방금 설치함 */
  installed: boolean;
  prompt: () => Promise<boolean>;
} {
  const [, setTick] = useState(0);
  useEffect(() => {
    const fn = () => setTick((n) => n + 1);
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  }, []);
  return {
    canPrompt: !!deferred,
    installed: installed || isInstalledApp(),
    prompt: async () => {
      const e = deferred;
      if (!e) return false;
      deferred = null;
      emit();
      try {
        await e.prompt();
        const choice = await e.userChoice;
        if (choice.outcome === 'accepted') {
          installed = true;
          emit();
          return true;
        }
      } catch {
        // 설치 창을 띄우지 못함 → 화면에는 메뉴로 설치하는 법이 나옴
      }
      return false;
    },
  };
}

// 작은 창(나란히 열기로 연 팝업 창)에서는 브라우저가 설치 창을 띄우지 않음.
// 그래서 작은 창에서 [큰 화면에서 설치]를 누르면 원래 탭에 '설치해 주세요'를 부탁해 두고 그 탭을 앞으로 가져옴.
const ASK_KEY = 'installAsk';
/** 이보다 오래된 부탁은 무시 (다음에 연 탭에서 갑자기 뜨지 않게) */
const ASK_FRESH = 60_000;

const askedRecently = () => Date.now() - Number(loadFlag(ASK_KEY) ?? 0) < ASK_FRESH;

/** 작은 창 → 원래 탭에 설치 안내를 띄워 달라고 부탁 (원래 탭을 앞으로 가져오기 전에 부름) */
export function askInstallInMain(): void {
  saveFlag(ASK_KEY, String(Date.now()));
}

/** 원래 탭: 작은 창이 설치를 부탁했는지 (다른 창이 바꾼 값은 storage 이벤트로 바로 알 수 있음) */
export function useInstallAsk(active: boolean): [asked: boolean, done: () => void] {
  const [asked, setAsked] = useState(() => active && askedRecently());
  useEffect(() => {
    if (!active) return;
    const onStorage = (e: StorageEvent) => {
      if (e.key === `sd.${ASK_KEY}` && askedRecently()) setAsked(true);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [active]);
  const done = useCallback(() => {
    saveFlag(ASK_KEY, '0');
    setAsked(false);
  }, []);
  return [asked, done];
}

const SKIP_GUARD = '__sdAllowLeave';

/**
 * 쌤드롭이 스스로 그 창(자료창·강사 작은 창·원래 탭)을 다시 열거나 다른 화면으로 바꿀 때는
 * '사이트에서 나가시겠습니까?'를 묻지 않게 표시해 둠 (그 창이 새로 열리면 표시는 저절로 사라짐)
 */
export function allowLeave(win: Window): void {
  try {
    (win as unknown as Record<string, unknown>)[SKIP_GUARD] = true;
  } catch {
    // 다른 사이트 창은 손댈 수 없음
  }
}

/** 연수방 화면을 실수로 닫으려 하면 '나가시겠어요?' 확인 (브라우저 기본 창) */
export function useLeaveGuard(active: () => boolean): void {
  useEffect(() => {
    // 사이드바 프로그램은 탭을 실수로 닫을 일이 없음 (강사↔연수생 화면을 바꿀 때 묻지 않게)
    if (isDesk()) return;
    const onBefore = (e: BeforeUnloadEvent) => {
      if ((window as unknown as Record<string, unknown>)[SKIP_GUARD] || !active()) return;
      e.preventDefault();
      // 예전 브라우저용
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBefore);
    return () => window.removeEventListener('beforeunload', onBefore);
  }, [active]);
}
