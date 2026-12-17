/*
 * Hanabi service worker: Web Push turn alerts ONLY.
 *
 * Deliberately no install/activate/fetch handlers and no caching: a caching
 * service worker can keep serving a stale build after a deploy, and the game
 * needs the network anyway. Every request goes straight to the network.
 */

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const roomCode = typeof data.roomCode === 'string' ? data.roomCode : '';
  const title = typeof data.title === 'string' && data.title ? data.title : 'Hanabi';
  const body = typeof data.body === 'string' && data.body ? data.body : 'Your turn';

  // iOS requires every push to show a notification, so always show one.
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      // One notification per room: a newer alert replaces the older one.
      tag: typeof data.tag === 'string' && data.tag ? data.tag : roomCode || 'hanabi',
      renotify: true,
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      data: { roomCode },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const roomCode = (event.notification.data && event.notification.data.roomCode) || '';
  const url = new URL(roomCode ? `./?room=${encodeURIComponent(roomCode)}` : './', self.registration.scope).href;

  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const existing = windows.find((c) => c.url.startsWith(self.registration.scope)) || windows[0];
      if (existing) {
        // Focus the open app; it switches to the room itself (see src/lib/push.ts).
        existing.postMessage({ type: 'hanabi:open-room', roomCode });
        await existing.focus();
        return;
      }
      await self.clients.openWindow(url);
    })(),
  );
});
