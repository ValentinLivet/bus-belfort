// Appli Bus Belfort : carte, lignes, arrêts, position et horaires théoriques.
// Tout tourne dans le navigateur : les données viennent des fichiers JSON de data/
// (générés par scripts/build_gtfs.py).

"use strict";

const BELFORT = [47.6387, 6.8629];
const DEPARTURES_PAGE = 15; // nombre de passages affichés avant "Voir plus"

// État global de l'appli
const state = {
  routes: [],             // lignes (data/routes.json)
  routesById: {},
  stops: [],              // arrêts (data/stops.json)
  calendar: {},           // services (data/calendar.json)
  visibleRoutes: new Set(),
  category: "urbain",
  sort: "number",
  routeLayers: {},        // id ligne -> calque Leaflet du tracé
  stopLayer: null,
  currentStop: null,      // arrêt affiché dans la fiche
  currentDepartures: [],  // passages calculés pour cet arrêt
  lineFilter: null,       // filtre de ligne dans la fiche arrêt
  shownCount: DEPARTURES_PAGE,
};

// ---------- Carte ----------

const map = L.map("map", { zoomControl: false }).setView(BELFORT, 13);
L.control.zoom({ position: "topleft" }).addTo(map);
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 19,
  attribution:
    '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> | ' +
    'Données bus : Optymo via <a href="https://transport.data.gouv.fr">transport.data.gouv.fr</a> (ODbL)',
}).addTo(map);

// Le rendu "canvas" dessine les centaines d'arrêts beaucoup plus vite que des éléments HTML,
// et "tolerance" agrandit la zone cliquable (pratique au doigt).
const canvas = L.canvas({ tolerance: 8 });

// ---------- Utilitaires ----------

const $ = (id) => document.getElementById(id);

function setStatus(text) {
  $("status").textContent = (state.gtfsExpired ? "⚠ Horaires périmés · " : "") + text;
}

// Catégorie d'une ligne pour les onglets
function routeCategory(route) {
  if (/ - Ligne [A-Z]$/.test(route.long)) return "scolaire";
  // La ligne 9 est déclarée "suburbain" dans le GTFS mais c'est une ligne de Belfort
  if (route.agency === "OPTYMO_URB" || Number(route.short) <= 9) return "urbain";
  return "suburbain";
}

function badgeHtml(route) {
  if (!route) return "";
  return `<span class="badge" style="background:${route.color};color:${route.text}">${route.short}</span>`;
}

// Enlève accents et majuscules pour la recherche ("Sévenans" == "sevenans")
function normalize(text) {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

function formatTime(date) {
  return date.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
}

// Date au format GTFS "AAAAMMJJ"
function gtfsDate(date) {
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}${m}${d}`;
}

// Un service circule-t-il ce jour-là ? (règles GTFS calendar + calendar_dates)
function serviceRunsOn(serviceId, date) {
  const service = state.calendar[serviceId];
  if (!service) return false;
  const day = gtfsDate(date);
  if (service.remove.includes(day)) return false;
  if (service.add.includes(day)) return true;
  const weekday = (date.getDay() + 6) % 7; // JS : 0 = dimanche ; GTFS : 0 = lundi
  return service.days[weekday] === 1 && day >= service.start && day <= service.end;
}

// ---------- Lignes ----------

function sortedRoutes() {
  const list = state.routes.filter((r) => routeCategory(r) === state.category);
  if (state.sort === "name") {
    list.sort((a, b) => a.long.localeCompare(b.long, "fr"));
  } else {
    list.sort((a, b) => a.short.localeCompare(b.short, "fr", { numeric: true }));
  }
  return list;
}

function renderLineList() {
  const list = $("line-list");
  list.innerHTML = "";
  for (const route of sortedRoutes()) {
    const li = document.createElement("li");
    li.innerHTML = `
      <label>
        <input type="checkbox" ${state.visibleRoutes.has(route.id) ? "checked" : ""}>
        ${badgeHtml(route)}
        <span class="line-name">${route.long}</span>
      </label>`;
    li.querySelector("input").addEventListener("change", (e) => {
      setRouteVisible(route.id, e.target.checked);
      renderStops();
      renderBuses();
    });
    list.appendChild(li);
  }
}

function setRouteVisible(routeId, visible) {
  if (visible) {
    state.visibleRoutes.add(routeId);
    if (!state.routeLayers[routeId]) {
      const route = state.routesById[routeId];
      state.routeLayers[routeId] = L.polyline(route.paths, {
        color: route.color, weight: 4, opacity: 0.8, renderer: canvas, interactive: false,
      });
    }
    state.routeLayers[routeId].addTo(map);
  } else {
    state.visibleRoutes.delete(routeId);
    if (state.routeLayers[routeId]) map.removeLayer(state.routeLayers[routeId]);
  }
}

// ---------- Arrêts ----------

// On affiche les arrêts desservis par au moins une ligne visible
function renderStops() {
  if (state.stopLayer) map.removeLayer(state.stopLayer);
  state.stopLayer = L.layerGroup();
  for (const stop of state.stops) {
    const servedLines = stop.lines.filter((id) => state.visibleRoutes.has(id));
    if (servedLines.length === 0) continue;
    const color = state.routesById[servedLines[0]].color;
    L.circleMarker([stop.lat, stop.lon], {
      renderer: canvas, radius: 5, weight: 2, color, fillColor: "#fff", fillOpacity: 1,
    })
      .bindTooltip(stop.name, { direction: "top", offset: [0, -4] })
      .on("click", () => openStop(stop))
      .addTo(state.stopLayer);
  }
  state.stopLayer.addTo(map);
}

function renderStopSearch() {
  const query = normalize($("search").value.trim());
  const results = $("stop-results");
  results.innerHTML = "";
  if (query.length < 2) return;
  const matches = state.stops
    .filter((s) => normalize(s.name).includes(query))
    .sort((a, b) => b.departures - a.departures)
    .slice(0, 8);
  for (const stop of matches) {
    const li = document.createElement("li");
    li.innerHTML = `<div>${stop.name} <span class="city">· ${stop.city}</span></div>
      <div class="badges">${stop.lines.map((id) => badgeHtml(state.routesById[id])).join("")}</div>`;
    li.addEventListener("click", () => {
      closePanel();
      openStop(stop);
    });
    results.appendChild(li);
  }
}

// ---------- Fiche arrêt et horaires ----------

async function openStop(stop) {
  state.currentStop = stop;
  state.lineFilter = null;
  state.shownCount = DEPARTURES_PAGE;
  $("sheet-title").textContent = stop.name;
  $("sheet-lines").innerHTML = stop.lines.map((id) => badgeHtml(state.routesById[id])).join("");
  $("departures").innerHTML = `<li><span class="empty">Chargement…</span></li>`;
  $("sheet").hidden = false;
  focusStop(stop);

  try {
    const response = await fetch(`data/departures/${stop.id}.json`);
    const rawDepartures = await response.json();
    if (state.currentStop !== stop) return; // l'utilisateur a ouvert un autre arrêt entre-temps
    state.currentDepartures = upcomingDepartures(rawDepartures, new Date());
    renderFilters();
    renderDepartures();
  } catch (err) {
    $("departures").innerHTML = `<li><span class="empty">Impossible de charger les horaires.</span></li>`;
    console.error(err);
  }
}

// Centre la carte sur l'arrêt, dans la partie visible au-dessus de la fiche (sur mobile)
let selectedMarker = null;
function focusStop(stop) {
  if (selectedMarker) map.removeLayer(selectedMarker);
  selectedMarker = L.circleMarker([stop.lat, stop.lon], {
    radius: 10, color: "#1f3b57", weight: 4, fillColor: "#fff", fillOpacity: 1, interactive: false,
  }).addTo(map);
  const zoom = Math.max(map.getZoom(), 16);
  const sheetHeight = window.innerWidth < 700 ? $("sheet").offsetHeight : 0;
  const point = map.project([stop.lat, stop.lon], zoom).add([0, sheetHeight / 2]);
  map.setView(map.unproject(point, zoom), zoom);
}

// Transforme les horaires bruts (secondes depuis minuit du jour de service) en vraies dates,
// pour hier (bus après minuit), aujourd'hui et demain, puis garde ceux à venir.
function upcomingDepartures(raw, now) {
  const result = [];
  for (let offset = -1; offset <= 1; offset++) {
    const serviceDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
    for (const [seconds, routeId, headsign, serviceId, quayId, tripId] of raw) {
      if (!serviceRunsOn(serviceId, serviceDay)) continue;
      const time = new Date(serviceDay.getTime() + seconds * 1000);
      if (time < now - 60 * 1000) continue; // déjà passé (on garde 1 min de tolérance)
      result.push({ time, routeId, headsign, quayId, tripId });
    }
  }
  result.sort((a, b) => a.time - b.time);
  return result;
}

function renderFilters() {
  const filters = $("sheet-filters");
  filters.innerHTML = "";
  const lines = state.currentStop.lines.filter((id) =>
    state.currentDepartures.some((d) => d.routeId === id));
  if (lines.length < 2) return;
  for (const id of [null, ...lines]) {
    const button = document.createElement("button");
    button.textContent = id ? `Ligne ${state.routesById[id].short}` : "Toutes";
    button.classList.toggle("active", state.lineFilter === id);
    button.addEventListener("click", () => {
      state.lineFilter = id;
      state.shownCount = DEPARTURES_PAGE;
      renderFilters();
      renderDepartures();
    });
    filters.appendChild(button);
  }
}

function renderDepartures() {
  const now = new Date();
  const list = $("departures");
  const filtered = state.currentDepartures.filter(
    (d) => !state.lineFilter || d.routeId === state.lineFilter);
  list.innerHTML = "";
  if (filtered.length === 0) {
    list.innerHTML = `<li><span class="empty">Aucun passage prévu d'ici demain.</span></li>`;
  }
  for (const dep of filtered.slice(0, state.shownCount)) {
    const minutes = Math.round((dep.time - now) / 60000);
    let relative = minutes <= 0 ? "maintenant" : `dans ${minutes} min`;
    if (minutes >= 60) relative = dep.time.getDate() === now.getDate() ? "" : "demain";
    const li = document.createElement("li");
    li.innerHTML = `
      ${badgeHtml(state.routesById[dep.routeId])}
      <span class="dest">→ ${dep.headsign}</span>
      <span class="time"><strong>${formatTime(dep.time)}</strong><small>${relative}</small></span>`;
    list.appendChild(li);
  }
  $("btn-more").hidden = filtered.length <= state.shownCount;
}

function closeSheet() {
  $("sheet").hidden = true;
  state.currentStop = null;
  if (selectedMarker) map.removeLayer(selectedMarker);
  selectedMarker = null;
}

// ---------- Panneau ----------

function openPanel() {
  $("panel").hidden = false;
  $("btn-lines").classList.add("active");
}

function closePanel() {
  $("panel").hidden = true;
  $("btn-lines").classList.remove("active");
}

// ---------- Position de l'utilisateur ----------

let userMarker = null;
let userCircle = null;
let watchId = null;
let centerOnNextFix = false;

function locateUser() {
  if (!("geolocation" in navigator)) {
    alert("La géolocalisation n'est pas disponible sur cet appareil.");
    return;
  }
  centerOnNextFix = true;
  if (userMarker) map.setView(userMarker.getLatLng(), 16);
  if (watchId !== null) return; // suivi déjà actif
  $("btn-locate").classList.add("active");
  // watchPosition : le navigateur nous redonne la position à chaque déplacement
  watchId = navigator.geolocation.watchPosition(
    (pos) => {
      const latlng = [pos.coords.latitude, pos.coords.longitude];
      if (!userMarker) {
        userCircle = L.circle(latlng, { radius: pos.coords.accuracy, color: "#2a7de1",
          weight: 1, fillOpacity: 0.1, interactive: false }).addTo(map);
        userMarker = L.circleMarker(latlng, { radius: 8, color: "#fff", weight: 3,
          fillColor: "#2a7de1", fillOpacity: 1, interactive: false }).addTo(map);
      } else {
        userMarker.setLatLng(latlng);
        userCircle.setLatLng(latlng).setRadius(pos.coords.accuracy);
      }
      if (centerOnNextFix) {
        map.setView(latlng, 16);
        centerOnNextFix = false;
      }
    },
    (err) => {
      $("btn-locate").classList.remove("active");
      watchId = null;
      alert("Position indisponible : " + err.message);
    },
    { enableHighAccuracy: true, maximumAge: 10000 },
  );
}

// ---------- Bus en temps réel ----------
// Deux flux JSON de l'API Optymo (non officielle) : urbain et suburbain.
// Format (vérifié le 2026-12-10) : objet { "<pupitre>": { ligne, course, pupitre, horodate, lat, lng, ... } }
//  - urbain    : "course" = destination, "icone" = numéro de ligne ou "T"
//  - suburbain : "course" = code de course, "trajet" = "Origine/Destination"
const REALTIME_FEEDS = [
  { name: "urb", url: "https://www.optymo.fr/wp-admin/admin-ajax.php?action=getItrBus&src=itrsub/get_markers_urb.php" },
  { name: "sub", url: "https://www.optymo.fr/wp-admin/admin-ajax.php?action=getItrBus&src=itrsub/get_markers_sub.php" },
];
const REALTIME_INTERVAL = 15000;        // rafraîchissement toutes les 15 s
const STALE_AFTER = 10 * 60 * 1000;     // une position de plus de 10 min est ignorée

const busMarkers = {};                  // id véhicule -> marqueur Leaflet
let lastVehicles = [];
let realtimeTimer = null;

// "10/12/2026 14:14" -> Date
function parseHorodate(text) {
  const [date, time] = text.split(" ");
  const [d, m, y] = date.split("/").map(Number);
  const [h, min] = time.split(":").map(Number);
  return new Date(y, m - 1, d, h, min);
}

// Transforme la réponse brute d'un flux en liste de véhicules propres
function parseFeed(feed, data) {
  const vehicles = [];
  for (const raw of Object.values(data || {})) {
    const lat = parseFloat(raw.lat);
    const lon = parseFloat(raw.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const destination = raw.trajet ? raw.trajet.split("/").pop() : raw.course;
    vehicles.push({
      id: `${feed.name}-${raw.pupitre}`,
      vehicle: raw.pupitre,
      routeId: raw.ligne,
      destination,
      lat, lon,
      time: raw.horodate ? parseHorodate(raw.horodate) : null,
      // Signification exacte de "T" inconnue : observé surtout sur des bus à l'arrêt au terminus
      waiting: raw.icone === "T",
    });
  }
  return vehicles;
}

async function fetchRealtime() {
  const results = await Promise.allSettled(
    REALTIME_FEEDS.map(async (feed) => {
      const response = await fetch(feed.url, { cache: "no-store" });
      if (!response.ok) throw new Error(`${feed.name} : ${response.status}`);
      return parseFeed(feed, await response.json());
    }),
  );
  const ok = results.filter((r) => r.status === "fulfilled");
  if (ok.length === 0) throw new Error("Aucun flux temps réel disponible");
  const now = Date.now();
  return ok.flatMap((r) => r.value).filter((v) => !v.time || now - v.time < STALE_AFTER);
}

function busIcon(vehicle) {
  const route = state.routesById[vehicle.routeId];
  const bg = route ? route.color : "#666";
  const fg = route ? route.text : "#fff";
  const label = route ? route.short : vehicle.routeId;
  return L.divIcon({
    className: "",
    html: `<div class="bus${vehicle.waiting ? " waiting" : ""}" style="background:${bg};color:${fg}">${label}</div>`,
    iconSize: [30, 24],
    iconAnchor: [15, 12],
  });
}

function busPopup(vehicle) {
  const route = state.routesById[vehicle.routeId];
  const minutes = vehicle.time ? Math.max(0, Math.round((Date.now() - vehicle.time) / 60000)) : null;
  const age = minutes === null ? "" : minutes === 0 ? "à l'instant" : `il y a ${minutes} min`;
  return `<div class="bus-popup">
      ${route ? badgeHtml(route) : `<span class="badge" style="background:#666;color:#fff">${vehicle.routeId}</span>`}
      <strong>→ ${vehicle.destination}</strong><br>
      ${vehicle.waiting ? "<em>Probablement en attente (terminus ou régulation)</em><br>" : ""}
      <small>Bus n°${vehicle.vehicle} · position ${age}</small>
    </div>`;
}

// Ajoute, déplace ou retire les marqueurs de bus selon la dernière réponse et les lignes visibles
function renderBuses() {
  const shown = new Set();
  for (const vehicle of lastVehicles) {
    if (!state.visibleRoutes.has(vehicle.routeId)) continue;
    shown.add(vehicle.id);
    let marker = busMarkers[vehicle.id];
    if (!marker) {
      marker = L.marker([vehicle.lat, vehicle.lon], { zIndexOffset: 1000 }).addTo(map);
      marker.bindPopup("");
      busMarkers[vehicle.id] = marker;
    }
    marker.setLatLng([vehicle.lat, vehicle.lon]);
    marker.setIcon(busIcon(vehicle));
    marker.setPopupContent(busPopup(vehicle));
  }
  for (const id of Object.keys(busMarkers)) {
    if (!shown.has(id)) {
      map.removeLayer(busMarkers[id]);
      delete busMarkers[id];
    }
  }
}

async function refreshRealtime() {
  try {
    lastVehicles = await fetchRealtime();
    renderBuses();
    setStatus(`Temps réel · ${lastVehicles.length} bus · ${formatTime(new Date())}`);
  } catch (err) {
    // Mode dégradé : on garde la carte et les horaires théoriques
    console.warn(err);
    setStatus("Temps réel indisponible");
  }
}

// On n'interroge l'API que quand l'appli est à l'écran (économise batterie et données)
function startRealtime() {
  if (realtimeTimer) return;
  refreshRealtime();
  realtimeTimer = setInterval(refreshRealtime, REALTIME_INTERVAL);
}

function stopRealtime() {
  clearInterval(realtimeTimer);
  realtimeTimer = null;
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden) stopRealtime();
  else startRealtime();
});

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

  // Par défaut : toutes les lignes urbaines visibles
  for (const route of routes) {
    if (routeCategory(route) === "urbain") setRouteVisible(route.id, true);
  }
  renderLineList();
  renderStops();

  // Avertit si le fichier GTFS est périmé
  const today = gtfsDate(new Date());
  state.gtfsExpired = today > meta.end;
  setStatus("Recherche des bus…"); // l'API Optymo peut mettre plusieurs secondes à répondre
  if (!document.hidden) startRealtime();

  // Événements
  $("btn-lines").addEventListener("click", () => ($("panel").hidden ? openPanel() : closePanel()));
  $("btn-close-panel").addEventListener("click", closePanel);
  $("btn-close-sheet").addEventListener("click", closeSheet);
  $("btn-locate").addEventListener("click", locateUser);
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
      state.currentDepartures = state.currentDepartures.filter((d) => d.time > Date.now() - 60000);
      renderDepartures();
    }
  }, 30000);
}

init().catch((err) => {
  setStatus("Erreur de chargement");
  console.error(err);
});
