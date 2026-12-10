// Pile Poil — Lignes (liste, filtres, tracés), favoris et arrêts sur la carte.
// Les fichiers de js/ sont chargés dans l'ordre (index.html) et partagent leurs variables globales.

"use strict";

// ---------- Lignes ----------

// ---------- Favoris (gardés dans le téléphone) ----------

function loadFavorites() {
  try {
    const saved = JSON.parse(localStorage.getItem("favorites") || "{}");
    // Listes de textes seulement (protège contre des données abîmées)
    const list = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string") : []);
    return { stops: list(saved.stops), lines: list(saved.lines) };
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
