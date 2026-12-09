import { useCallback, useEffect, useState } from 'react';
import { Splash } from '../components/ui';
import { api } from '../lib/api';
import { isInstalledApp } from '../lib/platform';
import { AdminRoomScreen } from './AdminRoomScreen';
import { LoginScreen } from './LoginScreen';
import { RoomsScreen } from './RoomsScreen';

// 강사 화면: /admin (연수방 목록), /admin/r/<방 ID> (연수방)

export default function AdminApp() {
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [path, setPath] = useState(window.location.pathname);

  useEffect(() => {
    api('/api/admin/me').then(
      () => setAuthed(true),
      () => setAuthed(false),
    );
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useEffect(() => {
    document.title = '쌤드롭 · 강사';
  }, []);

  const navigate = useCallback((to: string) => {
    // 앱으로 설치한 창에서는 화면 이동을 '바꾸기'로 — 창의 기록이 1개로 남아야 [오른쪽에 붙이기] 때 이 창이
    // 스스로 닫힐 수 있음 (브라우저 규칙, trainee/useHandOff.ts). 앱 창에는 뒤로 가기 단추가 없어 잃는 것도 없음
    if (isInstalledApp()) window.history.replaceState(null, '', to);
    else window.history.pushState(null, '', to);
    setPath(to);
    window.scrollTo(0, 0);
  }, []);

  const authLost = useCallback(() => setAuthed(false), []);

  if (authed === null) return <Splash />;
  if (!authed) return <LoginScreen onLoggedIn={() => setAuthed(true)} />;

  const match = /^\/admin\/r\/([a-z0-9]{10})\/?$/.exec(path);
  if (match?.[1]) {
    return <AdminRoomScreen key={match[1]} roomId={match[1]} navigate={navigate} onAuthLost={authLost} />;
  }
  return <RoomsScreen navigate={navigate} onAuthLost={authLost} />;
}
