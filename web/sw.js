// Service worker: the app shell is cached so the installed app opens offline;
// API reads are network-first with the last good answer as the offline fallback.
// Writes are never cached or replayed.
const VERSION = 'jobpilot-v2-23';
const SHELL = ['/', '/index.html', '/styles.css', '/app.js', '/i18n.js', '/countries.js', '/studio.js', '/coach.js', '/manifest.webmanifest', '/icons/icon.svg', '/icons/icon-192.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(VERSION).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  // PDFs and files can hold personal data, and the take-control stream never ends: never cache them.
  if (url.pathname.endsWith('.pdf') || url.pathname.startsWith('/api/resume/file') || url.pathname.startsWith('/api/takeovers')) return;
  if (url.pathname.startsWith('/api/')) {
    event.respondWith(fetch(req).then((res) => {
      if (res.ok) {
        const copy = res.clone();
        caches.open(VERSION).then((cache) => cache.put(req, copy));
      } else if (res.status === 401 || res.status === 403) {
        // Signed out or session expired: drop every saved API answer on this device.
        clearApiCache();
      }
      return res;
    }).catch(() => caches.match(req).then((hit) => (hit ? markOffline(hit) : null) ?? new Response(JSON.stringify({ error: 'offline' }), {
      status: 503, headers: { 'content-type': 'application/json', 'x-offline': '1' },
    }))));
    return;
  }
  event.respondWith(fetch(req).then((res) => {
    if (res.ok) {
      const copy = res.clone();
      caches.open(VERSION).then((cache) => cache.put(req, copy));
    }
    return res;
  }).catch(() => caches.match(req).then((hit) => hit ?? caches.match('/index.html'))));
});

// A saved answer used while offline carries the offline marker, so the app says
// it is showing the last copy instead of live data.
async function markOffline(res) {
  const headers = new Headers(res.headers);
  headers.set('x-offline', '1');
  return new Response(await res.blob(), { status: res.status, headers });
}

async function clearApiCache() {
  const cache = await caches.open(VERSION);
  for (const key of await cache.keys()) if (new URL(key.url).pathname.startsWith('/api/')) await cache.delete(key);
}

self.addEventListener('message', (event) => {
  if (event.data === 'clear-api-cache') event.waitUntil(clearApiCache());
});

// Push from the PC: show it, and open the right screen when tapped.
self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { body: event.data?.text() ?? '' }; }
  event.waitUntil(self.registration.showNotification(data.title || 'jobPilot', {
    body: data.body || '', tag: data.tag || undefined, data: { url: data.url || '/#/inbox' },
    icon: '/icons/icon-192.png', badge: '/icons/icon-192.png', renotify: Boolean(data.tag),
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/#/inbox', self.location.origin).href;
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    const open = list.find((c) => new URL(c.url).origin === self.location.origin);
    if (open) { open.navigate(url); return open.focus(); }
    return self.clients.openWindow(url);
  }));
});
