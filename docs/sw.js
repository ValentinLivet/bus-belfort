// Service worker : un petit programme que le navigateur garde en arrière-plan.
// Il intercepte les téléchargements de l'appli pour la faire marcher sans réseau
// (carte des lignes, arrêts et horaires théoriques ; pas le fond de carte ni le temps réel).

// À augmenter quand on change la liste APP_SHELL ou la stratégie ci-dessous
const CACHE = "bus-belfort-v8";

// Fichiers indispensables, téléchargés dès l'installation
const APP_SHELL = [
  "./",
  "index.html",
  "manifest.webmanifest?v=3",
  "icons/icon-192.png",
  "icons/logo.svg",
  "data/routes.json",
  "data/stops.json",
  "data/calendar.json",
  "data/meta.json",
  "data/departures/10139.json", // Multiplexe
  "data/departures/10148.json", // Sévenans UTBM
  "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css",
  "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js",
  "data/map-light.json",
  "data/map-dark.json",
  "https://unpkg.com/maplibre-gl@5.24.1/dist/maplibre-gl.css",
  "https://unpkg.com/maplibre-gl@5.24.1/dist/maplibre-gl.js",
  "https://unpkg.com/@maplibre/maplibre-gl-leaflet@0.1.4/leaflet-maplibre-gl.js",
];

// Fichiers de l'appli cités dans index.html avec leur version (js/…?v=N, style.css?v=N) :
// lus directement dans la page, pour ne pas avoir à tenir une deuxième liste ici.
async function versionedFiles() {
  const html = await (await fetch("index.html", { cache: "reload" })).text();
  return [...html.matchAll(/(?:src|href)="([^":]+\?v=\d+)"/g)].map((m) => m[1]);
}

self.addEventListener("install", (event) => {
  // cache: "reload" : on prend les fichiers sur le serveur, pas dans le cache du navigateur
  // (sinon on pouvait mettre en mémoire une ancienne version, ex. l'ancien nom dans le manifeste)
  event.waitUntil(caches.open(CACHE).then(async (cache) => {
    const files = [...new Set([...APP_SHELL, ...(await versionedFiles())])];
    await cache.addAll(files.map((url) => new Request(url, { cache: "reload" })));
  }));
  self.skipWaiting(); // la nouvelle version prend la main sans attendre
});

// Un fichier versionné (?v=N) remplace ses anciennes versions dans le cache (sinon elles s'accumulent)
async function dropOldVersions(cache, url) {
  if (!url.searchParams.has("v")) return;
  for (const old of await cache.keys()) {
    const oldUrl = new URL(old.url);
    if (oldUrl.pathname === url.pathname && oldUrl.search !== url.search) await cache.delete(old);
  }
}

self.addEventListener("activate", (event) => {
  // Supprime les caches des anciennes versions
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);

  // Données en direct (bus, vélos, autopartage) et fond de carte : toujours le réseau, jamais de cache.
  // Seuls nos propres fichiers et la bibliothèque Leaflet (unpkg) passent par le cache.
  if (url.origin !== self.location.origin && url.hostname !== "unpkg.com") return;

  // Page principale : réseau d'abord (pour avoir les mises à jour), cache si hors ligne
  if (request.mode === "navigate") {
    event.respondWith(
      // cache: "no-cache" : on redemande toujours au serveur si la page a changé
      fetch(request, { cache: "no-cache" })
        .then((response) => {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put("index.html", copy));
          return response;
        })
        .catch(() => caches.match("index.html")),
    );
    return;
  }

  // Le reste (JS, CSS, icônes, données) : réponse immédiate depuis le cache,
  // et mise à jour du cache en arrière-plan ("stale-while-revalidate")
  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const cached = await cache.match(request);
      const network = fetch(request)
        .then((response) => {
          if (response.ok) {
            cache.put(request, response.clone());
            if (url.origin === self.location.origin) dropOldVersions(cache, url);
          }
          return response;
        })
        .catch(() => cached);
      return cached || network;
    }),
  );
});
