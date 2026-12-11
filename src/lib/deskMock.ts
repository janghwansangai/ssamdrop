// 개발용(npm run dev)에서만: 브라우저로 사이드바 프로그램 화면을 미리 보기 — 주소 뒤에 ?desk=mock
// 프로그램이 넣어 주는 값을 흉내 내고, 프로그램에 보낸 명령은 window.__deskCalls 에 쌓음.
// 숨김 흉내: window.__deskMock.shown(false) · 새 버전 받아 둠 흉내: window.__deskMock.ready = '0.2.3'
// 배포용 빌드에는 들어가지 않음.

if (import.meta.env.DEV) {
  const KEY = 'sd.deskMock';
  if (new URLSearchParams(window.location.search).get('desk') === 'mock') sessionStorage.setItem(KEY, '1');
  if (sessionStorage.getItem(KEY) === '1') {
    type S = Record<string, unknown> & { shown: boolean };
    const state: S = {
      mode: 'pinned',
      width: 400,
      shown: true,
      monitors: [
        { label: '모니터 1 · 1512×982', primary: true },
        { label: '모니터 2 · 1920×1080', primary: false },
      ],
      monitor: 0,
      appbar: false,
    };
    const calls: Array<[string, unknown]> = [];
    const d = {
      version: '0.2.2',
      os: 'windows' as const,
      state: null as S | null,
      listeners: [] as Array<(s: S) => void>,
    };
    const push = () => {
      d.state = { ...state };
      for (const f of d.listeners) f({ ...state });
    };
    (window as unknown as Record<string, unknown>).__SSAMDROP_DESK__ = d;
    (window as unknown as Record<string, unknown>).__deskCalls = calls;
    const mock = {
      ready: null as string | null,
      /** 설치 제거 실패 흉내: window.__deskMock.uninstallError = '까닭' */
      uninstallError: null as string | null,
      shown(v: boolean) {
        state.shown = v;
        push();
      },
    };
    (window as unknown as Record<string, unknown>).__deskMock = mock;
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
      invoke: async (cmd: string, args?: Record<string, unknown>) => {
        calls.push([cmd, args]);
        if (cmd === 'desk_state') return { ...state };
        if (cmd === 'desk_update_ready') return mock.ready;
        if (cmd === 'desk_uninstall') {
          if (mock.uninstallError) throw mock.uninstallError;
          console.info('[desk mock] 설치 제거 — 실제 프로그램이면 여기서 꺼져요');
          return null;
        }
        if (cmd === 'desk_set_mode') state.mode = args?.mode;
        if (cmd === 'desk_set_width') state.width = args?.width;
        if (cmd === 'desk_set_monitor') state.monitor = args?.index;
        if (cmd === 'desk_hide') state.shown = false;
        if (cmd === 'desk_open_url' || cmd === 'desk_open_window') console.info('[desk mock] 열기', args?.url);
        if (cmd.startsWith('desk_set_') || cmd === 'desk_hide') push();
        return null;
      },
    };
  }
}

export {};
