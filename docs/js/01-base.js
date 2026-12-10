// Pile Poil — État de l'appli, carte (Leaflet + fond MapLibre) et petits utilitaires.
// Les fichiers de js/ sont chargés dans l'ordre (index.html) et partagent leurs variables globales.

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

// Protège un texte venu de l'extérieur (API Optymo, vélos, info trafic) avant de l'insérer dans
// du HTML : sans ça, un texte piégé contenant des balises pourrait exécuter du code dans l'appli.
function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}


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
