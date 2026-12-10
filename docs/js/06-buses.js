// Pile Poil — Bus en temps réel : API Optymo, direction, calage sur le tracé, mouvement continu.
// Les fichiers de js/ sont chargés dans l'ordre (index.html) et partagent leurs variables globales.

"use strict";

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
  const label = escapeHtml(route ? route.short : vehicle.routeId);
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
      ${route ? badgeHtml(route) : `<span class="badge" style="background:#666;color:#fff">${escapeHtml(vehicle.routeId)}</span>`}
      <strong>→ ${escapeHtml(vehicle.destination || "?")}</strong><br>
      ${vehicle.waiting ? "<em>Probablement en attente (terminus ou régulation)</em><br>" : ""}
      ${vehicle.match ? `<span class="delay ${delayClass(vehicle.match.delay)}">${
        Math.round(vehicle.match.delay / 60) === 0 ? "À l'heure" : `${delayText(vehicle.match.delay)} par rapport à l'horaire`
      }</span><br>` : ""}
      <small>Bus n°${escapeHtml(vehicle.vehicle)} · position ${age}</small>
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
      // Créé directement avec sa pastille (sinon Leaflet télécharge d'abord son épingle par défaut)
      marker = new BusMarker(position, { icon: busIcon(vehicle), zIndexOffset: 1000 }).addTo(map);
      marker.iconKey = `${vehicle.routeId}|${vehicle.waiting}`;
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
