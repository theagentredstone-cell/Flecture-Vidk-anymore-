// Fletcher's service worker. It only shows notifications sent by his mail
// helper (push/ in the repo) for timers and reminders while the app is
// closed, and opens Fletcher when you tap one. It doesn't cache anything or
// touch page loads, so updates work exactly as before.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let letter = {};
  try {
    letter = event.data ? event.data.json() : {};
  } catch {
    letter = { body: event.data ? event.data.text() : '' };
  }
  // iPhones require every push to show a notification.
  event.waitUntil(self.registration.showNotification(letter.title || 'Fletcher', {
    body: letter.body || 'Delivery!',
    icon: 'icons/icon-192.png',
    badge: 'icons/icon-192.png',
    tag: letter.tag || undefined,
    data: { url: letter.url || self.registration.scope },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = event.notification.data?.url || self.registration.scope;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const open = windows.find((w) => w.url.startsWith(self.registration.scope));
    if (open) return open.focus();
    return self.clients.openWindow(url);
  })());
});
