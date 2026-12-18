// RŌL Check-In service worker: shows phone notifications. It does not cache anything,
// so new versions of the app load exactly as before.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (x) { d = { title: 'RŌL Check-In', body: e.data ? e.data.text() : '' }; }
  // iPhone drops the subscription if a push doesn't show a notification, so always show one
  e.waitUntil(self.registration.showNotification(d.title || 'RŌL Check-In', {
    body: d.body || '',
    icon: '/icon-192.png', badge: '/icon-192.png',
    tag: d.tag || 'rol', renotify: true,
    data: { url: d.url || '/' }
  }));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || '/';
  const classId = new URL(url, self.location.origin).searchParams.get('checkin');
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const c of list) {
      if ('focus' in c) {
        if (classId) c.postMessage({ type: 'checkin', classId });
        return c.focus();
      }
    }
    return self.clients.openWindow(url);
  }));
});
