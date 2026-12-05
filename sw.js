// sw.js — Cache-first service worker for the R-Map PWA
// Bump CACHE_VERSION when deploying changes (forces old cache to be replaced)
// const CACHE_VERSION = 'rmap-v1';
// const CACHE_VERSION = 'rmap-v2'; // added (app.js now takes the sheet texts from entur/sheet.js)
// const CACHE_VERSION = 'rmap-v3'; // added (app.js wires the place suggestions)
// const CACHE_VERSION = 'rmap-v4'; // added (My location, clear cross: bundled into app.bundle.js)
// const CACHE_VERSION = 'rmap-v5'; // added (sheet fields: moving from To to From)
// const CACHE_VERSION = 'rmap-v6'; // added (swap button, red text for unpicked places)
// const CACHE_VERSION = 'rmap-v7'; // added (suggestions list scrolls)
// const CACHE_VERSION = 'rmap-v8'; // added (suggestions list scrolls with the keyboard down too)
// const CACHE_VERSION = 'rmap-v9'; // added (cross on My location)
// const CACHE_VERSION = 'rmap-v10'; // added (location button in empty From / To)
// const CACHE_VERSION = 'rmap-v11'; // added (trip search under Find journey)
// const CACHE_VERSION = 'rmap-v12'; // added (trip fitted above the sheet)
// const CACHE_VERSION = 'rmap-v13'; // added (Find journey: time, filter, walk / bike cards)
// const CACHE_VERSION = 'rmap-v14'; // added (walk as a low button, no bike, card no longer too wide)
// const CACHE_VERSION = 'rmap-v15'; // added (stops along the chosen trip, Departure / Filter fold away)
// const CACHE_VERSION = 'rmap-v16'; // added (trip dots drawn again)
// const CACHE_VERSION = 'rmap-v17'; // added (greeting hidden while a trip is shown)
// const CACHE_VERSION = 'rmap-v18'; // added (greeting and tabs hidden while trips are listed)
// const CACHE_VERSION = 'rmap-v19'; // added (map in entur/travelMap.js, opens on the last position)
const CACHE_VERSION = 'rmap-v20'; // added (trip chips on one line)

const APP_SHELL = [
  './',
  './index.html',
  './styles.css',
  './app.bundle.js',
  './env.js',
  './cordova.js',
  './icons/app-icon.svg',
  './icons/bus.svg',
  './icons/bus2.svg',
  './icons/bus_IOS.svg',
  './icons/Layers_IOS.svg',
  './icons/target_IOS.svg',
  './icons/chevron-IOS.svg',
  './icons/chevron-right.svg',
  './icons/pick_up_houses.svg',
  './icons/plus2.svg',
  './icons/scooter.svg',
];

// Install: cache all app shell files
self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_VERSION).then(cache =>
      // Individual adds so one missing file doesn't abort the whole cache;
      // cache:'reload' bypasses the HTTP cache so a new SW never stores stale files
      Promise.allSettled(
        APP_SHELL.map(url => cache.add(new Request(url, { cache: 'reload' })).catch(err => {
          console.warn('[SW] Failed to cache:', url, err);
        }))
      )
    ).then(() => self.skipWaiting())
  );
});

// Activate: delete old caches
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(key => key !== CACHE_VERSION).map(key => caches.delete(key)))
    ).then(() => self.clients.claim())
  );
});

// Fetch: network-only for live data (Mapbox, Entur), cache-first for the app shell
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);

  if (url.hostname.includes('mapbox.com') || url.hostname.includes('mapbox.net')) {
    event.respondWith(fetch(event.request).catch(() => caches.match(event.request)));
    return;
  }
  // Entur data is realtime and POSTed — never serve it from cache
  if (url.hostname.endsWith('entur.io') || event.request.method !== 'GET') return;
  if (url.pathname.includes('/entur/')) { event.respondWith(fetch(event.request, { cache: 'no-cache' })); return; } // added

  event.respondWith(
    caches.match(event.request).then(cached => {
      if (cached) return cached;
      return fetch(event.request).then(response => {
        if (response && response.status === 200) {
          const clone = response.clone();
          caches.open(CACHE_VERSION).then(cache => cache.put(event.request, clone));
        }
        return response;
      });
    })
  );
});
