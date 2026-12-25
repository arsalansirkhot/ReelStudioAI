"""Fetches a newer laptop version when there is one. Without internet the present one simply starts."""
import hashlib
import io
import json
import shutil
import urllib.request
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = "https://raw.githubusercontent.com/arsalansirkhot/ReelStudioAI/"
PLACES = ("claude/project-thread-s0ilin", "main")                          # the newest version is on the first until it is merged


def get(url, seconds):
    with urllib.request.urlopen(url, timeout=seconds) as r:
        return r.read()


def main():
    mine = (HERE / "version.txt").read_text().strip()
    for place in PLACES:
        try:
            new = json.loads(get(f"{REPO}{place}/mobile/laptop/latest.json", 8))
            break
        except (OSError, ValueError):
            continue
    else:
        return
    if new["version"] == mine:
        return
    print(f"Getting version {new['version']}...")
    data = get(new["url"], 60)
    if hashlib.sha256(data).hexdigest() != new["sha256"]:
        raise OSError("the download is damaged")
    fresh = HERE / "new"
    shutil.rmtree(fresh, ignore_errors=True)
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        z.extractall(fresh)
    inside = fresh / "MobileReelStudio on laptop" / "app"
    shutil.rmtree(HERE / "web")
    shutil.move(inside / "web", HERE / "web")
    for f in inside.iterdir():
        if f.is_file():
            shutil.copy(f, HERE / f.name)
    shutil.rmtree(fresh, ignore_errors=True)


if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        print(f"No newer version could be fetched ({e}). Starting the present one.")
