const CACHE_NAME = "mebelpos-v3";
const ASSETS = ["/", "/index.html", "/manifest.webmanifest"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;

  const save = (resp) => {
    if (resp.ok) {
      const copy = resp.clone();
      event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)));
    }
    return resp;
  };
  if (request.mode === "navigate") {
    // Sahifa: avval tarmoq, shunda yangi versiya darhol ko'rinadi
    event.respondWith(fetch(request).then(save).catch(() => caches.match("/index.html")));
    return;
  }
  // Fayl nomida xesh bor, shuning uchun keshdagisi doim to'g'ri
  event.respondWith(caches.match(request).then((cached) => cached || fetch(request).then(save)));
});
