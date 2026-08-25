/*
  앱 껍데기 캐시.

  자료와 점수는 여기서 다루지 않는다. IndexedDB가 맡는다.
  서비스 워커의 역할은 하나다 — 인터넷이 없어도 화면이 뜨게 하는 것.
  캐시 이름에 버전을 박아 배포할 때마다 갈아끼운다.
*/
const CACHE = 'judge-shell-v1';

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(['/', '/index.html', '/manifest.webmanifest'])));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) =>
    Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
  ));
  self.clients.claim();
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  // API 요청은 캐시하지 않는다. 오래된 점수 응답이 돌아오면 상태가 어긋난다.
  if (url.pathname.startsWith('/api/')) return;
  if (e.request.method !== 'GET') return;

  e.respondWith(
    fetch(e.request)
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {});
        return res;
      })
      .catch(() => caches.match(e.request).then((r) => r || caches.match('/index.html')))
  );
});
