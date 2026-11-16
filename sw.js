// Iron Meridian service worker (step 14): browser push notifications only.
// It caches nothing (no fetch handler), so a new release is always served
// fresh. A push from the tick Edge Function (js/web-push.js) carries
// { title, body, url, tag }; tapping the notification opens or focuses the game.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data?.text() }; }
  const title = d.title || 'Iron Meridian';
  e.waitUntil(self.registration.showNotification(title, {
    body: d.body || 'Something happened in your game.',
    tag: d.tag || 'iron-meridian',
    renotify: true,
    icon: 'assets/icons/icon-192.png',
    badge: 'assets/icons/icon-192.png',
    data: { url: d.url || './' },
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || './', self.registration.scope).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if (w.url.startsWith(self.registration.scope)) { await w.focus(); w.postMessage({ type: 'open-game', url }); return; }
    }
    await self.clients.openWindow(url);
  })());
});
