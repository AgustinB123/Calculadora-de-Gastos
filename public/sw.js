/* Service worker básico (sin dependencias).
 *
 * Estrategia:
 *  - /api/*, métodos != GET y orígenes externos: NO se interceptan (siempre red). Así /api/health y
 *    /api/sync nunca se sirven desde caché.
 *  - Navegaciones (HTML): network-first con tope de 2,5 s; si no hay red (o es muy lenta) se sirve la última copia o "/".
 *  - Assets inmutables (/_next/static, /icons, manifest): cache-first.
 * Para invalidar todo el caché, subir CACHE_VERSION.
 */
const CACHE_VERSION = "v3";
// Si la red tarda más que esto en abrir la página, se muestra la copia guardada (la red sigue y actualiza el caché).
const NAVIGATE_TIMEOUT_MS = 2500;
const CACHE = `gastos-${CACHE_VERSION}`;
const PRECACHE = ["/", "/manifest.webmanifest", "/icons/icon-192.png", "/icons/icon-512.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("gastos-") && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);

  if (request.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/")) {
    return;
  }

  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        const network = fetch(request).then((response) => {
          // Solo se cachean HTML 200 (no errores 4xx/5xx ni redirecciones) para no servir páginas rotas offline.
          if (response.ok && !response.redirected) {
            const copy = response.clone();
            caches.open(CACHE).then((cache) => cache.put(request, copy));
          }
          return response;
        });
        network.catch(() => undefined); // si pierde la carrera y falla después, no es un error sin atender
        const cached = () => caches.match(request).then((hit) => hit || caches.match("/"));
        const timeout = new Promise((resolve) => setTimeout(() => resolve(null), NAVIGATE_TIMEOUT_MS));
        try {
          // Red lenta: no dejar la app bloqueada. Con copia guardada se abre ya; sin copia se espera a la red.
          const first = await Promise.race([network, timeout]);
          if (first) return first;
          return (await cached()) || network;
        } catch {
          return (await cached()) || Response.error();
        }
      })(),
    );
    return;
  }

  if (url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/icons/") || url.pathname === "/manifest.webmanifest") {
    event.respondWith(
      caches.match(request).then(
        (hit) =>
          hit ||
          fetch(request).then((response) => {
            if (response.ok) {
              const copy = response.clone();
              caches.open(CACHE).then((cache) => cache.put(request, copy));
            }
            return response;
          }),
      ),
    );
  }
});
