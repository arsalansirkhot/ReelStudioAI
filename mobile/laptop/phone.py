"""MobileReelStudio on a laptop, for trying a version out before it goes on the phone.

The app itself is the same web page as on the phone. This program does what the Android side does there: choosing files,
the music folder, saving, keeping the work and turning speech into text. Nothing leaves the laptop. Only the Reel class,
which gets the sound of an Instagram reel when a link is given, uses the internet.
"""
import base64
import json
import mimetypes
import os
import queue
import re
import secrets
import shutil
import subprocess
import sys
import tarfile
import threading
import time
import urllib.parse
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
WEB = HERE / "web"
DATA = Path(os.environ.get("LOCALAPPDATA") or Path.home() / ".local/share") / "MobileReelStudio on laptop"
PROJECTS = DATA / "projects"
SAVED = Path.home() / "Videos" / "MobileReelStudio"
PORT = 47811
TOKEN = secrets.token_urlsafe(16)
AUDIO = {".mp3", ".wav", ".m4a", ".aac", ".ogg", ".opus", ".flac", ".mka"}
INDIC = "https://huggingface.co/Gowtham-Docglasses-AI/indic-conformer-600m-sherpa-onnx-int8/resolve/main/"
WHISPER = {"english": ("speech", "turbo", (674716297, 361080764, 816730)), "translate": ("english", "large-v3", (766671985, 1008265203, 816730))}
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("text/javascript", ".mjs")
mimetypes.add_type("application/wasm", ".wasm")

listeners = []


def tell(name, what):
    """Calls a function of the page."""
    for q in list(listeners):
        q.put([name, what])


def dialog(kind, title, types=()):
    """A window to choose a file, files (one on each line of the answer) or a folder. It runs as its own program, because only one thread may show windows."""
    code = ("import sys, json, tkinter as t, tkinter.filedialog as f\n"
            "kind, title, types = json.loads(sys.argv[1])\n"
            "r = t.Tk(); r.withdraw(); r.attributes('-topmost', True); r.update()\n"
            "ask = f.askopenfilenames if kind == 'files' else f.askopenfilename\n"
            "p = f.askdirectory(parent=r, title=title) if kind == 'folder' else "
            "ask(parent=r, title=title, filetypes=[tuple(x) for x in types] + [('All files', '*.*')])\n"
            "p = '\\n'.join(r.tk.splitlist(p)) if kind == 'files' and p else p\n"
            "sys.stdout.buffer.write((p or '').encode('utf-8'))")
    out = subprocess.run([sys.executable, "-c", code, json.dumps([kind, title, types])], stdout=subprocess.PIPE, check=True).stdout
    return out.decode("utf-8")


VIDEOS = [["Videos", "*.mp4 *.mov *.m4v *.mkv *.webm *.3gp"]]


class Settings:
    """Small things to remember: the videos, the music folder and the folder for audio."""
    file = DATA / "settings.json"
    one = threading.RLock()  # read while half written, it would seem empty and every project would lose its video

    @classmethod
    def all(cls):
        with cls.one:
            try:
                return json.loads(cls.file.read_text("utf-8"))
            except (OSError, ValueError):
                return {}

    @classmethod
    def put(cls, key, value):
        with cls.one:
            text, new = json.dumps({k: v for k, v in {**cls.all(), key: value}.items() if v is not None}), cls.file.with_suffix(".new")
            new.write_text(text, "utf-8")
            os.replace(new, cls.file)

    @classmethod
    def forget(cls, start):
        with cls.one:
            for key in [k for k in cls.all() if k.startswith(start)]:
                cls.put(key, None)


class Speech:
    """The same speech engine and the same files as on the phone (see Speech.java)."""

    def __init__(self, kind):
        self.kind = kind
        self.indic = {"kokni": "mr", "hindi": "hi"}.get(kind)
        if self.indic:
            self.dir, self.names, self.sizes = DATA / kind, [f"indicconformer-{self.indic}.int8.onnx"], (658569148,)
            self.url = f"{INDIC}{self.names[0]}?download=true"
        else:
            folder, model, self.sizes = WHISPER[kind]
            self.dir = DATA / folder
            self.names = [f"{model}-encoder.int8.onnx", f"{model}-decoder.int8.onnx", f"{model}-tokens.txt"]
            self.url = f"https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-whisper-{model}.tar.bz2"
        self.engine = None

    def ready(self):
        files = [self.dir / n for n in self.names]
        return all(f.is_file() and f.stat().st_size == s for f, s in zip(files, self.sizes))

    def remove(self):
        self.engine = None
        shutil.rmtree(self.dir, ignore_errors=True)

    def unpack(self, path):
        self.remove()
        self.dir.mkdir(parents=True)
        if self.indic:
            return self.copy(path)
        size, last = os.path.getsize(path), 0
        try:
            with open(path, "rb") as raw, tarfile.open(fileobj=raw, mode="r|bz2") as tar:
                for item in tar:
                    name = item.name.rsplit("/", 1)[-1]
                    if name not in self.names or not item.isfile():
                        continue
                    source = tar.extractfile(item)
                    with open(self.dir / name, "wb") as to:
                        while block := source.read(1 << 22):
                            to.write(block)
                            if raw.tell() - last > size / 100:
                                last = raw.tell()
                                tell("onPack", {"part": min(1, last / size)})
                    if self.ready():
                        return
        except (tarfile.TarError, OSError, EOFError):
            self.remove()
            raise
        self.remove()
        raise OSError("this is a different file")

    def copy(self, path):
        """The packs for Kokni and Hindi are one plain file."""
        with open(path, "rb") as f:
            f.seek(-min(2048, os.path.getsize(path)), 2)
            if os.path.getsize(path) != self.sizes[0] or f"{self.indic}-masked".encode() not in f.read():
                self.remove()
                raise OSError(f"this is a different file. It should be {self.names[0]}")
            f.seek(0)
            with open(self.dir / self.names[0], "wb") as to:
                while block := f.read(1 << 23):
                    to.write(block)
                    tell("onPack", {"part": to.tell() / self.sizes[0]})

    def hear(self, pcm):
        import numpy as np
        import sherpa_onnx
        threads = max(2, min(8, (os.cpu_count() or 4) // 2))
        if self.engine is None and self.indic:
            self.engine = sherpa_onnx.OfflineRecognizer.from_nemo_ctc(
                model=str(self.dir / self.names[0]), tokens=str(WEB / "speech-tokens.txt"), num_threads=threads)
        elif self.engine is None:
            e, d, t = (str(self.dir / n) for n in self.names)
            abroad = self.kind == "translate"
            self.engine = sherpa_onnx.OfflineRecognizer.from_whisper(
                encoder=e, decoder=d, tokens=t, language="hi" if abroad else "", task="translate" if abroad else "transcribe", num_threads=threads)
        stream = self.engine.create_stream()
        if not self.indic:
            if self.kind == "english":
                stream.set_option("language_candidates", "en")
            stream.set_option("max_tokens_per_second", "30")
            stream.set_option("max_context_tokens", "440")
        stream.accept_waveform(16000, np.frombuffer(pcm, np.int16).astype(np.float32) / 32768)
        self.engine.decode_stream(stream)
        r = stream.result
        heard = {"text": r.text.strip(), "lang": "".join(c for c in r.lang if c.isalpha())}
        return {**heard, "tokens": list(r.tokens), "times": list(r.timestamps)} if self.indic else heard


speech = {k: Speech(k) for k in ("kokni", "hindi", "english", "translate")}
jobs = queue.Queue()                                                       # speech work is done one after the other


def worker():
    while True:
        jobs.get()()


class Reel:
    """Gets the sound of a public reel with yt-dlp. Instagram changes often, so yt-dlp lives in its own folder and is
    fetched again when it fails. It is a program of its own, and nothing of it is loaded until a link is given."""
    tools, files = DATA / "links", DATA / "reel"
    run = None
    stopped = False
    one = threading.Lock()

    @classmethod
    def call(cls, args, env=None):
        cls.run = subprocess.Popen([sys.executable, *args], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, env=env, cwd=cls.files, encoding="utf-8", errors="replace")
        if cls.stopped:
            cls.run.kill()
        lines = []
        for text in cls.run.stdout:
            part = re.match(r"part *([\d.]+)%", text)
            if part:
                tell("onReel", {"part": min(1, float(part[1]) / 100)})
            elif text.strip():
                lines.append(text.strip())
        return cls.run.wait(), lines

    @classmethod
    def install(cls, newest):
        tell("onReel", {"say": "Getting the newest download tool…" if newest else "Getting the download tool. This happens only once…"})
        fresh = cls.tools.with_suffix(".new")
        shutil.rmtree(fresh, ignore_errors=True)
        code, said = cls.call(["-m", "pip", "install", "--quiet", "--disable-pip-version-check", "--target", str(fresh), *(["--pre"] if newest else []), "yt-dlp[curl-cffi]"])
        if code:
            shutil.rmtree(fresh, ignore_errors=True)
            print("\n".join(said))
            raise OSError("The download tool could not be fetched. Check that the laptop is online, then try again.")
        shutil.rmtree(cls.tools, ignore_errors=True)
        os.replace(fresh, cls.tools)

    @classmethod
    def song(cls, link):
        """The page of a sound. yt-dlp does not know these, so soundpage.py reads it, with the same way of asking (curl-cffi)."""
        code, said = cls.call([str(HERE / "soundpage.py"), link.rstrip("/").rsplit("/", 1)[1]], {**os.environ, "PYTHONPATH": str(cls.tools), "PYTHONIOENCODING": "utf-8"})
        if code == 0 and cls.sound():
            return {**json.loads((cls.files / "about.json").read_text("utf-8")), "picture": cls.picture() is not None}
        print("\n".join(said))
        why = {3: "Instagram could not be reached. Check that the laptop is online, then try again.", 4: "Instagram does not give this sound. It may have been removed."}
        raise OSError(why.get(code, "Instagram did not give this sound. It may be blocking downloads right now. Try again later, or use the link of a reel that has this sound."))

    @classmethod
    def get(cls, link):
        """Returns what the page needs to know. The files are in cls.files afterwards."""
        shutil.rmtree(cls.files, ignore_errors=True)
        cls.files.mkdir(parents=True)
        if not cls.tools.is_dir():
            cls.install(False)
        if "/audio/" in link:
            tell("onReel", {"say": "Getting the sound…"})
            return cls.song(link)
        while True:
            tell("onReel", {"say": "Getting the reel…"})
            code, said = cls.call(["-m", "yt_dlp", "--ignore-config", "--no-cache-dir", "--playlist-items", "1", "--no-warnings", "--newline", "--progress-template", "part %(progress._percent_str)s",
                                   "--fixup", "never", "--socket-timeout", "20", "--retries", "3", "-f", "ba[ext=m4a]/ba/b", "--write-thumbnail", "--write-info-json", "-o", "reel.%(ext)s", "--", link],
                                  {**os.environ, "PYTHONPATH": str(cls.tools), "PYTHONIOENCODING": "utf-8"})
            sound = cls.sound()
            if code == 0 and sound:
                break
            if cls.stopped:
                raise OSError("")
            why = " ".join(x for x in said if x.startswith("ERROR"))
            print("\n".join(said))
            if re.search(r"getaddrinfo|resolve host|curl: \((?:6|7|28)\)|Failed to establish|Network is unreachable|timed out", why, re.I):
                raise OSError("Instagram could not be reached. Check that the laptop is online, then try again.")
            if "private" in why.lower():
                raise OSError("This reel is private. Only public reels work.")
            if time.time() - (cls.tools / "yt_dlp").stat().st_ctime < 6 * 3600:
                raise OSError("Instagram did not give this reel. It may be private or removed, or Instagram is blocking downloads right now. Try again later, or save the video and use “From a video”.")
            cls.install(True)
        try:
            about = json.loads((cls.files / "reel.info.json").read_text("utf-8"))
        except (OSError, ValueError):
            about = {}
        return {"by": about.get("channel") or about.get("uploader") or "", "picture": cls.picture() is not None}

    @classmethod
    def sound(cls):
        return next((f for f in cls.files.glob("reel.*") if f.suffix in {".m4a", ".mp4", ".webm", ".mp3", ".mkv"}), None)

    @classmethod
    def picture(cls):
        return next((f for f in cls.files.glob("reel.*") if f.suffix in {".jpg", ".jpeg", ".webp", ".png"}), None)


class Phone:
    """What the page calls. A returned text is the reason why something failed, None means it went well."""
    out = None
    last = None
    temp = DATA / "saving.mp4"

    chosen = None

    def video(self, same):
        """same: the project whose video is wanted, or None to choose one."""
        path = Settings.all().get(f"video:{same}") if same else dialog("file", "Choose a video", VIDEOS)
        if not path or not os.path.isfile(path):
            return None
        Phone.chosen = path
        return self._about(path)

    def _about(self, path):
        s = os.stat(path)
        return {"name": os.path.basename(path), "time": int(s.st_mtime * 1000), "type": mimetypes.guess_type(path)[0] or "video/mp4", "id": int(s.st_mtime)}

    clips = []      # the clips handed over last, as /video?n= asks for them
    handed = {}     # every clip handed over, by name and size
    wanted = None   # the clips of the vlog that the page is opening

    def videos(self):
        """The clips for a vlog: those that gather() made ready, or chosen now."""
        paths, Phone.wanted = Phone.wanted or dialog("files", "Choose the clips for your vlog", VIDEOS).splitlines(), None
        Phone.clips = [p for p in paths if os.path.isfile(p)]
        Phone.handed.update({f"{os.path.basename(p)}|{os.path.getsize(p)}": p for p in Phone.clips})
        return [{**self._about(p), "n": n} for n, p in enumerate(Phone.clips)]

    def gather(self, id, clips):
        """Makes the clips of a vlog ready. clips: [{clip, of}]. Says for each one "file" or "lost"."""
        found, known = [], Settings.all()
        for c in json.loads(clips):
            path = known.get(f"video:{id}.{c['clip']}")
            found.append(path if path and os.path.isfile(path) and c["of"].endswith(f"|{os.path.getsize(path)}") else None)
        Phone.wanted = [p for p in found if p] or None
        return json.dumps(["file" if p else "lost" for p in found])

    def ownClips(self, id, clips):
        for c in json.loads(clips):
            if c["of"] in Phone.handed:
                Settings.put(f"video:{id}.{c['clip']}", Phone.handed[c["of"]])

    def own(self, id):
        if Phone.chosen:
            Settings.put(f"video:{id}", Phone.chosen)

    def projects(self):
        PROJECTS.mkdir(parents=True, exist_ok=True)
        old = DATA / "work.json"                                           # from versions that kept one video only
        if old.exists():
            os.replace(old, PROJECTS / "first.json")
            Settings.put("video:first", Settings.all().get("video"))
        cards = []
        for f in PROJECTS.glob("*.json"):
            try:
                cards.append(json.loads(f.with_suffix(".card").read_text("utf-8")))
            except (OSError, ValueError):
                cards.append({"id": f.stem, "edited": int(f.stat().st_mtime * 1000)})
        return json.dumps(cards)

    def project(self, id, end):
        return PROJECTS / (re.sub("[^a-z0-9]", "", id) + end)

    def save(self, path, text):
        new = Path(f"{path}.new")
        try:
            PROJECTS.mkdir(parents=True, exist_ok=True)
            new.write_text(text, "utf-8")
            os.replace(new, path)
        except OSError as e:
            return str(e)

    def keep(self, id, work):
        return self.save(self.project(id, ".json"), work)

    def keepCard(self, id, card):
        return self.save(self.project(id, ".card"), card)

    def kept(self, id):
        try:
            return self.project(id, ".json").read_text("utf-8")
        except OSError:
            return "null"

    def drop(self, id):
        for end in (".json", ".card"):
            self.project(id, end).unlink(missing_ok=True)
        Settings.forget(f"video:{id}.")

    def musicPick(self):
        def choose():
            folder = dialog("folder", "Choose your music folder")
            if folder:
                Settings.put("music", folder)
                tell("onMusic", {})
        threading.Thread(target=choose, daemon=True).start()

    def musicList(self):
        folder = Settings.all().get("music")
        if not folder:
            return "{}"
        try:
            files = [{"id": f.name, "name": f.name} for f in os.scandir(folder) if f.is_file() and Path(f.name).suffix.lower() in AUDIO]
            return json.dumps({"folder": os.path.basename(folder) or folder, "files": files})
        except OSError as e:
            return json.dumps({"folder": os.path.basename(folder), "error": e.strerror})

    def begin(self):
        self.discard()
        try:
            Phone.out = open(self.temp, "wb")
        except OSError as e:
            return str(e)

    def write(self, position, data):
        try:
            Phone.out.seek(int(position))
            Phone.out.write(base64.b64decode(data))
        except OSError as e:
            return str(e)

    def finish(self, name):
        try:
            Phone.out.close()
            Phone.out = None
            SAVED.mkdir(parents=True, exist_ok=True)
            Phone.last = SAVED / os.path.basename(name)
            shutil.move(self.temp, Phone.last)
        except OSError as e:
            return str(e)

    def discard(self):
        if Phone.out:
            Phone.out.close()
        Phone.out = None
        self.temp.unlink(missing_ok=True)

    def where(self):
        return f"Saved on this laptop, in {SAVED}."

    def share(self):
        if Phone.last and os.name == "nt":
            subprocess.Popen(["explorer", "/select,", str(Phone.last)])

    def audioPick(self):
        def choose():
            folder = dialog("folder", "Choose where to save the audio")
            if folder:
                Settings.put("audio", folder)
                tell("onAudioFolder", {})
        threading.Thread(target=choose, daemon=True).start()

    def audioFolder(self):
        """Where audio is saved: {name, place}, or {} when no folder is chosen or it is gone."""
        folder = Path(Settings.all().get("audio") or "")
        if not folder.is_absolute() or not folder.is_dir():
            return "{}"
        return json.dumps({"name": folder.name or str(folder), "place": str(folder.parent) if folder.name else ""})

    def audioSave(self, name):
        """Puts what begin() and write() made in the chosen folder. A file that is there already is never replaced."""
        try:
            Phone.out.close()
            Phone.out = None
            folder, name = Path(Settings.all().get("audio") or ""), Path(os.path.basename(name))
            if not folder.is_absolute() or not folder.is_dir():
                raise OSError("the folder is not there any more. Choose it again")
            for n in range(1, 1000):
                to = folder / (name.name if n == 1 else f"{name.stem} ({n}){name.suffix}")
                try:
                    with open(to, "xb") as new, open(self.temp, "rb") as made:
                        shutil.copyfileobj(made, new, 1 << 20)
                    break
                except FileExistsError:
                    continue
                except OSError:
                    if to.exists():
                        to.unlink(missing_ok=True)
                    raise
            else:
                raise OSError("there are too many files with this name")
            self.discard()
            Phone.last = to
            return json.dumps({"name": to.name})
        except OSError as e:
            return json.dumps({"error": e.strerror or str(e)})

    def reel(self, link):
        """Gets the sound of a reel. The page hears about it through onReel, and then loads /reel."""
        if not re.fullmatch(r"https://www\.instagram\.com/((share/(reel/|p/)?|reel/|p/|tv/)[\w-]+|reels/audio/\d+)/", link):
            raise ValueError("not a reel")

        def get():
            with Reel.one:
                Reel.stopped = False
                try:
                    tell("onReel", {"ready": True, **Reel.get(link)})
                except Exception as e:
                    if not Reel.stopped:
                        tell("onReel", {"error": str(e)})
        threading.Thread(target=get, daemon=True).start()

    def reelStop(self):
        Reel.stopped = True
        if Reel.run and Reel.run.poll() is None:
            Reel.run.kill()

    def packReady(self, kind):
        return speech[kind].ready()

    def packGet(self, kind):
        webbrowser.open(speech[kind].url)

    def packOpen(self, kind):
        pack = speech[kind]

        def choose():
            path = dialog("file", "Choose the downloaded speech pack", [["Speech pack", "*.onnx *.bz2"]])
            if not path:
                return

            def unpack():
                tell("onPack", {"part": 0})
                try:
                    pack.unpack(path)
                    tell("onPack", {"ready": True})
                except Exception as e:
                    tell("onPack", {"error": str(e)})
            jobs.put(unpack)
        threading.Thread(target=choose, daemon=True).start()

    def packRemove(self, kind):
        def remove():
            speech[kind].remove()
            tell("onPack", {"ready": False})
        jobs.put(remove)

    def hear(self, number, data, kind):
        def listen():
            try:
                tell("onHeard", {"id": number, **speech[kind].hear(base64.b64decode(data))})
            except Exception as e:
                tell("onHeard", {"id": number, "error": str(e)})
        jobs.put(listen)

    def hearDone(self):
        def close():
            for s in speech.values():
                s.engine = None
        jobs.put(close)


phone = Phone()


class Server(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def mine(self):
        """Only this app's own page may ask; another web page in a browser cannot reach the files."""
        q = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
        ok = self.headers.get("Host") == f"localhost:{PORT}" and secrets.compare_digest(self.headers.get("X-Phone") or q.get("token", [""])[0], TOKEN)
        if not ok:
            self.answer(403, b"")
        return ok

    def answer(self, code, body, kind="text/plain; charset=utf-8"):
        self.send_response(code)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def send_file(self, path):
        try:
            source = open(path, "rb")
        except OSError:
            return self.answer(404, b"")
        with source:
            self.send_response(200)
            self.send_header("Content-Type", mimetypes.guess_type(str(path))[0] or "application/octet-stream")
            self.send_header("Content-Length", str(os.fstat(source.fileno()).st_size))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            shutil.copyfileobj(source, self.wfile, 1 << 20)

    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        if not self.mine():
            return
        name = self.path.split("?")[0].removeprefix("/phone/")
        try:
            if name.startswith("_") or not callable(getattr(Phone, name, None)):
                return self.answer(404, b"not known")
            self.answer(200, json.dumps(getattr(phone, name)(*json.loads(body))).encode())
        except Exception as e:
            self.answer(500, str(e).encode())

    def do_GET(self):
        path = urllib.parse.unquote(urllib.parse.urlsplit(self.path).path)
        if self.headers.get("Host") != f"localhost:{PORT}":
            return self.answer(403, b"")
        if path in ("/", "/index.html"):
            page = (WEB / "index.html").read_text("utf-8").replace("<head>", f'<head><script src="/laptop-phone.js" data-token="{TOKEN}"></script>', 1)
            return self.answer(200, page.encode(), "text/html; charset=utf-8")
        if path == "/laptop-phone.js":
            return self.send_file(HERE / "phone.js")
        if path == "/events":
            return self.events() if self.mine() else None
        if path == "/video":
            n = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query).get("n")
            return self.send_file((Phone.clips[int(n[0])] if n else Phone.chosen) or "") if self.mine() else None
        if path == "/reel":
            wants = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
            return self.send_file((Reel.picture() if "picture" in wants else Reel.sound()) or "") if self.mine() else None
        if path.startswith("/music/"):
            return self.send_file(Path(Settings.all().get("music", "")) / os.path.basename(path))
        file = (WEB / path.lstrip("/")).resolve()
        return self.send_file(file) if file.is_relative_to(WEB) and file.is_file() else self.answer(404, b"")

    def events(self):
        q = queue.Queue()
        listeners.append(q)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.end_headers()
        try:
            while True:
                try:
                    self.wfile.write(f"data: {json.dumps(q.get(timeout=15))}\n\n".encode())
                except queue.Empty:
                    self.wfile.write(b": still here\n\n")
                self.wfile.flush()
        except OSError:
            pass
        finally:
            listeners.remove(q)
            self.close_connection = True


def browser():
    """Chrome or Edge: both show web pages with the same engine as the Android app."""
    roots = [os.environ.get(k, "") for k in ("ProgramFiles", "ProgramFiles(x86)", "LocalAppData")]
    for part in ("Google/Chrome/Application/chrome.exe", "Microsoft/Edge/Application/msedge.exe"):
        for root in roots:
            if root and (Path(root) / part).is_file():
                return str(Path(root) / part)
    return None


def main():
    DATA.mkdir(parents=True, exist_ok=True)
    try:
        server = ThreadingHTTPServer(("127.0.0.1", PORT), Server)
    except OSError:
        print("MobileReelStudio is open already. Close its window first, then start it again.")
        return 1
    server.daemon_threads = True
    threading.Thread(target=worker, daemon=True).start()
    threading.Thread(target=server.serve_forever, daemon=True).start()
    address, program = f"http://localhost:{PORT}/", browser()
    if "--no-window" in sys.argv or not program:
        print(f"Open {address} in Chrome or Edge. Close this window when you are done.")
        if program is None and "--no-window" not in sys.argv:
            webbrowser.open(address)
        threading.Event().wait()
    # A window as narrow as a phone, with its own storage. The program ends when the window is closed.
    subprocess.run([program, f"--app={address}", f"--user-data-dir={DATA / 'window'}", "--window-size=440,940", "--no-first-run",
                    "--no-default-browser-check", "--autoplay-policy=no-user-gesture-required", "--disable-features=msEdgeSidebarV2"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
