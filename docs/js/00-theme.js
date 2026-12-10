// Pile Poil — pose le thème clair/sombre avant le premier affichage (chargé dans le <head>).
// Réglage "theme" : auto (suit le téléphone), light ou dark ; clair par défaut.
(function () {
  var pref = "light";
  try { pref = localStorage.getItem("theme") || "light"; } catch (e) { /* stockage indisponible */ }
  var dark = pref === "dark" || (pref === "auto" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
})();
