// Pile Poil — Fiche d'un arrêt : ouverture, horaires, filtres, fiche glissable au doigt.
// Les fichiers de js/ sont chargés dans l'ordre (index.html) et partagent leurs variables globales.

"use strict";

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
    const rawDepartures = await loadStopDepartures(stop.id);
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
