// Appli Pile Poil (bus de Belfort) : carte, lignes, arrêts, position et horaires théoriques.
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
  view: "map",            // onglet affiché : "map", "trip", "stops" ou "favs"
};

// ---------- Carte ----------

// Pas de boutons +/- (sur téléphone on zoome avec deux doigts) ni de crédits Leaflet :
// les crédits sont dans notre bouton ⓘ (#credits)
const map = L.map("map", { zoomControl: false, attributionControl: false, maxZoom: 19 }).setView(BELFORT, 13);

// Fond de carte vectoriel OpenFreeMap (gratuit, sans clé), avec nos couleurs :
// data/map-light.json et data/map-dark.json, générés par scripts/build_map_style.py
const darkScheme = window.matchMedia("(prefers-color-scheme: dark)");
const currentTheme = () => document.documentElement.dataset.theme === "dark" ? "dark" : "light";
const mapStyleUrl = () => new URL(`data/map-${currentTheme()}.json`, location.href).href;
let baseMap = null;
if (window.maplibregl && L.maplibreGL) {
  baseMap = L.maplibreGL({ style: mapStyleUrl() }).addTo(map);
} else {
  // Secours si MapLibre n'a pas pu se charger : l'ancien fond OpenStreetMap en images
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19 }).addTo(map);
}

// Crédits : visibles au démarrage, repliés dès qu'on touche la carte ou après 5 s
// (comme l'autorisent les règles d'OpenStreetMap), le bouton ⓘ les rouvre.
function setupCredits() {
  const credits = $("credits");
  const collapse = () => credits.classList.remove("open");
  setTimeout(collapse, 5000);
  map.once("movestart click", collapse);
  $("btn-credits").addEventListener("click", (e) => {
    e.stopPropagation();
    credits.classList.toggle("open");
  });
}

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

// ---------- Favoris (gardés dans le téléphone) ----------

function loadFavorites() {
  try {
    const saved = JSON.parse(localStorage.getItem("favorites") || "{}");
    return { stops: saved.stops || [], lines: saved.lines || [] };
  } catch {
    return { stops: [], lines: [] };
  }
}

const favorites = loadFavorites();

function saveFavorites() {
  try {
    localStorage.setItem("favorites", JSON.stringify(favorites));
  } catch { /* stockage indisponible : favoris valables pour cette visite seulement */ }
}

function isFavorite(kind, id) {
  return favorites[kind].includes(id);
}

// kind : "stops" ou "lines"
function toggleFavorite(kind, id) {
  const list = favorites[kind];
  const index = list.indexOf(id);
  if (index >= 0) list.splice(index, 1);
  else list.push(id);
  saveFavorites();
  if (state.view === "favs") renderFavorites();
}

// Icône étoile (pleine si "on" grâce à la classe .on sur le bouton parent)
function starHtml() {
  return `<svg class="ico"><use href="#i-star"/></svg>`;
}

// ---------- Lignes ----------

function sortedRoutes() {
  const list = state.routes.filter((r) =>
    state.category === "favoris" ? isFavorite("lines", r.id) : routeCategory(r) === state.category);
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
  const routes = sortedRoutes();
  if (routes.length === 0 && state.category === "favoris") {
    list.innerHTML = `<li class="empty">Touche l'étoile à côté d'une ligne pour l'ajouter à tes favoris.</li>`;
  }
  for (const route of routes) {
    const fav = isFavorite("lines", route.id);
    const li = document.createElement("li");
    li.innerHTML = `
      <label>
        <input type="checkbox" ${state.visibleRoutes.has(route.id) ? "checked" : ""}>
        ${badgeHtml(route)}
        <span class="line-name">${route.long}</span>
      </label>
      <button class="icon-btn star${fav ? " on" : ""}" aria-label="Ligne favorite">${starHtml(fav)}</button>`;
    li.querySelector("input").addEventListener("change", (e) => {
      setRouteVisible(route.id, e.target.checked);
      renderStops();
      renderBuses();
    });
    li.querySelector(".star").addEventListener("click", () => {
      toggleFavorite("lines", route.id);
      renderLineList();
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
  // Sans recherche : on propose les arrêts favoris
  const matches = query.length < 2
    ? favorites.stops.map((id) => state.stops.find((s) => s.id === id)).filter(Boolean)
    : state.stops
      .filter((s) => normalize(s.name).includes(query))
      .sort((a, b) => b.departures - a.departures)
      .slice(0, 8);
  for (const stop of matches) {
    const li = document.createElement("li");
    const star = isFavorite("stops", stop.id) ? `${starHtml()} ` : "";
    li.innerHTML = `<div>${star}${stop.name} <span class="city">· ${stop.city}</span></div>
      <div class="badges">${stop.lines.map((id) => badgeHtml(state.routesById[id])).join("")}</div>`;
    li.addEventListener("click", () => {
      showView("map");
      openStop(stop);
    });
    results.appendChild(li);
  }
}

// ---------- Fiche arrêt et horaires ----------

function renderStopStar() {
  const fav = state.currentStop && isFavorite("stops", state.currentStop.id);
  $("btn-fav-stop").innerHTML = starHtml();
  $("btn-fav-stop").classList.toggle("on", fav);
  $("btn-fav-stop").setAttribute("aria-label", fav ? "Retirer des favoris" : "Ajouter aux favoris");
}

async function openStop(stop) {
  state.currentStop = stop;
  state.lineFilter = null;
  state.shownCount = DEPARTURES_PAGE;
  $("sheet-title").textContent = stop.name;
  $("sheet-lines").innerHTML = stop.lines.map((id) => badgeHtml(state.routesById[id])).join("");
  renderStopStar();
  $("departures").innerHTML = `<li><span class="empty">Chargement…</span></li>`;
  $("sheet").hidden = false;
  setSheetSize("half", false);
  renderSheetAlert();
  focusStop(stop);

  try {
    const response = await fetch(`data/departures/${stop.id}.json`);
    const rawDepartures = await response.json();
    if (state.currentStop !== stop) return; // l'utilisateur a ouvert un autre arrêt entre-temps
    state.currentDepartures = upcomingDepartures(rawDepartures, new Date());
    renderFilters();
    renderDepartures();
    // Puis on charge les voyages détaillés des lignes pour ajouter les prédictions temps réel
    await preparePredictions(stop.lines);
    if (state.currentStop === stop) renderDepartures();
  } catch (err) {
    $("departures").innerHTML = `<li><span class="empty">Impossible de charger les horaires.</span></li>`;
    console.error(err);
  }
}

// ---------- Info trafic ----------
// Source : flux RSS "Infos trafic" du site optymo.fr (lisible depuis le navigateur, en-tête CORS *).
// Chaque perturbation : titre, date ("08 octobre, 09:35"), lignes concernées ("21,22,23") et une page
// de détail dont on ne garde que le texte des paragraphes. Pas de flux officiel pour les applis :
// si la source change ou ne répond pas, l'appli n'affiche simplement rien.
const TRAFFIC_FEED = "https://www.optymo.fr/infos_trafic/feed/";
const TRAFFIC_REFRESH = 10 * 60000;
const traffic = { alerts: [], details: {}, loadedAt: 0 };

async function refreshTraffic() {
  try {
    const response = await fetch(TRAFFIC_FEED, { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const xml = new DOMParser().parseFromString(await response.text(), "application/xml");
    traffic.alerts = [...xml.querySelectorAll("item")].map((item) => {
      // La description est un petit morceau de HTML : on le lit sans jamais l'insérer dans la page
      const description = new DOMParser().parseFromString(item.querySelector("description")?.textContent || "", "text/html");
      const lines = (description.querySelector(".info-lignes strong")?.textContent || "")
        .split(/[,;\s]+/).map((s) => s.trim()).filter(Boolean);
      return {
        title: item.querySelector("title")?.textContent.trim() || "Perturbation",
        link: item.querySelector("link")?.textContent.trim() || "",
        date: description.querySelector(".feed-description")?.textContent.trim() || "",
        lines,
      };
    });
    traffic.loadedAt = Date.now();
  } catch (err) {
    console.warn("Info trafic indisponible :", err);
    return; // on garde la dernière liste connue
  }
  renderTraffic();
}

// Lignes de l'utilisateur : celles de son trajet et ses lignes favorites
function myLineShorts() {
  const ids = new Set(favorites.lines);
  for (const stopId of [HOME_STOP, WORK_STOP]) {
    const stop = state.stops.find((s) => s.id === stopId);
    if (stop) stop.lines.forEach((id) => ids.add(id));
  }
  return new Set([...ids].map((id) => state.routesById[id]?.short).filter(Boolean));
}

function alertsForShorts(shorts) {
  return traffic.alerts.filter((a) => a.lines.some((l) => shorts.has(l)));
}

// Pastille d'une ligne d'après son numéro ("21"), même si elle n'est pas dans nos données
function lineBadgeByShort(short) {
  const route = state.routes.find((r) => r.short === short);
  return route ? badgeHtml(route) : `<span class="badge" style="background:#888;color:#fff">${escapeHtml(short)}</span>`;
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function bannerHtml(alerts) {
  const first = alerts[0];
  const more = alerts.length > 1 ? ` (+${alerts.length - 1})` : "";
  return `<svg class="ico"><use href="#i-alert"/></svg>
    <span><strong>${escapeHtml(first.title)}${more}</strong>Ligne${first.lines.length > 1 ? "s" : ""} ${
      escapeHtml(first.lines.join(", "))} · toucher pour les détails</span>`;
}

function renderTraffic() {
  const chip = $("chip-traffic");
  const mine = alertsForShorts(myLineShorts());
  chip.hidden = traffic.alerts.length === 0;
  chip.classList.toggle("mine", mine.length > 0);
  chip.querySelector("span").textContent = traffic.alerts.length === 1 ? "1 info trafic" : `${traffic.alerts.length} infos trafic`;
  // Écran trajet : seulement les perturbations sur les lignes du trajet
  const tripShorts = new Set();
  for (const stopId of [HOME_STOP, WORK_STOP]) {
    const stop = state.stops.find((s) => s.id === stopId);
    if (stop) stop.lines.forEach((id) => tripShorts.add(state.routesById[id]?.short));
  }
  const tripAlerts = alertsForShorts(tripShorts);
  $("trip-alert").hidden = tripAlerts.length === 0;
  if (tripAlerts.length) $("trip-alert").innerHTML = bannerHtml(tripAlerts);
  renderSheetAlert();
  if ($("traffic-dialog").open) renderTrafficList();
}

// Fiche arrêt : perturbations sur les lignes qui desservent l'arrêt
function renderSheetAlert() {
  const banner = $("sheet-alert");
  const stop = state.currentStop;
  const alerts = stop ? alertsForShorts(new Set(stop.lines.map((id) => state.routesById[id]?.short))) : [];
  banner.hidden = alerts.length === 0;
  if (alerts.length) banner.innerHTML = bannerHtml(alerts);
}

function renderTrafficList() {
  const mine = myLineShorts();
  const list = $("traffic-list");
  if (traffic.alerts.length === 0) {
    list.innerHTML = `<li class="empty">Aucune perturbation signalée.</li>`;
    return;
  }
  // Les perturbations sur mes lignes d'abord
  const sorted = [...traffic.alerts].sort((a, b) =>
    Number(b.lines.some((l) => mine.has(l))) - Number(a.lines.some((l) => mine.has(l))));
  list.innerHTML = "";
  for (const alert of sorted) {
    const li = document.createElement("li");
    li.classList.toggle("mine", alert.lines.some((l) => mine.has(l)));
    li.innerHTML = `
      <div class="traffic-title">${escapeHtml(alert.title)}</div>
      <div class="traffic-meta">${escapeHtml(alert.date)} ${alert.lines.map(lineBadgeByShort).join("")}</div>
      <div class="traffic-text loading">Chargement du détail…</div>`;
    list.appendChild(li);
    loadTrafficDetail(alert).then((paragraphs) => {
      const box = li.querySelector(".traffic-text");
      box.classList.remove("loading");
      box.innerHTML = "";
      if (!paragraphs.length) {
        box.innerHTML = alert.link ? `<a href="${escapeHtml(alert.link)}" target="_blank" rel="noopener">Voir sur optymo.fr</a>` : "";
        return;
      }
      for (const text of paragraphs) {
        const p = document.createElement("p");
        p.textContent = text; // texte seul : rien du site n'est exécuté dans l'appli
        box.appendChild(p);
      }
    });
  }
}

// Détail d'une perturbation : paragraphes de texte de sa page (gardés en mémoire)
async function loadTrafficDetail(alert) {
  if (!alert.link || !alert.link.startsWith("https://www.optymo.fr/")) return [];
  if (traffic.details[alert.link]) return traffic.details[alert.link];
  try {
    const response = await fetch(alert.link);
    const doc = new DOMParser().parseFromString(await response.text(), "text/html");
    const content = doc.querySelector(".wysiwyg");
    const paragraphs = content ? [...content.querySelectorAll("p")]
      .map((p) => p.innerText || p.textContent)
      .map((s) => s.replace(/[ \t]+/g, " ").trim()).filter(Boolean) : [];
    traffic.details[alert.link] = paragraphs;
    return paragraphs;
  } catch {
    return [];
  }
}

function openTraffic() {
  renderTrafficList();
  $("traffic-dialog").showModal();
}

function setupTraffic() {
  $("chip-traffic").addEventListener("click", openTraffic);
  $("trip-alert").addEventListener("click", openTraffic);
  $("sheet-alert").addEventListener("click", openTraffic);
  $("btn-close-traffic").addEventListener("click", () => $("traffic-dialog").close());
  // Toucher le fond grisé ferme la fenêtre
  $("traffic-dialog").addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
  refreshTraffic();
  setInterval(() => { if (!document.hidden) refreshTraffic(); }, TRAFFIC_REFRESH);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && Date.now() - traffic.loadedAt > TRAFFIC_REFRESH) refreshTraffic();
  });
}

// ---------- Fiche arrêt glissable (téléphone) ----------
// Trois hauteurs : réduite (on voit la carte), moitié (à l'ouverture), plein écran.
// On fait glisser la zone du haut (poignée + nom de l'arrêt) ; au lâcher, la fiche se cale
// sur la hauteur la plus proche, ou suit un geste rapide. Tout en bas : la fiche se ferme.
// Toucher la poignée passe de moitié à plein écran et inversement.
const SHEET_FLING = 0.5; // px/ms : au-delà, c'est un geste rapide (on suit sa direction)

function sheetHeights() {
  const available = $("map").offsetHeight; // hauteur entre le haut de l'écran et la barre d'onglets
  return { small: Math.round(available * 0.3), half: Math.round(available * 0.55), full: available - 12 };
}

function setSheetSize(size, animate = true) {
  const sheet = $("sheet");
  sheet.dataset.size = size;
  if (window.innerWidth >= 700) { sheet.style.height = ""; return; } // ordinateur : fiche flottante
  // À l'ouverture, pas d'animation depuis l'ancienne hauteur : la fiche apparaît directement
  if (!animate) sheet.classList.add("dragging");
  sheet.style.height = `${sheetHeights()[size]}px`;
  if (!animate) { void sheet.offsetHeight; sheet.classList.remove("dragging"); }
  if (size !== "full") sheet.scrollTop = 0;
}

function setupSheetDrag() {
  const sheet = $("sheet");
  const handle = $("sheet-drag");
  let drag = null;
  let justDragged = false; // après un glissement, le navigateur envoie aussi un "click" à ignorer

  handle.addEventListener("pointerdown", (e) => {
    if (window.innerWidth >= 700 || e.target.closest("button:not(.sheet-grip)")) return;
    drag = { startY: e.clientY, startH: sheet.offsetHeight, lastY: e.clientY, lastT: e.timeStamp, v: 0, moved: false };
    try { handle.setPointerCapture(e.pointerId); } catch { /* pointeur déjà relâché */ }
  });

  handle.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const dy = e.clientY - drag.startY;
    if (!drag.moved && Math.abs(dy) < 6) return; // simple toucher, pas encore un glissement
    drag.moved = true;
    sheet.classList.add("dragging");
    const { full } = sheetHeights();
    sheet.style.height = `${Math.max(60, Math.min(full, drag.startH - dy))}px`;
    // Vitesse (px/ms, positive vers le bas), lissée
    const dt = e.timeStamp - drag.lastT;
    if (dt > 0) drag.v = 0.7 * ((e.clientY - drag.lastY) / dt) + 0.3 * drag.v;
    drag.lastY = e.clientY;
    drag.lastT = e.timeStamp;
  });

  const end = () => {
    if (!drag) return;
    const { moved, v } = drag;
    drag = null;
    sheet.classList.remove("dragging");
    if (!moved) return; // un toucher sur la poignée est géré par "click"
    justDragged = true;
    setTimeout(() => { justDragged = false; }, 300);
    const h = sheet.offsetHeight;
    const heights = sheetHeights();
    const order = ["small", "half", "full"];
    let size;
    if (Math.abs(v) > SHEET_FLING) {
      // Geste rapide : hauteur suivante dans la direction du geste (ou fermeture)
      const above = order.filter((s) => heights[s] > h + 10);
      const below = order.filter((s) => heights[s] < h - 10);
      if (v < 0) size = above[0] || "full";
      else size = below.length ? below[below.length - 1] : null;
    } else {
      // Lâcher lent : la hauteur la plus proche ; tout en bas, on ferme
      size = order.reduce((best, s) => Math.abs(heights[s] - h) < Math.abs(heights[best] - h) ? s : best, "small");
      if (h < heights.small * 0.6) size = null;
    }
    if (size) setSheetSize(size);
    else closeSheet();
  };
  handle.addEventListener("pointerup", end);
  handle.addEventListener("pointercancel", end);

  $("sheet-grip").addEventListener("click", () => {
    if (justDragged) return;
    setSheetSize(sheet.dataset.size === "full" ? "half" : "full");
  });
  window.addEventListener("resize", () => { if (!sheet.hidden) setSheetSize(sheet.dataset.size || "half"); });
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
      // On garde 30 min de passages "passés" : un bus en retard peut ne pas être encore là
      if (time < now - 30 * 60 * 1000) continue;
      // day : décalage du jour de service, pour distinguer le même voyage d'un jour à l'autre
      result.push({ time, routeId, headsign, quayId, tripId, day: offset });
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

// Heure attendue d'un passage, temps réel compris ; null si le bus est déjà passé
function resolveDeparture(dep, now) {
  const prediction = predictionFor(dep);
  if (prediction && prediction.passed) return null;
  const expected = prediction ? prediction.time : dep.time;
  if (expected < now - 60000) return null;
  return { ...dep, prediction, expected };
}

// Texte de l'heure : prédite en couleur + annoncée en petit, ou théorique seule
function timeHtml(dep, relative) {
  if (!dep.prediction) {
    return `<strong>${formatTime(dep.time)}</strong><small>${relative}</small>`;
  }
  const cls = delayClass(dep.prediction.delay);
  return `<strong class="live ${cls}">${formatTime(dep.expected)}</strong>
    <small>${relative} · annoncé ${formatTime(dep.time)} (${delayText(dep.prediction.delay)})</small>`;
}

function renderDepartures() {
  const now = new Date();
  const list = $("departures");
  const filtered = state.currentDepartures
    .filter((d) => !state.lineFilter || d.routeId === state.lineFilter)
    .map((d) => resolveDeparture(d, now))
    .filter(Boolean)
    .sort((a, b) => a.expected - b.expected);
  list.innerHTML = "";
  if (filtered.length === 0) {
    list.innerHTML = `<li><span class="empty">Aucun passage prévu d'ici demain.</span></li>`;
  }
  for (const dep of filtered.slice(0, state.shownCount)) {
    const minutes = Math.round((dep.expected - now) / 60000);
    let relative = minutes <= 0 ? "maintenant" : `dans ${minutes} min`;
    if (minutes >= 60) relative = dep.expected.getDate() === now.getDate() ? "" : "demain";
    const li = document.createElement("li");
    li.innerHTML = `
      ${badgeHtml(state.routesById[dep.routeId])}
      <span class="dest">→ ${dep.headsign}</span>
      <span class="time">${timeHtml(dep, relative)}</span>`;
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

// ---------- Thème clair / sombre ----------
// Réglage "theme" dans localStorage : "auto" (suit le téléphone), "light" ou "dark".
// Le thème est appliqué via l'attribut data-theme de <html> (lu par style.css).

const THEME_BAR_COLORS = { light: "#2E4A62", dark: "#1B2836" }; // barre d'état du téléphone

function themePreference() {
  return localStorage.getItem("theme") || "light"; // clair par défaut
}

function applyTheme() {
  const pref = themePreference();
  const theme = pref === "dark" || (pref === "auto" && darkScheme.matches) ? "dark" : "light";
  const changed = document.documentElement.dataset.theme !== theme;
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]').content = THEME_BAR_COLORS[theme];
  document.querySelectorAll("#theme-choice button").forEach((b) =>
    b.classList.toggle("active", b.dataset.themeChoice === pref));
  // Le fond de carte a son propre style clair ou sombre
  if (changed && baseMap) baseMap.getMaplibreMap().setStyle(mapStyleUrl());
}

function setupTheme() {
  for (const button of document.querySelectorAll("#theme-choice button")) {
    button.addEventListener("click", () => {
      localStorage.setItem("theme", button.dataset.themeChoice);
      applyTheme();
    });
  }
  // En mode automatique, on suit le téléphone quand il change de mode
  darkScheme.addEventListener("change", () => { if (themePreference() === "auto") applyTheme(); });
  applyTheme();
}

function renderSettings() {
  renderTripSettings();
  $("set-motion").checked = motionEnabled;
  renderReliability();
  applyTheme(); // met à jour le bouton actif
}

// ---------- Onglets (barre du bas) ----------
// La carte reste toujours en fond ; les autres onglets sont des écrans posés par-dessus.

const VIEWS = { trip: "view-trip", stops: "view-stops", favs: "view-favs", settings: "view-settings" };

function showView(name) {
  state.view = name;
  for (const [key, id] of Object.entries(VIEWS)) $(id).hidden = key !== name;
  document.querySelectorAll(".tabbar button").forEach((b) =>
    b.classList.toggle("active", b.dataset.view === name));
  if (name === "trip") renderTrip();
  if (name === "stops") renderStopSearch(); // affiche les arrêts favoris tant qu'on n'a rien tapé
  if (name === "favs") renderFavorites();
  if (name === "settings") renderSettings();
  if (name === "map") map.invalidateSize();
}

// ---------- Position de l'utilisateur ----------

let userMarker = null;
let userCircle = null;
let watchId = null;
let centerOnNextFix = false;

// silent = true au lancement : pas de message d'erreur si la position est refusée
function locateUser(silent = false) {
  if (!("geolocation" in navigator)) {
    if (!silent) alert("La géolocalisation n'est pas disponible sur cet appareil.");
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
      autoTripDirection(latlng);
    },
    (err) => {
      $("btn-locate").classList.remove("active");
      watchId = null;
      if (!silent) alert("Position indisponible : " + err.message);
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
// Le serveur Optymo se met à jour toutes les ~10 s (mesuré) : inutile d'interroger plus souvent
const REALTIME_INTERVAL = 10000;
const REALTIME_TIMEOUT = 8000;          // une requête bloquée est abandonnée au bout de 8 s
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
      // AbortSignal.timeout : coupe la requête si l'API met trop longtemps à répondre
      const response = await fetch(feed.url, {
        cache: "no-store", signal: AbortSignal.timeout(REALTIME_TIMEOUT),
      });
      if (!response.ok) throw new Error(`${feed.name} : ${response.status}`);
      return parseFeed(feed, await response.json());
    }),
  );
  const ok = results.filter((r) => r.status === "fulfilled");
  if (ok.length === 0) throw new Error("Aucun flux temps réel disponible");
  const now = Date.now();
  return ok.flatMap((r) => r.value).filter((v) => !v.time || now - v.time < STALE_AFTER);
}

// Icône d'un bus : pastille ronde (couleur et numéro de la ligne) + flèche qui tourne autour
// pour montrer dans quel sens il roule
function busIcon(vehicle) {
  const route = state.routesById[vehicle.routeId];
  const bg = route ? route.color : "#666";
  const fg = route ? route.text : "#fff";
  const label = route ? route.short : vehicle.routeId;
  return L.divIcon({
    className: "",
    html: `<div class="bus-wrap${vehicle.waiting ? " waiting" : ""}">
        <div class="bus-arrow no-heading" style="--line-color:${bg}"></div>
        <div class="bus" style="background:${bg};color:${fg}">${label}</div>
      </div>`,
    iconSize: [46, 46],
    iconAnchor: [23, 23],
    popupAnchor: [0, -18],
  });
}

// ---------- Direction des bus ----------

const lastPositions = {}; // id bus -> dernière position différente connue { lat, lon }
const lastHeadings = {};  // id bus -> dernière direction connue (degrés)

// Cap en degrés (0 = nord, 90 = est) entre deux points en mètres ; null si trop proches
function headingBetween(ax, ay, bx, by, minDistance = 15) {
  const dx = bx - ax;
  const dy = by - ay;
  if (Math.hypot(dx, dy) < minDistance) return null;
  return ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
}

// Sens approximatif d'un bus : 1) son déplacement réel (récent : moins de 2 min),
// 2) sinon le sens de son parcours théorique, 3) sinon la dernière direction connue.
// null si on ne sait pas. Approximatif : dans un virage, c'est la "corde" et pas la route.
const MOVE_HEADING_TTL = 2 * 60000;

function rawHeading(vehicle) {
  const now = Date.now();
  const prev = lastPositions[vehicle.id];
  const last = lastHeadings[vehicle.id];
  const x = vehicle.lon * LON_M;
  const y = vehicle.lat * LAT_M;

  const moved = prev ? headingBetween(prev.lon * LON_M, prev.lat * LAT_M, x, y) : null;
  if (!prev || moved !== null) {
    // Le bus a vraiment bougé (ou on le voit pour la première fois) : on mémorise sa position
    lastPositions[vehicle.id] = { lat: vehicle.lat, lon: vehicle.lon };
  }
  if (moved !== null) {
    lastHeadings[vehicle.id] = { heading: moved, fromMove: true, at: now };
    return moved;
  }
  if (last && last.fromMove && now - last.at < MOVE_HEADING_TTL) return last.heading;

  if (vehicle.match) {
    const times = vehicle.match.trip.times;
    const i = Math.min(Math.floor(vehicle.match.progress), times.length - 2);
    const a = vehicle.match.stops[times[i][0]];
    const b = vehicle.match.stops[times[i + 1][0]];
    const along = headingBetween(a.x, a.y, b.x, b.y, 1);
    if (along !== null) {
      lastHeadings[vehicle.id] = { heading: along, fromMove: false, at: now };
      return along;
    }
  }
  return last ? last.heading : null;
}

// ---------- Bus calés sur le tracé de leur ligne ----------
// Le tracé de chaque ligne (routes.json) est découpé en petits segments en mètres.
// On cherche le segment le plus proche du bus : la flèche prend l'orientation de la route
// à cet endroit (dans le sens donné par rawHeading), et la pastille se pose sur la ligne.

const SNAP_DISTANCE = 30;      // m : au-delà, le bus n'est pas sur son tracé (déviation…)
const SNAP_ANGLE_PENALTY = 20; // m : pénalité pour un segment perpendiculaire au sens du bus
const routeSegments = {};      // id ligne -> tous les segments [{ ax, ay, bx, by, len, heading, p, s0 }]
const routePaths = {};         // id ligne -> segments rangés par tracé : routePaths[id][p] = [...]

// Un tracé (path) va d'un terminus à l'autre ; s0 = distance depuis son début (m)
function segmentsOf(routeId) {
  if (routeSegments[routeId]) return routeSegments[routeId];
  const segments = [];
  const paths = [];
  const route = state.routesById[routeId];
  (route ? route.paths : []).forEach((path, p) => {
    const list = [];
    let s0 = 0;
    for (let i = 0; i < path.length - 1; i++) {
      const ax = path[i][1] * LON_M, ay = path[i][0] * LAT_M;
      const bx = path[i + 1][1] * LON_M, by = path[i + 1][0] * LAT_M;
      const len = Math.hypot(bx - ax, by - ay);
      if (len < 0.5) continue;
      const seg = { ax, ay, bx, by, len, heading: headingBetween(ax, ay, bx, by, 0), p, s0 };
      list.push(seg);
      segments.push(seg);
      s0 += len;
    }
    paths.push(list);
  });
  routeSegments[routeId] = segments;
  routePaths[routeId] = paths;
  return segments;
}

// Point situé à la distance s le long du tracé p (+ cap de la route à cet endroit)
function pointAt(routeId, p, s) {
  const list = routePaths[routeId][p];
  let seg = list[list.length - 1];
  for (const candidate of list) {
    if (s <= candidate.s0 + candidate.len) { seg = candidate; break; }
  }
  const t = Math.max(0, Math.min(1, (s - seg.s0) / seg.len));
  return {
    lat: (seg.ay + t * (seg.by - seg.ay)) / LAT_M,
    lon: (seg.ax + t * (seg.bx - seg.ax)) / LON_M,
    heading: seg.heading,
  };
}

// Distance le long du tracé p du point le plus proche de (x, y), en mètres
function distanceAlong(routeId, p, x, y) {
  let best = null;
  for (const s of routePaths[routeId][p]) {
    const t = Math.max(0, Math.min(1, ((x - s.ax) * (s.bx - s.ax) + (y - s.ay) * (s.by - s.ay)) / (s.len * s.len)));
    const d = Math.hypot(x - s.ax - t * (s.bx - s.ax), y - s.ay - t * (s.by - s.ay));
    if (!best || d < best.d) best = { d, s: s.s0 + t * s.len };
  }
  return best;
}

// Tracé qui mène à la destination affichée par le bus (son terminus est près d'un arrêt
// de ce nom), pour connaître le sens du bus dès sa première position. null si on ne sait pas.
const destinationPaths = {};
function pathTowards(routeId, destination) {
  const key = `${routeId}|${destination}`;
  if (key in destinationPaths) return destinationPaths[key];
  segmentsOf(routeId);
  const d = normalize(destination || "");
  const targets = d.length < 3 ? [] : state.stops.filter((s) => {
    const n = normalize(s.name);
    return s.lines.includes(routeId) && (n.includes(d) || d.includes(n));
  });
  let best = null;
  let bestDistance = 1500; // m : le terminus doit être à moins de 1,5 km de la destination
  routePaths[routeId].forEach((list, p) => {
    if (!list.length) return;
    const end = list[list.length - 1];
    for (const stop of targets) {
      const distance = Math.hypot(stop.lon * LON_M - end.bx, stop.lat * LAT_M - end.by);
      if (distance < bestDistance) { bestDistance = distance; best = p; }
    }
  });
  destinationPaths[key] = best;
  return best;
}

// Écart entre deux caps, de 0 à 180°
function angleDiff(a, b) {
  return Math.abs(((a - b + 540) % 360) - 180);
}

// Point du tracé le plus proche du bus + cap de la route à cet endroit, ou null.
// Si le sens du bus est connu, on préfère les segments qui vont dans ce sens
// (utile aux carrefours où le tracé se croise lui-même).
function snapToRoute(vehicle, refHeading, { onlyPath = null, preferPath = null } = {}) {
  const x = vehicle.lon * LON_M;
  const y = vehicle.lat * LAT_M;
  let best = null;
  for (const s of segmentsOf(vehicle.routeId)) {
    if (onlyPath !== null && s.p !== onlyPath) continue;
    // Projection du bus sur le segment (t = 0 au début, 1 à la fin)
    const t = Math.max(0, Math.min(1, ((x - s.ax) * (s.bx - s.ax) + (y - s.ay) * (s.by - s.ay)) / (s.len * s.len)));
    const px = s.ax + t * (s.bx - s.ax);
    const py = s.ay + t * (s.by - s.ay);
    const distance = Math.hypot(x - px, y - py);
    if (distance > SNAP_DISTANCE) continue;
    let heading = s.heading;
    // Rester sur le même tracé d'une mise à jour à l'autre (évite les sauts entre tracés voisins)
    let score = distance + (preferPath !== null && s.p !== preferPath ? 10 : 0);
    if (refHeading !== null) {
      // Le tracé peut être parcouru dans les deux sens : on garde celui du bus
      if (angleDiff(heading, refHeading) > 90) heading = (heading + 180) % 360;
      score += SNAP_ANGLE_PENALTY * Math.sin((angleDiff(heading, refHeading) * Math.PI) / 180);
    }
    if (!best || score < best.score) {
      best = { score, heading, segHeading: s.heading, lat: py / LAT_M, lon: px / LON_M, p: s.p, s: s.s0 + t * s.len };
    }
  }
  return best;
}

// Direction affichée : celle de la route sous le bus, dans le sens du bus.
// Mémorise aussi vehicle.snap (position posée sur la ligne) pour l'affichage.
function vehicleHeading(vehicle) {
  let ref = rawHeading(vehicle);
  if (ref === null) {
    // Pas encore de déplacement ni de course reconnue : le sens du tracé qui mène à sa destination
    const p = pathTowards(vehicle.routeId, vehicle.destination);
    const onPath = p === null ? null : snapToRoute(vehicle, null, { onlyPath: p });
    if (onPath) {
      ref = onPath.segHeading;
      lastHeadings[vehicle.id] = { heading: ref, fromMove: false, at: Date.now() };
    }
  }
  vehicle.snap = snapToRoute(vehicle, ref, { preferPath: motion[vehicle.id] ? motion[vehicle.id].p : null });
  if (vehicle.snap && ref !== null) return vehicle.snap.heading;
  return ref;
}

// ---------- Bus en mouvement continu ----------
// Entre deux positions réelles (toutes les 20 à 40 s, avec ~25 s de retard), on fait avancer
// en continu chaque bus le long du tracé de sa ligne à sa vitesse estimée. Règles de prudence :
//  - on rattrape le retard des données (la position affichée est celle estimée maintenant) ;
//  - on ne dépasse pas le prochain arrêt de sa course (ni 150 m si la course est inconnue) ;
//  - on n'estime pas plus de 60 s après la dernière position réelle ;
//  - pas de marche arrière : si le vrai bus est un peu en retrait, on attend qu'il nous rattrape ;
//    s'il a de l'avance, on accélère pour le rattraper en ~3 s ; écart énorme : on se recale.

const MOTION_MAX_ESTIMATE = 60;      // s d'estimation au maximum après une position réelle
const MOTION_DEFAULT_SPEED = 4;      // m/s (~15 km/h, vitesse moyenne d'un bus en ville, arrêts compris)
const MOTION_MAX_SPEED = 14;         // m/s (~50 km/h)
const MOTION_MAX_AHEAD = 150;        // m d'avance maximum si la course est inconnue
const MOTION_RESYNC = 1000;          // m d'écart au-delà duquel on se recale directement
const MOTION_MAX_BEHIND = 250;       // m : si l'estimation a trop d'avance sur le vrai bus, on recule

const motion = {};                   // id bus -> état du mouvement
let motionEnabled = localStorage.getItem("busMotion") !== "off";

// Met à jour le mouvement d'un bus après une position réelle. Renvoie true si le bus est animé.
function updateMotion(vehicle, heading) {
  if (!motionEnabled || !vehicle.snap || heading === null || vehicle.waiting) {
    delete motion[vehicle.id];
    return false;
  }
  const snap = vehicle.snap;
  const dir = angleDiff(heading, snap.segHeading) < 90 ? 1 : -1; // sens du tracé parcouru
  const now = Date.now();
  const rawKey = `${vehicle.lat},${vehicle.lon}`;
  let m = motion[vehicle.id];
  if (!m || m.p !== snap.p || m.dir !== dir || m.routeId !== vehicle.routeId) {
    m = motion[vehicle.id] = {
      routeId: vehicle.routeId, p: snap.p, dir, rawKey,
      anchor: snap.s, anchorAt: now - POSITION_LAG, display: snap.s,
      speed: MOTION_DEFAULT_SPEED, measured: false, changedAt: null,
    };
  } else if (m.rawKey !== rawKey) {
    // Nouvelle position réelle : vitesse mesurée entre deux changements de position
    if (m.changedAt !== null) {
      const seconds = (now - m.changedAt) / 1000;
      const speed = Math.max(0, Math.min(MOTION_MAX_SPEED, ((snap.s - m.anchor) * dir) / seconds));
      m.speed = m.measured ? 0.5 * m.speed + 0.5 * speed : speed;
      m.measured = true;
    }
    m.changedAt = now;
    m.rawKey = rawKey;
    m.anchor = snap.s;
    m.anchorAt = now - POSITION_LAG;
  }
  // Limite : le prochain arrêt de la course reconnue, sinon 150 m
  m.limit = m.anchor + dir * MOTION_MAX_AHEAD;
  const match = vehicle.match;
  if (match) {
    const times = match.trip.times;
    const next = Math.min(Math.floor(match.progress) + 1, times.length - 1);
    const stop = match.stops[times[next][0]];
    const along = distanceAlong(m.routeId, m.p, stop.x, stop.y);
    if (along && along.d < 60 && (along.s - m.anchor) * dir > 0) m.limit = along.s;
  }
  return true;
}

// Cap de la route autour de la distance s, lissé : direction entre deux points du tracé
// 15 m avant et 15 m après (les petits zigzags du tracé ne font plus tourner la flèche)
const HEADING_SMOOTHING = 15; // m
function smoothHeading(m) {
  const a = pointAt(m.routeId, m.p, m.display - HEADING_SMOOTHING);
  const b = pointAt(m.routeId, m.p, m.display + HEADING_SMOOTHING);
  const heading = headingBetween(a.lon * LON_M, a.lat * LAT_M, b.lon * LON_M, b.lat * LAT_M, 1)
    ?? pointAt(m.routeId, m.p, m.display).heading;
  return m.dir > 0 ? heading : (heading + 180) % 360;
}

// Fait avancer les bus animés : calcul à chaque image affichée (requestAnimationFrame,
// ~60 fois par seconde) pour un mouvement parfaitement continu, sans à-coups.
// Le navigateur suspend lui-même requestAnimationFrame quand l'appli n'est pas visible.
let lastMotionFrame = null;
function motionFrame(time) {
  requestAnimationFrame(motionFrame);
  const dt = lastMotionFrame === null ? 0 : Math.min((time - lastMotionFrame) / 1000, 1);
  lastMotionFrame = time;
  if (!motionEnabled || state.view !== "map" || map._animatingZoom || dt === 0) return;
  const now = Date.now();
  const bounds = map.getBounds().pad(0.2);
  for (const [id, m] of Object.entries(motion)) {
    const marker = busMarkers[id];
    if (!marker) { delete motion[id]; continue; }
    // Où devrait être le bus maintenant, sans dépasser la limite
    const elapsed = Math.min((now - m.anchorAt) / 1000, MOTION_MAX_ESTIMATE);
    let target = m.anchor + m.dir * m.speed * elapsed;
    if ((target - m.limit) * m.dir > 0) target = m.limit;
    const gap = (target - m.display) * m.dir;
    const before = m.display;
    if (gap > MOTION_RESYNC || gap < -MOTION_MAX_BEHIND) m.display = target; // gros écart : on se recale
    else if (gap > 0) {
      // On suit la cible ; si on est en retard, on accélère (rattrapage de l'écart en ~3 s)
      const rate = Math.max(gap / 3, 2 * m.speed); // m/s
      m.display += m.dir * Math.min(gap, rate * dt);
    }
    // petit gap négatif : le vrai bus est un peu derrière l'estimation, on attend sur place
    if (m.display === before && m.drawn) continue; // rien n'a bougé
    const point = pointAt(m.routeId, m.p, m.display);
    // Hors de l'écran : inutile de redessiner à chaque image, une fois par seconde suffit
    if (!bounds.contains([point.lat, point.lon]) && m.drawn && now - m.drawnAt < 1000) continue;
    if (marker.glideFrame) { cancelAnimationFrame(marker.glideFrame); marker.glideFrame = null; }
    marker.setLatLng([point.lat, point.lon]);
    const heading = smoothHeading(m);
    if (marker.rotation === undefined || angleDiff(heading, marker.rotation) > 3) rotateArrow(marker, heading);
    m.drawn = true;
    m.drawnAt = now;
  }
}
requestAnimationFrame(motionFrame);

function setMotionEnabled(enabled) {
  motionEnabled = enabled;
  localStorage.setItem("busMotion", enabled ? "on" : "off");
  if (!enabled) for (const id of Object.keys(motion)) delete motion[id];
  renderBuses();
}

// Tourne la flèche d'un marqueur, par le plus court chemin (350° -> 10° = +20°, pas -340°)
function rotateArrow(marker, heading) {
  const arrow = marker.getElement() && marker.getElement().querySelector(".bus-arrow");
  if (!arrow) return;
  arrow.classList.toggle("no-heading", heading === null);
  if (heading === null) return;
  const current = marker.rotation ?? heading;
  const delta = ((heading - current + 540) % 360) - 180;
  marker.rotation = current + delta;
  arrow.style.transform = `rotate(${marker.rotation}deg)`;
}

function busPopup(vehicle) {
  const route = state.routesById[vehicle.routeId];
  const minutes = vehicle.time ? Math.max(0, Math.round((Date.now() - vehicle.time) / 60000)) : null;
  const age = minutes === null ? "" : minutes === 0 ? "à l'instant" : `il y a ${minutes} min`;
  return `<div class="bus-popup">
      ${route ? badgeHtml(route) : `<span class="badge" style="background:#666;color:#fff">${vehicle.routeId}</span>`}
      <strong>→ ${vehicle.destination}</strong><br>
      ${vehicle.waiting ? "<em>Probablement en attente (terminus ou régulation)</em><br>" : ""}
      ${vehicle.match ? `<span class="delay ${delayClass(vehicle.match.delay)}">${
        Math.round(vehicle.match.delay / 60) === 0 ? "À l'heure" : `${delayText(vehicle.match.delay)} par rapport à l'horaire`
      }</span><br>` : ""}
      <small>Bus n°${vehicle.vehicle} · position ${age}</small>
    </div>`;
}

// Fait glisser un bus de sa position affichée vers la nouvelle, en douceur (1,5 s)
// au lieu de le faire "sauter". requestAnimationFrame = une étape à chaque image affichée.
const GLIDE_DURATION = 1500;
const GLIDE_MAX_JUMP = 1000; // m : au-delà (données bizarres), on téléporte sans animation

function glideMarker(marker, target, duration = GLIDE_DURATION, linear = false) {
  const from = marker.getLatLng();
  const to = L.latLng(target);
  if (marker.glideFrame) cancelAnimationFrame(marker.glideFrame);
  if (from.equals(to)) return;
  if (document.hidden || from.distanceTo(to) > GLIDE_MAX_JUMP) {
    marker.setLatLng(to);
    return;
  }
  const start = performance.now();
  const step = (time) => {
    const p = Math.min(1, (time - start) / duration);
    const ease = linear ? p : p * (2 - p); // sinon : ralentit en fin de mouvement
    marker.setLatLng([from.lat + (to.lat - from.lat) * ease, from.lng + (to.lng - from.lng) * ease]);
    marker.glideFrame = p < 1 ? requestAnimationFrame(step) : null;
  };
  marker.glideFrame = requestAnimationFrame(step);
}

// Marqueur de bus placé au sous-pixel près. Leaflet arrondit normalement la position au pixel
// entier : un bus qui avance lentement saute alors d'un pixel à la fois, en alternant horizontal
// et vertical, ce qui le fait "trembler" (vu sur une vidéo du téléphone).
const BusMarker = L.Marker.extend({
  update() {
    // latLngToLayerPoint arrondit aussi : on refait le calcul sans arrondi
    if (this._icon && this._map) this._setPos(this._map.project(this._latlng).subtract(this._map.getPixelOrigin()));
    return this;
  },
});

// Ajoute, déplace ou retire les marqueurs de bus selon la dernière réponse et les lignes visibles
function renderBuses() {
  const shown = new Set();
  for (const vehicle of lastVehicles) {
    if (!state.visibleRoutes.has(vehicle.routeId)) continue;
    shown.add(vehicle.id);
    // Direction d'abord : elle calcule aussi la position du bus posée sur sa ligne
    const heading = vehicleHeading(vehicle);
    const moving = updateMotion(vehicle, heading); // true : motionTick() déplace ce bus
    let position = vehicle.snap ? [vehicle.snap.lat, vehicle.snap.lon] : [vehicle.lat, vehicle.lon];
    if (moving) {
      const m = motion[vehicle.id];
      const point = pointAt(m.routeId, m.p, m.display);
      position = [point.lat, point.lon];
    }
    let marker = busMarkers[vehicle.id];
    if (!marker) {
      marker = new BusMarker(position, { zIndexOffset: 1000 }).addTo(map);
      marker.bindPopup("");
      busMarkers[vehicle.id] = marker;
    } else if (!moving) {
      glideMarker(marker, position);
    }
    // On ne redessine l'icône que si elle change (sinon elle clignote)
    const iconKey = `${vehicle.routeId}|${vehicle.waiting}`;
    if (marker.iconKey !== iconKey) {
      marker.setIcon(busIcon(vehicle));
      marker.iconKey = iconKey;
      marker.rotation = undefined;
    }
    if (!moving || marker.rotation === undefined) rotateArrow(marker, heading);
    marker.setPopupContent(busPopup(vehicle));
  }
  for (const id of Object.keys(busMarkers)) {
    if (!shown.has(id)) {
      map.removeLayer(busMarkers[id]);
      delete busMarkers[id];
    }
  }
}

let lastRealtimeOk = 0;

async function refreshRealtime() {
  try {
    lastVehicles = await fetchRealtime();
    lastRealtimeOk = Date.now();
    setStatus(`Temps réel · ${lastVehicles.length} bus · ${formatTime(new Date())}`);
    // Horaires détaillés des lignes affichées (gardés en cache ensuite) : permet de reconnaître
    // la course de chaque bus dès l'ouverture (retard, sens, vitesse prévue)
    const missing = [...state.visibleRoutes].filter((id) => !routeTrips[id]);
    if (missing.length) preparePredictions(missing).then(() => { renderBuses(); refreshOpenScreens(); });
  } catch (err) {
    // Mode dégradé : on garde la carte et les horaires théoriques.
    // Un échec isolé est ignoré ; après 1 min sans réponse, on oublie les positions.
    console.warn(err);
    if (Date.now() - lastRealtimeOk > 60000) {
      lastVehicles = [];
      setStatus("Temps réel indisponible");
    }
  }
  updatePredictions();
  renderBuses();
  refreshOpenScreens();
}

// Met à jour la fiche arrêt et l'écran trajet s'ils sont ouverts
function refreshOpenScreens() {
  if (state.currentStop && state.currentDepartures.length) renderDepartures();
  if (state.view === "trip") renderTrip();
  if (state.view === "favs") renderFavoriteStops();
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

// ---------- Vélos et voitures en libre-service (flux GBFS officiels d'Optymo) ----------
// GBFS = format standard international : station_information (liste fixe des stations)
// + station_status (disponibilités, mises à jour chaque minute).
// Vélos : les fichiers de data.optymo.fr/vls n'autorisent pas les appels depuis un navigateur (CORS),
// on lit donc la copie identique publiée par l'opérateur Fifteen, avec Optymo en secours.
const SHARING = {
  bikes: {
    info: ["https://gbfs.partners.fifteen.eu/gbfs/2.2/belfort/en/station_information.json",
      "https://data.optymo.fr/vls/station_information.json"],
    status: ["https://gbfs.partners.fifteen.eu/gbfs/2.2/belfort/en/station_status.json",
      "https://data.optymo.fr/vls/station_status.json"],
  },
  cars: {
    info: ["https://data.optymo.fr/als/station_information.json"],
    status: ["https://data.optymo.fr/als/station_status.json"],
  },
};
const SHARING_INTERVAL = 60000; // les flux se mettent à jour toutes les 60 s

const BIKE_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="5.5" cy="17" r="3.5"/><circle cx="18.5" cy="17" r="3.5"/><path d="M5.5 17 9 9h6l3.5 8M9 9 12 17h-1M15 9l-1-3h-2.5"/></svg>`;
const CAR_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 16V11l2-5h10l2 5v5M3 16h18M5 11h14"/><circle cx="7.5" cy="16.5" r="1.8"/><circle cx="16.5" cy="16.5" r="1.8"/></svg>`;

const sharing = {
  enabled: loadSharingPrefs(),  // { bikes: bool, cars: bool }
  stations: { bikes: null, cars: null }, // id -> { info, status }
  layers: { bikes: L.layerGroup(), cars: L.layerGroup() },
  timer: null,
  lastUpdate: null,
};

function loadSharingPrefs() {
  try {
    return { bikes: false, cars: false, ...JSON.parse(localStorage.getItem("sharingLayers") || "{}") };
  } catch {
    return { bikes: false, cars: false };
  }
}

function saveSharingPrefs() {
  try {
    localStorage.setItem("sharingLayers", JSON.stringify(sharing.enabled));
  } catch { /* ignoré */ }
}

// Essaie chaque adresse dans l'ordre jusqu'à ce qu'une réponde
async function fetchJson(urls) {
  let lastError;
  for (const url of urls) {
    try {
      const response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw new Error(`${url} : ${response.status}`);
      return await response.json();
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}

// Arrêt de bus le plus proche (pour donner un nom lisible aux stations "PAR30", "KOE1"…)
function nearestStopName(lat, lon) {
  let best = null;
  let bestDist = Infinity;
  for (const s of state.stops) {
    const d = Math.hypot((s.lat - lat) * LAT_M, (s.lon - lon) * LON_M);
    if (d < bestDist) { bestDist = d; best = s; }
  }
  return best && bestDist < 500 ? best.name : null;
}

async function loadSharing(kind) {
  const feed = SHARING[kind];
  if (!sharing.stations[kind]) {
    const info = await fetchJson(feed.info);
    sharing.stations[kind] = {};
    for (const st of info.data.stations) {
      sharing.stations[kind][st.station_id] = {
        info: st, status: null, near: kind === "cars" ? nearestStopName(st.lat, st.lon) : null,
      };
    }
  }
  const status = await fetchJson(feed.status);
  for (const st of status.data.stations) {
    const station = sharing.stations[kind][st.station_id];
    if (station) station.status = st;
  }
}

// Couleur selon la disponibilité. Vélos : vert (3 et plus), orange (1-2), gris (0 ou fermée).
// Voitures (souvent 1 seule par station) : vert dès qu'il y en a une.
function availabilityClass(kind, count, open) {
  if (!open || count === 0) return "none";
  if (kind === "cars") return "good";
  return count >= 3 ? "good" : "low";
}

function sharingMarker(kind, station) {
  const st = station.status;
  const open = !st || (st.is_installed && st.is_renting);
  const count = st ? st.num_bikes_available : "?";
  const cls = availabilityClass(kind, st ? count : 1, open);
  // Station de voitures vide : simple petit point gris, pour ne pas encombrer la carte
  const empty = kind === "cars" && cls === "none";
  const icon = L.divIcon({
    className: "",
    html: empty
      ? `<div class="share-dot"></div>`
      : `<div class="share-pin ${kind} ${cls}">${kind === "bikes" ? BIKE_SVG : CAR_SVG}<b>${count}</b></div>`,
    iconSize: empty ? [14, 14] : [44, 24],
    iconAnchor: empty ? [7, 7] : [22, 12],
  });
  return L.marker([station.info.lat, station.info.lon], { icon, zIndexOffset: 500 })
    .bindPopup(() => sharingPopup(kind, station));
}

function sharingPopup(kind, station) {
  const st = station.status;
  const updated = st ? formatTime(new Date(st.last_reported * 1000)) : "?";
  if (kind === "bikes") {
    const name = station.info.name.trim();
    if (!st) return `<div class="share-popup"><strong>Vélos · ${name}</strong><br>Disponibilité inconnue</div>`;
    const closed = !(st.is_installed && st.is_renting);
    return `<div class="share-popup">
        <strong>${BIKE_SVG} Vélos Optymo · ${name}</strong><br>
        ${closed ? "<em>Station fermée</em><br>" : ""}
        <b>${st.num_bikes_available}</b> vélo${st.num_bikes_available > 1 ? "s" : ""} disponible${st.num_bikes_available > 1 ? "s" : ""}
        · <b>${st.num_docks_available}</b> place${st.num_docks_available > 1 ? "s" : ""} libre${st.num_docks_available > 1 ? "s" : ""}<br>
        <small>Capacité ${station.info.capacity ?? "?"} · mis à jour à ${updated}</small>
      </div>`;
  }
  const where = station.near ? `près de ${station.near}` : "";
  const cars = st && st.vehicle_types_available ? st.vehicle_types_available.filter((v) => v.count > 0) : [];
  const list = cars.length
    ? cars.map((v) => `${v.count} × ${v.vehicle_type_name}`).join("<br>")
    : "Aucune voiture disponible";
  return `<div class="share-popup">
      <strong>${CAR_SVG} Autopartage Optymo</strong><br>
      ${where} <small>(station ${station.info.name})</small><br>
      ${list}<br>
      <small>Mis à jour à ${updated}</small>
    </div>`;
}

function renderSharing(kind) {
  const layer = sharing.layers[kind];
  layer.clearLayers();
  if (!sharing.enabled[kind] || !sharing.stations[kind]) {
    map.removeLayer(layer);
    return;
  }
  for (const station of Object.values(sharing.stations[kind])) {
    sharingMarker(kind, station).addTo(layer);
  }
  layer.addTo(map);
}

async function refreshSharing() {
  // Une seule mise à jour à la fois (évite de tout télécharger deux fois)
  if (sharing.refreshing) return sharing.refreshing;
  sharing.refreshing = (async () => {
    for (const kind of ["bikes", "cars"]) {
      if (!sharing.enabled[kind]) continue;
      try {
        await loadSharing(kind);
      } catch (err) {
        console.warn(err); // on garde les dernières disponibilités connues
      }
      renderSharing(kind);
    }
  })();
  try {
    await sharing.refreshing;
  } finally {
    sharing.refreshing = null;
  }
}

function updateSharingTimer() {
  const any = sharing.enabled.bikes || sharing.enabled.cars;
  if (any && !sharing.timer && !document.hidden) {
    sharing.timer = setInterval(refreshSharing, SHARING_INTERVAL);
  } else if ((!any || document.hidden) && sharing.timer) {
    clearInterval(sharing.timer);
    sharing.timer = null;
  }
}

function toggleSharing(kind) {
  sharing.enabled[kind] = !sharing.enabled[kind];
  saveSharingPrefs();
  $(`chip-${kind}`).classList.toggle("active", sharing.enabled[kind]);
  renderSharing(kind);
  // Si une mise à jour est en cours, on relance après elle pour inclure la couche activée
  if (sharing.enabled[kind]) Promise.resolve(sharing.refreshing).then(refreshSharing);
  updateSharingTimer();
}

function setupSharing() {
  for (const kind of ["bikes", "cars"]) {
    $(`chip-${kind}`).classList.toggle("active", sharing.enabled[kind]);
    $(`chip-${kind}`).addEventListener("click", () => toggleSharing(kind));
  }
  document.addEventListener("visibilitychange", () => {
    updateSharingTimer();
    if (!document.hidden) refreshSharing();
  });
  refreshSharing();
  updateSharingTimer();
}

// ---------- Prédiction : "annoncé vs prédit" ----------
// L'API ne dit pas quel horaire fait chaque bus. On le devine :
//  1. on prend les voyages théoriques de sa ligne qui roulent en ce moment, vers sa destination ;
//  2. on place le bus sur le parcours de chaque voyage (entre deux arrêts) ;
//  3. on compare l'heure réelle à l'heure théorique à cet endroit = retard ;
//  4. on garde le voyage le plus cohérent (bus proche du parcours, retard le plus faible).
// Heure prédite à un arrêt suivant = heure annoncée + retard.

const LAT_M = 111320;                                   // mètres par degré de latitude
const LON_M = 111320 * Math.cos((47.64 * Math.PI) / 180); // mètres par degré de longitude à Belfort
const POSITION_LAG = 25000;      // les positions de l'API ont ~20-30 s de retard
const MATCH_MAX_DISTANCE = 400;  // m : au-delà, le bus n'est pas sur ce parcours
const MAX_EARLY = -5 * 60;       // s : avance maximale plausible
const MAX_LATE = 30 * 60;        // s : retard maximal plausible

const routeTrips = {};           // id ligne -> Promise des voyages préparés (chargement en cours ou fini)
const loadedRoutes = {};         // id ligne -> voyages préparés, une fois chargés
const predictions = new Map();   // "tripId|jour" -> { delay, progress, trip, stops, vehicle }

function ensureRouteTrips(routeId) {
  if (!routeTrips[routeId]) {
    routeTrips[routeId] = loadJson(`data/trips/${routeId}.json`)
      .then((data) => {
        const stops = data.stops.map(([id, lat, lon]) => ({
          id, x: lon * LON_M, y: lat * LAT_M, name: state.quayNames[id] || "",
        }));
        const trips = data.trips.map(([tripId, serviceId, headsign, times]) => ({
          tripId, serviceId, headsign, times,
        }));
        loadedRoutes[routeId] = { routeId, stops, trips };
        return loadedRoutes[routeId];
      })
      .catch((err) => {
        delete routeTrips[routeId]; // on réessaiera plus tard
        throw err;
      });
  }
  return routeTrips[routeId];
}

// Le voyage va-t-il vers la destination affichée par le bus ? ("Valdoie Mairie" ~ "Valdoie")
function destinationMatches(trip, stops, destination) {
  const d = normalize(destination || "");
  const h = normalize(trip.headsign);
  const last = normalize(stops[trip.times[trip.times.length - 1][0]].name);
  return d !== "" && (d.includes(h) || h.includes(d) || d === last);
}

// Moment réel où la position a été relevée
function observedAt(vehicle, now) {
  if (vehicle.time && now - vehicle.time > 2 * 60000) return new Date(vehicle.time.getTime() + 30000);
  return new Date(now - POSITION_LAG);
}

// Cherche les voyages théoriques compatibles avec un bus : le meilleur placement pour chaque
// voyage, du plus cohérent au moins cohérent (score = |retard| en s + distance / 5)
function matchVehicle(vehicle, route, now) {
  const px = vehicle.lon * LON_M;
  const py = vehicle.lat * LAT_M;
  const seen = observedAt(vehicle, now);
  let candidates = route.trips.filter((t) => destinationMatches(t, route.stops, vehicle.destination));
  if (candidates.length === 0) candidates = route.trips; // destination inconnue : on essaie tout
  const found = [];

  for (const day of [-1, 0]) { // hier (bus après minuit) et aujourd'hui
    const serviceDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() + day);
    const seenSec = (seen - serviceDay) / 1000;
    for (const trip of candidates) {
      const times = trip.times;
      if (seenSec < times[0][1] - 30 * 60 || seenSec > times[times.length - 1][1] + 30 * 60) continue;
      if (!serviceRunsOn(trip.serviceId, serviceDay)) continue;
      let best = null;
      for (let i = 0; i < times.length - 1; i++) {
        // Projection du bus sur le segment entre l'arrêt i et l'arrêt i+1
        const a = route.stops[times[i][0]];
        const b = route.stops[times[i + 1][0]];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const len2 = dx * dx + dy * dy;
        const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / len2));
        const dist = Math.hypot(px - (a.x + t * dx), py - (a.y + t * dy));
        if (dist > MATCH_MAX_DISTANCE) continue;
        const scheduled = times[i][1] + t * (times[i + 1][1] - times[i][1]);
        const rawDelay = seenSec - scheduled;
        if (vehicle.waiting) {
          // Bus "T" (à l'arrêt au terminus) : il attend son PROCHAIN départ.
          // On n'accepte que le début d'un voyage qui part dans les 30 min (ou vient de partir).
          if (i !== 0 || t > 0.15 || rawDelay < -30 * 60 || rawDelay > 3 * 60) continue;
        } else if (rawDelay < MAX_EARLY || rawDelay > MAX_LATE) continue;
        const score = Math.abs(rawDelay) + dist / 5;
        if (!best || score < best.score) {
          // Bus en attente au départ du voyage, avant l'heure : il partira à l'heure
          const delay = i === 0 && t < 0.15 && rawDelay < 0 ? 0 : rawDelay;
          best = { trip, day, progress: i + t, delay, score, stops: route.stops };
        }
      }
      if (best) found.push(best);
    }
  }
  return found.sort((a, b) => a.score - b.score);
}

// Recalcule toutes les prédictions à partir des dernières positions
function updatePredictions() {
  const now = new Date();
  // Toutes les paires (bus, voyage possible), de la plus cohérente à la moins cohérente
  const pairs = [];
  for (const vehicle of lastVehicles) {
    vehicle.match = null;
    const route = loadedRoutes[vehicle.routeId];
    if (!route) continue; // horaires de cette ligne pas encore chargés
    for (const m of matchVehicle(vehicle, route, now)) pairs.push({ vehicle, m });
  }
  pairs.sort((a, b) => a.m.score - b.m.score);
  // Attribution : chaque bus reçoit un seul voyage, chaque voyage un seul bus.
  // Si le meilleur voyage d'un bus est déjà pris, il reçoit son meilleur voyage encore libre.
  predictions.clear();
  for (const { vehicle, m } of pairs) {
    const key = `${m.trip.tripId}|${m.day}`;
    if (vehicle.match || predictions.has(key)) continue;
    vehicle.match = m;
    predictions.set(key, { ...m, vehicle: vehicle.vehicle });
  }
  recordObservations(now);
}

// Prédiction pour un passage { tripId, day, quayId, time } ; null si aucun bus suivi
function predictionFor(dep) {
  const p = predictions.get(`${dep.tripId}|${dep.day}`);
  if (!p) return null;
  const index = p.trip.times.findIndex(([stopIndex]) => p.stops[stopIndex].id === dep.quayId);
  if (index === -1) return null;
  if (index < p.progress - 0.1) return { passed: true, delay: p.delay, time: dep.time };
  const raw = dep.time.getTime() + p.delay * 1000;
  // Correction apprise des mesures passées (erreur typique à ce délai), si on en a assez
  const fix = reliabilityFor((raw - Date.now()) / 60000);
  const time = new Date(raw - (fix ? fix.bias * 1000 : 0));
  return { passed: false, delay: p.delay + (fix ? -fix.bias : 0), time, spread: fix ? fix.spread : null };
}

// ---------- Fiabilité des prévisions ----------
// La prévision = horaire théorique + retard actuel du bus (on suppose que le retard ne change plus).
// Pour savoir si c'est juste, l'appli note, pour chaque bus suivi, l'heure prévue à ses prochains
// arrêts, puis l'heure où il y passe vraiment. Les écarts sont rangés par délai restant
// ("prévision faite 5 à 10 min avant le passage"…) et servent à :
//  - corriger l'erreur moyenne (si le bus passe en général 40 s plus tôt que prévu, on l'annonce 40 s plus tôt) ;
//  - afficher la précision ("fiable à ±1 min").
// Les mesures restent sur le téléphone (localStorage) et ne se font que quand l'appli est ouverte.

const RELIABILITY_KEY = "predictionLog";
const RELIABILITY_MAX = 5000;                 // mesures gardées au maximum (les plus récentes)
const RELIABILITY_MIN_SAMPLES = 60;           // mesures nécessaires avant de corriger…
const RELIABILITY_MIN_DAYS = 2;               // …réparties sur au moins 2 jours (un seul moment peut tromper)
const HORIZON_BUCKETS = [2, 5, 10, 20, 30];   // min : tranches 0-2, 2-5, 5-10, 10-20, 20-30
const HORIZON_LABELS = ["moins de 2 min", "2 à 5 min", "5 à 10 min", "10 à 20 min", "20 à 30 min"];

// Mesure = { t: date (ms), r: ligne, s: arrêt, b: tranche, e: erreur en s (prévu - réel ; > 0 = bus en avance) }
let reliabilityLog = [];
try { reliabilityLog = JSON.parse(localStorage.getItem(RELIABILITY_KEY) || "[]"); } catch { reliabilityLog = []; }
let reliabilityCache = null;                  // statistiques recalculées seulement si de nouvelles mesures
const forecasts = new Map();                  // "tripId|jour|index" -> { scheduled, routeId, stopId, delays[tranche] }
const lastProgress = new Map();               // "tripId|jour" -> { progress, seen }

function horizonBucket(minutes) {
  if (minutes < 0) return -1;
  return HORIZON_BUCKETS.findIndex((limit) => minutes <= limit);
}

function quantile(sorted, q) {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
}

// Par tranche : nombre de mesures, erreur typique (médiane) et précision une fois corrigée
// (80 % des passages sont à moins de "spread" secondes de la prévision corrigée)
function reliabilityStats() {
  if (reliabilityCache) return reliabilityCache;
  reliabilityCache = HORIZON_BUCKETS.map((_, b) => {
    const samples = reliabilityLog.filter((m) => m.b === b);
    const errors = samples.map((m) => m.e).sort((x, y) => x - y);
    const days = new Set(samples.map((m) => new Date(m.t).toDateString())).size;
    const bias = quantile(errors, 0.5);
    const spread = quantile(errors.map((e) => Math.abs(e - bias)).sort((x, y) => x - y), 0.8);
    return { n: errors.length, days, bias, spread,
      ready: errors.length >= RELIABILITY_MIN_SAMPLES && days >= RELIABILITY_MIN_DAYS };
  });
  return reliabilityCache;
}

// Correction (s) et précision (s) pour une prévision à "minutes" du passage ; null si pas assez de mesures
function reliabilityFor(minutes) {
  const b = horizonBucket(minutes);
  if (b === -1) return null;
  const stats = reliabilityStats()[b];
  return stats.ready ? stats : null;
}

// Appelée à chaque mise à jour du temps réel, pour chaque bus reconnu
function recordObservations(now) {
  let added = 0;
  for (const vehicle of lastVehicles) {
    const m = vehicle.match;
    if (!m || vehicle.waiting) continue;
    if (vehicle.time && now - vehicle.time > 2 * 60000) continue; // position trop ancienne
    const seen = observedAt(vehicle, now).getTime();
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + m.day).getTime();
    const tripKey = `${m.trip.tripId}|${m.day}`;
    const times = m.trip.times;

    // 1) Passages réels : arrêts franchis depuis la position précédente
    const prev = lastProgress.get(tripKey);
    if (prev && m.progress > prev.progress && m.progress - prev.progress < 4 && seen > prev.seen) {
      for (let j = Math.floor(prev.progress) + 1; j <= m.progress && j < times.length; j++) {
        // Heure du passage : interpolée entre les deux positions
        const actual = prev.seen + ((j - prev.progress) / (m.progress - prev.progress)) * (seen - prev.seen);
        const f = forecasts.get(`${tripKey}|${j}`);
        if (!f) continue;
        f.delays.forEach((delay, b) => {
          if (delay === undefined) return;
          reliabilityLog.push({ t: Date.now(), r: f.routeId, s: f.stopId, b,
            e: Math.round((f.scheduled + delay * 1000 - actual) / 1000) });
          added++;
        });
        forecasts.delete(`${tripKey}|${j}`);
      }
    }
    if (!prev || m.progress !== prev.progress) lastProgress.set(tripKey, { progress: m.progress, seen });

    // 2) Prévisions pour les prochains arrêts : la première faite dans chaque tranche de délai
    for (let j = Math.floor(m.progress) + 1; j < times.length; j++) {
      const scheduled = day + times[j][1] * 1000;
      const minutes = (scheduled + m.delay * 1000 - now) / 60000;
      if (minutes > HORIZON_BUCKETS[HORIZON_BUCKETS.length - 1]) break;
      const b = horizonBucket(minutes);
      if (b === -1) continue;
      const key = `${tripKey}|${j}`;
      let f = forecasts.get(key);
      if (!f) {
        f = { scheduled, routeId: vehicle.routeId, stopId: m.stops[times[j][0]].id, delays: [] };
        forecasts.set(key, f);
      }
      if (f.delays[b] === undefined) f.delays[b] = m.delay;
    }
  }
  // Ménage : prévisions dont le passage est loin derrière nous, positions oubliées
  for (const [key, f] of forecasts) if (now - f.scheduled > 90 * 60000) forecasts.delete(key);
  for (const [key, p] of lastProgress) if (now - p.seen > 15 * 60000) lastProgress.delete(key);
  if (added) {
    if (reliabilityLog.length > RELIABILITY_MAX) reliabilityLog = reliabilityLog.slice(-RELIABILITY_MAX);
    reliabilityCache = null;
    try { localStorage.setItem(RELIABILITY_KEY, JSON.stringify(reliabilityLog)); } catch { /* stockage plein */ }
    if (state.view === "settings") renderReliability();
  }
}

// "±1 min", "±30 s"
function spreadText(seconds) {
  return seconds < 50 ? `±${Math.max(10, Math.round(seconds / 10) * 10)} s` : `±${Math.round(seconds / 60)} min`;
}

// "40 s d'avance", "1 min de retard" (par rapport à la prévision non corrigée)
function biasText(seconds) {
  const abs = Math.abs(seconds);
  if (abs < 15) return "pile à l'heure prévue";
  const amount = abs < 50 ? `${Math.round(abs / 5) * 5} s` : `${Math.round(abs / 6) / 10} min`.replace(".", ",");
  return seconds > 0 ? `${amount} plus tôt que prévu` : `${amount} plus tard que prévu`;
}

// Section "Fiabilité des prévisions" de l'onglet Réglages
function renderReliability() {
  const stats = reliabilityStats();
  const total = reliabilityLog.length;
  const rows = stats.map((s, b) => `
    <div class="settings-row"><span>Bus annoncé dans ${HORIZON_LABELS[b]}<small>${
      s.n === 0 ? "pas encore de mesure"
        : s.ready ? `passe en général ${biasText(s.bias)} · corrigé : ${spreadText(s.spread)}`
        : `${s.n} mesure${s.n > 1 ? "s" : ""} · correction à partir de ${RELIABILITY_MIN_SAMPLES} mesures sur ${RELIABILITY_MIN_DAYS} jours`}</small></span></div>`).join("");
  $("reliability").innerHTML = rows;
  $("reliability-count").textContent = total === 0
    ? "Aucune mesure pour l'instant : garde l'appli ouverte pendant que des bus circulent."
    : `${total} passage${total > 1 ? "s" : ""} mesuré${total > 1 ? "s" : ""} depuis le ${
      new Date(reliabilityLog[0].t).toLocaleDateString("fr-FR")}. Les mesures restent sur ce téléphone.`;
}

async function exportReliability() {
  const text = JSON.stringify(reliabilityLog);
  try {
    if (navigator.share) await navigator.share({ title: "Mesures Pile Poil", text });
    else { await navigator.clipboard.writeText(text); alert("Mesures copiées dans le presse-papiers."); }
  } catch { /* partage annulé */ }
}

function setupReliability() {
  $("btn-export-reliability").addEventListener("click", exportReliability);
  $("btn-reset-reliability").addEventListener("click", () => {
    if (!confirm("Effacer toutes les mesures de fiabilité ?")) return;
    reliabilityLog = [];
    reliabilityCache = null;
    localStorage.removeItem(RELIABILITY_KEY);
    renderReliability();
  });
}

// "+3 min", "à l'heure", "-1 min"
function delayText(seconds) {
  const minutes = Math.round(seconds / 60);
  if (minutes === 0) return "à l'heure";
  return minutes > 0 ? `+${minutes} min` : `${minutes} min`;
}

function delayClass(seconds) {
  const minutes = Math.round(seconds / 60);
  if (minutes >= 2) return "late";
  if (minutes <= -1) return "early";
  return "ontime";
}

// Charge les horaires détaillés des lignes demandées puis recalcule
async function preparePredictions(routeIds) {
  await Promise.allSettled([...new Set(routeIds)].map(ensureRouteTrips));
  updatePredictions();
}

// ---------- Écran "Mon trajet" (Maison <-> UTBM) ----------

const HOME_STOP = "10139"; // Multiplexe (station parente)
const WORK_STOP = "10148"; // Sévenans UTBM (station parente)
const TRIP_SHOWN = 6;      // nombre de bus listés

// Réglages par défaut, modifiables dans l'écran et gardés dans le téléphone (localStorage)
const DEFAULT_SETTINGS = { walkHome: 5, walkWork: 5, margin: 2 };

function loadSettings() {
  try {
    return { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem("tripSettings") || "{}") };
  } catch {
    return { ...DEFAULT_SETTINGS }; // localStorage indisponible (navigation privée…)
  }
}

function saveSettings() {
  try {
    localStorage.setItem("tripSettings", JSON.stringify(trip.settings));
  } catch { /* tant pis : les réglages valent pour cette visite seulement */ }
}

const trip = {
  settings: loadSettings(),
  // Sens par défaut tant qu'on n'a pas la position : le matin on va à l'UTBM, l'après-midi on rentre.
  // Dès que la position est connue, autoTripDirection choisit selon l'arrêt le plus proche.
  direction: new Date().getHours() < 12 ? "aller" : "retour",
  directionByUser: false, // true si l'utilisateur a inversé lui-même le sens : on ne le change plus
  directionFromPosition: false,
  rawCache: {}, // id arrêt -> horaires bruts déjà téléchargés
};

async function loadStopDepartures(stopId) {
  if (!trip.rawCache[stopId]) {
    trip.rawCache[stopId] = await loadJson(`data/departures/${stopId}.json`);
  }
  return trip.rawCache[stopId];
}

// Trouve les bus qui passent à l'arrêt de départ PUIS à l'arrêt d'arrivée (même voyage),
// quelle que soit la ligne, en tenant compte du temps réel quand le bus est suivi.
// Renvoie [{ departure, arrival, scheduled, delay, routeId, headsign }] trié par départ attendu
async function findTrips(fromId, toId, now) {
  const [fromRaw, toRaw] = await Promise.all([loadStopDepartures(fromId), loadStopDepartures(toId)]);
  const arrivals = new Map();
  for (const d of upcomingDepartures(toRaw, now)) arrivals.set(`${d.tripId}|${d.day}`, d);
  const trips = [];
  for (const d of upcomingDepartures(fromRaw, now)) {
    const arrival = arrivals.get(`${d.tripId}|${d.day}`);
    if (!arrival || arrival.time <= d.time) continue;
    const dep = resolveDeparture(d, now); // null si le bus est déjà passé
    if (!dep) continue;
    const delay = dep.prediction ? dep.prediction.delay : null;
    trips.push({
      spread: dep.prediction ? dep.prediction.spread : null,
      departure: dep.expected,
      scheduled: d.time,
      arrival: new Date(arrival.time.getTime() + (delay || 0) * 1000),
      delay,
      routeId: d.routeId,
      headsign: d.headsign,
    });
  }
  trips.sort((a, b) => a.departure - b.departure);
  // Charge en arrière-plan les horaires détaillés des lignes concernées (pour les prédictions)
  const missing = [...new Set(trips.map((t) => t.routeId))].filter((id) => !routeTrips[id]);
  if (missing.length) preparePredictions(missing).then(() => { if (state.view === "trip") renderTrip(); });
  return trips;
}

// "annoncé 14:37 · +3 min" ou "horaire théorique"
function tripDelayHtml(t) {
  if (t.delay === null) return `<span class="theoretical">horaire théorique</span>`;
  return `<span class="delay ${delayClass(t.delay)}">temps réel · ${delayText(t.delay)}</span>`
    + (Math.round(t.delay / 60) !== 0 ? ` · annoncé ${formatTime(t.scheduled)}` : "")
    + (t.spread !== null && t.spread !== undefined ? ` · fiable à ${spreadText(t.spread)}` : "");
}

function minutesBetween(later, earlier) {
  return Math.round((later - earlier) / 60000);
}

function countdown(minutes) {
  if (minutes <= 0) return "maintenant";
  if (minutes < 60) return `dans ${minutes} min`;
  return `dans ${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")}`;
}

async function renderTrip() {
  const aller = trip.direction === "aller";
  const fromId = aller ? HOME_STOP : WORK_STOP;
  const toId = aller ? WORK_STOP : HOME_STOP;
  const walk = aller ? trip.settings.walkHome : trip.settings.walkWork;
  const leaveFrom = aller ? "de chez toi" : "de l'UTBM";
  const fromName = state.stops.find((s) => s.id === fromId).name;
  const toName = state.stops.find((s) => s.id === toId).name;

  $("trip-route").textContent = `${fromName} → ${toName}`;

  const now = new Date();
  let trips;
  try {
    trips = await findTrips(fromId, toId, now);
  } catch (err) {
    console.error(err);
    $("trip-main").innerHTML = `<p class="leave leave-label">Impossible de charger les horaires.</p>`;
    return;
  }

  // Heure limite pour partir = départ du bus - temps de marche - marge
  const withLeave = trips.map((t) => ({
    ...t,
    leave: new Date(t.departure - (walk + trip.settings.margin) * 60000),
  }));
  // Le prochain bus qu'on peut encore attraper en partant maintenant
  const catchable = withLeave.filter((t) => t.leave >= now - 30000);
  const next = catchable[0];

  if (!next) {
    $("trip-main").innerHTML = `<p class="leave leave-label">Aucun bus prévu d'ici demain.</p>`;
    $("trip-list").innerHTML = "";
    return;
  }

  const leaveIn = minutesBetween(next.leave, now);
  const urgent = leaveIn <= 2;
  $("trip-main").innerHTML = `
    <div class="leave${urgent ? " urgent" : ""}">
      <div class="leave-label">Pars ${leaveFrom} avant</div>
      <div class="leave-time">${formatTime(next.leave)}</div>
      <span class="leave-chip">${urgent ? "Pars maintenant !" : countdown(leaveIn)}</span>
      <div class="leave-bus">
        ${badgeHtml(state.routesById[next.routeId])}
        <span>→ ${next.headsign}</span>
      </div>
      <div class="leave-detail">
        Bus à <strong>${formatTime(next.departure)}</strong> à ${fromName}
        · arrivée <strong>${formatTime(next.arrival)}</strong>
        (${minutesBetween(next.arrival, next.departure)} min)
      </div>
      <div class="leave-live">${tripDelayHtml(next)}</div>
    </div>`;

  // Bus suivants, plus le précédent s'il passe encore (attrapable en courant)
  const missed = withLeave.filter((t) => t.leave < now - 30000 && t.departure > now);
  const list = $("trip-list");
  list.innerHTML = "";
  for (const t of [...missed.slice(-1), ...catchable.slice(1, TRIP_SHOWN)]) {
    const late = t.leave < now - 30000;
    const li = document.createElement("li");
    li.className = late ? "late" : "";
    li.innerHTML = `
      ${badgeHtml(state.routesById[t.routeId])}
      <span class="trip-times">
        <strong class="${t.delay === null ? "" : `live ${delayClass(t.delay)}`}">${formatTime(t.departure)}</strong>
        → ${formatTime(t.arrival)}
        <small>${late ? "trop tard sauf en courant" : `partir avant ${formatTime(t.leave)}`}
          · ${tripDelayHtml(t)}</small>
      </span>
      <span class="trip-in">${countdown(minutesBetween(t.departure, now))}</span>`;
    list.appendChild(li);
  }
}

// Prochains passages à chaque arrêt favori (3 par arrêt, limités aux lignes favorites
// si l'arrêt en dessert au moins une)
const FAV_STOP_SHOWN = 3;

async function renderFavoriteStops() {
  const container = $("fav-stops");
  const stops = favorites.stops.map((id) => state.stops.find((s) => s.id === id)).filter(Boolean);
  if (stops.length === 0) {
    container.innerHTML = `<p class="empty fav-hint">Touche l’étoile dans la fiche d’un arrêt pour le suivre ici.</p>`;
    return;
  }
  const now = new Date();
  const missing = [...new Set(stops.flatMap((s) => s.lines))].filter((id) => !routeTrips[id]);
  if (missing.length) preparePredictions(missing).then(() => { if (state.view === "favs") renderFavoriteStops(); });

  const cards = await Promise.all(stops.map(async (stop) => {
    let raw;
    try {
      raw = await loadStopDepartures(stop.id);
    } catch {
      return `<div class="fav-card"><strong>${stop.name}</strong><p class="empty">Horaires indisponibles</p></div>`;
    }
    const favLines = stop.lines.filter((id) => isFavorite("lines", id));
    const deps = upcomingDepartures(raw, now)
      .filter((d) => favLines.length === 0 || favLines.includes(d.routeId))
      .map((d) => resolveDeparture(d, now))
      .filter(Boolean)
      .sort((a, b) => a.expected - b.expected)
      .slice(0, FAV_STOP_SHOWN);
    const rows = deps.map((d) => {
      const minutes = Math.round((d.expected - now) / 60000);
      const relative = minutes <= 0 ? "maintenant" : countdown(minutes);
      return `<li>${badgeHtml(state.routesById[d.routeId])}
        <span class="dest">→ ${d.headsign}</span>
        <span class="time">${timeHtml(d, relative)}</span></li>`;
    }).join("");
    return `<div class="fav-card" data-stop="${stop.id}">
      <div class="fav-card-head"><strong>${stop.name}</strong>
        <span class="city">${favLines.length ? "lignes favorites" : "toutes lignes"}</span></div>
      <ul class="departures">${rows || `<li><span class="empty">Aucun passage prévu.</span></li>`}</ul>
    </div>`;
  }));
  container.innerHTML = cards.join("");
  // Toucher une carte ouvre l'arrêt sur la carte
  for (const card of container.querySelectorAll(".fav-card[data-stop]")) {
    card.addEventListener("click", () => {
      showView("map");
      openStop(state.stops.find((s) => s.id === card.dataset.stop));
    });
  }
}

// Lignes favorites : toucher une ligne l'affiche sur la carte et cadre son tracé
function renderFavoriteLines() {
  const list = $("fav-lines");
  const routes = state.routes.filter((r) => isFavorite("lines", r.id))
    .sort((a, b) => a.short.localeCompare(b.short, "fr", { numeric: true }));
  if (routes.length === 0) {
    list.innerHTML = `<li class="empty">Touche l'étoile d'une ligne dans l'onglet Arrêts pour la suivre ici.</li>`;
    return;
  }
  list.innerHTML = "";
  for (const route of routes) {
    const li = document.createElement("li");
    li.innerHTML = `
      <div class="line-row">${badgeHtml(route)}<span class="line-name">${route.long}</span></div>
      <button class="icon-btn star on" aria-label="Retirer des favoris">${starHtml()}</button>`;
    li.querySelector(".line-row").addEventListener("click", () => {
      setRouteVisible(route.id, true);
      renderStops();
      renderBuses();
      renderLineList();
      showView("map");
      closeSheet();
      map.fitBounds(state.routeLayers[route.id].getBounds(), { padding: [30, 30] });
    });
    li.querySelector(".star").addEventListener("click", () => {
      toggleFavorite("lines", route.id);
      renderLineList();
    });
    list.appendChild(li);
  }
}

function renderFavorites() {
  renderFavoriteStops();
  renderFavoriteLines();
}

function renderTripSettings() {
  $("set-walk-home").value = trip.settings.walkHome;
  $("set-walk-work").value = trip.settings.walkWork;
  $("set-margin").value = trip.settings.margin;
}

function setupTrip() {
  renderTripSettings();
  // Bouton ⇄ : inverse le sens (aller vers l'UTBM / retour à la maison)
  $("btn-swap").addEventListener("click", () => {
    trip.direction = trip.direction === "aller" ? "retour" : "aller";
    trip.directionByUser = true;
    renderTrip();
  });
  for (const [inputId, key] of [["set-walk-home", "walkHome"], ["set-walk-work", "walkWork"],
    ["set-margin", "margin"]]) {
    $(inputId).addEventListener("change", (e) => {
      const value = Math.max(0, Math.min(60, parseInt(e.target.value, 10) || 0));
      trip.settings[key] = value;
      e.target.value = value;
      saveSettings();
      renderTrip();
    });
  }
  $("btn-trip-map").addEventListener("click", () => {
    showView("map");
    const stop = state.stops.find((s) => s.id === (trip.direction === "aller" ? HOME_STOP : WORK_STOP));
    openStop(stop);
  });
  // Met à jour le compte à rebours toutes les 30 s
  setInterval(() => { if (state.view === "trip") renderTrip(); }, 30000);
}

// Choisit le sens du trajet selon la position : plus près de l'UTBM que de la maison -> retour.
function autoTripDirection([lat, lon]) {
  if (trip.directionByUser) return;
  const home = state.stops.find((s) => s.id === HOME_STOP);
  const work = state.stops.find((s) => s.id === WORK_STOP);
  if (!home || !work) return;
  const distance = (s) => Math.hypot((s.lat - lat) * LAT_M, (s.lon - lon) * LON_M);
  const direction = distance(work) < distance(home) ? "retour" : "aller";
  trip.directionFromPosition = true;
  if (direction !== trip.direction) {
    trip.direction = direction;
    if (state.view === "trip") renderTrip();
  }
}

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
