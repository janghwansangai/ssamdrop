import { lazy, Suspense, useState } from 'react';
import { DeskBar } from './components/DeskBar';
import { DesktopAppDialog } from './components/DesktopApp';
import { ToastProvider } from './components/Toaster';
import { Splash } from './components/ui';
import { isDesk } from './lib/desk';
import TraineeApp from './trainee/TraineeApp';

// 강사 화면·연결 점검 코드는 그 주소에서만 따로 불러옴 → 연수생 화면이 더 빨리 열림
const AdminApp = lazy(() => import('./admin/AdminApp'));
const CheckPage = lazy(() => import('./check/CheckPage'));

/** …/?app=download 로 들어오면 PC 프로그램 받기 창을 바로 띄움 (사이드바 프로그램의 '새 버전 받기') */
const askDownload = new URLSearchParams(window.location.search).get('app') === 'download';

export default function App() {
  const path = window.location.pathname;
  const isAdmin = path === '/admin' || path.startsWith('/admin/');
  const isCheck = path === '/check' || path === '/check/';
  const [desk] = useState(isDesk);
  const [download, setDownload] = useState(askDownload && !desk);
  return (
    <ToastProvider>
      {desk && <DeskBar />}
      {isAdmin || isCheck ? (
        <Suspense fallback={<Splash />}>{isAdmin ? <AdminApp /> : <CheckPage />}</Suspense>
      ) : (
        <TraineeApp />
      )}
      {download && <DesktopAppDialog onClose={() => setDownload(false)} />}
    </ToastProvider>
  );
}
