// Offline shell cache. Bump VERSION on each deploy so clients pick up new files.
const VERSION = "dorset-hq-v9";
const SHELL = [
  "./", "index.html", "styles.css", "app.js", "logic.js", "store.js", "dom.js", "plan.js", "planview.js", "furniture-art.js", "config.js", "api.js", "remote.js", "sync.js", "account.js", "fonts/InterVariable.woff2",
  "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png", "icons/apple-touch-icon.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

// Network-first for same-origin GETs (so deploys show up), falling back to cache offline.
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== location.origin) return;
  e.respondWith(
    // no-cache: always check with the server (cheap when unchanged), so a deploy shows up on the
    // next open instead of after the browser's 10-minute cache expires.
    fetch(req, { cache: "no-cache" })
      .then((res) => {
        const copy = res.clone();
        caches.open(VERSION).then((c) => c.put(req, copy));
        return res;
      })
      .catch(() => caches.match(req).then((r) => r || caches.match("index.html"))),
  );
});
