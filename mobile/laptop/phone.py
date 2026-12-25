"""MobileReelStudio on a laptop, for trying a version out before it goes on the phone.

The app itself is the same web page as on the phone. This program does what the Android side does there: choosing files,
the music folder, saving, keeping the work and turning speech into text. Nothing leaves the laptop.
"""
import base64
import json
import mimetypes
import os
import queue
import secrets
import shutil
import subprocess
import sys
import tarfile
import threading
import urllib.parse
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
WEB = HERE / "web"
DATA = Path(os.environ.get("LOCALAPPDATA") or Path.home() / ".local/share") / "MobileReelStudio on laptop"
SAVED = Path.home() / "Videos" / "MobileReelStudio"
PORT = 47811
TOKEN = secrets.token_urlsafe(16)
AUDIO = {".mp3", ".wav", ".m4a", ".aac", ".ogg", ".opus", ".flac", ".mka"}
PACKS = {False: ("turbo", (674716297, 361080764, 816730)), True: ("large-v3", (766671985, 1008265203, 816730))}
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("text/javascript", ".mjs")
mimetypes.add_type("application/wasm", ".wasm")

listeners = []


def tell(name, what):
    """Calls a function of the page."""
    for q in list(listeners):
        q.put([name, what])


def dialog(kind, title, types=()):
    """A window to choose a file or folder. It runs as its own program, because only one thread may show windows."""
    code = ("import sys, json, tkinter as t, tkinter.filedialog as f\n"
            "kind, title, types = json.loads(sys.argv[1])\n"
            "r = t.Tk(); r.withdraw(); r.attributes('-topmost', True); r.update()\n"
            "p = f.askdirectory(parent=r, title=title) if kind == 'folder' else "
            "f.askopenfilename(parent=r, title=title, filetypes=[tuple(x) for x in types] + [('All files', '*.*')])\n"
            "sys.stdout.buffer.write((p or '').encode('utf-8'))")
    out = subprocess.run([sys.executable, "-c", code, json.dumps([kind, title, types])], stdout=subprocess.PIPE, check=True).stdout
    return out.decode("utf-8")


class Settings:
    """Small things to remember: the last video and the music folder."""
    file = DATA / "settings.json"

    @classmethod
    def all(cls):
        try:
            return json.loads(cls.file.read_text("utf-8"))
        except (OSError, ValueError):
            return {}

    @classmethod
    def put(cls, key, value):
        cls.file.write_text(json.dumps({**cls.all(), key: value}), "utf-8")


class Speech:
    """The same speech engine and the same files as on the phone (see Speech.java)."""

    def __init__(self, to_english):
        self.to_english = to_english
        self.model, self.sizes = PACKS[to_english]
        self.dir = DATA / ("english" if to_english else "speech")
        self.names = [f"{self.model}-encoder.int8.onnx", f"{self.model}-decoder.int8.onnx", f"{self.model}-tokens.txt"]
        self.url = f"https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-whisper-{self.model}.tar.bz2"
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

    def hear(self, pcm, languages):
        import numpy as np
        import sherpa_onnx
        if self.engine is None:
            e, d, t = (str(self.dir / n) for n in self.names)
            self.engine = sherpa_onnx.OfflineRecognizer.from_whisper(
                encoder=e, decoder=d, tokens=t, language="hi" if self.to_english else "",
                task="translate" if self.to_english else "transcribe", num_threads=max(2, min(8, (os.cpu_count() or 4) // 2)))
        stream = self.engine.create_stream()
        if not self.to_english:
            stream.set_option("language_candidates", languages)
        stream.set_option("max_tokens_per_second", "30")
        stream.set_option("max_context_tokens", "440")
        stream.accept_waveform(16000, np.frombuffer(pcm, np.int16).astype(np.float32) / 32768)
        self.engine.decode_stream(stream)
        return stream.result.text.strip(), "".join(c for c in stream.result.lang if c.isalpha())


speech = {k: Speech(k) for k in PACKS}
jobs = queue.Queue()                                                       # speech work is done one after the other


def worker():
    while True:
        jobs.get()()


class Phone:
    """What the page calls. A returned text is the reason why something failed, None means it went well."""
    out = None
    last = None
    temp = DATA / "saving.mp4"

    def video(self, same):
        path = Settings.all().get("video") if same else dialog("file", "Choose a video", [["Videos", "*.mp4 *.mov *.m4v *.mkv *.webm *.3gp"]])
        if not path or not os.path.isfile(path):
            return None
        Settings.put("video", path)
        s = os.stat(path)
        return {"name": os.path.basename(path), "time": int(s.st_mtime * 1000), "type": mimetypes.guess_type(path)[0] or "video/mp4", "id": int(s.st_mtime)}

    def keep(self, work):
        new = DATA / "work.new"
        new.write_text(work, "utf-8")
        os.replace(new, DATA / "work.json")

    def kept(self):
        try:
            return (DATA / "work.json").read_text("utf-8")
        except OSError:
            return "null"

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

    def packReady(self, to_english):
        return speech[bool(to_english)].ready()

    def packGet(self, to_english):
        webbrowser.open(speech[bool(to_english)].url)

    def packOpen(self, to_english):
        pack = speech[bool(to_english)]

        def choose():
            path = dialog("file", "Choose the downloaded speech pack", [["Speech pack", "*.bz2"]])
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

    def packRemove(self, to_english):
        def remove():
            speech[bool(to_english)].remove()
            tell("onPack", {"ready": False})
        jobs.put(remove)

    def hear(self, number, data, languages, to_english):
        def listen():
            try:
                text, lang = speech[bool(to_english)].hear(base64.b64decode(data), languages)
                tell("onHeard", {"id": number, "text": text, "lang": lang})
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
            return self.send_file(Settings.all().get("video", "")) if self.mine() else None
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
