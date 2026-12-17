/* Service worker de Gazapo — estrategias por tipo de recurso.
   Reglas:
   - Shell (HTML/JS/CSS): network-first con respaldo en caché.
   - Datos (catálogo/vídeos/versión): NUNCA en caché (si no, un día
     equivocado o un portal cautivo queda congelado para el jugador).
   - Vídeos: cache-first con poda FIFO (5) + caché propia de la página.
   - APIs y peticiones con rango: fuera de la caché.
   Sintaxis intencionadamente ES2017 (sin separadores numéricos en
   literales): el SW debe instalarse también en WebView/Chrome viejos,
   que son el grueso de la gama baja. */
const CACHE = "gazapo-v5";
/* Vídeos en caché DEDICADA compartida con la página (misma clave sin ?k=):
   antes la página usaba "gazapo-v2-cache" y el SW "gazapo-v4" (dos FIFOs de
   5 MP4 que se desincronizaban y duplicaban hasta ~20 MB en disco). Ahora
   una sola FIFO de 5 en "gazapo-videos-v1". La activación la conserva. */
const VIDEOS = "gazapo-videos-v1";
/* Arranque mínimo: sin estos archivos no arranca offline (index + scripts de
   arranque síncronos/defer + i18n + módulos de juego). */
const CORE = [
  "./index.html",
  "./manifest.json",
  "./i18n-strings.js",
  "./ads-build-mode.js",
  "./challenge_codec.js",
  "./economy_manager.js",
  "./league_service.js",
  "./monetization_manager.js",
  "./js/vendor/circuit-breaker.js",
  "./js/vendor/health-check.js",
  "./js/vendor/sync-queue.js",
  /* Demo offline real: el tutorial/fallback (video-ejemplo) debe abrirse
     sin red desde la primera instalación, no tras jugarlo una vez. */
  "./assets/video-ejemplo.json",
  "./assets/video-ejemplo-portada.jpg",
  "./assets/video-ejemplo.mp4"
];
/* Datos dinámicos: solo red. */
const DATA_PATHS = /(^|\/)(catalogo\.json|videos\.json|version\.json|pendientes\.json|pendientes\.js)$/;

self.addEventListener("install", e => {
  console.log('[SW] Installing service worker');
  e.waitUntil(
    caches.open(CACHE).then(c =>
      /* Una a una: addAll es atómico, un 404 dejaba la precaché VACÍA. */
      Promise.all(CORE.map(u => c.add(u).catch(err => {
        console.error('[SW] Cache add failed:', u, err);
      })))
    ).then(() => {
      console.log('[SW] Installation complete, skipping waiting');
      return self.skipWaiting();
    })
  );
});

self.addEventListener("activate", e => {
  console.log('[SW] Activating service worker');
  e.waitUntil(
    caches.keys().then(cacheNames => {
      return Promise.all(
        cacheNames.map(cacheName => {
          /* Solo cachés de SHELL de versiones anteriores (gazapo-vN).
             NUNCA se borra "gazapo-videos-v1": ahí van los MP4 del jugador.
             Migración única: se elimina "gazapo-v2-cache" (caché vieja de la
             página, ya unificada en "gazapo-videos-v1"). */
          if (cacheName === "gazapo-v2-cache") {
            console.log('[SW] Deleting legacy page video cache:', cacheName);
            return caches.delete(cacheName);
          }
          if (cacheName !== CACHE && /^gazapo-v\d+$/.test(cacheName)) {
            console.log('[SW] Deleting old shell cache:', cacheName);
            return caches.delete(cacheName);
          }
          return undefined;
        })
      );
    }).then(() => {
      /* Cota de seguridad: el shell no debe crecer sin límite. */
      return caches.open(CACHE).then(c => c.keys()).then(keys => {
        if (keys.length <= 60) return;
        const drop = keys.slice(0, keys.length - 60);
        return Promise.all(drop.map(k => cDelete(CACHE, k)));
      }).catch(() => {});
    }).then(() => {
      console.log('[SW] Claiming clients');
      return self.clients.claim();
    })
  );
});

function cDelete(cacheName, req) {
  return caches.open(cacheName).then(c => c.delete(req)).catch(() => {});
}

/* Cuota de iOS/WebKit (~50 MB): si el put falla por QuotaExceededError se
   expulsa la mitad más vieja de la caché de vídeos y se reintenta una vez.
   Sin esto el error se tragaba en silencio y el vídeo no quedaba cacheado. */
function pruneVideosAggressive(c) {
  return c.keys().then(keys => {
    const videoKeys = keys.filter(req => {
      try {
        const p = new URL(req.url).pathname;
        return p.endsWith(".mp4") || p.includes("/gazapo-videos/");
      } catch (_) { return false; }
    });
    const drop = videoKeys.slice(0, Math.max(1, Math.ceil(videoKeys.length / 2)));
    return Promise.all(drop.map(k => c.delete(k).catch(() => {})));
  }).catch(() => {});
}

self.addEventListener("fetch", e => {
  if (e.request.method !== "GET") return; // solo lectura cacheable
  const u = new URL(e.request.url);
  // APIs dinámicas: jamás deben tocar la caché del SW (con /subpath también)
  if (/(^|\/)api\//.test(u.pathname)) return;
  // Datos del día/católogo/versión: solo red (y no se cachea su respuesta)
  if (DATA_PATHS.test(u.pathname)) return;
  // Clave de caché SIN los parámetros firmados (misma URL firme para todos):
  // antes, toda URL productiva llevaba ?k= y este early-return anulaba el
  // cache-first de MP4 (cada replay = 2 MB de red). Se ignoran solo para la
  // CLAVE; la petición a red sigue llevando su query intacta.
  const hasSignedParams = u.searchParams.has("k") || u.searchParams.has("X-Amz-Signature") ||
    u.searchParams.has("X-Amz-Credential") || u.searchParams.has("X-Amz-Security-Token") ||
    u.searchParams.has("X-Amz-Date") || u.searchParams.has("Expires") ||
    u.searchParams.has("Signature") || u.searchParams.has("Policy");
  const cacheKey = (() => {
    try{
      if(!hasSignedParams) return e.request;
      const stripped = new URL(e.request.url);
      ["k", "X-Amz-Signature", "X-Amz-Credential", "X-Amz-Security-Token",
       "X-Amz-Date", "Expires", "Signature", "Policy"].forEach(p => stripped.searchParams.delete(p));
      return new Request(stripped.toString(), {
        method: "GET",
        headers: e.request.headers,
        mode: e.request.mode,
        credentials: e.request.credentials,
        redirect: "follow"
      });
    }catch(_){ return e.request; }
  })();
  // Nunca cachear rangos: un 206 guardado como cuerpo completo corrompe.
  const rangeReq = (e.request.headers.get("range") || "").toLowerCase().startsWith("bytes=");
  if(rangeReq) return;
  // Vídeos: cache-first en caché DEDICADA compartida con la página
  // (el del día se reutiliza sin red; una sola FIFO de 5, sin duplicar)
  if (u.pathname.endsWith(".mp4") || u.pathname.includes("/gazapo-videos/")) {
    e.respondWith(caches.open(VIDEOS).then(async c => {
      const hit = await c.match(cacheKey);
      if (hit) return hit;
      try {
        const r = await fetch(e.request);
        const cc = (r.headers.get("cache-control") || "").toLowerCase();
        if (r.ok && r.status === 200 && cc.indexOf("no-store") < 0 &&
            (+(r.headers.get("content-length") || 0)) < 30000000 &&
            ((r.headers.get("content-range") || "").indexOf("bytes") !== 0)) {
          const putP = c.put(cacheKey, r.clone())
            .catch(err => pruneVideosAggressive(c).then(() =>
              c.put(cacheKey, r.clone()).catch(() => {})))
            .then(() => {              // Poda FIFO: máx 5 vídeos de red (los empaquetados en /assets/
              // no cuentan: son fijos y no deben expulsar el vídeo del día)
              return c.keys().then(keys => {
                const videoKeys = keys.filter(req => {
                  try {
                    const p = new URL(req.url).pathname;
                    return (p.endsWith(".mp4") || p.includes("/gazapo-videos/")) &&
                           p.indexOf("/assets/") < 0;
                  } catch (_) { return false; }
                });
                if (videoKeys.length > 5) {
                  const toDelete = videoKeys.slice(0, videoKeys.length - 5);
                  return Promise.all(toDelete.map(k => c.delete(k).catch(() => {})));
                }
                return undefined;
              });
            }).catch(() => {});
          keepAlive(e, putP);
        }
        return r;
      } catch (_) { return hit || Response.error(); }
    }));
    return;
  }
  // App shell: network-first con fallback a caché (y a index.html si falta)
  e.respondWith(fetch(e.request).then(r => {
    const copy = r.clone();
    const cc = (r.headers.get("cache-control") || "").toLowerCase();
    if (r.ok && r.status === 200 && !rangeReq && cc.indexOf("no-store") < 0) {
      keepAlive(e, caches.open(CACHE).then(c => c.put(cacheKey, copy)).catch(() => {}));
    }
    return r;
  }).catch(() => offlineFallback(e, cacheKey)));
});

/* Respaldo sin red: primero la caché del shell (scripts, CSS, imágenes,
   manifest...). Antes solo se devolvía index.html para navegaciones y el
   resto de recursos cacheados fallaba con ERR_FAILED: la app arrancaba
   "a medias" sin los vendor ni los iconos. Para una navegación sin HTML
   cacheado se usa index.html como último recurso. */
function offlineFallback(e, cacheKey) {
  const accept = e.request.headers.get("accept") || "";
  const esNavegacion = e.request.mode === "navigate" || accept.indexOf("text/html") >= 0;
  return caches.match(cacheKey)
    .then(r => r || (esNavegacion ? caches.match("./index.html") : undefined))
    .then(r => r || (esNavegacion ? caches.match("./index.html") : undefined))
    .then(r => r || Response.error());
}

/* Mantener viva la escritura en caché. Si el navegador no permite
   waitUntil fuera de la fase de dispatch, se lanza igual: nunca debe
   romper la petición. */
function keepAlive(e, p) {
  try { e.waitUntil(p); } catch (_) { /* no crítico */ }
}

let streakReminderTimer = null;
self.addEventListener("sync", e => {
  /* Background Sync (Android Chrome): el SO despierta al SW con red aunque la
     app esté muerta. El SW no conoce la lógica de la cola: avisa a las
     ventanas abiertas y son ellas las que drenan el outbox. En iOS no existe
     este evento (allí cubren online/primer plano/fin de sync/arranque). */
  if (!e || e.tag !== "gazapo-outbox") return;
  e.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(list => {
      list.forEach(c => { try { c.postMessage({ type: "DRAIN_OUTBOX" }); } catch (_) {} });
    }).catch(() => {})
  );
});
self.addEventListener("message", e => {
  if (!e.data) return;
  if (e.data.type === "SCHEDULE_STREAK_REMINDER") {
    if (streakReminderTimer) { clearTimeout(streakReminderTimer); streakReminderTimer = null; }
    const { title, body, delayMs, tag } = e.data;
    if (delayMs > 0 && delayMs < 2147483647) {
      streakReminderTimer = setTimeout(() => {
        self.registration.showNotification(title, {
          body,
          icon: "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><text y='.9em' font-size='90'>🎯</text></svg>",
          badge: "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><text y='.9em' font-size='90'>🎯</text></svg>",
          tag: tag || "streak_reminder",
          renotify: true,
          vibrate: [200, 100, 200],
          data: { url: "./index.html" }
        });
      }, delayMs);
    }
  } else if (e.data.type === "CANCEL_STREAK_REMINDER") {
    if (streakReminderTimer) { clearTimeout(streakReminderTimer); streakReminderTimer = null; }
  } else if (e.data.type === "SKIP_WAITING") {
    try { self.skipWaiting(); } catch (_) {}
  }
});

self.addEventListener("notificationclick", e => {
  e.notification.close();
  e.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(clientList => {
      for (const client of clientList) {
        if ("focus" in client) return client.focus();
      }
      if (self.clients.openWindow) return self.clients.openWindow("./index.html");
    })
  );
});
