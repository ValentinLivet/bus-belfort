// Pile Poil — Vélos et voitures en libre-service (GBFS).
// Les fichiers de js/ sont chargés dans l'ordre (index.html) et partagent leurs variables globales.

"use strict";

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
  const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : "?"); // nombres seulement
  const updated = st ? formatTime(new Date(st.last_reported * 1000)) : "?";
  if (kind === "bikes") {
    const name = escapeHtml(String(station.info.name || "").trim());
    if (!st) return `<div class="share-popup"><strong>Vélos · ${name}</strong><br>Disponibilité inconnue</div>`;
    const closed = !(st.is_installed && st.is_renting);
    return `<div class="share-popup">
        <strong>${BIKE_SVG} Vélos Optymo · ${name}</strong><br>
        ${closed ? "<em>Station fermée</em><br>" : ""}
        <b>${num(st.num_bikes_available)}</b> vélo${st.num_bikes_available > 1 ? "s" : ""} disponible${st.num_bikes_available > 1 ? "s" : ""}
        · <b>${num(st.num_docks_available)}</b> place${st.num_docks_available > 1 ? "s" : ""} libre${st.num_docks_available > 1 ? "s" : ""}<br>
        <small>Capacité ${num(station.info.capacity)} · mis à jour à ${updated}</small>
      </div>`;
  }
  const where = station.near ? `près de ${station.near}` : "";
  const cars = st && st.vehicle_types_available ? st.vehicle_types_available.filter((v) => v.count > 0) : [];
  const list = cars.length
    ? cars.map((v) => `${num(v.count)} × ${escapeHtml(v.vehicle_type_name || "voiture")}`).join("<br>")
    : "Aucune voiture disponible";
  return `<div class="share-popup">
      <strong>${CAR_SVG} Autopartage Optymo</strong><br>
      ${escapeHtml(where)} <small>(station ${escapeHtml(station.info.name || "")})</small><br>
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
