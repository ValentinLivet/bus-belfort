// Pile Poil — Prédiction des passages (annoncé vs prédit) et mesure de leur fiabilité.
// Les fichiers de js/ sont chargés dans l'ordre (index.html) et partagent leurs variables globales.

"use strict";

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
