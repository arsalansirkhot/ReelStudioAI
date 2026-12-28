"""Gets the sound of a public Instagram page of a sound (instagram.com/reels/audio/NUMBER/) into the present folder, as
reel.m4a, reel.jpg and about.json. phone.py runs it with curl-cffi in its path, and without anybody being logged in.

A sound that a person made is given whole. Of a song from the music library only the preview for visitors is taken:
Instagram does not let the whole song be saved. The same is in web/reelfind.js, for the phone.
Ends with 3 when Instagram cannot be reached, 4 when it has no such sound, 1 for anything else.
"""
import json
import re
import sys
import urllib.parse

from curl_cffi import requests

MOST = 1 << 30


def ours(url):
    u = urllib.parse.urlsplit(url or "")
    return u.scheme == "https" and (u.hostname or "").endswith((".cdninstagram.com", ".fbcdn.net"))


def choose(about):
    """What to get, from Instagram's answer: {url, name, preview, picture}, or None."""
    own, library = about.get("original_sound_info") or {}, (about.get("music_info") or {}).get("music_asset_info") or {}
    named = lambda *parts: " - ".join(p for p in parts if p)
    if ours(own.get("progressive_download_url")):
        artist = own.get("ig_artist") or {}
        return {"url": own["progressive_download_url"], "name": named(own.get("original_audio_title"), artist.get("username")), "preview": False, "picture": artist.get("profile_pic_url")}
    if ours(library.get("web_30s_preview_download_url")):
        return {"url": library["web_30s_preview_download_url"], "name": named(library.get("title"), library.get("display_artist")), "preview": True, "picture": library.get("cover_artwork_uri")}
    return None


def fetch(web, url, to, tell=False):
    r = web.get(url, stream=True, timeout=30, allow_redirects=False)
    if r.status_code != 200:
        raise ValueError(f"answer {r.status_code}")
    size, done = int(r.headers.get("content-length") or 0), 0
    with open(to, "wb") as f:
        for block in r.iter_content():
            f.write(block)
            done += len(block)
            if done > MOST:
                raise ValueError("too large")
            if tell and size:
                print(f"part {100 * done / size:.1f}%", flush=True)
    if size and done < size:
        raise ValueError("cut off")


def main(number):
    web, page = requests.Session(impersonate="chrome"), f"https://www.instagram.com/reels/audio/{number}/"
    text = web.get(page, timeout=20).text
    lsd = re.search(r'"LSD",\[\],\{"token":"([^"]+)"', text)
    lsd = lsd[1] if lsd else ""
    r = web.post("https://www.instagram.com/api/v1/clips/music/", timeout=20, data={"lsd": lsd, "audio_cluster_id": number, "original_sound_audio_asset_id": number},
                 headers={"X-IG-App-ID": "936619743392459", "X-CSRFToken": web.cookies.get("csrftoken") or "", "X-FB-LSD": lsd, "X-Requested-With": "XMLHttpRequest", "Referer": page, "Origin": "https://www.instagram.com"})
    answer = json.loads(r.text.removeprefix("for (;;);"))
    about = (answer.get("payload") or answer).get("metadata")
    if not about:
        raise ValueError(f"answer {r.status_code}: {r.text[:300]}")
    found = choose(about)
    if not found:
        return 4
    fetch(web, found["url"], "reel.m4a", True)
    if ours(found["picture"]):
        try:
            fetch(web, found["picture"], "reel.jpg")
        except (ValueError, requests.RequestsError) as e:
            print(f"no picture: {e}")
    with open("about.json", "w", encoding="utf-8") as f:
        json.dump({"name": found["name"], "preview": found["preview"]}, f)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1]))
    except requests.RequestsError as e:
        print(f"ERROR: {e}")
        sys.exit(3)
    except (ValueError, KeyError, AttributeError) as e:
        print(f"ERROR: {e}")
        sys.exit(1)
