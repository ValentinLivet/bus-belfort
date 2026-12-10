// Pile Poil — Thème clair/sombre, onglets de la barre du bas, position de l'utilisateur.
// Les fichiers de js/ sont chargés dans l'ordre (index.html) et partagent leurs variables globales.

"use strict";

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
