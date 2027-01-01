/* Sotto service worker: lets the web version install to the home screen, open without a network,
   and receive Web Push wake-ups when the app is closed or in the background. */
const CACHE = 'sotto-shell-v5';
const SHELL = ['./', './index.html', './intro.html', './welcome.html', './manifest.webmanifest', './icons/icon-192.png', './icons/icon-512.png', './icons/apple-touch-icon.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL).catch(() => {})).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;           // relays, GIF search, push: never touched
  e.respondWith((async () => {
    try {
      const fresh = await fetch(req);
      if (fresh && fresh.ok && (req.mode === 'navigate' || SHELL.some((p) => new URL(p, self.location).pathname === url.pathname) || url.pathname.startsWith('/themes/') || url.pathname.startsWith('/vendor/'))) {
        const c = await caches.open(CACHE); c.put(req, fresh.clone());
      }
      return fresh;
    } catch (err) {
      const hit = await caches.match(req, { ignoreSearch: true });
      if (hit) return hit;
      if (req.mode === 'navigate') { const idx = await caches.match('./index.html'); if (idx) return idx; }
      throw err;
    }
  })());
});

// Web Push: show a privacy-preserving notification when Sotto is not in the foreground, and poke open tabs to sync.
self.addEventListener('push', (e) => {
  e.waitUntil((async () => {
    let data = { kind: 'message', room: '', mode: 'audio' };
    try { if (e.data) data = Object.assign(data, e.data.json()); } catch {}
    const clientsList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    let hasVisible = false;
    for (const c of clientsList) {
      try { c.postMessage({ type: 'sotto:push', kind: data.kind, room: data.room || '', mode: data.mode || 'audio' }); } catch {}
      if (c.focused || c.visibilityState === 'visible') hasVisible = true;
    }
    if (hasVisible) return;
    const isCall = data.kind === 'call';
    const title = 'Sotto';
    const body = isCall
      ? (data.mode === 'video' ? 'Incoming encrypted video call' : 'Incoming encrypted voice call')
      : 'New encrypted message or media';
    const tag = isCall
      ? ('sotto-call-' + (data.room || 'incoming'))
      : ('sotto-room-' + (data.room || 'msg'));
    await self.registration.showNotification(title, {
      body,
      icon: './icons/icon-192.png',
      badge: './icons/icon-192.png',
      tag,
      renotify: true,
      requireInteraction: isCall,
      data: { room: data.room || '', kind: data.kind || 'message', mode: data.mode || 'audio' },
    });
  })());
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const room = e.notification?.data?.room || '';
  e.waitUntil((async () => {
    const clientsList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of clientsList) {
      if ('focus' in c) {
        await c.focus();
        try { c.postMessage({ type: 'sotto:push', open: true, room }); } catch {}
        return;
      }
    }
    const target = room ? `./?room=${encodeURIComponent(room)}` : './';
    if (self.clients.openWindow) await self.clients.openWindow(target);
  })());
});
