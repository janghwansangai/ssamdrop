// 쌤드롭 서비스 워커 — 하는 일은 딱 하나:
// 화면(페이지)을 열 때 인터넷이 끊겨 있으면 '인터넷 연결 확인' 안내 화면을 보여 줌.
// 자료·파일·실시간 연결은 건드리지 않고 그대로 인터넷으로 감 (저장해 두는 것은 안내 화면 하나뿐).

const CACHE = 'ssamdrop-offline-v1';
const OFFLINE = '/offline.html';

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      await cache.add(new Request(OFFLINE, { cache: 'reload' }));
      // 페이지 열기가 아닌 요청은 이 워커를 깨우지 않고 바로 인터넷으로 (지원하는 브라우저에서만)
      if (event.addRoutes) {
        try {
          await event.addRoutes({ condition: { not: { requestMode: 'navigate' } }, source: 'network' });
        } catch {
          // 이 브라우저는 길 지정을 지원하지 않음 → 아래 fetch에서 그냥 지나감
        }
      }
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      // 페이지 열기를 기다리지 않게 미리 받아 둠
      if (self.registration.navigationPreload) await self.registration.navigationPreload.enable();
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.mode !== 'navigate' || req.method !== 'GET') return;
  const url = new URL(req.url);
  // 파일 받기·API는 건드리지 않음
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/f/') || url.pathname.startsWith('/download/')) return;
  event.respondWith(
    (async () => {
      try {
        const preloaded = await event.preloadResponse;
        if (preloaded) return preloaded;
        return await fetch(req);
      } catch {
        const cached = await caches.match(OFFLINE);
        return cached ?? Response.error();
      }
    })(),
  );
});
