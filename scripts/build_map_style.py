"""Génère les styles du fond de carte (clair et sombre) à partir du style "Liberty" d'OpenFreeMap.

OpenFreeMap fournit gratuitement, sans clé, les données de carte (tuiles vectorielles OpenMapTiles).
Un "style" est un fichier JSON qui dit comment dessiner chaque élément (routes, bâtiments, eau…).
On part de Liberty et on change seulement les couleurs, pour un rendu épuré et lisible
(inspiré des cartes "rues" classiques) + une version sombre aux tons ardoise.

Usage : py -3.12 scripts/build_map_style.py
Sortie : docs/data/map-light.json et docs/data/map-dark.json
"""

import copy
import json
import re
import urllib.request
from pathlib import Path

SOURCE_URL = "https://tiles.openfreemap.org/styles/liberty"
OUT_DIR = Path(__file__).resolve().parent.parent / "docs" / "data"

# Couches masquées : bâtiments en 3D (lourds sur téléphone) et petits commerces (encombrent la carte)
HIDDEN = {"building-3d", "poi_r20", "poi_r7"}

# Chaque règle : (expression régulière sur l'identifiant de couche, propriétés "paint" à remplacer).
# Les règles sont appliquées dans l'ordre ; une couche peut être touchée par plusieurs règles.
LIGHT = [
    (r"^background$", {"background-color": "#F5F2EB"}),
    (r"^landuse_residential$", {"fill-color": "#F1ECE2"}),
    (r"^park$", {"fill-color": "#D5E8C6", "fill-outline-color": "#C3DDB0"}),
    (r"^park_outline$", {"line-color": "#C3DDB0"}),
    (r"^landcover_wood$", {"fill-color": "#C6E0B4"}),
    (r"^landcover_grass$", {"fill-color": "#D5E8C6"}),
    (r"^landuse_(pitch|track)$", {"fill-color": "#DCEBCF"}),
    (r"^landuse_cemetery$", {"fill-color": "#D9E4CC"}),
    (r"^landuse_hospital$", {"fill-color": "#F7E3E3"}),
    (r"^landuse_school$", {"fill-color": "#EFEAD8"}),
    (r"^water$", {"fill-color": "#A9D3F5"}),
    (r"^waterway_", {"line-color": "#8EC3EF"}),
    (r"^building$", {"fill-color": "#E3D6C0", "fill-outline-color": "#D0C0A4"}),
    # Routes : autoroutes orange, grands axes jaunes, rues blanches bordées de gris clair
    (r"_motorway(_link)?_casing$", {"line-color": "#E3913A"}),
    (r"_motorway(_link)?$", {"line-color": "#F7AE57"}),
    (r"_(trunk_primary|link)_casing$", {"line-color": "#E3BC5C"}),
    (r"_(trunk_primary|link)$", {"line-color": "#FCD877"}),
    (r"_secondary_tertiary_casing$", {"line-color": "#E2D29A"}),
    (r"_secondary_tertiary$", {"line-color": "#FFF2B8"}),
    (r"_(minor|street|service_track)_casing$", {"line-color": "#DCD5CA"}),
    (r"_(minor|street|service_track)$", {"line-color": "#FFFFFF"}),
    (r"_(major|transit)_rail(_hatching)?$", {"line-color": "#C3BBB2"}),
    (r"^boundary_", {"line-color": "#B9AFC4"}),
    # Textes
    (r"^highway-name", {"text-color": "#5E5A55", "text-halo-color": "#FFFFFF"}),
    (r"^(water_name|waterway_line)", {"text-color": "#3F78B5", "text-halo-color": "rgba(255,255,255,0.8)"}),
    (r"^poi_", {"text-color": "#6A665F", "text-halo-color": "#FFFFFF"}),
    (r"^poi_transit$", {"text-color": "#2E5A80"}),
    (r"^label_other$", {"text-color": "#7A756D", "text-halo-color": "#F5F2EB"}),
    (r"^label_(village|town|city)", {"text-color": "#2B2A28", "text-halo-color": "#FFFFFF"}),
]

DARK = [
    (r"^background$", {"background-color": "#16202A"}),
    (r"^natural_earth$", {"raster-opacity": 0.15}),
    (r"^landuse_residential$", {"fill-color": "#1A2530"}),
    (r"^park$", {"fill-color": "#1C3328", "fill-outline-color": "#1F3A2D"}),
    (r"^park_outline$", {"line-color": "#1F3A2D"}),
    (r"^landcover_wood$", {"fill-color": "#1D3529"}),
    (r"^landcover_grass$", {"fill-color": "#1C3328"}),
    (r"^landcover_(ice|sand)$", {"fill-color": "#22303C"}),
    (r"^landuse_(pitch|track)$", {"fill-color": "#1E352A"}),
    (r"^landuse_cemetery$", {"fill-color": "#1E3029"}),
    (r"^landuse_hospital$", {"fill-color": "#2E2430"}),
    (r"^landuse_school$", {"fill-color": "#232C33"}),
    (r"^aeroway_", {"fill-color": "#222D38", "line-color": "#2C3946"}),
    (r"^water$", {"fill-color": "#17395A"}),
    (r"^waterway_", {"line-color": "#24507A"}),
    (r"^building$", {"fill-color": "#253240", "fill-outline-color": "#2D3B4B"}),
    (r"_motorway(_link)?_casing$", {"line-color": "#6B4A2A"}),
    (r"_motorway(_link)?$", {"line-color": "#A8743F"}),
    (r"_(trunk_primary|link)_casing$", {"line-color": "#5A4F33"}),
    (r"_(trunk_primary|link)$", {"line-color": "#8A7A4E"}),
    (r"_secondary_tertiary_casing$", {"line-color": "#2A3542"}),
    (r"_secondary_tertiary$", {"line-color": "#4B5A69"}),
    (r"_(minor|street|service_track)_casing$", {"line-color": "#1E2833"}),
    (r"_(minor|street|service_track)$", {"line-color": "#334253"}),
    (r"_path_pedestrian(_casing)?$", {"line-color": "#2E3C4B"}),
    (r"_(major|transit)_rail(_hatching)?$", {"line-color": "#3E4B59"}),
    (r"^boundary_", {"line-color": "#4A5866"}),
    (r"^highway-name", {"text-color": "#AAB5C0", "text-halo-color": "#16202A"}),
    (r"^(water_name|waterway_line)", {"text-color": "#6F9CC8", "text-halo-color": "#16202A"}),
    (r"^poi_", {"text-color": "#98A4B0", "text-halo-color": "#16202A"}),
    (r"^poi_transit$", {"text-color": "#9FC0DC"}),
    (r"^airport$", {"text-color": "#98A4B0", "text-halo-color": "#16202A"}),
    (r"^label_other$", {"text-color": "#7F8C99", "text-halo-color": "#16202A"}),
    (r"^label_", {"text-color": "#D5DDE5", "text-halo-color": "#16202A"}),
]


def apply(style, rules):
    out = copy.deepcopy(style)
    for layer in out["layers"]:
        if layer["id"] in HIDDEN:
            layer.setdefault("layout", {})["visibility"] = "none"
            continue
        # Dans Liberty, les bâtiments à plat s'arrêtent au zoom 14 (la 3D prend le relais) :
        # comme on masque la 3D, on garde les bâtiments à plat à tous les zooms
        if layer["id"] == "building":
            layer.pop("maxzoom", None)
        for pattern, paint in rules:
            if re.search(pattern, layer["id"]):
                for key, value in paint.items():
                    # On ne remplace que les propriétés qui existent pour ce type de couche
                    prefix = key.split("-")[0]
                    if PROP_TYPES.get(prefix) == layer["type"]:
                        layer.setdefault("paint", {})[key] = value
    return out


# Type de couche concerné par chaque préfixe de propriété ("text-color" -> couche "symbol")
PROP_TYPES = {"fill": "fill", "line": "line", "text": "symbol", "background": "background", "raster": "raster"}


def main():
    # User-Agent générique : le serveur refuse celui de Python par défaut
    request = urllib.request.Request(SOURCE_URL, headers={"User-Agent": "bus-belfort-style-builder"})
    with urllib.request.urlopen(request, timeout=30) as response:
        liberty = json.load(response)
    light = apply(liberty, LIGHT)
    dark = apply(liberty, DARK)
    # Le motif clair des zones piétonnes jurerait sur le fond sombre : on le masque
    for layer in dark["layers"]:
        if layer["id"] in ("road_area_pattern",):
            layer.setdefault("layout", {})["visibility"] = "none"
    light["name"] = "Bus Belfort clair (d'après OpenFreeMap Liberty)"
    dark["name"] = "Bus Belfort sombre (d'après OpenFreeMap Liberty)"
    for name, style in (("map-light.json", light), ("map-dark.json", dark)):
        path = OUT_DIR / name
        path.write_text(json.dumps(style, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        print(f"{path.name} : {len(style['layers'])} couches, {path.stat().st_size // 1024} Ko")


if __name__ == "__main__":
    main()
