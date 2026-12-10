// Pile Poil — Écran « Mon trajet » (Multiplexe <-> UTBM) et heure limite pour partir.
// Les fichiers de js/ sont chargés dans l'ordre (index.html) et partagent leurs variables globales.

"use strict";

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

// Horaires bruts d'un arrêt, téléchargés une seule fois (partagé par la fiche arrêt et l'écran trajet).
// On garde la promesse : deux demandes simultanées ne déclenchent qu'un seul téléchargement.
function loadStopDepartures(stopId) {
  if (!trip.rawCache[stopId]) {
    trip.rawCache[stopId] = loadJson(`data/departures/${stopId}.json`)
      .catch((err) => { delete trip.rawCache[stopId]; throw err; }); // on pourra réessayer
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
