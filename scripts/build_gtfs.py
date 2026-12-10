"""Transforme le GTFS Optymo (gtfs.zip) en petits fichiers JSON pour l'appli web.

Pourquoi : le GTFS brut fait ~15 Mo (CSV). Le téléphone n'en a besoin que d'une partie,
au bon format. On fait ce travail une seule fois sur le PC, puis l'appli charge :
  - data/routes.json      : les lignes (nom, couleur, tracé simplifié)
  - data/stops.json       : les arrêts (stations parentes + leurs quais)
  - data/calendar.json    : les jours de circulation de chaque service
  - data/meta.json        : dates de validité du GTFS
  - data/departures/<id>.json : tous les passages théoriques d'un arrêt (chargé à la demande)

Utilisation : py -3.12 scripts/build_gtfs.py
Bibliothèque standard uniquement (csv, zipfile, json) : aucune dépendance à installer.
"""

import csv
import io
import json
import re
import shutil
import zipfile
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
GTFS_ZIP = ROOT / "gtfs.zip"
OUT_DIR = ROOT / "docs" / "data"

# Lignes à ignorer : services qui ne sont pas des bus (vélos, autos) ou lignes de test
IGNORED_ROUTES = {"ALS", "VLS", "48"}

# Tolérance de simplification des tracés, en degrés (~5 m)
SIMPLIFY_TOLERANCE = 0.00005


# Sécurité : les noms du GTFS sont affichés dans l'appli au milieu de HTML. Le fichier est désormais
# mis à jour automatiquement (sans relecture) : on retire donc les caractères qui pourraient y former
# des balises ou sortir d'un attribut. "<" et ">" (utilisés comme flèches dans certains noms de ligne,
# ex. "Belfort > Rougemont") deviennent "‹" et "›", les guillemets droits deviennent typographiques.
UNSAFE_CHARS = str.maketrans({"<": "‹", ">": "›", '"': "”", "`": "'"})
HEX_COLOR = re.compile(r"^[0-9A-Fa-f]{6}$")


def safe_color(value, default):
    """Couleur de ligne "#RRGGBB" ; valeur par défaut si le GTFS contient autre chose."""
    return "#" + (value if HEX_COLOR.match(value or "") else default)


def read_csv(archive, name):
    """Lit un fichier CSV du zip et renvoie une liste de dictionnaires (textes nettoyés)."""
    with archive.open(name) as f:
        # utf-8-sig : enlève l'éventuel BOM en début de fichier
        rows = csv.DictReader(io.TextIOWrapper(f, encoding="utf-8-sig"))
        return [{k: (v or "").translate(UNSAFE_CHARS) for k, v in row.items()} for row in rows]


def time_to_seconds(hhmmss):
    """'25:10:00' -> 90600. Le GTFS autorise > 24h pour les bus après minuit."""
    h, m, s = (int(x) for x in hhmmss.split(":"))
    return h * 3600 + m * 60 + s


def simplify(points, tolerance):
    """Algorithme de Douglas-Peucker : enlève les points inutiles d'une ligne
    (ceux presque alignés avec leurs voisins) pour alléger le fichier."""
    if len(points) < 3:
        return points
    keep = [False] * len(points)
    keep[0] = keep[-1] = True
    stack = [(0, len(points) - 1)]
    while stack:
        start, end = stack.pop()
        (x1, y1), (x2, y2) = points[start], points[end]
        dx, dy = x2 - x1, y2 - y1
        norm = (dx * dx + dy * dy) ** 0.5
        max_dist, max_index = 0.0, start
        for i in range(start + 1, end):
            px, py = points[i]
            if norm == 0:
                dist = ((px - x1) ** 2 + (py - y1) ** 2) ** 0.5
            else:
                dist = abs(dy * px - dx * py + x2 * y1 - y2 * x1) / norm
            if dist > max_dist:
                max_dist, max_index = dist, i
        if max_dist > tolerance:
            keep[max_index] = True
            stack.append((start, max_index))
            stack.append((max_index, end))
    return [p for p, k in zip(points, keep) if k]


def main():
    archive = zipfile.ZipFile(GTFS_ZIP)

    feed_info = read_csv(archive, "feed_info.txt")[0]
    routes = read_csv(archive, "routes.txt")
    trips = read_csv(archive, "trips.txt")
    stops = read_csv(archive, "stops.txt")
    calendar = read_csv(archive, "calendar.txt")
    calendar_dates = read_csv(archive, "calendar_dates.txt")
    stop_times = read_csv(archive, "stop_times.txt")
    shapes = read_csv(archive, "shapes.txt")

    trips_by_id = {t["trip_id"]: t for t in trips if t["route_id"] not in IGNORED_ROUTES}

    # --- Horaires : on regroupe les passages par voyage (trip) ---
    stop_times_by_trip = defaultdict(list)
    for st in stop_times:
        if st["trip_id"] in trips_by_id:
            stop_times_by_trip[st["trip_id"]].append(st)

    # Pour chaque arrêt physique (quai) : liste des passages et lignes desservies
    departures_by_stop = defaultdict(list)
    routes_by_stop = defaultdict(set)
    for trip_id, sts in stop_times_by_trip.items():
        sts.sort(key=lambda s: int(s["stop_sequence"]))
        trip = trips_by_id[trip_id]
        for i, st in enumerate(sts):
            routes_by_stop[st["stop_id"]].add(trip["route_id"])
            # Le dernier arrêt d'un voyage n'est pas un départ (le bus termine)
            if i == len(sts) - 1 or st["pickup_type"] == "1":
                continue
            departures_by_stop[st["stop_id"]].append([
                time_to_seconds(st["departure_time"]),
                trip["route_id"],
                trip["trip_headsign"],
                trip["service_id"],
                st["stop_id"],
                trip_id,
            ])

    # --- Arrêts : stations parentes avec leurs quais ---
    parents = {}
    children = defaultdict(list)
    for s in stops:
        if s["location_type"] == "1":
            parents[s["stop_id"]] = s
        elif s["location_type"] in ("", "0"):
            children[s["parent_station"] or s["stop_id"]].append(s)

    stops_out = []
    for parent_id, quays in children.items():
        quay_ids = [q["stop_id"] for q in quays if q["stop_id"] in routes_by_stop]
        if not quay_ids:
            continue  # arrêt jamais desservi par un bus
        parent = parents.get(parent_id, quays[0])
        lines = sorted({r for q in quay_ids for r in routes_by_stop[q]})
        stops_out.append({
            "id": parent_id,
            "name": parent["stop_name"],
            "city": parent.get("city_name", ""),
            "lat": round(float(parent["stop_lat"]), 6),
            "lon": round(float(parent["stop_lon"]), 6),
            "lines": lines,
            "quays": [
                {"id": q["stop_id"], "lat": round(float(q["stop_lat"]), 6),
                 "lon": round(float(q["stop_lon"]), 6)}
                for q in quays if q["stop_id"] in quay_ids
            ],
        })
        # Un fichier d'horaires par station parente (tous quais confondus), trié par heure
        deps = sorted(d for q in quay_ids for d in departures_by_stop[q])
        stops_out[-1]["departures"] = len(deps)
        stops_out[-1]["_deps"] = deps

    # --- Tracés : pour chaque ligne et sens, le tracé le plus utilisé ---
    shape_points = defaultdict(list)
    for p in shapes:
        shape_points[p["shape_id"]].append(
            (int(p["shape_pt_sequence"]), float(p["shape_pt_lat"]), float(p["shape_pt_lon"])))
    shape_usage = defaultdict(Counter)
    for t in trips_by_id.values():
        if t["shape_id"]:
            shape_usage[(t["route_id"], t["direction_id"])][t["shape_id"]] += 1

    routes_out = []
    for r in routes:
        if r["route_id"] in IGNORED_ROUTES:
            continue
        paths = []
        for direction in ("0", "1"):
            usage = shape_usage.get((r["route_id"], direction))
            if not usage:
                continue
            shape_id = usage.most_common(1)[0][0]
            pts = [(lat, lon) for _, lat, lon in sorted(shape_points[shape_id])]
            pts = simplify(pts, SIMPLIFY_TOLERANCE)
            paths.append([[round(lat, 5), round(lon, 5)] for lat, lon in pts])
        if not paths:
            continue  # ligne sans aucun voyage dans ce GTFS
        routes_out.append({
            "id": r["route_id"],
            "short": r["route_short_name"],
            "long": r["route_long_name"],
            "color": safe_color(r["route_color"], "888888"),
            "text": safe_color(r["route_text_color"], "FFFFFF"),
            "sort": int(r["route_sort_order"] or 999),
            "agency": r["agency_id"],
            "paths": paths,
        })
    routes_out.sort(key=lambda r: r["sort"])

    # --- Calendrier des services ---
    calendar_out = {}
    for c in calendar:
        calendar_out[c["service_id"]] = {
            "days": [int(c[d]) for d in ("monday", "tuesday", "wednesday", "thursday",
                                         "friday", "saturday", "sunday")],
            "start": c["start_date"], "end": c["end_date"], "add": [], "remove": [],
        }
    for cd in calendar_dates:
        service = calendar_out.setdefault(cd["service_id"], {
            "days": [0] * 7, "start": "", "end": "", "add": [], "remove": []})
        service["add" if cd["exception_type"] == "1" else "remove"].append(cd["date"])

    # --- Voyages par ligne (pour relier un bus temps réel à son horaire) ---
    # Pour chaque ligne : la liste des quais utilisés (avec coordonnées) et chaque voyage
    # sous la forme [trip_id, service_id, destination, [[index du quai, secondes], ...]]
    stops_by_id = {s["stop_id"]: s for s in stops}
    route_trips = {}
    for trip_id, sts in stop_times_by_trip.items():
        trip = trips_by_id[trip_id]
        data = route_trips.setdefault(trip["route_id"], {"stops": [], "index": {}, "trips": []})
        times = []
        for st in sts:  # déjà triés par stop_sequence plus haut
            if st["stop_id"] not in data["index"]:
                data["index"][st["stop_id"]] = len(data["stops"])
                s = stops_by_id[st["stop_id"]]
                data["stops"].append([st["stop_id"], round(float(s["stop_lat"]), 5),
                                      round(float(s["stop_lon"]), 5)])
            times.append([data["index"][st["stop_id"]], time_to_seconds(st["departure_time"])])
        data["trips"].append([trip_id, trip["service_id"], trip["trip_headsign"], times])

    # --- Écriture des fichiers ---
    # On ne vide que les dossiers produits par ce script (pas les styles de carte, par ex.)
    for sub in ("departures", "trips"):
        if (OUT_DIR / sub).exists():
            shutil.rmtree(OUT_DIR / sub)
        (OUT_DIR / sub).mkdir(parents=True)
    for route_id, data in route_trips.items():
        with open(OUT_DIR / "trips" / f"{route_id}.json", "w", encoding="utf-8") as f:
            json.dump({"stops": data["stops"], "trips": data["trips"]}, f,
                      ensure_ascii=False, separators=(",", ":"))

    def write(path, data):
        with open(path, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, separators=(",", ":"))

    for s in stops_out:
        write(OUT_DIR / "departures" / f"{s['id']}.json", s.pop("_deps"))
    write(OUT_DIR / "stops.json", stops_out)
    write(OUT_DIR / "routes.json", routes_out)
    write(OUT_DIR / "calendar.json", calendar_out)
    write(OUT_DIR / "meta.json", {
        "start": feed_info["feed_start_date"], "end": feed_info["feed_end_date"],
        "version": feed_info["feed_version"],
    })

    print(f"GTFS valide du {feed_info['feed_start_date']} au {feed_info['feed_end_date']}")
    print(f"{len(routes_out)} lignes, {len(stops_out)} arrêts, {len(calendar_out)} services")


if __name__ == "__main__":
    main()
