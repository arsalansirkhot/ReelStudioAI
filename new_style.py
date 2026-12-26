"""The new editing style: the MobileReelStudio editor on the laptop screen, next to the old style (the Streamlit app).

app.py calls switch(), which shows the choice and starts this file as a program of its own. That program serves the mobile
editor's page with a laptop layout (the folder new_style). Being separate keeps its speech engine away from the old
style's one; both bring their own copy of the same Windows library. Nothing leaves the laptop.
"""
import hashlib
import importlib.util
import io
import json
import os
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.request
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
LAYOUT = HERE / "new_style"
FILES = HERE / "new_style_data"  # the editor, the work and the choice; never in the repository
EDITOR = FILES / "editor"
PORT = 47812
REPO = "https://raw.githubusercontent.com/arsalansirkhot/ReelStudioAI/"
PLACES = ("claude/project-thread-s0ilin", "main")  # as in the mobile app's laptop version: the newest is on the first until it is merged
OLD, NEW = "Old style", "New style"
MOBILE = HERE.parent / "MobileReelStudio on laptop"  # finished videos go here, with those of the mobile app's laptop version
SAVED = MOBILE / "Final" if MOBILE.is_dir() else Path.home() / "Videos" / "Reel Studio AI"


# ---------------------------------------------------------------- the editor's files
def get(url, seconds):
    with urllib.request.urlopen(url, timeout=seconds) as r:
        return r.read()


def newest():
    for place in PLACES:
        try:
            return json.loads(get(f"{REPO}{place}/mobile/laptop/latest.json", 8))
        except (OSError, ValueError):
            continue
    return None


def fetch_editor():
    """Gets the mobile editor, or a newer one. Without internet the present one stays."""
    try:
        mine = (EDITOR / "version.txt").read_text().strip()
    except OSError:
        mine = None
    new = newest()
    if new is None or new["version"] == mine:
        if mine is None:
            raise OSError("the first start needs internet, to download the editor (43 MB)")
        return
    try:
        data = get(new["url"], 60)
        if hashlib.sha256(data).hexdigest() != new["sha256"]:
            raise OSError("the download is damaged")
        fresh = FILES / "fresh"
        shutil.rmtree(fresh, ignore_errors=True)
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            z.extractall(fresh)
        shutil.rmtree(EDITOR, ignore_errors=True)
        shutil.move(fresh / "MobileReelStudio on laptop" / "app", EDITOR)
        shutil.rmtree(fresh, ignore_errors=True)
    except OSError:
        if not (EDITOR / "version.txt").is_file():
            raise


# ---------------------------------------------------------------- the choice, in the old style
def running():
    try:
        with urllib.request.urlopen(f"http://localhost:{PORT}/new-style", timeout=2) as r:
            return r.read() == b"new style"
    except OSError:
        return False


def start(old_port):
    if running():
        return
    FILES.mkdir(exist_ok=True)
    fetch_editor()
    program = subprocess.Popen([sys.executable, str(HERE / "new_style.py"), str(old_port)], stdin=subprocess.DEVNULL)
    for _ in range(80):
        if running():
            return
        if program.poll() is not None:
            break
        time.sleep(0.25)
    raise OSError("the editor did not start. The black window says why")


def remembered():
    try:
        return (FILES / "choice.txt").read_text()
    except OSError:
        return OLD


def remember(style):
    FILES.mkdir(exist_ok=True)
    (FILES / "choice.txt").write_text(style)


def switch(st):
    """Old or new. The last choice is taken again the next time the app is opened."""
    host, _, port = (st.context.headers.get("Host") or "").partition(":")
    if host not in ("localhost", "127.0.0.1"):
        return  # opened from another device, where the new style cannot be reached
    state = st.session_state
    if st.query_params.get("style") == "old":  # coming back from the new style
        del st.query_params["style"]
        remember(OLD)
        state["editing_style"] = OLD
    state.setdefault("editing_style", remembered())

    def chosen():
        state["editing_style"] = state["editing_style"] or OLD  # pressing the chosen one again would clear it
        remember(state["editing_style"])

    st.segmented_control("Editing style", [OLD, NEW], key="editing_style", on_change=chosen, label_visibility="collapsed")
    if state["editing_style"] != NEW:
        return
    try:
        with st.spinner("Opening the new style. The first time it downloads the editor, 43 MB..."):
            start(port or 80)
    except Exception as e:
        remember(OLD)
        st.error(f"The new style could not be opened: {e}. You can go on in the old style below.")
        return
    address = f"http://localhost:{PORT}/?old={port or 80}"
    st.markdown(f'<meta http-equiv="refresh" content="0; url={address}">'
                f'<a href="{address}" target="_self">Open the new style</a>', unsafe_allow_html=True)
    st.stop()


# ---------------------------------------------------------------- the program behind the new style
def load_editor():
    """The mobile app's laptop program. All its files go into FILES, whatever it keeps there, apart from the speech packs."""
    spec = importlib.util.spec_from_file_location("phone", EDITOR / "phone.py")
    phone, usual = importlib.util.module_from_spec(spec), os.environ.get("LOCALAPPDATA")
    os.environ["LOCALAPPDATA"] = str(FILES)  # this is where the program puts its folder
    try:
        spec.loader.exec_module(phone)
    finally:
        if usual is None:
            del os.environ["LOCALAPPDATA"]
        else:
            os.environ["LOCALAPPDATA"] = usual
    phone.DATA.mkdir(parents=True, exist_ok=True)
    for name in ("work.json", "settings.json"):  # from the first version of the new style
        if (FILES / name).is_file() and not (phone.DATA / name).exists():
            os.replace(FILES / name, phone.DATA / name)
    # The laptop version of MobileReelStudio may have the speech packs already; they are large, so both use the same ones.
    shared = Path(usual or Path.home() / ".local/share") / phone.DATA.name
    for pack in phone.speech.values():
        pack.dir = shared / pack.dir.name
    try:
        music = json.loads((shared / "settings.json").read_text("utf-8")).get("music")
        if music and "music" not in phone.Settings.all():
            phone.Settings.put("music", music)
    except (OSError, ValueError):
        pass
    return phone


def on_laptop(text):
    """The page's words for the phone, said for the laptop."""
    for a, b in (("your phone", "your laptop"), ("this phone", "this laptop"), ("This phone", "This laptop"), ("the phone", "the laptop"),
                 ("Android does not allow the Download folder itself, but a folder inside it is fine.", ""), ("Adding it to your gallery", "Finishing the file"),
                 ("a newer Android System WebView. Update it in the Play Store, then open this app again", "Chrome or Edge for the new style. Open this address there"),
                 ("`MobileReelStudio_${", "`Reel_${")):
        text = text.replace(a, b)
    return text


def serve(old_port):
    phone = load_editor()
    phone.PORT, phone.SAVED = PORT, SAVED
    one = threading.Lock()

    def alone(do):
        def done(*args):  # two tabs may write the same file at the same moment
            with one:
                return do(*args)
        return done
    for name in ("keep", "keepCard"):
        if hasattr(phone.Phone, name):
            setattr(phone.Phone, name, alone(getattr(phone.Phone, name)))

    class Server(phone.Server):
        def do_GET(self):
            path = self.path.split("?")[0]
            if self.headers.get("Host") != f"localhost:{PORT}":
                return self.answer(403, b"")
            if path == "/new-style":
                return self.answer(200, b"new style")
            if path in ("/", "/index.html"):
                page = on_laptop((phone.WEB / "index.html").read_text("utf-8"))
                page = page.replace("<title>MobileReelStudio", "<title>Reel Studio AI").replace("<h1>MobileReelStudio", "<h1>Reel Studio AI")
                page = page.replace("<head>", f'<head><script src="/laptop-phone.js" data-token="{phone.TOKEN}"></script>', 1)
                page = page.replace("</head>", '<link rel="stylesheet" href="/wide.css"></head>', 1)
                page = page.replace("</body>", '<script type="module" src="/wide.js"></script></body>', 1)
                return self.answer(200, page.encode(), "text/html; charset=utf-8")
            if path in ("/wide.css", "/wide.js"):
                return self.send_file(LAYOUT / path[1:])
            if path in ("/app.js", "/export.js"):
                return self.answer(200, on_laptop((phone.WEB / path[1:]).read_text("utf-8")).encode(), "text/javascript; charset=utf-8")
            return super().do_GET()

    server = phone.ThreadingHTTPServer(("127.0.0.1", PORT), Server)
    server.daemon_threads = True
    threading.Thread(target=phone.worker, daemon=True).start()
    threading.Thread(target=server.serve_forever, daemon=True).start()
    missed = 0
    while missed < 3:  # ends soon after the old style, which started it
        time.sleep(10)
        try:
            socket.create_connection(("localhost", old_port), 3).close()
            missed = 0
        except OSError:
            missed += 1


if __name__ == "__main__":
    serve(int(sys.argv[1]))
