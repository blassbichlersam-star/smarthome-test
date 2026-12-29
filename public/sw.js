const CACHE_NAME = "smarthome-shell-v12";
const SHELL_ASSETS = [
  "/",
  "/index.html",
  "/style.css",
  "/tokens.css",
  "/theme-manager.js",
  "/dashboard-layout.js",
  "/dashboard-hub.js",
  "/modules-settings.js",
  "/flow-editor.js",
  "/icons.js",
  "/i18n.js",
  "/board-editor.js",
  "/views-extra.js",
  "/app.js",
  "/webserial-mcu.js",
  "/vendor/esptool.mjs",
  "/icon.svg",
  "/favicon.ico",
  "/apple-touch-icon.png",
  "/manifest.webmanifest",
  "/pwa-192x192.png",
  "/pwa-512x512.png",
  "/pwa-maskable-512x512.png",
];

self.addEventListener("install", (event) => {
  // Keep the previous worker active if the new shell cannot be installed in full.
  event.waitUntil(caches.open(CACHE_NAME)
    .then((cache) => cache.addAll(SHELL_ASSETS.map((path) => new Request(path, { cache: "reload" }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys
      .filter((key) => /^smarthome-shell-v\d+$/.test(key) && key !== CACHE_NAME)
      .map((key) => caches.delete(key))))
    .then(() => self.clients.claim()));
});

async function fetchShell(request, key) {
  try {
    const response = await fetch(request, { cache: "no-store" });
    if (response.status === 200 && !response.redirected) {
      // Storage failure must not turn a successful network request into an error.
      await caches.open(CACHE_NAME).then(c => c.put(key, response.clone())).catch(() => {});
    }
    return response;
  } catch {
    const cached = await caches.open(CACHE_NAME).then(c => c.match(key)).catch(() => null);
    return cached || new Response("Offline – Datei nicht verfügbar.", { status: 503 });
  }
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/") || url.pathname.startsWith("/ws/")) return;
  // Only public application assets can enter this cache. Downloads, installer
  // scripts and unknown navigations must never replace the offline landing page.
  const navigation = request.mode === "navigate" && ["/", "/index.html", "/boards", "/boards/"].includes(url.pathname);
  if (!navigation && !SHELL_ASSETS.includes(url.pathname)) return;
  const key = navigation || url.pathname === "/" ? "/index.html" : url.pathname;
  event.respondWith(fetchShell(request, key));
});

self.addEventListener("push", (event) => {
  let data = { title: "Smarthome", body: "Neue Systemmeldung", url: "/" };
  try {
    if (event.data) {
      const parsed = event.data.json();
      data = { ...data, ...parsed };
    }
  } catch {
    const txt = event.data ? event.data.text() : "";
    if (txt) data.body = txt;
  }
  event.waitUntil(
    self.registration.showNotification(data.title || "Smarthome", {
      body: data.body || "",
      icon: "/pwa-192x192.png",
      badge: "/pwa-192x192.png",
      data: { url: data.url || "/" },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  let safeUrl = `${self.location.origin}/`;
  try {
    const raw = event.notification.data?.url || "/";
    const parsed = new URL(String(raw), self.location.origin);
    if (parsed.origin === self.location.origin) {
      safeUrl = parsed.toString();
    }
  } catch {
    safeUrl = `${self.location.origin}/`;
  }
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      for (const c of clients) {
        if (c.url === safeUrl && "focus" in c) {
          return c.focus();
        }
        if ("navigate" in c) {
          return c.navigate(safeUrl).then((navigated) => (navigated && "focus" in navigated ? navigated.focus() : undefined));
        }
        if ("focus" in c) {
          return c.focus();
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(safeUrl);
    }),
  );
});
