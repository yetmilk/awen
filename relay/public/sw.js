// Service Worker：接收推送通知，点击后打开对应会话。

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {}); // 让浏览器把它识别为可安装的 PWA

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {}
  event.waitUntil(
    self.registration.showNotification(data.title || 'Awen', {
      body: data.body || '',
      icon: '/icon-192.png',
      badge: '/badge-96.png',
      data: { url: data.url || '/' },
      // 同一件事（tag）的新推送替换旧的那条，并重新提醒
      tag: data.tag || data.url || 'errand',
      renotify: !!data.tag,
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = event.notification.data?.url || '/';
  event.waitUntil(
    (async () => {
      // 右侧分栏里嵌着的那份（iframe）也算一个窗口：只找最外层的页面
      const wins = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).filter((w) => w.frameType !== 'nested');
      for (const w of wins) {
        if ('focus' in w) {
          // 已经开着：让页面自己跳到会话（保留返回记录，返回键回到原来的页面）
          w.postMessage({ t: 'open', url });
          return w.focus();
        }
      }
      return self.clients.openWindow(url);
    })(),
  );
});
