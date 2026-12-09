import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import 'pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css';
import './styles.css';
import App from './App';
import { startInstallListener } from './lib/install';
import './lib/deskMock';
import { isDesk, installDeskHooks } from './lib/desk';
import { applyDeskText, loadDeskText } from './components/DeskBar';

// 강사 화면(/admin)은 연녹색 바탕 — 화면을 그리기 전에 정해 둠
const path = window.location.pathname;
if (path === '/admin' || path.startsWith('/admin/')) {
  document.documentElement.dataset.app = 'admin';
  // 강사 화면을 앱으로 설치하면 '쌤드롭 강사'(녹색 아이콘)로
  document.querySelector('link[rel="manifest"]')?.setAttribute('href', '/manifest-admin.webmanifest');
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', '#16a34a');
}

// 🖥 사이드바 프로그램 안이면: 링크는 기본 브라우저로, 글자 크기 되살리기 (서비스 워커·앱 설치는 필요 없음)
const deskMode = isDesk();
if (deskMode) {
  installDeskHooks();
  applyDeskText(loadDeskText());
}

// 📲 앱으로 설치 신호를 미리 들어 둠 + 인터넷이 끊겼을 때 안내 화면 (서비스 워커)
startInstallListener();
if (!deskMode && 'serviceWorker' in navigator && window.isSecureContext) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // 등록이 막혀도 쌤드롭은 그대로 동작
    });
  });
}

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
