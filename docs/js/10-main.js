// Pile Poil — Démarrage de l'appli, service worker, installation. Chargé en dernier.
// Les fichiers de js/ sont chargés dans l'ordre (index.html) et partagent leurs variables globales.

"use strict";

// ---------- Démarrage ----------

async function loadJson(path) {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`${path} : ${response.status}`);
  return response.json();
}

async function init() {
  setStatus("Chargement…");
  const [routes, stops, calendar, meta] = await Promise.all([
    loadJson("data/routes.json"),
    loadJson("data/stops.json"),
    loadJson("data/calendar.json"),
    loadJson("data/meta.json"),
  ]);
  state.routes = routes;
  state.routesById = Object.fromEntries(routes.map((r) => [r.id, r]));
  state.stops = stops;
  state.calendar = calendar;
  // Nom de l'arrêt de chaque quai (sert à reconnaître la destination d'un bus)
  state.quayNames = {};
  for (const stop of stops) for (const q of stop.quays) state.quayNames[q.id] = stop.name;

  // Lignes affichées au démarrage : les favorites s'il y en a, sinon toutes les urbaines
  const favoriteLines = routes.filter((r) => isFavorite("lines", r.id));
  for (const route of favoriteLines.length ? favoriteLines : routes) {
    if (favoriteLines.length || routeCategory(route) === "urbain") setRouteVisible(route.id, true);
  }
  renderLineList();
  renderStops();

  // Avertit si le fichier GTFS est périmé
  const today = gtfsDate(new Date());
  state.gtfsExpired = today > meta.end;
  const ymd = (s) => `${s.slice(6, 8)}/${s.slice(4, 6)}/${s.slice(0, 4)}`;
  // Jours restants avant la fin de validité (la tâche GitHub hebdomadaire propose la mise à jour)
  const endDate = new Date(+meta.end.slice(0, 4), +meta.end.slice(4, 6) - 1, +meta.end.slice(6, 8));
  const daysLeft = Math.ceil((endDate - new Date()) / 86400000);
  const expiresSoon = !state.gtfsExpired && daysLeft <= 21;
  $("gtfs-validity").textContent = state.gtfsExpired
    ? `Périmés depuis le ${ymd(meta.end)} : mise à jour nécessaire`
    : expiresSoon ? `Valables jusqu'au ${ymd(meta.end)} : plus que ${daysLeft} jour${daysLeft > 1 ? "s" : ""}`
    : `Valables du ${ymd(meta.start)} au ${ymd(meta.end)}`;
  if (state.gtfsExpired || expiresSoon) {
    $("gtfs-warning").hidden = false;
    $("gtfs-warning").textContent = state.gtfsExpired
      ? "⚠ Les horaires de l'appli sont périmés : les heures théoriques peuvent être fausses."
      : `⚠ Les horaires de l'appli expirent le ${ymd(meta.end)}. Une mise à jour sera proposée dès qu'Optymo publiera les nouveaux.`;
  }
  setStatus("Recherche des bus…"); // l'API Optymo peut mettre plusieurs secondes à répondre
  if (!document.hidden) startRealtime();
  setupCredits();
  setupTheme();
  $("set-motion").addEventListener("change", (e) => setMotionEnabled(e.target.checked));
  setupReliability();
  setupSharing();
  setupTrip();

  // Barre d'onglets + barre de recherche de la carte (ouvre l'onglet Arrêts)
  for (const button of document.querySelectorAll(".tabbar button")) {
    button.addEventListener("click", () => showView(button.dataset.view));
  }
  $("map-search").addEventListener("click", () => {
    showView("stops");
    $("search").focus();
  });
  // L'appli s'ouvre sur la carte, centrée sur l'utilisateur
  // Raccourci "Mon trajet" de l'icône (appui long) : ouvre directement l'écran trajet
  const startView = new URLSearchParams(location.search).get("view");
  showView(startView === "trip" ? "trip" : "map");
  locateUser(true);

  // Événements
  $("btn-close-sheet").addEventListener("click", closeSheet);
  setupSheetDrag();
  setupTraffic();
  $("btn-fav-stop").addEventListener("click", () => {
    if (!state.currentStop) return;
    toggleFavorite("stops", state.currentStop.id);
    renderStopStar();
  });
  $("btn-locate").addEventListener("click", () => locateUser());
  $("search").addEventListener("input", renderStopSearch);
  $("sort").addEventListener("change", (e) => {
    state.sort = e.target.value;
    renderLineList();
  });
  for (const tab of document.querySelectorAll("#category-tabs button")) {
    tab.addEventListener("click", () => {
      state.category = tab.dataset.cat;
      document.querySelectorAll("#category-tabs button").forEach((b) =>
        b.classList.toggle("active", b === tab));
      renderLineList();
    });
  }
  $("btn-show-all").addEventListener("click", () => {
    sortedRoutes().forEach((r) => setRouteVisible(r.id, true));
    renderLineList();
    renderStops();
    renderBuses();
  });
  $("btn-hide-all").addEventListener("click", () => {
    sortedRoutes().forEach((r) => setRouteVisible(r.id, false));
    renderLineList();
    renderStops();
    renderBuses();
  });
  $("btn-more").addEventListener("click", () => {
    state.shownCount += DEPARTURES_PAGE;
    renderDepartures();
  });
  // Rafraîchit les "dans X min" toutes les 30 s
  setInterval(() => {
    if (state.currentStop) {
      state.currentDepartures = state.currentDepartures.filter((d) => d.time > Date.now() - 30 * 60000);
      renderDepartures();
    }
  }, 30000);
}

// ---------- Installation (PWA) ----------

// Enregistre le service worker (sw.js) : permet l'installation et le mode hors ligne
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch((err) => console.warn("Service worker :", err));
}

// Chrome Android signale que l'appli est installable : on affiche notre bouton "Installer"
let installPrompt = null;
window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  installPrompt = event;
  $("install-row").hidden = false;
});
$("btn-install").addEventListener("click", async () => {
  if (!installPrompt) return;
  installPrompt.prompt();
  await installPrompt.userChoice;
  installPrompt = null;
  $("install-row").hidden = true;
});
window.addEventListener("appinstalled", () => ($("install-row").hidden = true));

// Prévient quand on est hors ligne (le temps réel et le fond de carte ne marchent plus)
window.addEventListener("offline", () => setStatus("Hors ligne · horaires théoriques"));
window.addEventListener("online", () => refreshRealtime());

init().catch((err) => {
  setStatus("Erreur de chargement");
  console.error(err);
});
