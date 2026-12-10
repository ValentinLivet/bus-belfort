"""Vérifie si Optymo a publié de nouveaux horaires (GTFS) et, si oui, régénère les données de l'appli.

Lancé chaque semaine par la tâche GitHub .github/workflows/update-gtfs.yml (aussi utilisable à la main) :
  py -3.12 scripts/update_gtfs.py                (télécharge le fichier)
  py -3.12 scripts/update_gtfs.py fichier.zip    (utilise un fichier déjà téléchargé, pour tester)
1. Télécharge le GTFS "Réseau urbain Optymo" depuis transport.data.gouv.fr (adresse permanente
   qui pointe toujours vers le dernier fichier publié).
2. Compare sa version (feed_info.txt) à celle de l'appli (docs/data/meta.json).
3. Si elle est différente : remplace gtfs.zip et relance scripts/build_gtfs.py.
Dans GitHub Actions, écrit le résultat dans $GITHUB_OUTPUT (changed, version, start, end) pour la PR.
Bibliothèque standard uniquement.
"""

import csv
import io
import json
import os
import sys
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
GTFS_ZIP = ROOT / "gtfs.zip"
META = ROOT / "docs" / "data" / "meta.json"
# Adresse permanente de la ressource gtfs.zip du jeu "Réseau urbain Optymo" (redirige vers le dernier fichier)
GTFS_URL = "https://www.data.gouv.fr/api/1/datasets/r/797c424e-7d28-4e65-84f6-6677e47d8a6e"
USER_AGENT = "bus-belfort-gtfs-updater"


def feed_info(data):
    """Lit feed_info.txt (version et dates de validité) dans un GTFS en mémoire."""
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        with archive.open("feed_info.txt") as f:
            return next(csv.DictReader(io.TextIOWrapper(f, encoding="utf-8-sig")))


def set_output(**values):
    """Transmet des valeurs aux étapes suivantes de la tâche GitHub (sans effet en local)."""
    path = os.environ.get("GITHUB_OUTPUT")
    if path:
        with open(path, "a", encoding="utf-8") as f:
            for key, value in values.items():
                f.write(f"{key}={value}\n")


def main():
    if len(sys.argv) > 1:
        data = Path(sys.argv[1]).read_bytes()
    else:
        request = urllib.request.Request(GTFS_URL, headers={"User-Agent": USER_AGENT})
        with urllib.request.urlopen(request, timeout=120) as response:
            data = response.read()
    info = feed_info(data)  # erreur ici = fichier invalide : on s'arrête sans rien modifier
    new_version = info["feed_version"]
    current = json.loads(META.read_text(encoding="utf-8")).get("version")
    print(f"Version publiée : {new_version} (du {info['feed_start_date']} au {info['feed_end_date']})")
    print(f"Version de l'appli : {current}")

    if new_version == current:
        print("Horaires déjà à jour.")
        set_output(changed="false")
        return

    GTFS_ZIP.write_bytes(data)
    sys.path.insert(0, str(ROOT / "scripts"))
    import build_gtfs  # noqa: E402  (importé seulement si nécessaire)
    build_gtfs.main()
    set_output(changed="true", version=new_version,
               start=info["feed_start_date"], end=info["feed_end_date"])


if __name__ == "__main__":
    main()
