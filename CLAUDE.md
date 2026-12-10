# Appli Optymo 2026 — remplacement de l'app Optymo (Belfort)

## Objectif
Application mobile (PWA installable) de transport en commun pour le réseau Optymo (Belfort),
qui remplace l'app officielle actuellement en panne. Usage principal : trajet Maison -> UTBM en ligne 3.
Projet de quelques jours, usage personnel pour l'instant.

## Utilisateur
- Téléphone : Android (Redmi Note 14 5G), navigateur Chrome
- Maison : arrêt "Multiplexe" (station parente 10139 ; quais 20267 et 20268)
- Travail : arrêt "Sévenans UTBM" (station parente 10148 ; quais 20285 et 20286)
  ATTENTION : ne pas confondre avec "Techn'Hom 1/UTBM" (10133), un autre arrêt
- Ligne habituelle : 3 (Valdoie - Gare TGV / Châtenois). La ligne 2 passe aussi à Multiplexe.
- Ne veut PAS coder lui-même : Claude écrit tout le code, l'utilisateur teste sur son téléphone.
- Débutant en JS/HTML/CSS et GitHub, connaît Python/C/C++. Expliquer brièvement les choix techniques, en français.
- Compte GitHub : ValentinLivet

## Architecture (décidée le 2026-12-10) : SANS SERVEUR
- L'API temps réel Optymo renvoie `access-control-allow-origin: *` : le navigateur peut l'appeler directement,
  donc pas de backend FastAPI. Si Optymo bloque un jour ce CORS : ajouter un petit proxy Cloudflare Worker (gratuit).
- Front : site statique HTML/CSS/JavaScript simple, sans outil de build (pas de Vite, pas de framework),
  dans le dossier `docs/`. Carte Leaflet (chargée depuis le CDN unpkg) + tuiles OpenStreetMap.
- Hébergement : GitHub Pages (gratuit), servi depuis le dossier `docs/` de la branche `main`.
  Dépôt public : https://github.com/ValentinLivet/bus-belfort
  Site en ligne : https://valentinlivet.github.io/bus-belfort/ (mis à jour ~1 min après chaque `git push`)
  GitHub CLI installé : `C:\Program Files\GitHub CLI\gh.exe` (connecté au compte ValentinLivet)
- Données statiques : `scripts/build_gtfs.py` (Python 3.12, bibliothèque standard uniquement) lit `gtfs.zip`
  et génère des JSON compacts dans `docs/data/`. Relancer ce script à chaque nouveau GTFS.
- Stockage local utilisateur (favoris, maison/travail) : localStorage.
- Code JS découpé par thème dans `docs/js/` (scripts classiques, variables globales partagées, chargés
  dans l'ordre par index.html) : 00-theme (dans le <head>), 01-base (état, carte, utilitaires dont escapeHtml),
  02-lines-stops, 03-stop-sheet, 04-traffic, 05-ui (thème, onglets, position), 06-buses (temps réel,
  calage, mouvement), 07-sharing (vélos/autos), 08-predictions (prédit + fiabilité), 09-trip, 10-main (démarrage).
- Sécurité : CSP dans index.html (liste blanche des domaines ; à compléter si on ajoute une source de données),
  aucun script en ligne ; tout texte venu de l'extérieur passe par escapeHtml avant d'aller dans du HTML ;
  build_gtfs.py nettoie les textes (<>"` remplacés) et valide les couleurs du GTFS (mis à jour sans relecture).
- Service worker : précharge aussi les fichiers `?v=N` cités dans index.html et supprime leurs anciennes versions.
- Écran trajet : sens choisi selon la position (arrêt le plus proche entre Multiplexe et UTBM), sinon selon
  l'heure ; le bouton ⇄ a le dernier mot. Raccourci d'icône « Mon trajet » = `./?view=trip` (manifeste).

## Commandes
- Générer les données : `py -3.12 scripts/build_gtfs.py`
- Lancer en local : `py -3.12 -m http.server 8000 --directory docs` puis http://localhost:8000
- Sur ce PC, `python` pointe vers le Microsoft Store : toujours utiliser `py -3.12`.

## Sources de données
1. API temps réel Optymo (JSON, non documentée, peut casser) :
   https://www.optymo.fr/wp-admin/admin-ajax.php?action=getItrBus&src=itrsub/get_markers_urb.php
   + flux suburbain : même URL avec `src=itrsub/get_markers_sub.php`. Les deux ont CORS `*`.
   -> Renvoie `[]` la nuit (aucun bus). Réponse lente (plusieurs secondes).
   Format vérifié le 2026-12-10 : objet `{ "<pupitre>": {ligne, course, pupitre, horodate, lat, lng, ...} }`
   - urbain : `course` = destination (ex. "Gare TGV"), `icone` = n° de ligne ou "T"
     ("T" : sens exact inconnu, observé sur des bus à l'arrêt au terminus)
   - suburbain : `course` = code de course (ex. "23026"), `trajet` = "Origine/Destination"
   - `ligne` = route_id du GTFS (ex. "3", "55" pour la ligne X) ; `horodate` = "JJ/MM/AAAA HH:MM" (à la minute)
   - lat/lng en texte, 4 décimales (~10 m) ; positions mises à jour toutes les ~20 s
   - Aucun identifiant de voyage GTFS (trip_id) : pour relier un bus à un horaire, il faudra
     le déduire (ligne + destination + position le long du tracé).
2. GTFS statique : dataset "Réseau urbain Optymo" sur transport.data.gouv.fr (urbain + suburbain + scolaire).
   Fichier actuel valide du 2026-09-01 au 2027-07-11 (feed_info.txt). À remplacer avant expiration.
3. GTFS-RT éventuel : non vérifié.
4. Vélos en libre-service (VLS, opérés par Fifteen) : GBFS 2.2, 32 stations, aucun vélo hors station.
   https://data.optymo.fr/vls/gbfs.json existe mais ses sous-fichiers N'ONT PAS de CORS ->
   on lit la copie identique https://gbfs.partners.fifteen.eu/gbfs/2.2/belfort/en/station_{information,status}.json
   (CORS *, vérifiée identique le 2026-12-10), avec data.optymo.fr en secours.
5. Autopartage (ALS) : GBFS https://data.optymo.fr/als/ (CORS *), 53 stations, ~1 voiture par station,
   `num_bikes_available` = nombre de voitures, `vehicle_types_available` = modèles. Noms = codes ("PAR30") :
   l'appli affiche l'arrêt de bus le plus proche.
   Le service worker ne met JAMAIS en cache les données d'un autre domaine (sauf Leaflet sur unpkg).
6. Info trafic : flux RSS https://www.optymo.fr/infos_trafic/feed/ (avec le / final, sinon redirection ; CORS *).
   Par perturbation : <title>, <link>, description HTML (.feed-description = date sans année, .info-lignes strong =
   lignes "21,22,23"). Détail = paragraphes <p> de .wysiwyg sur la page <link> (lus en texte seul, jamais insérés en HTML).
   Non officiel pour les applis. Pas de flux d'alertes GTFS-RT sur transport.data.gouv.fr (vérifié le 10/12/2026).

Mise à jour des horaires : tâche GitHub .github/workflows/update-gtfs.yml (lundi 5 h 17 UTC + lancement manuel)
-> scripts/update_gtfs.py (télécharge l'adresse permanente du GTFS, compare feed_version à docs/data/meta.json,
relance build_gtfs.py si différent) -> branche horaires-<version> + PR (ou ticket avec lien si GitHub refuse la PR).
Rien n'est publié avant fusion. L'appli avertit 21 jours avant la fin de validité (#gtfs-warning, Réglages).
build_gtfs.py est déterministe et ne vide que docs/data/departures et docs/data/trips.

## Fonctionnalités
### Base
- Carte de la ville + position temps réel des bus
- Infos bus (ligne, direction)
- Affichage et filtre/tri des lignes
- Affichage des arrêts
- Position de l'utilisateur (Geolocation API)
- Horaires de passage par arrêt
### Personnalisées (après la base)
- Prochains passages à un ou plusieurs arrêts : horaire annoncé (GTFS) vs prédiction calculée (temps réel)
- "Heure limite pour partir de chez moi" = heure du bus - temps de marche jusqu'à l'arrêt - marge
  (temps de marche et marge : à demander à l'utilisateur)
- Favoris : lignes et arrêts

## Ordre de développement
1. FAIT : GTFS -> JSON + carte (lignes, arrêts, position) + horaires théoriques par arrêt
2. FAIT : bus en temps réel sur la carte (rafraîchi toutes les 10 s, requête coupée après 8 s,
   en pause quand l'appli est cachée). Le serveur Optymo se met à jour toutes les ~10 s.
3. FAIT : mise en ligne sur GitHub Pages + PWA installable (docs/manifest.webmanifest, docs/sw.js,
   icônes générées par scripts/make_icons.py). Hors ligne : carte des lignes, arrêts, horaires et trajet
   marchent ; pas le fond de carte OSM ni le temps réel (jamais mis en cache).
4. FAIT : écran "Mon trajet" (aller/retour Multiplexe <-> Sévenans UTBM), heure limite de départ,
   réglages marche/marge dans localStorage (clé "tripSettings"). S'ouvre au lancement.
5. FAIT : annoncé vs prédit. Chaque bus est relié à un voyage GTFS (data/trips/<ligne>.json) :
   projection sur le parcours (segments entre arrêts), retard = heure observée - heure théorique,
   attribution globale bus <-> voyage. Bus "T" = attend son prochain départ (retard 0).
   Testé le 2026-12-10 vers 14h40 : 37 bus urbains sur 38 reconnus, retards de -1 à +5 min.
   Pas encore vérifié : que l'heure prédite colle à l'heure réelle de passage à l'arrêt.
6. FAIT : favoris (localStorage, clé "favorites" = {stops, lines}) : étoile dans la fiche arrêt et la
   liste des lignes, onglet ★ des lignes, arrêts favoris en tête du panneau et dans "Mon trajet"
   (3 prochains passages, limités aux lignes favorites). Lignes favorites affichées au démarrage.
   Bus qui glissent en 1,5 s entre deux positions (glideMarker).
7. FAIT : vélos et autopartage sur la carte (boutons "Vélos" / "Autopartage", choix mémorisé dans
   localStorage "sharingLayers", rafraîchis toutes les 60 s).
8. RESTE : test terrain de la prédiction ; idée : estimer la position actuelle du bus le long du tracé

## Conventions
- À chaque modification d'un fichier js/ ou de style.css : augmenter le `?v=N` dans docs/index.html (cache du téléphone ;
  même numéro pour tous les fichiers js/)
- Si on change la liste APP_SHELL ou la logique de docs/sw.js : augmenter `CACHE` ("bus-belfort-vN")
- Les données JSON sont servies "cache puis réseau" : après un nouveau GTFS, la 2e ouverture montre les nouvelles
- Code : noms de variables en anglais, commentaires en français
- Petits commits Git, un par fonctionnalité
- Ne jamais committer de secrets ; pas de clé API requise
- Avant d'ajouter une dépendance, la justifier en une phrase
- Tester avec des données réelles avant de déclarer une fonctionnalité terminée
- Respecter la licence ODbL des données GTFS (mention de la source dans l'app)

## Risques connus
- L'API temps réel Optymo n'est pas officielle : prévoir un mode dégradé (horaires théoriques GTFS seuls).
- Le GTFS expire (2027-07-11) : relancer build_gtfs.py avec le nouveau fichier.

## Design (refonte en cours, choix validés par l'utilisateur le 2026-12-10)
- Style « B » coloré : bandeau ardoise en haut des écrans, contenu sur cartes blanches arrondies.
- Couleurs : ardoise #2E4A62 (principale) + sable #E8C77A (accent : compte à rebours, onglet actif).
  Mode sombre automatique (prefers-color-scheme) ; tout passe par les variables CSS de style.css.
- Nom : « Pile Poil » (slogan « Le bus, pile à l'heure »). Dans le texte, les deux P en sable (#C99A3A en clair).
- Logo : un P sans barre du bas dont la boucle est une horloge à midi pile (jambage et anneau sable #E8C77A
  sur fond ardoise #2E4A62, aiguilles blanche et sable, repères 12/3/6 h). Géométrie de référence dans
  scripts/make_icons.py, qui génère icon-192/512 (coins arrondis), icon-maskable-512, apple-touch-icon et logo.svg
  (favicon + encart en haut de l'onglet Réglages). Le dépôt et le cache du service worker gardent le nom bus-belfort.
- Barre d'onglets en bas : Trajet, Carte, Arrêts, Favoris, Réglages. L'appli s'ouvre sur la carte, centrée sur l'utilisateur.
- Thème : réglage localStorage "theme" = auto | light | dark (light par défaut), appliqué par l'attribut data-theme de <html>
  (petit script dans le <head> pour éviter un flash, puis applyTheme() dans js/05-ui.js qui change aussi le style de carte).
  Dans style.css, le sombre s'écrit [data-theme="dark"] … (jamais @media prefers-color-scheme).
- Onglet Réglages : thème, temps de marche et marge du trajet, bouton Installer, validité du GTFS, sources/licences.
- Icônes : SVG maison dans index.html (<symbol id="i-…">), pas d'émoji. Police du système (aucun téléchargement).
- Pas d'imitation de la charte Optymo ou Naolib (identité propre).
- Fond de carte : vectoriel OpenFreeMap (gratuit, sans clé ni quota) dessiné par MapLibre GL 5.24.1
  (la v6 n'existe qu'en module ES, incompatible avec le pont maplibre-gl-leaflet 0.1.4).
  Styles maison docs/data/map-light.json / map-dark.json générés par scripts/build_map_style.py
  (couleurs façon carte "rues" : bâtiments beige, axes jaunes/orange ; sombre en tons ardoise).
  Le style suit le mode sombre du téléphone. Repli automatique sur les tuiles OSM si MapLibre ne charge pas.
- Crédits : bouton ⓘ en bas à droite, ouvert au démarrage puis replié au 1er geste ou après 5 s
  (conforme aux règles d'attribution OSM).
- Test : l'outil de capture ne voit pas le dessin WebGL ; pour une capture, recréer la couche avec
  canvasContextAttributes: { preserveDrawingBuffer: true } depuis la console.
- Reste : fiche arrêt glissable, finitions des autres écrans selon les retours sur téléphone.
- Bus sur la carte : pastille ronde + flèche de direction. Le bus est posé sur le tracé de sa ligne
  (segment le plus proche à moins de 30 m, snapToRoute) et la flèche prend le cap de la route à cet endroit ;
  le sens (avant/arrière) vient de rawHeading (déplacement réel, sinon course reconnue). Hors tracé : ancien calcul.
  Dès l'ouverture : sens déduit de la destination affichée (pathTowards : tracé dont le terminus est près
  d'un arrêt de ce nom), et horaires détaillés des lignes affichées chargés pour reconnaître les courses.
- Fiabilité des prévisions (recordObservations, localStorage "predictionLog") : à chaque mise à jour, l'appli
  note la prévision (horaire + retard actuel) des prochains arrêts de chaque bus suivi, par tranche de délai
  (0-2, 2-5, 5-10, 10-20, 20-30 min), puis l'heure de passage réelle (interpolée entre 2 positions).
  Erreur = prévu - réel. Correction (médiane) et précision (80e centile) appliquées dans predictionFor
  dès 60 mesures sur 2 jours par tranche. Réglages : tableau, export (partage JSON), effacement.
- Fiche arrêt glissable (téléphone, < 700 px) : zone #sheet-drag (poignée + en-tête, collante en haut),
  3 hauteurs small/half/full (30 % / 55 % / plein, setSheetSize), geste rapide = hauteur suivante,
  tout en bas = fermeture, toucher la poignée = moitié <-> plein écran.
- Marqueurs de bus = BusMarker : position au sous-pixel (Leaflet arrondit au pixel entier -> bus qui « tremble »).
- Mouvement continu (motion/motionFrame, réglage "busMotion") : à chaque image (requestAnimationFrame), le bus avance le long du tracé
  à sa vitesse mesurée (4 m/s par défaut), retard des données (POSITION_LAG) compensé, plafonné au prochain
  arrêt de sa course (150 m sinon) et à 60 s d'estimation ; jamais de marche arrière sauf écart > 250 m ;
  rattrapage accéléré (écart/3 par seconde) si le vrai bus est devant. Seulement sur l'onglet Carte, appli visible.
