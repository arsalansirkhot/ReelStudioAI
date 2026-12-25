import base64
import gc
import html as html_lib
import importlib.util
import json
import math
import os
import re
import shutil
import struct
import subprocess
import time
import unicodedata
import uuid
import wave
import zlib
from datetime import datetime
from pathlib import Path

APP_DIR = Path(__file__).resolve().parent
PROJECTS_DIR = APP_DIR / "projects"
PROJECTS_DIR.mkdir(exist_ok=True)


def _register_cuda_dlls():
    """Make pip-installed cuBLAS / cuDNN DLLs visible to faster-whisper on Windows."""
    if os.name != "nt":
        return []
    found = []
    for pkg in ("nvidia.cublas", "nvidia.cudnn"):
        try:
            spec = importlib.util.find_spec(pkg)
        except Exception:
            continue
        if not spec or not spec.submodule_search_locations:
            continue
        for loc in spec.submodule_search_locations:
            bin_dir = Path(loc) / "bin"
            if bin_dir.exists():
                try:
                    os.add_dll_directory(str(bin_dir))
                except OSError:
                    pass
                # app.py runs again on every page rerun: add the folder to PATH only once, or PATH keeps
                # growing until Windows refuses it ("environment variable is longer than 32767 characters")
                parts = os.environ.get("PATH", "").split(os.pathsep)
                if not any(os.path.normcase(p.rstrip("\\/")) == os.path.normcase(str(bin_dir)) for p in parts):
                    os.environ["PATH"] = str(bin_dir) + os.pathsep + os.environ.get("PATH", "")
                found.append(pkg)
    return found


CUDA_DLL_PACKAGES = _register_cuda_dlls()

import imageio_ffmpeg  # noqa: E402
import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402
import streamlit as st  # noqa: E402
import streamlit.components.v1 as components  # noqa: E402
from faster_whisper import WhisperModel  # noqa: E402
from PIL import Image, ImageDraw  # noqa: E402

FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()

st.set_page_config(page_title="Reel Studio AI", page_icon="🎬", layout="wide", initial_sidebar_state="collapsed")

# every section starts collapsed when a page loads (each one stays as you left it while you work on the page)
if not getattr(st.expander, "_always_collapsed", False):
    _st_expander = st.expander

    def _collapsed_expander(label, expanded=False, **kw):
        return _st_expander(label, expanded=False, **kw)

    _collapsed_expander._always_collapsed = True
    st.expander = _collapsed_expander
st.markdown("""<style>
.block-container{max-width:1880px;padding:.6rem 1.6rem 3rem}
header[data-testid="stHeader"]{background:transparent;height:2.6rem;pointer-events:none}
header[data-testid="stHeader"] [data-testid="stToolbar"]{pointer-events:auto}
.block-container{padding-top:2.7rem!important}
[data-testid="stVerticalBlock"]{gap:.5rem}
[data-testid="stHorizontalBlock"]{gap:.8rem}
[data-testid="stExpander"] details summary{padding:.35rem .75rem}
[data-testid="stExpander"] details summary p{font-weight:600;font-size:.95rem}
[data-testid="stExpanderDetails"]{padding:.2rem .75rem .6rem}
[data-testid="stExpander"] details,[data-testid="stExpanderDetails"]{overflow:visible}
[data-testid="stWidgetLabel"]{min-height:1.1rem;margin-bottom:.1rem}
[data-testid="stWidgetLabel"] p{font-size:.85rem}
.stButton>button,.stDownloadButton>button{min-height:2.1rem;padding:.2rem .8rem}
[data-baseweb="select"]>div{min-height:2.1rem}
.stTextInput input,.stNumberInput input{padding:.35rem .6rem}
[data-testid="stCaptionContainer"]{margin-bottom:-.2rem}
.stSlider [data-baseweb="slider"]{padding-top:.2rem;padding-bottom:0}
hr{margin:.5rem 0!important}
video[data-testid="stVideo"],[data-testid="stVideo"] video{max-height:50vh;width:auto!important;max-width:100%;margin:0 auto;display:block}
@media (max-width:640px){.block-container{padding:1rem .9rem 4rem}}
div[data-testid="stColumn"]:has(.sticky-preview){position:sticky;top:3.5rem;align-self:flex-start}
h1{font-size:1.15rem!important;padding:.1rem 0 .45rem!important} h2{font-size:1.1rem!important} h3{font-size:1rem!important}
@media (max-width:640px){.stButton>button,.stDownloadButton>button{width:100%}}
</style>""", unsafe_allow_html=True)

# Talking1 add-on: optional preset in its own file (talking1_preset.py), which updates never replace.
try:
    import sys as _sys
    if str(APP_DIR) not in _sys.path:
        _sys.path.insert(0, str(APP_DIR))
    import talking1_preset
except Exception:
    talking1_preset = None
# Template 2 add-on (Poorvay style): template2_preset.py, also in its own file. It needs talking1_preset.
try:
    import template2_preset
except Exception:
    template2_preset = None
# Template 3 add-on (vlog: voice-over + B-roll): template3_preset.py. It needs talking1_preset and template2_preset.
try:
    import template3_preset
except Exception:
    template3_preset = None
# Talking3 add-on: talking3_preset.py (plain phrase captions + big words, like the talking3 reference).
try:
    import talking3_preset
except Exception:
    talking3_preset = None
# Visual hook add-on: visualhook_preset.py, an opening effect over a finished template video. Needs talking1_preset.
try:
    import visualhook_preset
except Exception:
    visualhook_preset = None
# Outro add-on: outro_preset.py, a short end card after the video. Needs talking1_preset and visualhook_preset.
try:
    import outro_preset
except Exception:
    outro_preset = None
# Extract-audio add-on: extract_audio_preset.py, the very first step: save a video's sound in the audio folder.
try:
    import extract_audio_preset
except Exception:
    extract_audio_preset = None
# Add-audio add-on: addaudio_preset.py, the last step: a naat / song under the voice. Needs Outro and Extract audio.
try:
    import addaudio_preset
except Exception:
    addaudio_preset = None
# Merge add-on: merge_preset.py, before Clean audio: join several clips into one video (a new project).
try:
    import merge_preset
except Exception:
    merge_preset = None
# Clean-audio add-on: clean_audio_preset.py (DeepFilterNet background noise removal), shown as the first step.
try:
    import clean_audio_preset
except Exception:
    clean_audio_preset = None
# Stabilise add-on: stabilise_preset.py (takes the shake out of handheld video), right after Clean audio.
try:
    import stabilise_preset
except Exception:
    stabilise_preset = None
# New style add-on: new_style.py, the MobileReelStudio editor on the laptop screen, chosen at the top of the page.
try:
    import new_style
except Exception:
    new_style = None

STEPS = ["Remove pauses", "Remove repeats", "Subtitles", "basictemplate"]
SUBS_IDX = 3  # the basictemplate step (zoom, captions style, title; its footer exports with those settings)
if talking1_preset:
    STEPS.append("capturedbytahaa")  # Talking1 style
if talking1_preset and template2_preset:
    STEPS.append("poorvayy")  # Template 2
if talking1_preset and talking3_preset:
    STEPS.append("aarav")  # Talking3 style
if talking1_preset and template2_preset and template3_preset:
    STEPS.append("vlogs")  # Template 3
if talking1_preset and visualhook_preset:
    STEPS.append("Visual hook")
if talking1_preset and visualhook_preset and outro_preset:
    STEPS.append("Outro")
if addaudio_preset:
    STEPS.append("Add audio")
if stabilise_preset:  # Stabilise add-on: after Clean audio, before Remove pauses
    STEPS.insert(0, "Stabilise")
    SUBS_IDX += 1
if clean_audio_preset:  # Clean-audio add-on: first step, so every later step shifts by one
    STEPS.insert(0, "Clean audio")
    SUBS_IDX += 1
if merge_preset:  # Merge add-on: before Clean audio
    STEPS.insert(0, "Merge clips")
    SUBS_IDX += 1
if extract_audio_preset:  # Extract-audio add-on: the first tab
    STEPS.insert(0, "Extract Audio")
    SUBS_IDX += 1
STEPS = [f"{i} · {name}" for i, name in enumerate(STEPS, 1)]
VIDEO_TYPES = ["mp4", "mov", "m4v", "mkv"]

PROFILES = {
    "Kokni": {
        "description": "Conversational, warm, expressive. Mixed-language transcription is expected; review dialect spellings carefully.",
        "language": "mr",
        "prompt": ("Kokni (Konkan, Mumbai) boli. Sab Roman script mein, Devanagari nahi. Jaise: Shadichya kamaat ek "
                   "kaam aste saglyaat bhaari, daawti chilis banauna ani daoti karna puri. Paile te hotan meeting "
                   "yo ke kunna varecha, kaisa varecha, kava varecha. Mang decided hota loka."),
    },
    "Hindi": {
        "description": "Mumbai Hindi / Hinglish. Preserve colloquial phrasing, English words and natural sentence structure.",
        "language": "hi",
        "prompt": "Yeh ek Hinglish video hai. Hindi aur English words mix hote hain, sab Roman script mein likhna hai. Jaise: Aaj kal log kaam mein busy rehte hain, but deadline pe sab complete kar dete hain.",
    },
}
PROFILES["English"] = {
    "description": "English, as spoken. Hindi words mixed in are kept, in Roman letters.",
    "language": "en",
    "prompt": "This is an English video. Some Hindi words may be mixed in, written in Roman script. Like: So today "
              "I'll show you, yaar, how I plan my day and get everything done.",
}
LANGUAGE_CHOICES = {"Profile default": None, "Marathi (mr)": "mr", "Hindi (hi)": "hi", "English (en)": "en",
                    "Urdu (ur)": "ur", "Auto-detect (not recommended)": "auto"}
WHISPER_MODELS = ["small", "medium", "large-v3-turbo", "large-v3"]

CUT_PRESETS = {
    "Tight (best for reels)": dict(min_silence=0.30, pad=0.08),
    "Normal": dict(min_silence=0.45, pad=0.12),
    "Gentle (keeps natural pauses)": dict(min_silence=0.80, pad=0.18),
    "Aggressive": dict(min_silence=0.18, pad=0.05),
    "Custom": None,
}
MY_STYLE_FILE = APP_DIR / "my_style.json"
MY_STYLE_NAME = "My style (learned from my reels)"
REF_DIR = APP_DIR / "reference_videos"
REF_DIR.mkdir(exist_ok=True)


def cut_presets():
    presets = {k: v for k, v in CUT_PRESETS.items() if k != "Custom"}
    presets["Custom"] = None
    return presets

ZOOM_STYLES = [
    "Slow push-in on every sentence",
    "Alternate push-in / pull-out",
    "Alternate wide / zoomed (jump-cut style)",
    "Slow pull-out on every sentence",
    "No zoom",
]

RATIOS = {
    "9:16 · Reels / Shorts / TikTok": (1080, 1920),
    "4:5 · Instagram feed": (1080, 1350),
    "1:1 · Square": (1080, 1080),
    "16:9 · YouTube / landscape": (1920, 1080),
}
FITS = {"Crop to fill the frame": "crop", "Fit with black bars": "pad", "Fit with blurred background": "blur"}
FONT_CHOICES = ["Arial", "Arial Black", "Impact", "Segoe UI", "Verdana", "Tahoma", "Georgia", "Nirmala UI"]
DEFAULT_STYLE = dict(show=True, font="Arial", size=64, bold=True, upper=False, color="#FFFFFF",
                     outline_color="#000000", outline=4, box=False, box_color="#000000", box_opacity=60,
                     x_pct=50, y_pct=75, max_words=4, hot="color", hot_color="#FFD84A")
# How the word being spoken stands out in the subtitles, and its colours (the same choices as MobileReelStudio)
HOT_STYLES = {"No highlight": "none", "Colour": "color", "Box": "box"}
HOT_COLOURS = {"Yellow": "#FFD84A", "Red": "#E5342B", "Green": "#5CE08A", "Blue": "#5CC8FF", "Orange": "#FF8A3D",
               "White": "#FFFFFF"}
FRAME = 0.02  # silence analysis frame (seconds)


# =============================================================== basic helpers
WIN_RESERVED = {"CON", "PRN", "AUX", "NUL", *(f"COM{i}" for i in range(1, 10)), *(f"LPT{i}" for i in range(1, 10))}


def folder_name(name: str) -> str:
    """A project name as a Windows folder / file name: same words, minus characters Windows doesn't allow."""
    # also no ' , ; [ ] = : ffmpeg reads those specially in the subtitle burn-in path
    n = re.sub(r"""[<>:"/\\|?*\x00-\x1f',;\[\]=]+""", " ", str(name or "")).strip()
    n = re.sub(r"\s+", " ", n).strip(" .")[:80].strip(" .")
    if not n or n.upper() in WIN_RESERVED:
        n = (n + " project").strip() if n else "project"
    return n


def unique_folder(name: str, current=None) -> Path:
    """PROJECTS_DIR / name, or 'name (2)', 'name (3)'... if that folder is taken by another project."""
    base = folder_name(name)
    cand, k = PROJECTS_DIR / base, 2
    while cand.exists() and (current is None or cand.resolve() != Path(current).resolve()):
        cand, k = PROJECTS_DIR / f"{base} ({k})", k + 1
    return cand


TEMPLATE_FILE_NAMES = {"talking1": "capturedbytahaa", "template2": "poorvayy", "talking3": "aarav",
                       "template3": "vlogs", "export": "export"}


def final_name(project, fname):
    """A finished video's file name with the project name in front: 'maanjhi_talking1_9x16.mp4'."""
    name = (project or {}).get("name")
    return f"{folder_name(name)}_{fname}" if name else fname


def template_key(stem, keys):
    """Which template made a finished video ('talking1', ...), with or without the project name in front."""
    return next((x for x in str(stem).split("_") if x in keys), None)


def download_name(project, fname):
    """Downloaded file named after the project: 'Diwali reel - poorvayy 9x16 hook.mp4'."""
    name = (project or {}).get("name")
    if not name:
        return fname
    p = Path(fname)
    stem = p.stem
    if stem.startswith(folder_name(name) + "_"):  # the file already carries the name
        stem = stem[len(folder_name(name)) + 1:]
    parts = stem.split("_")
    if parts and parts[0] in TEMPLATE_FILE_NAMES:
        parts[0] = TEMPLATE_FILE_NAMES[parts[0]]
    return f"{folder_name(name)} - {' '.join(x for x in parts if x)}{p.suffix}"


def safe_name(name: str) -> str:
    name = re.sub(r"[^A-Za-z0-9._-]+", "_", name).strip("._")
    return name[:100] or "video"


def load_json(path, default):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return default


def save_project(project_dir: Path, data: dict):
    (project_dir / "project.json").write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


def fmt_time(seconds):
    seconds = max(0.0, float(seconds))
    h = int(seconds // 3600)
    m = int((seconds % 3600) // 60)
    s = seconds % 60
    return f"{h:02d}:{m:02d}:{s:06.3f}"


def ass_time(t):
    t = max(0.0, float(t))
    return f"{int(t // 3600)}:{int(t % 3600 // 60):02d}:{t % 60:05.2f}"


def cuda_status():
    try:
        import ctranslate2
        count = ctranslate2.get_cuda_device_count()
    except Exception as exc:
        return False, f"Could not query CUDA: {exc}"
    if count <= 0:
        return False, "No CUDA device visible. Update the NVIDIA driver."
    if os.name == "nt" and len(CUDA_DLL_PACKAGES) < 2:
        return False, ("GPU found, but cuBLAS/cuDNN libraries are missing. In the app's .venv run: "
                       "pip install nvidia-cublas-cu12 \"nvidia-cudnn-cu12>=9,<10\"")
    return True, f"NVIDIA GPU ready ({count} device)."


def list_projects():
    found = []
    for folder in PROJECTS_DIR.iterdir():
        p = folder / "project.json"
        if p.is_file():
            found.append((folder, load_json(p, {})))
    found.sort(key=lambda fd: (fd[1].get("created_at") or "", fd[0].name), reverse=True)
    return found


# ================================================================ ffmpeg layer
def run_ffmpeg(args, cwd=None):
    r = subprocess.run([FFMPEG, "-y", *args], capture_output=True, text=True, cwd=cwd)
    if r.returncode != 0:
        raise RuntimeError("FFmpeg failed: " + r.stderr[-1800:])
    return r.stderr


def run_graph(pre_args, graph, post_args, workdir, graph_file):
    """Run a filter graph from a file (no command-line length limit). Tries the option spelling that
    the installed FFmpeg understands: -/filter_complex (7+), -filter_complex_script (older), inline."""
    graph_file = Path(graph_file)
    graph_file.write_text(graph, encoding="utf-8")
    last = ""
    for flag in (["-/filter_complex", str(graph_file)], ["-filter_complex_script", str(graph_file)],
                 ["-filter_complex", graph]):
        started = time.time()
        r = subprocess.run([FFMPEG, "-y", *pre_args, *flag, *post_args], capture_output=True, text=True,
                           cwd=workdir)
        if r.returncode == 0:
            return r.stderr
        last = r.stderr
        option_problem = re.search(r"Unrecognized option|Option not found|Error splitting the argument list",
                                   r.stderr)
        if not option_problem and time.time() - started > 8:
            break  # a real failure after real work: do not repeat a long render
    raise RuntimeError("FFmpeg failed: " + last[-1800:])


def norm_fps(f):
    if not f:
        return 30.0
    for k, v in ((23.976, 24000 / 1001), (29.97, 30000 / 1001), (59.94, 60000 / 1001), (119.88, 120000 / 1001)):
        if abs(f - k) < 0.02:
            return v
    return round(float(f), 3)


def probe_video(path: Path):
    r = subprocess.run([FFMPEG, "-i", str(path)], capture_output=True, text=True)
    err = r.stderr
    info = {"duration_seconds": None, "size_mb": round(path.stat().st_size / (1024 * 1024), 1),
            "width": None, "height": None, "fps": None, "has_audio": "Audio:" in err}
    m = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", err)
    if m:
        info["duration_seconds"] = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))
    v = re.search(r"Video:.*?,\s*(\d{2,5})x(\d{2,5})", err)
    if v:
        w, h = int(v.group(1)), int(v.group(2))
        rot = re.search(r"rotation of (-?\d+(?:\.\d+)?) degrees", err)
        if rot and abs(float(rot.group(1))) in (90.0, 270.0):
            w, h = h, w
        info["width"], info["height"] = w, h
    f = re.search(r"(\d+(?:\.\d+)?) fps", err)
    if f:
        info["fps"] = norm_fps(float(f.group(1)))
    return info


def extract_audio(video: Path, wav: Path):
    run_ffmpeg(["-i", str(video), "-vn", "-ac", "1", "-ar", "16000", "-af", "highpass=f=80",
                "-c:a", "pcm_s16le", str(wav)])


def make_proxy(video: Path, out: Path, fps):
    """Small, fast-to-seek copy used for every preview. Same timeline and frame rate as the original."""
    vf = (f"scale='if(gt(iw,ih),-2,540)':'if(gt(iw,ih),540,-2)',fps={fps},format=yuv420p")
    run_ffmpeg(["-i", str(video), "-vf", vf, "-c:v", "libx264", "-preset", "veryfast", "-crf", "28",
                "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", str(out)])


# ============================================================ audio / cut logic
@st.cache_data(show_spinner=False)
def audio_levels(wav_path, stamp):
    with wave.open(str(wav_path), "rb") as wf:
        rate = wf.getframerate()
        raw = wf.readframes(wf.getnframes())
    audio = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    frame = max(1, int(rate * FRAME))
    n = len(audio) // frame
    if n == 0:
        return np.zeros(0, dtype=np.float32), 0.0
    frames = audio[: n * frame].reshape(n, frame)
    db = 20 * np.log10(np.sqrt((frames ** 2).mean(axis=1)) + 1e-9)
    return db.astype(np.float32), n * frame / rate


def compute_keep(db, duration, offset_db, min_silence, pad, min_speech=0.10):
    """Where the person is talking. Threshold is relative to this clip's own speech level."""
    if len(db) == 0:
        return [], None
    ref = float(np.percentile(db, 95))
    thr = float(np.clip(ref + offset_db, -60.0, -25.0))
    speech = (db >= thr).astype(np.int8)
    edges = np.flatnonzero(np.diff(np.concatenate(([0], speech, [0]))))
    runs = [(a * FRAME, b * FRAME) for a, b in zip(edges[0::2], edges[1::2]) if (b - a) * FRAME >= min_speech]
    merged = []
    for a, b in runs:
        if merged and a - merged[-1][1] < min_silence:
            merged[-1][1] = b
        else:
            merged.append([a, b])
    keep = []
    for a, b in merged:
        a, b = max(0.0, a - pad), min(duration, b + pad)
        if b <= a:
            continue
        if keep and a <= keep[-1][1]:
            keep[-1][1] = max(keep[-1][1], b)
        else:
            keep.append([a, b])
    return [(a, b) for a, b in keep], thr


def snap_keep(keep, fps, duration=None, min_len=0.1):
    """Put every cut exactly on a video frame, so picture and sound stay in sync across hundreds of cuts."""
    out = []
    last = math.floor(duration * fps) / fps if duration else None
    for a, b in keep:
        a, b = round(a * fps) / fps, round(b * fps) / fps
        if last is not None:
            b = min(b, last)
        if b - a < min_len:
            continue
        if out and a <= out[-1][1] + 1e-9:
            out[-1] = (out[-1][0], max(out[-1][1], b))
        else:
            out.append((a, b))
    return [(round(a, 5), round(b, 5)) for a, b in out]


def _offsets(keep):
    offs, c = [], 0.0
    for a, b in keep:
        offs.append(c)
        c += b - a
    return offs, c


def out_to_src(t, keep):
    offs, _ = _offsets(keep)
    for (a, b), o in zip(keep, offs):
        if o <= t <= o + (b - a):
            return a + (t - o)
    return max(0.0, keep[-1][1] - 0.05)


def remove_output_ranges(keep, ranges):
    """Delete time ranges expressed in the review video's own timeline (what you see in the player)."""
    offs, _ = _offsets(keep)
    ranges = sorted((max(0.0, a), b) for a, b in ranges if b > a)
    new = []
    for (a, b), o in zip(keep, offs):
        pieces = [(a, b)]
        for r0, r1 in ranges:
            lo, hi = a + (r0 - o), a + (r1 - o)
            if hi <= a or lo >= b:
                continue
            lo, hi = max(lo, a), min(hi, b)
            nxt = []
            for p0, p1 in pieces:
                if hi <= p0 or lo >= p1:
                    nxt.append((p0, p1))
                    continue
                if lo > p0:
                    nxt.append((p0, lo))
                if hi < p1:
                    nxt.append((hi, p1))
            pieces = nxt
        new += pieces
    return new


def levels_image(db, thr, keep, duration, width=1100, height=150):
    n = len(db)
    img = Image.new("RGB", (width, height), (246, 246, 246))
    if n == 0 or duration <= 0:
        return img
    draw = ImageDraw.Draw(img)
    for a, b in keep:
        x0 = int(a / duration * width)
        x1 = max(x0 + 1, int(b / duration * width))
        draw.rectangle([x0, 0, x1, height], fill=(214, 240, 222))
    cols = min(width, n)
    k = int(math.ceil(n / cols))
    padded = np.concatenate([db, np.full(k * cols - n, float(db.min()))]).reshape(cols, k).max(axis=1)
    lo, hi = -80.0, 0.0
    for i, v in enumerate(padded):
        x = int(i * width / cols)
        y = int((1 - (float(np.clip(v, lo, hi)) - lo) / (hi - lo)) * (height - 1))
        draw.line([x, height - 1, x, y], fill=(70, 110, 170))
    if thr is not None:
        ty = int((1 - (float(np.clip(thr, lo, hi)) - lo) / (hi - lo)) * (height - 1))
        draw.line([0, ty, width, ty], fill=(220, 50, 50), width=2)
    return img


def analyse_reference(video: Path):
    """Measure how long the pauses are in one of the user's finished reels."""
    tmp = REF_DIR / "_analysis"
    tmp.mkdir(exist_ok=True)
    wav = tmp / (safe_name(video.stem) + ".wav")
    extract_audio(video, wav)
    db, dur = audio_levels(str(wav), wav.stat().st_mtime)
    if len(db) == 0:
        return None
    thr = float(np.clip(np.percentile(db, 95) - 30, -60.0, -25.0))
    speech = (db >= thr).astype(np.int8)
    edges = np.flatnonzero(np.diff(np.concatenate(([0], speech, [0]))))
    runs = [(a * FRAME, b * FRAME) for a, b in zip(edges[0::2], edges[1::2]) if (b - a) * FRAME >= 0.10]
    gaps = [runs[i + 1][0] - runs[i][1] for i in range(len(runs) - 1)]
    talk = sum(b - a for a, b in runs)
    return dict(name=video.name, duration=round(dur, 1), speech_pct=round(100 * talk / max(dur, 1e-6)),
                runs=len(runs), gaps=[round(g, 3) for g in gaps])


def learn_style(results):
    gaps = [g for r in results for g in r["gaps"] if g >= 0.06]
    if len(gaps) < 5:
        return None
    med, p90 = float(np.median(gaps)), float(np.percentile(gaps, 90))
    return dict(min_silence=round(float(np.clip(p90 * 1.15 + 0.05, 0.15, 1.0)), 2),
                pad=round(float(np.clip(med / 2, 0.03, 0.25)), 2),
                median_pause=round(med, 2), p90_pause=round(p90, 2), based_on=[r["name"] for r in results])


# ===================================================== filter graph statements
def denoise_filter(project):
    dn = (project or {}).get("denoise") or {}
    if not dn.get("on", False):
        return ""
    return f"highpass=f=80,afftdn=nr={int(dn.get('level', 12))}:nf=-30:tn=1"


def cut_statements(keep, fps, afilter=""):
    """Frame-exact video selection + sample-exact audio, so A/V never drift. Ends with labels [vc] and [ac].
    Phone videos are often variable frame rate (frames come irregularly, e.g. dropped in low light). The
    select + setpts=N/fps below assumes one frame every 1/fps seconds, so the picture first goes onto that
    even grid with fps=; without it the exported picture drifted away from the sound (it was fine in the
    preview because the preview copy is already made with fps=)."""
    e = 0.5 / fps
    expr = "+".join(f"between(t,{a - e:.5f},{b - e:.5f})" for a, b in keep)
    stm = [f"[0:v]fps={fps:.6f},select='{expr}',setpts=N/({fps:.6f}*TB)[vc]"]
    for i, (a, b) in enumerate(keep):
        stm.append(f"[0:a]atrim=start={a:.5f}:end={b:.5f},asetpts=PTS-STARTPTS[a{i}]")
    cat = "".join(f"[a{i}]" for i in range(len(keep))) + f"concat=n={len(keep)}:v=0:a=1"
    stm.append(cat + (f"[acr];[acr]{afilter}[ac]" if afilter else "[ac]"))
    return stm


def fit_statements(src, fit, w, h, fps, out="vb"):
    if fit == "crop":
        return [f"{src}scale={w}:{h}:force_original_aspect_ratio=increase,crop={w}:{h},fps={fps},"
                f"format=yuv420p[{out}]"]
    if fit == "blur":
        return [f"{src}split[bg][fg]",
                f"[bg]scale={w}:{h}:force_original_aspect_ratio=increase,crop={w}:{h},boxblur=25:5[bgb]",
                f"[fg]scale={w}:{h}:force_original_aspect_ratio=decrease[fgs]",
                f"[bgb][fgs]overlay=(W-w)/2:(H-h)/2,fps={fps},format=yuv420p[{out}]"]
    return [f"{src}scale={w}:{h}:force_original_aspect_ratio=decrease,"
            f"pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:black,fps={fps},format=yuv420p[{out}]"]


# ======================================================================= zoom
def zoom_plan(keep, zcfg):
    """[(start, end, mode, amount)] on the output timeline, from the user's From / To / % table."""
    ranges = (zcfg or {}).get("ranges") or []
    if not keep or not ranges:
        return []
    _, total = _offsets(keep)
    plan = []
    for r in sorted(ranges, key=lambda r: float(r["from"])):
        a, b = max(0.0, float(r["from"])), min(float(r["to"]), total)
        if b - a >= 0.2 and float(r["pct"]) > 0:
            plan.append((a, b, f"pulse:{float((zcfg or {}).get('ease', 0.4)):.2f}", float(r["pct"]) / 100.0))
    return plan


def sentence_spans(project, keep, pause=0.5):
    """Sentence start/end times on the output timeline. Uses the transcript when it matches the current cut
    (sentence-ending punctuation or a gap), otherwise the pauses that silence removal left between clips."""
    _, total = _offsets(keep)
    segs = project.get("transcript") or []
    spans = []
    if segs and project.get("transcript_keep_version") == project.get("keep_version"):
        cur = None
        for sg in segs:
            if cur and sg["start"] - cur[1] > max(pause, 0.6):
                spans.append(cur)
                cur = None
            cur = [cur[0] if cur else sg["start"], sg["end"]]
            if re.search(r"[.?!।]\s*$", sg["text"].strip()):
                spans.append(cur)
                cur = None
        if cur:
            spans.append(cur)
    else:
        offs, _t = _offsets(keep)
        cur = None
        for i, (a, b) in enumerate(keep):
            s0, e0 = offs[i], offs[i] + (b - a)
            if cur and keep[i][0] - keep[i - 1][1] >= pause + 0.25:
                spans.append(cur)
                cur = None
            cur = [cur[0] if cur else s0, e0]
        if cur:
            spans.append(cur)
    merged = []                       # join very short sentences with the next one
    for a, b in spans:
        if merged and merged[-1][1] - merged[-1][0] < 1.6:
            merged[-1][1] = b
        else:
            merged.append([a, b])
    if len(merged) > 1 and merged[-1][1] - merged[-1][0] < 1.6:
        merged[-2][1] = merged[-1][1]
        merged.pop()
    return [(round(max(0.0, a), 2), round(min(b, total), 2)) for a, b in merged if b - a >= 0.8]


def suggest_zoom(project, keep, pct, every_other, pause):
    spans = sentence_spans(project, keep, pause)
    out = []
    for i, (a, b) in enumerate(spans):
        if every_other and i % 2 == 0:
            continue
        out.append({"from": a, "to": round(min(b, a + 9.0), 2), "pct": float(pct)})
    return out


def zoom_active(plan):
    return any(m != "none" for _, _, m, _ in plan)


def zoom_expr(plan, var="t"):
    expr = "1"
    for s, e, mode, amt in reversed(plan):
        d = max(e - s, 0.05)
        u = f"(({var}-{s:.3f})/{d:.3f})"
        smooth = f"({u}*{u}*(3-2*{u}))"
        mode, _, ez = mode.partition(":")
        r = min(float(ez or 0.4), d / 2)
        ua = f"clip(({var}-{s:.3f})/{r:.3f},0,1)"
        ub = f"clip(({var}-{e - r:.3f})/{r:.3f},0,1)"
        pulse = f"(({ua}*{ua}*(3-2*{ua}))*(1-{ub}*{ub}*(3-2*{ub})))"
        f = {"in": f"(1+{amt:.4f}*{smooth})", "out": f"(1+{amt:.4f}*(1-{smooth}))",
             "hold": f"{1 + amt:.4f}", "none": "1", "pulse": f"(1+{amt:.4f}*{pulse})"}[mode]
        expr = f"if(lt({var},{e:.3f}),{f},{expr})"
    return expr


def zoom_at(plan, t):
    """Python twin of zoom_expr, used by the live previews."""
    for s, e, mode, amt in plan:
        if t < e:
            d = max(e - s, 0.05)
            u = min(max((t - s) / d, 0.0), 1.0)
            sm = u * u * (3 - 2 * u)
            mode, _, ez = mode.partition(":")
            r = min(float(ez or 0.4), d / 2)

            def ss(x):
                x = min(max(x, 0.0), 1.0)
                return x * x * (3 - 2 * x)
            pulse = ss((t - s) / r) * (1 - ss((t - (e - r)) / r))
            return {"in": 1 + amt * sm, "out": 1 + amt * (1 - sm), "hold": 1 + amt, "none": 1.0,
                    "pulse": 1 + amt * pulse}[mode]
    return 1.0


def zoom_chain(src, w, h, z, fx, fy, out):
    """Smooth zoom: render at 2x, scale per frame by the zoom curve z (an FFmpeg expression in t), crop on the
    focus point, scale back."""
    return [f"{src}scale={2 * w}:{2 * h}:flags=bilinear[zb_{out}]",
            f"[zb_{out}]scale=w='2*trunc({w}*({z}))':h='2*trunc({h}*({z}))':eval=frame:flags=bicubic,"
            f"crop={2 * w}:{2 * h}:x='(iw-ow)*{fx:.3f}':y='(ih-oh)*{fy:.3f}',"
            f"scale={w}:{h}:flags=lanczos,format=yuv420p[{out}]"]


def zoom_statements(src, w, h, plan, fx, fy, out="vz"):
    return zoom_chain(src, w, h, zoom_expr(plan), fx, fy, out)


def reframe_values(project):
    """Manual zoom / reposition chosen at export: (zoom factor, focus x 0..1, focus y 0..1), or None when off."""
    r = project.get("reframe") or {}
    z = float(r.get("zoom", 100)) / 100.0
    if not r.get("on") or z <= 1.001:
        return None
    return z, (float(r.get("x", 0)) + 50) / 100.0, (float(r.get("y", 0)) + 50) / 100.0


def reframe_statements(src, w, h, rf, out="vr"):
    """Static zoom into the framed picture, then crop back to w x h around the chosen point. Runs before the
    captions and title are drawn, so they stay exactly where they were placed."""
    z, fx, fy = rf
    zw, zh = max(w, int(w * z) // 2 * 2), max(h, int(h * z) // 2 * 2)
    return [f"{src}scale={zw}:{zh}:flags=lanczos,crop={w}:{h}:x={int((zw - w) * fx)}:y={int((zh - h) * fy)},"
            f"setsar=1[{out}]"]


VIDEO_OUT = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p"]
PROXY_OUT = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "27", "-pix_fmt", "yuv420p"]


def render_review(project_dir: Path, project: dict, plan=None, fx=0.5, fy=0.4, name="review_cut.mp4"):
    """Preview of the current cut (optionally with zoom), built from the small proxy copy."""
    keep, fps = project["keep"], project["fps"]
    stm = cut_statements(keep, fps, denoise_filter(project))
    last = "vc"
    if plan and zoom_active(plan):
        pw, ph = project["proxy_size"]
        stm += zoom_statements("[vc]", pw, ph, plan, fx, fy, "vz")
        last = "vz"
    stm.append(f"[{last}]format=yuv420p[vout]")
    out = project_dir / name
    # One build of a file at a time, written to a temporary name and swapped in when finished. Before, a page
    # rerun while FFmpeg was still writing started a second FFmpeg on the same file, and the two garbled it:
    # sound and length were fine but the picture could not be decoded (black video in the live preview).
    with file_lock(out):
        tmp = project_dir / f"building_{uuid.uuid4().hex[:8]}_{name}"
        try:
            run_graph(["-i", str(project_dir / project["proxy_file"])], ";".join(stm),
                      ["-map", "[vout]", "-map", "[ac]", *PROXY_OUT, "-c:a", "aac", "-b:a", "128k",
                       "-movflags", "+faststart", str(tmp)], project_dir,
                      project_dir / f"graph_{Path(name).stem}.txt")
            replace_file(tmp, out)
        finally:
            tmp.unlink(missing_ok=True)
    return out


@st.cache_resource
def _file_locks():
    import threading
    return threading.Lock(), {}


def file_lock(path):
    """A lock per output file, shared by every page rerun and browser tab."""
    guard, locks = _file_locks()
    with guard:
        return locks.setdefault(str(Path(path).resolve()), __import__("threading").Lock())


def replace_file(tmp, out):
    """Move a finished file into place. On Windows the target can be briefly open (a preview still reading
    the old copy), so retry for a few seconds before giving up."""
    for _ in range(40):
        try:
            os.replace(tmp, out)
            return
        except PermissionError:
            time.sleep(0.25)
    os.replace(tmp, out)


def video_decodes(path):
    """True when FFmpeg can decode the whole file without errors."""
    r = subprocess.run([FFMPEG, "-v", "error", "-i", str(path), "-f", "null", "-"], capture_output=True, text=True)
    return r.returncode == 0 and not r.stderr.strip()


# ========================================================= fonts and subtitles
def _font_dirs():
    if os.name == "nt":
        dirs = [Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts"]
        local = os.environ.get("LOCALAPPDATA")
        if local:
            dirs.append(Path(local) / "Microsoft" / "Windows" / "Fonts")
        return [d for d in dirs if d.exists()]
    cands = [Path("/Library/Fonts"), Path.home() / "Library" / "Fonts", Path("/usr/share/fonts"),
             Path.home() / ".fonts", Path.home() / ".local" / "share" / "fonts"]
    return [d for d in cands if d.exists()]


def _read_family_names(path):
    found = set()
    try:
        with open(path, "rb") as f:
            head = f.read(12)
            offsets = [0]
            if head[:4] == b"ttcf":
                n = min(struct.unpack(">I", head[8:12])[0], 64)
                offsets = list(struct.unpack(">" + "I" * n, f.read(4 * n)))
            for off in offsets:
                f.seek(off)
                hdr = f.read(12)
                if len(hdr) < 12:
                    continue
                num = struct.unpack(">H", hdr[4:6])[0]
                tbl = f.read(16 * num)
                for i in range(num):
                    rec = tbl[i * 16:(i + 1) * 16]
                    if rec[:4] != b"name":
                        continue
                    o, ln = struct.unpack(">II", rec[8:16])
                    f.seek(o)
                    data = f.read(min(ln, 1 << 18))
                    count, str_off = struct.unpack(">HH", data[2:6])
                    english, other = set(), set()
                    for j in range(count):
                        pid, _eid, lid, nid, length, so = struct.unpack(">HHHHHH", data[6 + 12 * j: 18 + 12 * j])
                        if nid not in (1, 16):
                            continue
                        raw = data[str_off + so: str_off + so + length]
                        if pid in (0, 3):
                            txt = raw.decode("utf-16-be", "ignore")
                        elif pid == 1:
                            txt = raw.decode("mac_roman", "ignore")
                        else:
                            continue
                        txt = txt.strip()
                        if txt:
                            (english if (pid == 1 or lid == 0x409) else other).add(txt)
                    found |= (english or other)
    except Exception:
        pass
    return found


@st.cache_data(show_spinner="Scanning installed fonts...")
def installed_fonts(refresh_token=0):
    index = {}
    for d in _font_dirs():
        for p in d.rglob("*"):
            if p.suffix.lower() in (".ttf", ".otf", ".ttc", ".otc"):
                for name in _read_family_names(p):
                    index.setdefault(name, []).append(str(p))
    return index


def _font_em_ratio(path):
    """CSS em size of one ASS font-size unit for this font file: libass sizes text by the OS/2 win metrics."""
    with open(path, "rb") as f:
        head = f.read(12)
        off = 0
        if head[:4] == b"ttcf":
            off = struct.unpack(">I", f.read(4))[0]
        f.seek(off)
        hdr = f.read(12)
        num = struct.unpack(">H", hdr[4:6])[0]
        tbl = f.read(16 * num)
        where = {}
        for i in range(num):
            rec = tbl[i * 16:(i + 1) * 16]
            where[rec[:4]] = struct.unpack(">I", rec[8:12])[0]
        f.seek(where[b"head"] + 18)
        upm = struct.unpack(">H", f.read(2))[0]
        f.seek(where[b"OS/2"] + 74)
        asc, desc = struct.unpack(">HH", f.read(4))
    return upm / (asc + desc) if asc + desc else 0.89


@st.cache_data(show_spinner=False)
def font_em_ratio(family, refresh_token=0):
    """Multiply an ASS font size by this to get the same text size in CSS pixels (Arial: about 0.895)."""
    index = installed_fonts(refresh_token)
    lower = {k.lower(): v for k, v in index.items()}
    for fp in lower.get(str(family).lower(), []):
        try:
            r = _font_em_ratio(fp)
            if 0.5 < r < 1.3:
                return r
        except Exception:
            continue
    return 0.895


def ass_font_size(family, size, scale):
    """ASS font size for a size slider value. The slider means what the preview always showed:
    size * 0.71 CSS pixels at 1080p, so the export is sized to match the preview, whatever the font."""
    ratio = font_em_ratio(family, st.session_state.get("font_refresh", 0))
    return max(10, int(round(size * scale * 0.71 / ratio)))


def css_text_size(family, ass_size, k):
    """(font-size px, line-height px) in a preview scaled by k that matches libass drawing at ass_size."""
    return ass_size * k * font_em_ratio(family, st.session_state.get("font_refresh", 0)), ass_size * k


def prepare_export_fonts(families):
    if isinstance(families, str):
        families = [families]
    index = installed_fonts(st.session_state.get("font_refresh", 0))
    lower = {k.lower(): v for k, v in index.items()}
    dest = APP_DIR / "fonts_export"
    shutil.rmtree(dest, ignore_errors=True)
    dest.mkdir(exist_ok=True)
    seen = set()
    for fam in list(families) + ["Arial", "Nirmala UI", "Segoe UI"]:
        for fp in lower.get(fam.lower(), []):
            if fp not in seen:
                seen.add(fp)
                try:
                    shutil.copy2(fp, dest / Path(fp).name)
                except Exception:
                    pass
    return dest


def _fontsdir_variants():
    d = APP_DIR / "fonts_export"
    if d.exists() and any(d.iterdir()):
        return [":fontsdir=fonts_export", ""]
    return [""]


def hex_to_ass(hex_color, alpha=0):
    h = hex_color.lstrip("#")
    r, g, b = h[0:2], h[2:4], h[4:6]
    return f"&H{alpha:02X}{b}{g}{r}".upper().replace("&H", "&H", 1)


def make_cues(segments, max_words=6):
    cues = []
    for s in segments:
        words = s.get("words") or []
        if words:
            for i in range(0, len(words), max_words):
                chunk = words[i:i + max_words]
                text = " ".join(w["word"].strip() for w in chunk).strip()
                if text:
                    cues.append({"start": chunk[0]["start"], "end": chunk[-1]["end"], "text": text,
                                 "said": [(w["start"], w["end"]) for w in chunk for _ in w["word"].split()]})
        elif s.get("text", "").strip():
            text = s["text"].strip()
            cues.append({"start": s["start"], "end": s["end"], "text": text,
                         "said": [(w["start"], w["end"]) for w in spread_words(text, s["start"], s["end"])]})
    cues.sort(key=lambda c: c["start"])
    for i, c in enumerate(cues):
        c["end"] = max(c["end"], c["start"] + 0.3)
        if i + 1 < len(cues) and c["end"] > cues[i + 1]["start"]:
            c["end"] = max(cues[i + 1]["start"], c["start"] + 0.05)
    return cues


def hot_spans(cue):
    """When each word of a subtitle is the one being spoken: [(from, to, word number)]. A word stays lit until the
    next one begins, or 0.3 s after it ends. The preview and the export both draw from this."""
    said, out = cue.get("said") or [], []
    for k, (a, b) in enumerate(said):
        a = max(a, cue["start"])
        b = min([b + 0.3, cue["end"]] + [x for x, _ in said[k + 1:k + 2]])
        if b - a >= 0.01:
            out.append((round(a, 3), round(b, 3), k))
    return out


def hot_ink(hex_color):
    """Dark or white letters, whichever can be read on a box of this colour."""
    r, g, b = (int(hex_color.lstrip("#")[i:i + 2], 16) for i in (0, 2, 4))
    return "#111111" if 0.3 * r + 0.59 * g + 0.11 * b > 140 else "#FFFFFF"


def hot_pad(font, ass_size):
    """(sideways, up and down) room around the word in a highlight box, in the units of ass_size."""
    em = ass_size * font_em_ratio(font, st.session_state.get("font_refresh", 0))
    return em * 0.16, em * 0.03


def caption_segments(project):
    if project.get("caption_source") == "english" and project.get("english_segments"):
        return project["english_segments"]
    return project.get("transcript", [])


def write_vtt(cues, path: Path):
    lines = ["WEBVTT", ""]
    for c in cues:
        lines += [f"{fmt_time(c['start'])} --> {fmt_time(c['end'])}", c["text"], ""]
    path.write_text("\n".join(lines), encoding="utf-8")


def write_srt(rows, path: Path):
    lines, idx = [], 0
    for row in rows:
        text = str(row.get("text", "")).strip()
        if not text:
            continue
        idx += 1
        lines.extend([str(idx), f"{fmt_time(row['start']).replace('.', ',')} --> "
                                f"{fmt_time(row['end']).replace('.', ',')}", text, ""])
    path.write_text("\n".join(lines), encoding="utf-8")


def write_text_exports(project_dir: Path, segments):
    write_srt(segments, project_dir / "transcript.srt")
    (project_dir / "transcript.txt").write_text("\n".join(s["text"] for s in segments), encoding="utf-8")


MOTION_ANIMS = ["None", "Pop (bounce)", "Slam", "Zoom-in", "Slide up", "Fade"]
DEFAULT_MOTION_STYLE = dict(font="Arial", bold=True, upper=True, color="#FFD400", outline_color="#000000",
                            outline=6, box=False, box_color="#000000")


def motion_tags(anim, x, y):
    """ASS override tags for one animated text pop (times in milliseconds)."""
    pos = "\\an5\\pos(%d,%d)" % (x, y)
    if anim == "None":
        return pos
    if anim.startswith("Pop"):
        return pos + "\\fscx1\\fscy1\\t(0,140,\\fscx125\\fscy125)\\t(140,260,\\fscx100\\fscy100)\\fad(0,150)"
    if anim.startswith("Slam"):
        return pos + "\\fscx260\\fscy260\\t(0,130,\\fscx100\\fscy100)\\fad(0,120)"
    if anim.startswith("Zoom"):
        return pos + "\\fscx55\\fscy55\\t(0,380,\\fscx100\\fscy100)\\fad(140,140)"
    if anim.startswith("Slide"):
        return "\\an5\\move(%d,%d,%d,%d,0,260)\\fad(160,140)" % (x, y + 90, x, y)
    return pos + "\\fad(260,260)"


def _ass_text(text, upper):
    text = text.replace("{", "(").replace("}", ")").replace("\n", "\\N")
    return text.upper() if upper else text


def build_ass(cues, width, height, style, offset=0.0, motion=None):
    scale = min(width, height) / 1080
    fs = ass_font_size(style["font"], style["size"], scale)
    margin = int(width * 0.06)
    primary = hex_to_ass(style["color"])
    if style["box"]:
        border_style = 3
        outline_col = hex_to_ass(style["box_color"], int((100 - style["box_opacity"]) * 255 / 100))
        outline_w = max(6, int(12 * scale))
    else:
        border_style = 1
        outline_col = hex_to_ass(style["outline_color"])
        outline_w = style["outline"] * scale
    bold = -1 if style["bold"] else 0
    x = int(width * style["x_pct"] / 100)
    y = int(height * style["y_pct"] / 100)
    ms = {**DEFAULT_MOTION_STYLE, **((motion or {}).get("style") or {})}
    m_border = 3 if ms.get("box") else 1
    m_col = hex_to_ass(ms["box_color"]) if ms.get("box") else hex_to_ass(ms["outline_color"])
    m_w = (max(8, int(ms["outline"] * 2.5 * scale)) if ms.get("box") else ms["outline"] * scale)
    # The word being spoken is drawn over the subtitle: the same text in the same place, all hidden but that word.
    hot, hot_tags = style.get("hot", "none"), ""
    hot_col = hex_to_ass(style.get("hot_color", "#FFD84A"))
    hot_line, hot_w = outline_col, 0 if style["box"] else outline_w
    if hot == "box":
        px, py = hot_pad(style["font"], fs)
        hot_col, hot_line, hot_w = hex_to_ass(hot_ink(style["hot_color"])), hot_col, px
        hot_tags = "\\xbord%.1f\\ybord%.1f" % (px, py)
    lines = [
        "[Script Info]", "ScriptType: v4.00+", f"PlayResX: {width}", f"PlayResY: {height}", "WrapStyle: 0", "",
        "[V4+ Styles]",
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, "
        "Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, "
        "MarginL, MarginR, MarginV, Encoding",
        f"Style: Default,{style['font']},{fs},{primary},&H000000FF,{outline_col},&H00000000,{bold},0,0,0,100,100,0,0,"
        f"{border_style},{outline_w:.1f},0,5,{margin},{margin},0,1",
        f"Style: Motion,{ms['font']},{int(110 * scale)},{hex_to_ass(ms['color'])},&H000000FF,"
        f"{m_col},&H80000000,{-1 if ms['bold'] else 0},0,0,0,100,100,0,0,{m_border},"
        f"{m_w:.1f},3,5,{margin},{margin},0,1",
        f"Style: Hot,{style['font']},{fs},{hot_col},&H000000FF,{hot_line},&H00000000,{bold},0,0,0,100,100,0,0,"
        f"{3 if hot == 'box' else 1},{hot_w:.1f},0,5,{margin},{margin},0,1",
        "", "[Events]",
        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ]
    for c in cues:
        s0, e0 = c["start"] - offset, c["end"] - offset
        if e0 <= 0:
            continue
        lines.append(f"Dialogue: 0,{ass_time(max(0.0, s0))},{ass_time(e0)},Default,,0,0,0,,"
                     "{\\an5\\pos(%d,%d)}%s" % (x, y, _ass_text(c["text"], style["upper"])))
        tokens = _ass_text(c["text"], style["upper"]).split()
        for a, b, k in (hot_spans(c) if hot != "none" else []):
            if b - offset <= 0:
                continue
            text = " ".join("{\\alpha&H00&}%s{\\alpha&HFF&}" % w if i == k else w for i, w in enumerate(tokens))
            lines.append(f"Dialogue: 1,{ass_time(max(0.0, a - offset))},{ass_time(b - offset)},Hot,,0,0,0,,"
                         "{\\an5\\pos(%d,%d)%s\\alpha&HFF&}%s" % (x, y, hot_tags, text))
    for it in (motion or {}).get("items") or []:
        s0 = float(it["start"]) - offset
        e0 = s0 + float(it["dur"])
        if e0 <= 0 or not str(it.get("text", "")).strip():
            continue
        mx, my = int(width * float(it.get("x", 50)) / 100), int(height * float(it.get("y", 35)) / 100)
        fsz = ass_font_size(ms["font"], float(it.get("size", 110)), scale)
        tags = motion_tags(it.get("anim", MOTION_ANIMS[0]), mx, my) + "\\fs%d" % fsz
        lines.append(f"Dialogue: 2,{ass_time(max(0.0, s0))},{ass_time(e0)},Motion,,0,0,0,,"
                     "{%s}%s" % (tags, _ass_text(str(it["text"]), ms["upper"])))
    return "\n".join(lines) + "\n"


def grab_frame(video_path: Path, t, out_png: Path):
    subprocess.run([FFMPEG, "-y", "-ss", f"{max(0.0, t):.2f}", "-i", str(video_path), "-frames:v", "1",
                    str(out_png)], capture_output=True, text=True)
    return out_png if out_png.exists() else None


# --------------------------------------------------------- live style preview
@st.cache_data(show_spinner=False)
def live_base_frame(video_path, keep_key, size, fit, t_out, z, fx, fy, stamp):
    """JPEG of the preview copy at output time t_out, in the chosen framing and zoom (no subtitles)."""
    keep = [tuple(k) for k in keep_key]
    src_t = out_to_src(t_out, keep)
    w, h = size
    stm = fit_statements("[0:v]", fit, w, h, 30, "vb")
    if z > 1.001:
        stm.append(f"[vb]scale=iw*{z:.4f}:ih*{z:.4f}:flags=bicubic,"
                   f"crop={w}:{h}:x='(iw-ow)*{fx:.3f}':y='(ih-oh)*{fy:.3f}'[vz]")
        last = "vz"
    else:
        last = "vb"
    stm.append(f"[{last}]format=yuvj420p[vj]")
    out = Path(video_path).parent / "live_base.jpg"
    r = subprocess.run([FFMPEG, "-y", "-ss", f"{src_t:.3f}", "-i", str(video_path), "-filter_complex",
                        ";".join(stm), "-map", "[vj]", "-frames:v", "1", "-q:v", "4", str(out)],
                       capture_output=True, text=True)
    if r.returncode != 0 or not out.exists():
        raise RuntimeError("Could not make the live preview frame: " + r.stderr[-400:])
    return out.read_bytes()


def pick_cue_text(cues, t):
    if not cues:
        return "Your subtitles appear here"
    for c in cues:
        if c["start"] <= t <= c["end"]:
            return c["text"]
    later = [c for c in cues if c["start"] > t]
    return (later[0] if later else cues[-1])["text"]


def live_preview_html(img_bytes, size, style, text):
    w, h = size
    k = 1 / 3
    pw, ph = int(w * k), int(h * k)
    scale = min(w, h) / 1080
    fs, lh = css_text_size(style["font"], ass_font_size(style["font"], style["size"], scale), k)
    b64 = base64.b64encode(img_bytes).decode()
    fam = style["font"].replace('"', "").replace("'", "")
    shown = html_lib.escape(text.upper() if style["upper"] else text).replace("\n", "<br>")
    stroke = ""
    if not style["box"] and style["outline"] > 0:
        stroke = (f"-webkit-text-stroke:{style['outline'] * scale * k * 2:.2f}px {style['outline_color']};"
                  "paint-order:stroke fill;")
    span_bg = ""
    if style["box"]:
        c = style["box_color"].lstrip("#")
        rr, gg, bb = int(c[0:2], 16), int(c[2:4], 16), int(c[4:6], 16)
        span_bg = (f"background:rgba({rr},{gg},{bb},{style['box_opacity'] / 100:.2f});"
                   f"padding:{12 * scale * k:.1f}px {16 * scale * k:.1f}px;"
                   "box-decoration-break:clone;-webkit-box-decoration-break:clone;")
    return (
        f"<div style=\"position:relative;width:{pw}px;height:{ph}px;overflow:hidden;background:#000 "
        f"url(data:image/jpeg;base64,{b64}) center/cover no-repeat;\">"
        f"<div style=\"position:absolute;left:{style['x_pct']}%;top:{style['y_pct']}%;"
        f"transform:translate(-50%,-50%);width:max-content;max-width:88%;text-align:center;"
        f"font-family:'{fam}',Arial,sans-serif;font-size:{fs:.1f}px;"
        f"font-weight:{700 if style['bold'] else 400};color:{style['color']};line-height:{lh:.2f}px;"
        f"text-wrap:balance;{stroke}\">"
        f"<span style=\"{span_bg}\">{shown}</span></div></div>"
    )


def render_title_base(project_dir: Path, project: dict, keep, upto):
    """Small, fast clip of the opening of the cut video for the real-time title player (any source size)."""
    _, total = _offsets(keep)
    length = round(min(total, max(upto, 4.0)), 1) + 0.1
    out = project_dir / "title_base.mp4"
    tag = (project.get("keep_version"), length, (project.get("denoise") or {}).get("on"))
    if out.exists() and project.get("title_base") == list(tag):
        return out
    stm = cut_statements(keep, project["fps"], denoise_filter(project))
    stm.append("[vc]scale=288:-2,format=yuv420p[vs]")
    run_graph(["-i", str(project_dir / project["proxy_file"])], ";".join(stm),
              ["-map", "[vs]", "-map", "[ac]", "-t", f"{length:.1f}", "-c:v", "libx264", "-preset", "veryfast",
               "-crf", "30", "-c:a", "aac", "-b:a", "64k", "-movflags", "+faststart", str(out)],
              str(project_dir), project_dir / "graph_titlebase.txt")
    project["title_base"] = list(tag)
    save_project(project_dir, project)
    return out


def _hex_rgba(hex_color, opacity_pct):
    h = hex_color.lstrip("#")
    r, g, b = int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)
    return f"rgba({r},{g},{b},{opacity_pct / 100:.2f})"


TITLE_PLAYER_MAX_H = 380  # px: about half a laptop screen, whatever the shape (9:16 / 1:1 / 16:9)


def title_player_size(size, width=340):
    """(width, height) of the title preview: 340 px wide, but never taller than TITLE_PLAYER_MAX_H."""
    w, h = size
    pw = min(width, int(TITLE_PLAYER_MAX_H * w / h))
    return pw, int(pw * h / w)


def title_player_html(video_path: Path, size, fit, item, ms, style_title, width=340, caps=None, reframe=None):
    """Real-time preview: the cut video plays with the captions and the title drawn over it."""
    w, h = size
    pw, ph = title_player_size(size, width)
    scale = min(w, h) / 1080
    k = pw / w
    b64 = base64.b64encode(video_path.read_bytes()).decode()
    fit_css = "cover" if fit == "crop" else "contain"
    # Zoom / reposition: scaling the video about the focus point is the same as the export's scale + crop.
    vid_attr, vid_css, ctrl = "controls", "", ""
    if reframe:
        z, fx, fy = reframe
        vid_attr = ""
        vid_css = f"transform:scale({z:.4f});transform-origin:{fx * 100:.2f}% {fy * 100:.2f}%;"
        ctrl = ('<div style="display:flex;gap:8px;align-items:center;margin-top:6px">'
                '<button id="pp" style="width:64px">Play</button>'
                '<input id="sk" type="range" min="0" max="1000" value="0" style="flex:1"></div>')

    title_div, cfg = "", "null"
    if item:
        fs, lh = css_text_size(ms["font"], ass_font_size(ms["font"], item["size"], scale), k)
        text = html_lib.escape(item["text"].upper() if ms["upper"] else item["text"]).replace("\n", "<br>")
        fam = ms["font"].replace('"', "").replace("'", "")
        stroke, bg, shadow = "", "", ""
        if not ms.get("box"):     # the export's Motion style has a 3 px half-transparent shadow
            shadow = f"text-shadow:{3 * scale * k:.2f}px {3 * scale * k:.2f}px 0 rgba(0,0,0,.5);"
        if ms.get("box"):
            bg = (f"background:{ms['box_color']};padding:{max(6, ms['outline'] * 2.5) * scale * k:.1f}px "
                  f"{max(8, ms['outline'] * 3) * scale * k:.1f}px;")
        elif ms["outline"] > 0:
            stroke = (f"-webkit-text-stroke:{ms['outline'] * scale * k * 2:.2f}px {ms['outline_color']};"
                      "paint-order:stroke fill;")
        title_div = (f'<div id="ti" style="position:absolute;left:{item["x"]}%;top:{item["y"]}%;'
                     f'transform:translate(-50%,-50%);width:max-content;max-width:88%;text-align:center;'
                     f'pointer-events:none;opacity:0;font-family:\'{fam}\',Arial,sans-serif;font-size:{fs:.1f}px;'
                     f'font-weight:{700 if ms["bold"] else 400};color:{ms["color"]};line-height:{lh:.2f}px;'
                     f'text-wrap:balance;{stroke}{shadow}">'
                     f'<span style="{bg}">{text}</span></div>')
        cfg = json.dumps(dict(start=item["start"], dur=item["dur"], anim=item["anim"], slide=90 * scale * k))

    cap_div, cues, hot_css = "", "[]", ""
    if caps and caps.get("cues"):
        cs = caps["style"]
        fam = cs["font"].replace('"', "").replace("'", "")
        cstroke, cbg = "", ""
        if cs["box"]:
            cbg = (f"background:{_hex_rgba(cs['box_color'], cs['box_opacity'])};"
                   f"padding:{6 * scale * k:.1f}px {10 * scale * k:.1f}px;")
        elif cs["outline"] > 0:
            cstroke = (f"-webkit-text-stroke:{cs['outline'] * scale * k * 2:.2f}px {cs['outline_color']};"
                       "paint-order:stroke fill;")
        cfs, clh = css_text_size(cs["font"], ass_font_size(cs["font"], cs["size"], scale), k)
        cap_div = (f'<div id="cap" style="position:absolute;left:{cs["x_pct"]}%;top:{cs["y_pct"]}%;'
                   f'transform:translate(-50%,-50%);width:max-content;max-width:88%;text-align:center;'
                   f'pointer-events:none;font-family:\'{fam}\',Arial,sans-serif;'
                   f'font-size:{cfs:.2f}px;font-weight:{700 if cs["bold"] else 400};'
                   f'color:{cs["color"]};line-height:{clh:.2f}px;text-wrap:balance;{cstroke}"><span id="capt" style="{cbg}"></span></div>')
        hot = cs.get("hot", "none")
        if hot == "box":
            px, py = hot_pad(cs["font"], ass_font_size(cs["font"], cs["size"], scale) * k)
            hot_css = (f"color:{hot_ink(cs['hot_color'])};background:{cs['hot_color']};-webkit-text-stroke:0;"
                       f"padding:{py:.2f}px {px:.2f}px;margin:0 {-px:.2f}px;position:relative;")
        elif hot == "color":
            hot_css = f"color:{cs['hot_color']};"
        cues = json.dumps([{"s": c["start"], "e": c["end"],
                            "t": (c["text"].upper() if cs["upper"] else c["text"]),
                            "h": hot_spans(c) if hot != "none" else []} for c in caps["cues"]])

    return """
<div style="font-family:Arial,sans-serif;color:#ddd;width:%(pw)dpx">
 <div style="position:relative;width:%(pw)dpx;height:%(ph)dpx;overflow:hidden;background:#000;border-radius:6px">
  <video id="v" src="data:video/mp4;base64,%(b64)s" %(vattr)s playsinline style="width:100%%;height:100%%;object-fit:%(fit)s;display:block;%(vcss)s"></video>
  %(title)s%(cap)s
 </div>
 %(ctrl)s
</div>
<script>
let shown=null;
const C=%(cfg)s, CUES=%(cues)s, HOT=%(hot)s, v=document.getElementById('v'), ti=document.getElementById('ti'),
      capt=document.getElementById('capt');
const clamp=(x,a,b)=>Math.min(Math.max(x,a),b), ease=x=>1-Math.pow(1-x,3);
const pp=document.getElementById('pp'), sk=document.getElementById('sk');
if(pp){pp.onclick=()=>{v.paused?v.play():v.pause();}; v.onclick=pp.onclick;
 v.onplay=()=>pp.textContent='Pause'; v.onpause=()=>pp.textContent='Play';
 sk.oninput=()=>{if(v.duration)v.currentTime=v.duration*sk.value/1000;};}
function frame(){
 if(sk&&v.duration&&document.activeElement!==sk)sk.value=Math.round(1000*v.currentTime/v.duration);
 const now=v.currentTime;
 if(capt){const c=CUES.find(c=>now>=c.s&&now<c.e), h=c&&c.h.find(h=>now>=h[0]&&now<h[1]), id=c?c.s+'|'+(h?h[2]:''):'';
  if(id!==shown){shown=id;capt.textContent='';
   if(c&&h)c.t.split(/\\s+/).forEach((w,i)=>{if(i)capt.append(' ');if(i!==h[2])return capt.append(w);
    const b=document.createElement('span');b.style.cssText=HOT;b.textContent=w;capt.append(b);});
   else if(c)capt.textContent=c.t;}
  capt.parentNode.style.display=c?'block':'none';}
 if(C&&ti){
  const t=now-C.start, ms=t*1000, D=C.dur*1000;
  if(t<0||t>C.dur){ti.style.opacity=0;}
  else{
   let sc=1,op=1,dy=0;const a=C.anim;
   if(a.startsWith('Pop')){sc=ms<140?1+.25*ease(ms/140):(ms<260?1.25-.25*ease((ms-140)/120):1);op=ms>D-150?(D-ms)/150:1;}
   else if(a.startsWith('Slam')){sc=ms<130?2.6-1.6*ease(ms/130):1;op=ms>D-120?(D-ms)/120:1;}
   else if(a.startsWith('Zoom')){sc=.55+.45*ease(clamp(ms/380,0,1));op=Math.min(clamp(ms/140,0,1),clamp((D-ms)/140,0,1));}
   else if(a.startsWith('Slide')){dy=C.slide*(1-ease(clamp(ms/260,0,1)));op=Math.min(clamp(ms/160,0,1),clamp((D-ms)/140,0,1));}
   else if(a==='None'){op=1;}
   else{op=Math.min(clamp(ms/260,0,1),clamp((D-ms)/260,0,1));}
   ti.style.opacity=clamp(op,0,1);
   ti.style.transform='translate(-50%%,calc(-50%% + '+dy+'px)) scale('+sc+')';
  }
 }
 requestAnimationFrame(frame);}
frame();
</script>""" % dict(pw=pw, ph=ph, b64=b64, fit=fit_css, vattr=vid_attr, vcss=vid_css, ctrl=ctrl, title=title_div, cap=cap_div, cfg=cfg, cues=cues,
                hot=json.dumps(hot_css))


# ------------------------------------------------------------------- exports
TITLE_KEYS = ("font", "color", "outline_color", "outline", "upper", "bold", "box", "box_color")


def motion_style(project):
    t = project.get("title") or {}
    return {**DEFAULT_MOTION_STYLE, **{k: t[k] for k in TITLE_KEYS if k in t}}


def motion_items(project):
    t = project.get("title") or {}
    if t.get("off_by_user") or not str(t.get("text", "")).strip():
        return []
    return [dict(text=t["text"], start=0.0, dur=36000.0,
                 anim=(t.get("anim", "None") if t.get("anim_chosen") else "None"), x=float(t.get("x", 50)), y=float(t.get("y", 15)),
                 size=float(t.get("size", 100)))]


def render_audio_preview(project_dir: Path, project: dict, keep, processed: bool, name: str):
    """Listenable audio: the original, or the audio after silence removal and noise reduction."""
    src = project_dir / project["proxy_file"]
    out = project_dir / name
    if processed:
        stm = [f"[0:a]atrim=start={a:.5f}:end={b:.5f},asetpts=PTS-STARTPTS[a{i}]" for i, (a, b) in enumerate(keep)]
        dn = denoise_filter(project)
        stm.append("".join(f"[a{i}]" for i in range(len(keep))) + f"concat=n={len(keep)}:v=0:a=1"
                   + (f"[acr];[acr]{dn}[aout]" if dn else "[aout]"))
    else:
        stm = ["[0:a]anull[aout]"]
    run_graph(["-i", str(src)], ";".join(stm), ["-map", "[aout]", "-ac", "1", "-ar", "32000", "-c:a", "pcm_s16le",
                                               str(out)], str(project_dir), project_dir / "graph_aud.txt")
    return out


def render_title_clip(project_dir: Path, project: dict, size, fit, style):
    """Short exact preview (with sound) of the opening of the video: title animation plus captions."""
    keep, fps = project["keep"], project["fps"]
    w, h = (size[0] // 3) // 2 * 2, (size[1] // 3) // 2 * 2
    cues = make_cues(caption_segments(project), style["max_words"]) if (style["show"] and caption_segments(project)) else []
    motion = {"style": motion_style(project), "items": motion_items(project)}
    if not motion["items"]:
        raise RuntimeError("Turn on the title and type some text first.")
    ass_name = (project_dir / "title_prev.ass").relative_to(APP_DIR).as_posix()
    (APP_DIR / ass_name).write_text(build_ass(cues, w, h, style, motion=motion), encoding="utf-8")
    prepare_export_fonts([style["font"], motion["style"]["font"]])
    _, total = _offsets(keep)
    it = motion["items"][0]
    length = min(total, 12.0)
    out = project_dir / "title_preview.mp4"
    err = ""
    for fd in _fontsdir_variants():
        stm = cut_statements(keep, fps, denoise_filter(project)) + fit_statements("[vc]", fit, w, h, 30, "vb")
        stm.append(f"[vb]ass=filename={ass_name}{fd}[vout]")
        try:
            run_graph(["-i", str(project_dir / project["proxy_file"])], ";".join(stm),
                      ["-map", "[vout]", "-map", "[ac]", "-t", f"{length:.2f}", *PROXY_OUT, "-c:a", "aac",
                       "-movflags", "+faststart", str(out)], str(APP_DIR), project_dir / "graph_title.txt")
            return out
        except RuntimeError as exc:
            err = str(exc)
    raise RuntimeError("Title preview failed. " + err[-1200:])


def export_still(project_dir: Path, project: dict, size, fit, style, t_out, plan, fx, fy, reframe=None,
                 name="style_preview.png"):
    """One exact frame (zoom, captions and motion text; b-roll is not drawn here)."""
    keep = project["keep"]
    w, h = size
    proxy = project_dir / project["proxy_file"]
    src_t = out_to_src(t_out, keep)
    cues = make_cues(caption_segments(project), style["max_words"]) if (style["show"] and caption_segments(project)) else []
    motion = {"style": motion_style(project), "items": motion_items(project)}
    ass_name = None
    if cues or motion["items"]:
        ass_name = (project_dir / "still_subs.ass").relative_to(APP_DIR).as_posix()
        (APP_DIR / ass_name).write_text(build_ass(cues, w, h, style, motion=motion), encoding="utf-8")
        prepare_export_fonts([style["font"], motion["style"]["font"]])
    z = zoom_at(plan, t_out) if plan else 1.0
    stm = fit_statements("[0:v]", fit, w, h, 30, "vb")
    last = "vb"
    if z > 1.001:
        stm.append(f"[vb]scale=iw*{z:.4f}:ih*{z:.4f}:flags=bicubic,"
                   f"crop={w}:{h}:x='(iw-ow)*{fx:.3f}':y='(ih-oh)*{fy:.3f}'[vz]")
        last = "vz"
    if reframe:
        stm += reframe_statements(f"[{last}]", w, h, reframe, "vr")
        last = "vr"
    stm.append(f"[{last}]setpts=PTS+{t_out:.3f}/TB[vs]")   # the frame carries its real time, so animations are right
    out = project_dir / name
    err = ""
    for fd in (_fontsdir_variants() if ass_name else [""]):
        tail = f"[vs]ass=filename={ass_name}{fd}[vout]" if ass_name else "[vs]null[vout]"
        r = subprocess.run([FFMPEG, "-y", "-ss", f"{src_t:.3f}", "-i", str(proxy), "-filter_complex",
                            ";".join(stm + [tail]), "-map", "[vout]", "-frames:v", "1", str(out)],
                           capture_output=True, text=True, cwd=str(APP_DIR))
        if r.returncode == 0:
            return out
        err = r.stderr
    raise RuntimeError("Preview failed. FFmpeg said: " + err[-1800:])


def export_final(project_dir: Path, project: dict, size, fit, style, plan, fx, fy, reframe=None):
    keep, fps = project["keep"], project["fps"]
    w, h = size
    video = project_dir / project["video_file"]
    cues = make_cues(caption_segments(project), style["max_words"]) if (style["show"] and caption_segments(project)) else []
    motion = {"style": motion_style(project), "items": motion_items(project)}
    ass_name = None
    if cues or motion["items"]:
        ass_name = (project_dir / "export_subs.ass").relative_to(APP_DIR).as_posix()
        (APP_DIR / ass_name).write_text(build_ass(cues, w, h, style, motion=motion), encoding="utf-8")
        prepare_export_fonts([style["font"], motion["style"]["font"]])
    out = project_dir / final_name(project, f"export_{w}x{h}_{fit}{'_zoom' if reframe else ''}.mp4")
    err = ""
    for fd in (_fontsdir_variants() if ass_name else [""]):
        stm = cut_statements(keep, fps, denoise_filter(project)) + fit_statements("[vc]", fit, w, h, 30, "vb")
        last = "[vb]"
        if plan and zoom_active(plan):
            stm += zoom_statements("[vb]", w, h, plan, fx, fy, "vz")
            last = "[vz]"
        if reframe:
            stm += reframe_statements(last, w, h, reframe, "vr")
            last = "[vr]"
        stm.append(f"{last}ass=filename={ass_name}{fd}[vout]" if ass_name else f"{last}null[vout]")
        try:
            log = run_graph(["-i", str(video)], ";".join(stm),
                            ["-map", "[vout]", "-map", "[ac]", *VIDEO_OUT, "-c:a", "aac", "-b:a", "192k",
                             "-movflags", "+faststart", str(out)], str(APP_DIR), project_dir / "graph_export.txt")
        except RuntimeError as exc:
            err = str(exc)
            continue
        if motion["items"]:
            t_chk = float(motion["items"][0]["start"]) + 0.45
        else:
            t_chk = cues[0]["start"] + 0.3 if cues else 0.5
        check = grab_frame(out, t_chk, project_dir / "export_check.png")
        return out, f"fontsdir option used: {fd or 'none'}\n" + log[-3000:], check
    raise RuntimeError("Export failed. " + err[-1800:])


# ============================================================= transcription
def spread_words(text, start, end):
    tokens = text.split()
    if not tokens:
        return []
    weights = [max(1, len(t)) for t in tokens]
    total = sum(weights)
    dur = max(0.0, end - start)
    words, cur = [], start
    for tok, w in zip(tokens, weights):
        nxt = cur + dur * w / total
        words.append({"start": round(cur, 3), "end": round(nxt, 3), "word": " " + tok, "estimated": True})
        cur = nxt
    return words


def rebuild_segments(edited_df, original_segments):
    lookup = {(round(s["start"], 2), round(s["end"], 2)): s for s in original_segments}
    cleaned = []
    for _, row in edited_df.iterrows():
        if pd.isna(row["Start (sec)"]) or pd.isna(row["End (sec)"]):
            continue
        start = max(0.0, float(row["Start (sec)"]))
        end = max(start, float(row["End (sec)"]))
        text = "" if pd.isna(row["Text"]) else str(row["Text"]).strip()
        if not text:
            continue
        orig = lookup.get((round(start, 2), round(end, 2)))
        tokens = text.split()
        if orig and orig.get("words") and orig["text"].strip() == text:
            words = orig["words"]
        elif orig and orig.get("words") and len(orig["words"]) == len(tokens):
            words = [dict(w, word=" " + t) for w, t in zip(orig["words"], tokens)]
        else:
            words = spread_words(text, start, end)
        low = bool(orig and orig.get("low") and orig["text"].strip() == text)
        cleaned.append({"start": round(start, 3), "end": round(end, 3), "text": text, "words": words, "low": low})
    return cleaned


def read_wav_f32(path):
    with wave.open(str(path), "rb") as wf:
        sr = wf.getframerate()
        raw = wf.readframes(wf.getnframes())
    return np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0, sr


def split_chunks(audio, sr, lo=14.0, hi=28.0):
    """Cut the audio into ~15-28 s pieces, always at the quietest moment, so every piece is transcribed on its own."""
    n, frame = len(audio), int(sr * 0.02)
    chunks, start = [], 0
    while start < n:
        if (n - start) / sr <= hi:
            chunks.append((start, n))
            break
        a0, b0 = start + int(lo * sr), start + int(hi * sr)
        seg = audio[a0:b0]
        m = len(seg) // frame
        rms = np.sqrt((seg[: m * frame].reshape(m, frame) ** 2).mean(axis=1))
        smooth = np.convolve(rms, np.ones(3) / 3, mode="same")
        cut = a0 + int(np.argmin(smooth)) * frame + frame // 2
        chunks.append((start, cut))
        start = cut
    return chunks


def script_ok(text, language):
    """False when a line contains a script that cannot be right (Bengali, Hangul, Cyrillic...) or broken characters."""
    letters = [c for c in text if c.isalpha()]
    if not letters:
        return True
    allowed = ("LATIN", "DEVANAGARI") + (("ARABIC",) if language == "ur" else ())
    bad = sum(1 for c in letters if not unicodedata.name(c, "").startswith(allowed))
    return bad == 0 and "\ufffd" not in text


def transcribe(wav_path, profile, model_size, device_choice, custom_prompt, language_choice, use_vad,
               max_chunks=None, task="transcribe", vocab=""):
    cfg = PROFILES[profile]
    lang_setting = LANGUAGE_CHOICES.get(language_choice) or cfg["language"]
    language = None if lang_setting == "auto" else lang_setting
    base_prompt = (cfg["prompt"] + " " + custom_prompt).strip()
    audio, sr = read_wav_f32(wav_path)
    chunks = split_chunks(audio, sr)
    if max_chunks:
        chunks = chunks[:max_chunks]
    attempts = []
    if device_choice in ("Auto (GPU if available)", "NVIDIA GPU"):
        attempts.append(("cuda", "int8_float16"))
    if device_choice in ("Auto (GPU if available)", "CPU"):
        attempts.append(("cpu", "int8"))
    errors = []
    for device, compute_type in attempts:
        model = None
        try:
            model = WhisperModel(model_size, device=device, compute_type=compute_type)
            segments, tail, detected, prob = [], "", None, None
            for a0, b0 in chunks:
                # the user's own words go first, so if the hint is too long they are what gets shortened
                prompt = ((vocab + ". " if vocab else "") + base_prompt + " " + tail).strip()[-950:]
                kwargs = dict(language=language, task=task, beam_size=5, initial_prompt=prompt, word_timestamps=True,
                              condition_on_previous_text=False, temperature=[0.0, 0.2, 0.4],
                              compression_ratio_threshold=2.4, log_prob_threshold=-1.0, no_speech_threshold=0.6,
                              hallucination_silence_threshold=2.0, repetition_penalty=1.05, vad_filter=use_vad)
                if use_vad:
                    kwargs["vad_parameters"] = dict(threshold=0.3, min_silence_duration_ms=700, speech_pad_ms=300)
                part = audio[a0:b0]

                def run(pad, model=model):
                    """Transcribe this part with `pad` s of silence on both sides (times come back unpadded)."""
                    z = np.zeros(int(pad * sr), dtype=part.dtype)
                    clip = np.concatenate([z, part, z]) if pad else part
                    try:
                        it_, info_ = model.transcribe(clip, **kwargs)
                    except TypeError:  # older faster-whisper without the newer options
                        kwargs.pop("hallucination_silence_threshold", None)
                        kwargs.pop("repetition_penalty", None)
                        it_, info_ = model.transcribe(clip, **kwargs)
                    segs_ = [x for x in it_ if x.text.strip()]
                    junk = sum(1 for x in segs_ if getattr(x, "compression_ratio", 1.0) > 2.4
                               or (task == "transcribe" and not script_ok(x.text.strip(), language)))
                    cover = sum(max(0.0, float(x.end) - float(x.start)) for x in segs_) / max(1e-6, len(part) / sr)
                    return segs_, info_, pad, (junk, -min(cover, 1.0))

                # Whisper sometimes loops on a short clip (one letter over and over, or the wrong script, or most
                # of the speech missing). Then try again with a little silence around the clip: that fixes it.
                best = None
                for pad in (0.0, 1.0, 0.5, 1.5):
                    res = run(pad)
                    if best is None or res[3] < best[3]:
                        best = res
                    if res[3][0] == 0 and -res[3][1] >= 0.5:
                        break
                it, info, pad, _score = best
                t0 = a0 / sr - pad
                lo, hi = a0 / sr, b0 / sr
                added = []
                for seg in it:
                    text = seg.text.strip()
                    if not text:
                        continue
                    words = [{"start": round(min(hi, max(lo, float(w.start) + t0)), 3),
                              "end": round(min(hi, max(lo, float(w.end) + t0)), 3),
                              "word": w.word} for w in (seg.words or [])]
                    low = (getattr(seg, "avg_logprob", 0.0) < -1.0 or getattr(seg, "no_speech_prob", 0.0) > 0.6
                           or getattr(seg, "compression_ratio", 1.0) > 2.4 or (task == "transcribe" and not script_ok(text, language)))
                    added.append({"start": round(min(hi, max(lo, float(seg.start) + t0)), 3),
                                  "end": round(min(hi, max(lo, float(seg.end) + t0)), 3),
                                  "text": text, "words": words, "low": bool(low)})
                segments += added
                good = [x["text"] for x in added if not x["low"]]
                tail = " ".join(good[-2:])[-200:] if good else ""
                if detected is None:
                    detected, prob = info.language, float(info.language_probability)
            return segments, {
                "detected_language": detected, "language_probability": round(prob or 0.0, 3),
                "engine": "faster-whisper", "model": model_size, "device_used": device,
                "compute_type": compute_type, "vad_filter": use_vad, "chunks": len(chunks),
                "fallback_reason": "; ".join(errors) or None,
            }
        except Exception as exc:
            errors.append(f"{device}/{compute_type}: {str(exc)[:300]}")
        finally:
            del model
            gc.collect()
    raise RuntimeError("Transcription failed. " + " | ".join(errors))


# ======================================================= captions from a script
DEV_VOWELS = {"अ": "a", "आ": "aa", "इ": "i", "ई": "ee", "उ": "u", "ऊ": "oo", "ऋ": "ri", "ए": "e", "ऐ": "ai",
              "ओ": "o", "औ": "au", "ऑ": "o", "ॲ": "a", "ऍ": "e"}
DEV_MATRAS = {"ा": "aa", "ि": "i", "ी": "ee", "ु": "u", "ू": "oo", "ृ": "ri", "े": "e", "ै": "ai", "ो": "o",
              "ौ": "au", "ॉ": "o", "ॅ": "e", "ॆ": "e", "ॊ": "o"}
DEV_CONS = {"क": "k", "ख": "kh", "ग": "g", "घ": "gh", "ङ": "n", "च": "ch", "छ": "chh", "ज": "j", "झ": "jh",
            "ञ": "n", "ट": "t", "ठ": "th", "ड": "d", "ढ": "dh", "ण": "n", "त": "t", "थ": "th", "द": "d", "ध": "dh",
            "न": "n", "प": "p", "फ": "ph", "ब": "b", "भ": "bh", "म": "m", "य": "y", "र": "r", "ल": "l", "ळ": "l",
            "व": "v", "श": "sh", "ष": "sh", "स": "s", "ह": "h", "क़": "q", "ख़": "kh", "ग़": "g", "ज़": "z",
            "ड़": "d", "ढ़": "rh", "फ़": "f", "य़": "y"}
DEV_NUKTA = {"क": "q", "ख": "kh", "ग": "g", "ज": "z", "ड": "d", "ढ": "rh", "फ": "f"}


def romanize(word):
    """Rough Latin spelling of a Devanagari word, only used to compare it with a script word."""
    out, i, n = [], 0, len(word)
    while i < n:
        ch = word[i]
        if ch in DEV_CONS:
            rom = DEV_CONS[ch]
            if i + 1 < n and word[i + 1] == "़":
                rom = DEV_NUKTA.get(ch, rom)
                i += 1
            nxt = word[i + 1] if i + 1 < n else ""
            if nxt in DEV_MATRAS:
                out.append(rom + DEV_MATRAS[nxt])
                i += 2
                continue
            if nxt == "्":
                out.append(rom)
                i += 2
                continue
            out.append(rom + "a")
        elif ch in DEV_VOWELS:
            out.append(DEV_VOWELS[ch])
        elif ch in DEV_MATRAS:
            out.append(DEV_MATRAS[ch])
        elif ch in "ंँ":
            out.append("n")
        elif ch == "ः":
            out.append("h")
        elif ch.isascii():
            out.append(ch)
        i += 1
    return "".join(out).lower()


def match_forms(word):
    """Two simplified spellings that let 'hai', 'he' and 'है' (or 'nahi' and 'नहीं') be recognised as the same word."""
    s = romanize(unicodedata.normalize("NFC", word.lower()))
    s = re.sub(r"[^a-z0-9]", "", s)
    if not s:
        return "", ""
    s = s.replace("chh", "C").replace("ch", "C").replace("sh", "S").replace("c", "k")
    s = s.replace("w", "v").replace("z", "j").replace("q", "k").replace("x", "ks").replace("f", "ph")
    s = re.sub(r"(?<=[^aeiouh])h", "", s)  # kh -> k, bh -> b ...
    s = re.sub(r"(.)\1+", r"\1", s)        # aa -> a, ee -> e, tt -> t
    vow = s.replace("ee", "i").replace("oo", "u")
    lead = "V" if s[0] in "aeiou" else ""
    skel = lead + re.sub(r"[aeiouy]", "", s)
    return skel, vow


def word_sim(a, b):
    from difflib import SequenceMatcher
    if not a[1] or not b[1]:
        return 0.0
    v = SequenceMatcher(None, a[1], b[1]).ratio()
    if a[0] and b[0]:
        v = max(v, 0.9 * SequenceMatcher(None, a[0], b[0]).ratio())
    return v


def read_script_file(data: bytes):
    if data.startswith(b"\xff\xfe") or data.startswith(b"\xfe\xff"):
        return data.decode("utf-16")
    for enc in ("utf-8-sig", "cp1252"):
        try:
            return data.decode(enc)
        except UnicodeDecodeError:
            pass
    return data.decode("utf-8", errors="replace")


def script_lines(text, max_words=18):
    """One caption line per line of the script. Very long lines are split at sentence ends, then by length."""
    lines = []
    for raw in text.replace("\r", "\n").split("\n"):
        raw = " ".join(raw.split())
        if not raw:
            continue
        parts = [raw]
        if len(raw.split()) > max_words:
            parts = [p.strip() for p in re.split(r"(?<=[।॥.!?])\s+", raw) if p.strip()]
        for p in parts:
            toks = p.split()
            if len(toks) <= max_words:
                lines.append(toks)
            else:
                k = math.ceil(len(toks) / max_words)
                size = math.ceil(len(toks) / k)
                lines += [toks[i:i + size] for i in range(0, len(toks), size)]
    return lines


def align_tokens(sf, hf, threshold=0.6):
    """Match script words to heard words in order (like a diff). Returns {script index: heard index}."""
    n, m = len(sf), len(hf)
    if not n or not m:
        return {}
    band = max(60, abs(n - m) + 60)
    GAP = -0.25
    NEG = -1e9
    score = [[NEG] * (m + 1) for _ in range(n + 1)]
    move = [[0] * (m + 1) for _ in range(n + 1)]
    score[0][0] = 0.0
    for j in range(1, m + 1):
        score[0][j], move[0][j] = GAP * j, 2
    for i in range(1, n + 1):
        c = i * m / n
        lo, hi = max(0, int(c - band)), min(m, int(c + band))
        if lo == 0:
            score[i][0], move[i][0] = GAP * i, 1
        for j in range(max(1, lo), hi + 1):
            sim = word_sim(sf[i - 1], hf[j - 1])
            best, mv = score[i - 1][j - 1] + (2 * sim - 1 if sim >= threshold else -1.0), 3
            if score[i - 1][j] + GAP > best:
                best, mv = score[i - 1][j] + GAP, 1
            if score[i][j - 1] + GAP > best:
                best, mv = score[i][j - 1] + GAP, 2
            score[i][j], move[i][j] = best, mv
    pairs, i, j = {}, n, m
    while i > 0 or j > 0:
        mv = move[i][j]
        if mv == 3:
            if word_sim(sf[i - 1], hf[j - 1]) >= threshold:
                pairs[i - 1] = j - 1
            i, j = i - 1, j - 1
        elif mv == 1 or j == 0:
            i -= 1
        else:
            j -= 1
    return pairs


def spread_over_speech(tokens, heard, t0, t1):
    """Time a run of unmatched script words: spread them over the speech heard in that stretch (pauses are skipped),
    or evenly over the gap when nothing was heard there. Longer words get more time."""
    weights = [max(1, len(t)) for t in tokens]
    total = float(sum(weights))
    if heard:
        spans = [(w["start"], max(w["end"], w["start"] + 0.02)) for w in heard]
    else:
        spans = [(t0, max(t1, t0 + 0.15 * len(tokens)))]
    speech = sum(b - a for a, b in spans)

    def at(frac):
        left = frac * speech
        for a, b in spans:
            if left <= (b - a) + 1e-9:
                return a + left
            left -= b - a
        return spans[-1][1]

    out, acc = [], 0.0
    for w in weights:
        s, acc = at(acc / total), acc + w
        out.append((s, at(acc / total)))
    return out


def align_script(script_text, heard_segments, total=None):
    """Caption segments that use the script's words, timed by the words Whisper heard."""
    lines = script_lines(script_text)
    tokens = [t for line in lines for t in line]
    heard = [w for s in heard_segments for w in (s.get("words") or []) if w.get("word", "").strip()]
    if not heard:  # no word timings: fall back to the segment times
        heard = [w for s in heard_segments for w in spread_words(s["text"], s["start"], s["end"])]
    heard.sort(key=lambda w: w["start"])
    if not tokens:
        return [], {"script_words": 0, "matched": 0}
    sf = [match_forms(t) for t in tokens]
    hf = [match_forms(w["word"].strip()) for w in heard]
    pairs = align_tokens(sf, hf)
    end_all = total if total else (heard[-1]["end"] if heard else 0.15 * len(tokens))
    times = [None] * len(tokens)
    for i, j in pairs.items():
        times[i] = (heard[j]["start"], max(heard[j]["end"], heard[j]["start"] + 0.05))
    i = 0
    while i < len(tokens):
        if times[i] is not None:
            i += 1
            continue
        k = i
        while k < len(tokens) and times[k] is None:
            k += 1
        prev_j = pairs.get(i - 1, -1) if i > 0 else -1
        next_j = pairs.get(k, len(heard)) if k < len(tokens) else len(heard)
        t0 = times[i - 1][1] if i > 0 else 0.0
        t1 = times[k][0] if k < len(tokens) else end_all
        for x, tt in enumerate(spread_over_speech(tokens[i:k], heard[prev_j + 1:next_j], t0, t1)):
            times[i + x] = tt
        i = k
    last = 0.0
    for x, (a, b) in enumerate(times):  # keep the order strictly forward
        a = max(a, last)
        b = max(b, a + 0.02)
        times[x], last = (round(a, 3), round(b, 3)), b
    segments, pos = [], 0
    for line in lines:
        idxs = range(pos, pos + len(line))
        words = [{"start": times[x][0], "end": times[x][1], "word": " " + tokens[x],
                  **({} if x in pairs else {"estimated": True})} for x in idxs]
        matched = sum(1 for x in idxs if x in pairs)
        segments.append({"start": words[0]["start"], "end": words[-1]["end"], "text": " ".join(line),
                         "words": words, "low": matched / len(line) < 0.34 and len(line) >= 2})
        pos += len(line)
    return segments, {"script_words": len(tokens), "matched": len(pairs), "heard_words": len(heard)}


# ============================================================ my spellings
SPELLINGS_FILE = APP_DIR / "my_spellings.json"
SPELL_PROFILES = ("Kokni", "Hindi")  # English videos are left alone
_EDGE = re.compile(r"^[^\wऀ-ॿ]+|[^\wऀ-ॿ]+$")


def _core(tok):
    """A word without the punctuation around it, plus that punctuation: ('na', '', ',') for 'na,'."""
    core = _EDGE.sub("", tok)
    if not core:
        return "", tok, ""
    i = tok.find(core)
    return core, tok[:i], tok[i + len(core):]


def _key(tok):
    return unicodedata.normalize("NFC", _core(tok)[0].lower())


def _empty_base():
    return {"projects": {}, "manual": {}, "blocked_keys": [], "extra_words": ""}


def load_spellings():
    """{'seeded': bool, 'profiles': {'Kokni': base, 'Hindi': base}}: a separate learning base for each language."""
    data = load_json(SPELLINGS_FILE, {}) if SPELLINGS_FILE.exists() else {}
    data.setdefault("profiles", {})
    for prof in SPELL_PROFILES:
        base = data["profiles"].setdefault(prof, _empty_base())
        for k, v in _empty_base().items():
            base.setdefault(k, v)
    if not data.get("hindi_moved_to_kokni") and data.get("seeded"):
        # 2026-12-07: every reel made before this was Kokni, even the ones saved with Hindi picked, so they all
        # belong to the Kokni base. From now on only reels saved with Hindi picked teach the Hindi base.
        hin, kok = data["profiles"]["Hindi"], data["profiles"]["Kokni"]
        kok["projects"].update(hin["projects"])
        for h, to in hin["manual"].items():
            kok["manual"].setdefault(h, to)
        kok["blocked_keys"] = sorted(set(kok["blocked_keys"]) | set(hin["blocked_keys"]))
        kok["extra_words"] = "\n".join(x for x in (kok["extra_words"], hin["extra_words"]) if x.strip())
        data["profiles"]["Hindi"] = _empty_base()
        data["hindi_moved_to_kokni"] = True
        save_spellings(data)
    return data


def save_spellings(data):
    tmp = SPELLINGS_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
    os.replace(tmp, SPELLINGS_FILE)


def spelling_pairs(heard_tokens, final_tokens):
    """Which heard word (or two) became which final word(s). Returns {'heard\\tfinal': count}; heard == final means kept."""
    hk = [_key(t) for t in heard_tokens]
    fk = [_key(t) for t in final_tokens]
    fc = [_core(t)[0] for t in final_tokens]
    hf = [match_forms(k) for k in hk]
    ff = [match_forms(k) for k in fk]
    pairs = align_tokens(ff, hf, threshold=0.5)  # {final index: heard index}
    used_f, used_h = set(pairs), set(pairs.values())
    out = {}

    def add(h, f):
        if h and f:
            out[h + "\t" + f] = out.get(h + "\t" + f, 0) + 1

    for i in sorted(pairs):
        j = pairs[i]
        if not hk[j] or not fk[i]:
            continue
        h_idx, f_idx = [j], [i]
        best = word_sim(hf[j], ff[i])
        if best < 0.95:  # Whisper often joins or splits words: 'jannatmada' for 'jannat manda'
            for fi in ([i + 1] if i + 1 < len(fk) and i + 1 not in used_f else []) + \
                      ([i - 1] if i > 0 and i - 1 not in used_f else []):
                cand = sorted(f_idx + [fi])
                s = word_sim(hf[j], match_forms("".join(fk[x] for x in cand)))
                if s > best + 0.05:
                    best, f_idx = s, cand
            for hj in ([j + 1] if j + 1 < len(hk) and j + 1 not in used_h else []) + \
                      ([j - 1] if j > 0 and j - 1 not in used_h else []):
                cand = sorted(h_idx + [hj])
                s = word_sim(match_forms("".join(hk[x] for x in cand)), ff[i])
                if s > best + 0.05:
                    best, h_idx = s, cand
        used_f.update(f_idx)
        used_h.update(h_idx)
        h = " ".join(hk[x] for x in h_idx)
        f = " ".join(fc[x] for x in f_idx)
        if h == f.lower():
            add(h, h)  # kept as heard
        else:
            add(h, f)
    return out


def _tokens(segments, use_words=False):
    if use_words:
        toks = [w["word"].strip() for s in segments for w in (s.get("words") or []) if w.get("word", "").strip()]
        if toks:
            return toks
    return [t for s in segments for t in s.get("text", "").split()]


def learn_project(project, data=None, keep_place=False, default_place=None):
    """Remember this project's final transcript, and which heard words the user spelled differently."""
    own = data is None
    data = data or load_spellings()
    segs = project.get("transcript") or []
    pid = project.get("project_id") or project.get("name")
    if not segs or not pid or project.get("profile") not in SPELL_PROFILES:
        return data
    final = _tokens(segs)
    heard = None
    if project.get("text_source") == "script" and project.get("script_heard"):
        heard = _tokens(project["script_heard"], use_words=True)
    elif project.get("transcript_raw"):
        heard = _tokens(project["transcript_raw"], use_words=True)
    target = default_place or project["profile"]
    for prof in SPELL_PROFILES:  # a project lives only in one language's base
        if data["profiles"][prof]["projects"].pop(pid, None) is not None and keep_place:
            target = prof  # the user moved it there: keep it there when learning again
    data["profiles"][target]["projects"][pid] = {"name": project.get("name", pid),
                             "text": " ".join(s["text"] for s in segs),
                             "pairs": spelling_pairs(heard, final) if heard else {},
                             "saved": time.strftime("%Y-%m-%d %H:%M")}
    if own:
        save_spellings(data)
    return data


def learn_all_projects():
    data = load_spellings()
    n = 0
    for folder in sorted(PROJECTS_DIR.iterdir()):
        pj = folder / "project.json"
        if folder.is_dir() and pj.exists():
            p = load_json(pj, {})
            if p.get("transcript") and p.get("profile") in SPELL_PROFILES:
                # a reel not learned yet goes to Kokni: Hindi only learns from reels saved with Hindi picked
                learn_project(p, data, keep_place=True, default_place="Kokni")
                n += 1
    data["seeded"] = True
    data["hindi_moved_to_kokni"] = True
    save_spellings(data)
    return n


def spelling_fixes(data):
    """{heard: {'to': spelling, 'n': times corrected, 'kept': times left as heard, 'manual': bool}} that are in use.
    `data` is one language's base. A heard word the user often writes that way themselves is not changed."""
    changed, kept, uses = {}, {}, {}
    for p in data["projects"].values():
        for t in p.get("text", "").split():
            k = _key(t)
            uses[k] = uses.get(k, 0) + 1
    for p in data["projects"].values():
        for k, n in p.get("pairs", {}).items():
            h, f = k.split("\t", 1)
            if h == f.lower():
                kept[h] = kept.get(h, 0) + n
            else:
                changed.setdefault(h, {})
                changed[h][f] = changed[h].get(f, 0) + n
    blocked = set(data.get("blocked_keys", []))
    fixes = {}
    for h, tos in changed.items():
        if h in blocked:
            continue
        to, n = max(tos.items(), key=lambda x: x[1])
        if n > kept.get(h, 0) and 2 * n > uses.get(h, 0):
            fixes[h] = {"to": to, "n": n, "kept": kept.get(h, 0), "manual": False}
    for h, to in data.get("manual", {}).items():
        fixes[h] = {"to": to, "n": 0, "kept": 0, "manual": True}
    return fixes


def _respell(src_core, target):
    if target[:1].islower() and src_core[:1].isupper():
        return target[:1].upper() + target[1:]
    return target


def apply_spellings(segments, fixes):
    """Put the user's spellings into a fresh transcript. Word timings are kept. Returns (segments, words changed)."""
    if not fixes:
        return segments, 0
    longest = max(len(h.split()) for h in fixes)
    changed, out = 0, []
    for seg in segments:
        words = [dict(w) for w in (seg.get("words") or []) if w.get("word", "").strip()]
        if not words:
            words = spread_words(seg["text"], seg["start"], seg["end"])
            for w in words:
                w.pop("estimated", None)
        new, i, hit = [], 0, False
        while i < len(words):
            for size in range(min(longest, len(words) - i), 0, -1):
                group = words[i:i + size]
                key = " ".join(_key(w["word"]) for w in group)
                if key in fixes:
                    first, last = _core(group[0]["word"].strip()), _core(group[-1]["word"].strip())
                    parts = _respell(first[0], fixes[key]["to"]).split()
                    a, b = group[0]["start"], group[-1]["end"]
                    weights = [max(1, len(p)) for p in parts]
                    cur = a
                    for x, p in enumerate(parts):
                        nxt = b if x == len(parts) - 1 else cur + (b - a) * weights[x] / sum(weights)
                        txt = (first[1] if x == 0 else "") + p + (last[2] if x == len(parts) - 1 else "")
                        new.append({"start": round(cur, 3), "end": round(nxt, 3), "word": " " + txt})
                        cur = nxt
                    i += size
                    changed += 1
                    hit = True
                    break
            else:
                new.append(words[i])
                i += 1
        if hit:
            seg = dict(seg, words=new, text=" ".join(w["word"].strip() for w in new))
        out.append(seg)
    return out, changed


# ================================================== Devanagari -> Roman letters
# Whisper sometimes writes a Hindi or Kokni line in Devanagari even though the hint asks for Roman letters.
# Every caption should be in Roman letters, so those words are spelled out: first the way the user spells that
# word in My spellings, then a list of common words, then simple Hinglish rules.
_DEV_RE = re.compile(r"[ऀ-ॿ]")
HINGLISH_WORDS = {
    "है": "hai", "हैं": "hain", "में": "mein", "मैं": "main", "नहीं": "nahi", "नही": "nahi", "हूँ": "hu", "हूं": "hu",
    "हो": "ho", "तो": "to", "क्या": "kya", "कि": "ki", "की": "ki", "के": "ke", "का": "ka", "को": "ko", "से": "se",
    "पे": "pe", "पर": "par", "और": "aur", "भी": "bhi", "यह": "yeh", "ये": "ye", "वो": "wo", "वह": "woh",
    "कुछ": "kuch", "बहुत": "bahut", "अपना": "apna", "अपने": "apne", "अपनी": "apni", "थोड़ा": "thoda",
    "थोड़ी": "thodi", "थोड़े": "thode", "तोड़ा": "thoda", "सा": "sa", "सी": "si", "था": "tha", "थी": "thi", "थे": "the",
    "एक": "ek", "मेरे": "mere", "मेरा": "mera", "मेरी": "meri", "मुझे": "mujhe", "मुझको": "mujhko", "तुम": "tum",
    "आप": "aap", "हम": "hum", "क्यों": "kyu", "क्यूँ": "kyu", "कैसे": "kaise", "कैसा": "kaisa", "जब": "jab",
    "तब": "tab", "अब": "ab", "सब": "sab", "लोग": "log", "बात": "baat", "कर": "kar", "करके": "karke",
    "करना": "karna", "करते": "karte", "करता": "karta", "जाता": "jata", "जाती": "jati", "जाते": "jate",
    "होता": "hota", "होती": "hoti", "होते": "hote", "वक्त": "waqt", "वक़्त": "waqt", "समय": "samay", "लिए": "liye",
    "साथ": "saath", "फिर": "phir", "यार": "yaar", "चलो": "chalo", "अच्छा": "accha", "ना": "na", "हाँ": "haan",
    "हां": "haan", "मतलब": "matlab", "लेकिन": "lekin", "बस": "bas", "ही": "hi", "जो": "jo",
    "वाला": "wala", "वाली": "wali", "वाले": "wale", "रहा": "raha", "रही": "rahi", "रहे": "rahe", "गया": "gaya",
    "गई": "gayi", "दिया": "diya", "लिया": "liya", "कामों": "kaamo", "काम": "kaam", "रिफ्रेश": "refresh",
    "वीडियो": "video", "वीडियोज": "videos", "क्रिएटिव": "creative", "क्रेटिफ": "creative",
}
_R_CONS = dict(DEV_CONS, **{"व": "w", "फ": "ph", "ड़": "d", "ढ़": "dh"})
_R_NUKTA = dict(DEV_NUKTA, **{"ड": "d", "ढ": "dh"})
_R_DIGITS = str.maketrans("०१२३४५६७८९।॥", "0123456789..")


def roman_rules(word):
    """Hinglish spelling of one Devanagari word by rule: 'apna', 'karke', 'gawata'."""
    units, i, n = [], 0, len(word)  # [consonant, vowel, is_inherent]
    while i < n:
        ch = word[i]
        if ch in _R_CONS:
            c = _R_CONS[ch]
            if i + 1 < n and word[i + 1] == "़":
                c = _R_NUKTA.get(ch, c)
                i += 1
            nxt = word[i + 1] if i + 1 < n else ""
            if nxt in DEV_MATRAS:
                units.append([c, DEV_MATRAS[nxt], False])
                i += 1
            elif nxt == "्":
                units.append([c, "", False])
                i += 1
            else:
                units.append([c, "a", True])
        elif ch in DEV_VOWELS:
            units.append(["", DEV_VOWELS[ch], False])
        elif ch in DEV_MATRAS:
            units.append(["", DEV_MATRAS[ch], False])
        elif ch in "ंँ":
            if units:
                units[-1][1] += "N"
            else:
                units.append(["", "N", False])
        elif ch == "ः":
            units.append(["", "h", False])
        elif ch != "़":
            units.append([ch, "", False])
        i += 1
    if not units:
        return ""
    # the inherent 'a' is not said at the end of a word, nor between two sounded syllables (apana -> apna)
    if units[-1][2] and len(units) > 1:
        units[-1][1] = ""
    for k in range(1, len(units) - 1):
        if units[k][2] and units[k - 1][1] and units[k + 1][0] and units[k + 1][1]:
            units[k][1] = ""
    last = len(units) - 1
    out = []
    for k, (c, v, _inh) in enumerate(units):
        nasal = v.endswith("N")
        v = v.rstrip("N")
        if c == "w" and v.startswith(("i", "e")):
            c = "v"
        if k == last:
            v = {"aa": "a", "ee": "i", "oo": "u"}.get(v, v)
        elif k > 0 and v == "aa":
            v = "a"
        elif v == "oo":
            v = "u"
        if nasal:
            nxt = units[k + 1][0] if k < last else ""
            v += "m" if nxt[:1] in ("p", "b") else ("" if k == last and v in ("u", "o") else "n")
        out.append(c + v)
    s = "".join(out)
    return s.replace("ph", "f") if s.endswith("ph") else s


def roman_lookup(profile):
    """{match forms: the user's own most used spelling}, from their Roman-letter transcripts in My spellings."""
    try:
        data = load_spellings()
    except Exception:
        return {}
    counts = {}
    for prof in SPELL_PROFILES:
        weight = 3 if prof == profile else 1  # this language's base counts more
        for p in data["profiles"][prof]["projects"].values():
            for t in p.get("text", "").split():
                w = _core(t)[0]
                if not w or _DEV_RE.search(w) or not w.isascii() or not w.isalpha():
                    continue
                f = match_forms(w)
                if f[1]:
                    counts.setdefault(f, {})
                    counts[f][w.lower()] = counts[f].get(w.lower(), 0) + weight
        for h, to in data["profiles"][prof].get("manual", {}).items():
            if _DEV_RE.search(h) and " " not in h and not _DEV_RE.search(to):
                counts.setdefault(("dev", h), {})[to] = 1000
    return {f: max(c.items(), key=lambda x: x[1])[0] for f, c in counts.items()}


def roman_word(word, lookup):
    w = unicodedata.normalize("NFC", word).translate(_R_DIGITS)
    if not _DEV_RE.search(w):
        return w
    if ("dev", w) in lookup:
        return lookup[("dev", w)]
    f = match_forms(w)
    if f[1] and len(f[1]) > 1 and f in lookup:
        return lookup[f]
    return HINGLISH_WORDS.get(w) or roman_rules(w)


def romanize_text(text, lookup):
    out = []
    for tok in text.split():
        core, pre, post = _core(tok)
        if core and _DEV_RE.search(core):
            out.append(pre.translate(_R_DIGITS) + roman_word(core, lookup) + post.translate(_R_DIGITS))
        else:
            out.append(tok.translate(_R_DIGITS) if _DEV_RE.search(tok) else tok)
    return " ".join(out)


def romanize_segments(segments, profile, lookup=None):
    """Every Devanagari word put into Roman letters, words' timings kept. Returns (segments, lines changed)."""
    if not any(_DEV_RE.search(s.get("text", "")) for s in segments):
        return segments, 0
    lookup = roman_lookup(profile) if lookup is None else lookup
    out, changed = [], 0
    for seg in segments:
        if not _DEV_RE.search(seg.get("text", "")):
            out.append(seg)
            continue
        cap = bool(_DEV_RE.match(seg["text"].strip()[:1]))  # a line that began in Devanagari gets a capital
        text = romanize_text(seg["text"], lookup)
        new = dict(seg, text=text[:1].upper() + text[1:] if cap else text)
        if seg.get("words"):
            words = [dict(w, word=(" " if w.get("word", "").startswith(" ") else "")
                          + romanize_text(w.get("word", ""), lookup)) for w in seg["words"]]
            for w in words:
                if cap and w["word"].strip():
                    w["word"] = w["word"].replace(w["word"].strip(), w["word"].strip()[:1].upper()
                                                  + w["word"].strip()[1:], 1)
                    break
            new["words"] = words
        out.append(new)
        changed += 1
    return out, changed


def spelling_prompt(data, fixes, limit=260):
    """Words for Whisper's hint: the extra words, the user's corrected spellings, then their most used words."""
    seen, words = set(), []

    def push(w):
        w = _core(w)[0]
        if w and w.lower() not in seen and len(w) > 1:
            seen.add(w.lower())
            words.append(w)

    for w in re.split(r"[,\n]+", data.get("extra_words", "")):
        push(w.strip())
    for f in sorted(fixes.values(), key=lambda x: (not x["manual"], -x["n"])):
        for w in f["to"].split():
            push(w)
    docs = {}
    forms = {}
    for p in data["projects"].values():
        for t in set(p.get("text", "").split()):
            c = _core(t)[0]
            if len(c) >= 4 and not c.isdigit():
                docs[c.lower()] = docs.get(c.lower(), 0) + 1
                forms.setdefault(c.lower(), {}).setdefault(c, 0)
                forms[c.lower()][c] += 1
    for k, n in sorted(docs.items(), key=lambda x: -x[1]):
        if n < 2:
            break
        push(max(forms[k].items(), key=lambda x: x[1])[0])
    text = ""
    for w in words:
        if len(text) + len(w) + 2 > limit:
            break
        text = (text + ", " + w) if text else w
    return text


def spellings_panel(profile):
    """View, edit and clear the learning base of one language (Kokni and Hindi each have their own)."""
    whole = load_spellings()
    data = whole["profiles"][profile]
    fixes = spelling_fixes(data)
    n_proj = len(data["projects"])
    with st.expander(f"📖 My {profile} spellings: {n_proj} transcripts saved, {len(fixes)} word fixes",
                     expanded=False):
        st.caption(f"Saved on this laptop only, in {SPELLINGS_FILE.name} in the app folder (never uploaded). "
                   f"Kokni and Hindi each learn separately; this is the {profile} one. Every time you press 'Save "
                   "transcript corrections' or make captions from your script, the final words are saved here. New "
                   f"{profile} transcriptions then use your words as hints, and the fixes below are applied "
                   "automatically.")
        rows = [{"Whisper writes": h, "Change to": f["to"],
                 "Learned from": "you typed it" if f["manual"] else f"{f['n']} correction(s)"}
                for h, f in sorted(fixes.items(), key=lambda x: (not x[1]["manual"], -x[1]["n"], x[0]))]
        st.markdown("**Word fixes** (edit, add a row, or delete a row to stop a fix)")
        ed = st.data_editor(pd.DataFrame(rows, columns=["Whisper writes", "Change to", "Learned from"]),
                            num_rows="dynamic", use_container_width=True, hide_index=True, height=260,
                            disabled=["Learned from"],
                            key=f"spell_ed_{profile}_{zlib.crc32(json.dumps(rows).encode())}")
        extra = st.text_area("Words I always want spelled my way (comma or one per line)",
                             value=data.get("extra_words", ""), height=80, key=f"spell_extra_{profile}",
                             help="These go into Whisper's hint first. Names and religious words are good here, "
                                  "for example: sallallahu alaihi wasallam, radiyallahu anhu, Quran.")
        c1, c2, c3 = st.columns(3)
        if c1.button("Save my spellings", type="primary", key=f"spell_save_{profile}"):
            manual, keep = dict(data.get("manual", {})), set()
            for _, r in ed.iterrows():
                h = "" if pd.isna(r["Whisper writes"]) else " ".join(str(r["Whisper writes"]).split())
                to = "" if pd.isna(r["Change to"]) else " ".join(str(r["Change to"]).split())
                h = " ".join(_key(t) for t in h.split())
                if not h or not to:
                    continue
                keep.add(h)
                if h not in fixes or fixes[h]["to"] != to or fixes[h]["manual"]:
                    manual[h] = to
            blocked = set(data.get("blocked_keys", []))
            for h in fixes:
                if h not in keep:
                    manual.pop(h, None)
                    blocked.add(h)
            data.update(manual=manual, blocked_keys=sorted(blocked - set(manual)), extra_words=extra.strip())
            save_spellings(whole)
            st.success("Saved.")
            st.rerun()
        if c2.button("Learn again from all my projects", key=f"spell_relearn_{profile}",
                     help="Reads the final transcript of every Kokni and Hindi project in the projects folder."):
            n = learn_all_projects()
            st.success(f"Learned from {n} project(s).")
            st.rerun()
        sure = c3.checkbox(f"Yes, forget my {profile} spellings", key=f"spell_sure_{profile}")
        if c3.button(f"Clear {profile} spellings", disabled=not sure, key=f"spell_clear_{profile}"):
            whole["profiles"][profile] = _empty_base()
            save_spellings(whole)
            st.session_state.pop(f"spell_sure_{profile}", None)
            st.rerun()
        hint = spelling_prompt(data, fixes)
        if hint:
            st.caption("Hint words Whisper gets: " + hint)
        if data["projects"]:
            names = sorted(data["projects"].values(), key=lambda p: p.get("saved", ""), reverse=True)
            st.caption("Saved transcripts: " + ", ".join(p["name"] for p in names))
            other = [x for x in SPELL_PROFILES if x != profile][0]
            m1, m2 = st.columns([3, 1])
            pick = m1.multiselect(f"Reels here that are really {other} (they move to the {other} spellings)",
                                  sorted(data["projects"], key=lambda k: data["projects"][k]["name"].lower()),
                                  format_func=lambda k: data["projects"][k]["name"], key=f"spell_mv_{profile}")
            if m2.button(f"Move to {other}", disabled=not pick, key=f"spell_mvgo_{profile}"):
                for k in pick:
                    whole["profiles"][other]["projects"][k] = data["projects"].pop(k)
                save_spellings(whole)
                st.session_state.pop(f"spell_mv_{profile}", None)
                st.rerun()


def render_cut_audio(project_dir: Path, project: dict):
    """Speech-only audio of the reviewed cut: this is what gets transcribed, so timings match the cut."""
    keep = project["keep"]
    stm = [f"[0:a]atrim=start={a:.5f}:end={b:.5f},asetpts=PTS-STARTPTS[a{i}]" for i, (a, b) in enumerate(keep)]
    stm.append("".join(f"[a{i}]" for i in range(len(keep))) + f"concat=n={len(keep)}:v=0:a=1[ac]")
    dn = denoise_filter(project)
    stm.append("[ac]" + (dn + "," if dn else "") + "highpass=f=80,loudnorm=I=-16:TP=-1.5:LRA=11[aout]")
    out = project_dir / "cut_audio_16khz.wav"
    run_graph(["-i", str(project_dir / project["audio_file"])], ";".join(stm),
              ["-map", "[aout]", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", str(out)],
              str(project_dir), project_dir / "graph_audio.txt")
    return out


def translate_to_english(texts, api_key, model):
    import anthropic
    client = anthropic.Anthropic(api_key=api_key)
    prompt = (
        "Translate each line of this spoken Hindi / Hinglish / Kokni video transcript into natural, short, "
        "punchy English suitable for on-screen captions. Keep names and English words as they are. "
        "Return ONLY a JSON array of strings with exactly " + str(len(texts)) + " items, in the same order.\n\n"
        + json.dumps(texts, ensure_ascii=False))
    msg = client.messages.create(model=model, max_tokens=4000, messages=[{"role": "user", "content": prompt}])
    match = re.search(r"\[.*\]", msg.content[0].text, re.DOTALL)
    if not match:
        raise RuntimeError("Translation reply was not a JSON list.")
    result = json.loads(match.group(0))
    if len(result) != len(texts):
        raise RuntimeError(f"Expected {len(texts)} lines back, got {len(result)}. Try again.")
    return [str(x).strip() for x in result]


# ============================================================ project actions
def clean_path(text):
    """Accepts a pasted path in any common form: with quotes, ~, or a file:/// link."""
    t = text.strip().strip('"').strip("'").strip()
    if t.lower().startswith("file:"):
        from urllib.parse import unquote, urlparse
        u = urlparse(t)
        t = unquote(u.path)
        if re.match(r"^/[A-Za-z]:", t):
            t = t[1:]
        if u.netloc and u.netloc != "localhost":
            t = "//" + u.netloc + t
    return os.path.expanduser(t)


def new_project(uploaded, path_text, project_name=""):
    if uploaded is None:
        raw = path_text.strip().strip('"').strip("'").strip()
        if raw.lower().startswith(("http://", "https://")):
            raise RuntimeError("That is a web link. Download the video to this computer first, then paste its "
                               "file path (right-click the file, Copy as path).")
        src = Path(clean_path(path_text))
        if src.is_dir():
            raise RuntimeError(f"That is a folder, not a video file: {src}")
        if not src.is_file():
            raise RuntimeError(f"File not found: {src}\nCheck the path. In File Explorer, right-click the video "
                               "and choose Copy as path, then paste it here.")
        if src.suffix.lower().lstrip(".") not in VIDEO_TYPES + ["mkv", "webm", "avi", "mts", "m2ts", "wmv"]:
            raise RuntimeError(f"Unsupported file type: {src.suffix}")
        try:
            with open(src, "rb") as fh:
                fh.read(1024)
        except OSError as exc:
            raise RuntimeError(f"The file cannot be read ({exc}). Close any app using it, or copy it to a local "
                               "folder first.")
        name = src.name
    else:
        name = uploaded.name
    project_id = datetime.now().strftime("%Y%m%d_%H%M%S") + "_" + uuid.uuid4().hex[:6]
    project_name = (project_name or "").strip() or Path(name).stem
    project_dir = unique_folder(project_name)
    project_dir.mkdir(parents=True, exist_ok=False)
    video_name = safe_name(name)
    dest = project_dir / video_name
    if uploaded is not None:
        uploaded.seek(0)
        with open(dest, "wb") as f:
            shutil.copyfileobj(uploaded, f, 16 * 1024 * 1024)
    else:
        try:
            os.link(src, dest)          # instant on the same drive, no second copy of a large file
        except Exception:
            shutil.copyfile(src, dest)
    project = {"project_id": project_id, "name": project_name,
               "created_at": datetime.now().isoformat(timespec="seconds"),
               "original_filename": name, "video_file": video_name, "status": "Uploaded", "keep_version": 0}
    save_project(project_dir, project)
    return project_dir, project


def prepare_project(project_dir: Path, project: dict):
    video = project_dir / project["video_file"]
    info = probe_video(video)
    if not info["has_audio"]:
        raise RuntimeError("This video has no audio track, so silence cannot be detected.")
    project["video_info"] = info
    project["fps"] = info["fps"] or 30.0
    project["audio_file"] = "audio_16khz.wav"
    project["proxy_file"] = "proxy.mp4"
    extract_audio(video, project_dir / project["audio_file"])
    make_proxy(video, project_dir / project["proxy_file"], project["fps"])
    pinfo = probe_video(project_dir / project["proxy_file"])
    project["proxy_size"] = [pinfo["width"], pinfo["height"]]
    project["status"] = "Ready for draft cut"
    save_project(project_dir, project)


def apply_keep(project_dir: Path, project: dict, new_keep, as_draft=False):
    new_keep = snap_keep(new_keep, project["fps"], project["video_info"].get("duration_seconds"))
    if not new_keep:
        raise RuntimeError("Nothing would be left after this change.")
    if as_draft:
        project["draft_keep"] = new_keep
        project["keep_history"] = []
    else:
        hist = project.setdefault("keep_history", [])
        hist.append(project["keep"])
        del hist[:-30]
    project["keep"] = new_keep
    project["keep_is_full"] = False
    project["keep_version"] = project.get("keep_version", 0) + 1
    if isinstance(project.get("zoom"), dict):
        project["zoom"].pop("overrides", None)
    render_review(project_dir, project)
    project["status"] = "Cut ready – review it"
    save_project(project_dir, project)


def ensure_keep(project_dir: Path, project: dict):
    """Every step can run on its own: with no cut made, the cut is simply the whole video."""
    if project.get("keep"):
        return project["keep"]
    if "proxy_file" not in project:
        return None
    dur = project["video_info"].get("duration_seconds") or 0
    full = snap_keep([(0.0, dur)], project["fps"], dur)
    if not full:
        return None
    project["keep"] = full
    project["keep_is_full"] = True
    project["keep_version"] = project.get("keep_version", 0) + 1
    shutil.copyfile(project_dir / project["proxy_file"], project_dir / "review_cut.mp4")
    save_project(project_dir, project)
    return full


def reset_to_full(project_dir: Path, project: dict):
    project.pop("keep", None)
    project.pop("draft_keep", None)
    project["keep_history"] = []
    ensure_keep(project_dir, project)


NO_PROJECT_MSG = "This project has no preview copy (made with an older version). Import the video again in this section."
FULL_NOTE = "No cut applied: this uses the whole video. You can still remove pauses in Remove pauses."


# ===================================================================== steps
def goto(step_label):
    st.session_state["_goto"] = step_label
    st.rerun()


def step_draft(project_dir, project):
    pid = project["project_id"]
    if "audio_file" not in project:
        st.warning("This project was made with an older version and has no preview copy. "
                   "Create a new project from the Upload step.")
        return
    wav = project_dir / project["audio_file"]
    fps = project["fps"]
    db, dur_a = audio_levels(str(wav), wav.stat().st_mtime)
    duration = project["video_info"].get("duration_seconds") or dur_a
    cs = project.get("cut_settings") or {}
    presets_all = {k: v for k, v in cut_presets().items() if v}  # no "Custom": nothing to fine-tune now
    presets = list(presets_all)
    review = project_dir / "review_cut.mp4"
    has_draft = bool(project.get("keep") and not project.get("keep_is_full") and review.exists())
    with st.expander("Cut pauses", expanded=True):
        ctrl, vid = st.columns([3, 2]) if has_draft else (st.container(), None)
        with ctrl:
            p1, _ = st.columns([2, 3])
            preset = p1.selectbox("Cut style", presets,
                                  index=presets.index(cs["preset"]) if cs.get("preset") in presets else 0,
                                  key=f"preset_{pid}")
            # no fine-tuning: the preset decides; sensitivity as last saved (default -30 dB)
            offset_db = int(cs.get("offset_db", -30))
            min_silence, pad = presets_all[preset]["min_silence"], presets_all[preset]["pad"]
            if not (clean_audio_preset and project.get("audio_clean")):
                dn_old = project.get("denoise") or {"on": False, "level": 12}
                d1, d2, d3 = st.columns([2, 3, 2])
                dn_on = d1.checkbox("Reduce background noise (basic)", value=bool(dn_old.get("on", False)),
                                    key=f"dn_on_{pid}", help="For the best result, clean the audio in Clean audio "
                                                             "first instead.")
                dn_level = d2.slider("Strength (dB of noise removed)", 6, 30, int(dn_old.get("level", 12)),
                                     key=f"dn_lv_{pid}",
                                     help="12 is gentle. Raise it for fan or street noise; too high makes the voice "
                                          "sound watery.")
                dn_new = dict(on=dn_on, level=dn_level)
                if dn_new != project.get("denoise"):
                    project["denoise"] = dn_new
                    save_project(project_dir, project)
                if project.get("keep") and d3.button("Apply to the preview", key=f"dn_apply_{pid}"):
                    with st.spinner("Rendering..."):
                        render_review(project_dir, project)
                    st.rerun()
            raw, thr = compute_keep(db, duration, offset_db, min_silence, pad)
            keep = snap_keep(raw, fps, duration)
            if not keep:
                st.warning("No speech detected in this video.")
                return
            _, kept = _offsets(keep)
            st.caption(f"{duration:.1f} s → {kept:.1f} s · {duration - kept:.1f} s removed · {len(keep)} clips"
                       + (" · making the draft again replaces your current cut" if has_draft else ""))
            c1, c2 = st.columns(2)
            if c1.button("Create draft cut and preview", type="primary", use_container_width=True):
                try:
                    with st.spinner("Rendering the draft preview..."):
                        project["cut_settings"] = dict(preset=preset, offset_db=offset_db, min_silence=min_silence,
                                                       pad=pad, threshold_db=thr)
                        apply_keep(project_dir, project, keep, as_draft=True)
                    st.rerun()
                except Exception as exc:
                    st.error(str(exc))
            if c2.button("Skip: use the whole video", key=f"skipcut_{pid}", use_container_width=True):
                reset_to_full(project_dir, project)
                st.rerun()
        if vid is not None:
            with vid:
                st.caption("Current draft")
                st.video(str(review))


# ---------------------------------------------------------------- remove repeats: timeline + retake finder
def _norm_word(w):
    return re.sub(r"[^\w']", "", str(w).lower(), flags=re.UNICODE)


def review_words_now(project):
    """Spoken words of the current cut, in the cut's own timeline. Words are stored in the original
    video's timeline, so they stay valid after clips are removed (no need to listen again)."""
    keep = project.get("keep") or []
    src = project.get("review_words")
    if not src and project.get("transcript") and project.get("transcript_keep_version") == project.get("keep_version"):
        src = []
        for seg in project["transcript"]:
            for w in seg.get("words") or []:
                if str(w.get("word", "")).strip():
                    src.append({"s": out_to_src(float(w["start"]), keep), "e": out_to_src(float(w["end"]), keep),
                                "w": str(w["word"]).strip()})
    if not src:
        return []
    offs, _ = _offsets(keep)
    out = []
    for w in src:
        mid = (w["s"] + w["e"]) / 2
        for (a, b), o in zip(keep, offs):
            if a <= mid < b:
                out.append({"start": o + max(0.0, w["s"] - a), "end": o + min(b - a, w["e"] - a), "word": w["w"]})
                break
    return out


def listen_for_review(project_dir, project):
    """Quick word transcription of the current cut, saved in the original video's timeline."""
    keep = project["keep"]
    profile = project.get("profile") if project.get("profile") in PROFILES else next(iter(PROFILES))
    wav = render_cut_audio(project_dir, project)
    segs, _info = transcribe(wav, profile, "medium", "Auto (GPU if available)", project.get("custom_prompt", ""),
                             "Profile default", False)
    words = []
    for seg in segs:
        for w in seg.get("words") or []:
            if str(w.get("word", "")).strip():
                words.append({"s": round(out_to_src(float(w["start"]), keep), 3),
                              "e": round(out_to_src(float(w["end"]), keep), 3), "w": str(w["word"]).strip()})
    project["review_words"] = words
    save_project(project_dir, project)


def find_repeats(keep, words):
    """Clip texts, clips that look like a retake of a later clip, and repeats inside the speech
    ("mana hai na thoda mana hai na thoda") as time ranges to cut."""
    from difflib import SequenceMatcher
    offs, total = _offsets(keep)
    clip_words = [[w for w in words if o <= (w["start"] + w["end"]) / 2 < o + (b - a)]
                  for (a, b), o in zip(keep, offs)]
    norm = [[_norm_word(w["word"]) for w in cw if _norm_word(w["word"])] for cw in clip_words]
    retake = {}
    for i, a in enumerate(norm):
        if len(a) < 2:
            continue
        for j in range(i + 1, min(len(norm), i + 4)):
            b = norm[j]
            if len(b) < 2:
                continue
            head = SequenceMatcher(None, a, b[:len(a)]).ratio()
            whole = SequenceMatcher(None, a, b).ratio()
            if head >= 0.7 or whole >= 0.6:
                retake[i] = j
                break
    ranges = []
    flat = [(w, _norm_word(w["word"])) for w in words if _norm_word(w["word"])]
    k = 0
    while k < len(flat):
        hit = None
        for n in range(6, 1, -1):
            if k + 2 * n <= len(flat) and [x[1] for x in flat[k:k + n]] == [x[1] for x in flat[k + n:k + 2 * n]]:
                hit = n
                break
        def clip_of(t):
            return next((i for i, ((a, b), o) in enumerate(zip(keep, offs)) if o <= t < o + (b - a)), None)
        # a repeat that is already a whole retake clip is handled by that clip's tick box
        if hit and clip_of(flat[k][0]["start"]) in retake:
            k += hit
            continue
        if hit:
            ranges.append({"From (s)": round(flat[k][0]["start"], 2), "To (s)": round(flat[k + hit][0]["start"], 2),
                           "Words": " ".join(x[0]["word"] for x in flat[k:k + hit])})
            k += hit
        else:
            k += 1
    return clip_words, retake, ranges


def review_timeline(keep, words, retake, ticked, ranges, view, key):
    """Interactive timeline: clips, words and suggested cuts. Click a clip or drag across a part."""
    import altair as alt
    offs, total = _offsets(keep)
    v0, v1 = view
    span = max(0.5, v1 - v0)
    px_per_s = 1000 / span

    def fit(text, dur):
        n = int(dur * px_per_s / 7)
        return text if len(text) <= n else (text[:max(0, n - 1)] + "…" if n > 3 else "")

    clips = []
    for i, ((a, b), o) in enumerate(zip(keep, offs)):
        said = " ".join(w["word"] for w in words if o <= (w["start"] + w["end"]) / 2 < o + (b - a))
        status = "Retake (suggested)" if i in retake and i in ticked else ("Ticked to remove" if i in ticked else "Clip")
        clips.append({"clip": i + 1, "start": o, "end": o + (b - a), "row": "Clips", "status": status,
                      "label": fit(f"{i + 1} · {said}" if said else str(i + 1), b - a)})
    wrows = [{"start": w["start"], "end": w["end"], "row": "Words", "label": fit(w["word"], w["end"] - w["start"])}
             for w in words if w["end"] > v0 and w["start"] < v1]
    srows = [{"start": r["From (s)"], "end": r["To (s)"], "row": "Repeats", "label": fit(r["Words"], r["To (s)"] - r["From (s)"])}
             for r in ranges]
    x = alt.X("start:Q", title="seconds", scale=alt.Scale(domain=[v0, v1], nice=False))
    y = alt.Y("row:N", title=None, sort=["Clips", "Words", "Repeats"], scale=alt.Scale(domain=["Clips", "Words", "Repeats"]))
    brush = alt.selection_interval(encodings=["x"], name="brush")
    pick = alt.selection_point(fields=["clip"], name="pick", on="click", clear="dblclick")
    colours = alt.Scale(domain=["Clip", "Retake (suggested)", "Ticked to remove"], range=["#8a8f98", "#e5534b", "#c9771f"])
    clip_rect = (alt.Chart(alt.Data(values=clips)).mark_rect(cornerRadius=3, stroke="white", strokeWidth=1.5)
                 .encode(x=x, x2="end:Q", y=y, color=alt.Color("status:N", scale=colours, legend=alt.Legend(orient="top", title=None)),
                         opacity=alt.condition(pick, alt.value(1.0), alt.value(0.75)),
                         tooltip=[alt.Tooltip("clip:O", title="Clip"), alt.Tooltip("start:Q", format=".2f", title="Starts (s)"),
                                  alt.Tooltip("label:N", title="Said")])
                 .add_params(brush, pick))
    clip_txt = alt.Chart(alt.Data(values=clips)).mark_text(align="left", dx=4, color="white", fontSize=11).encode(
        x=x, y=y, text="label:N")
    layers = [clip_rect, clip_txt]
    if wrows:
        layers.append(alt.Chart(alt.Data(values=wrows)).mark_rect(cornerRadius=2, color="#3b6ea8", stroke="white", strokeWidth=1)
                      .encode(x=x, x2="end:Q", y=y))
        layers.append(alt.Chart(alt.Data(values=wrows)).mark_text(align="left", dx=2, color="white", fontSize=10)
                      .encode(x=x, y=y, text="label:N"))
    if srows:
        layers.append(alt.Chart(alt.Data(values=srows)).mark_rect(cornerRadius=2, color="#e5534b", opacity=0.85)
                      .encode(x=x, x2="end:Q", y=y))
        layers.append(alt.Chart(alt.Data(values=srows)).mark_text(align="left", dx=3, color="white", fontSize=10)
                      .encode(x=x, y=y, text="label:N"))
    chart = alt.layer(*layers).properties(height=170, width="container").configure_view(strokeWidth=0)
    return st.altair_chart(chart, width="stretch", height=230, on_select="rerun", selection_mode=["brush", "pick"],
                           key=key)


def _selection_range(event):
    try:
        sel = event.selection if hasattr(event, "selection") else event["selection"]
        brush = sel.get("brush") or {}
        for v in brush.values():
            if isinstance(v, (list, tuple)) and len(v) == 2:
                return float(min(v)), float(max(v))
    except Exception:
        pass
    return None


def _selection_clip(event):
    try:
        sel = event.selection if hasattr(event, "selection") else event["selection"]
        pts = sel.get("pick") or []
        if pts:
            return int(pts[0]["clip"]) - 1
    except Exception:
        pass
    return None


# ---------------------------------------------------------------- cut player: mark start / end while watching
CUT_PLAYER_CSS = """
.cp{font-family:var(--st-font, sans-serif);color:var(--st-text-color, inherit)}
.cp video{width:auto;max-width:100%;max-height:50vh;margin:0 auto;border-radius:8px;background:#000;display:block}
.cp .row{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-top:8px}
.cp button{font:inherit;font-size:14px;padding:6px 12px;border-radius:8px;cursor:pointer;
  border:1px solid rgba(128,128,128,.45);background:transparent;color:inherit}
.cp button:hover{border-color:var(--st-primary-color, #ff4b4b)}
.cp button.mk{flex:1;font-weight:600}
.cp button.on{border-color:var(--st-primary-color, #ff4b4b);color:var(--st-primary-color, #ff4b4b)}
.cp button.go{background:var(--st-primary-color, #ff4b4b);border-color:var(--st-primary-color, #ff4b4b);color:#fff;flex:1}
.cp .t{font-variant-numeric:tabular-nums;opacity:.8;margin-left:auto}
.cp .sel{margin-top:8px;font-size:14px;opacity:.9}
"""

CUT_PLAYER_JS = """
export default function(component) {
  const { data, parentElement, setTriggerValue } = component;
  let root = parentElement.querySelector('.cp');
  if (!root) {
    root = document.createElement('div');
    root.className = 'cp';
    root.innerHTML = `
      <video controls playsinline preload="auto"></video>
      <div class="row">
        <button data-a="back" title="Back 0.1 s">−0.1 s</button>
        <button data-a="fwd" title="Forward 0.1 s">+0.1 s</button>
        <span class="t">0.00 s</span>
      </div>
      <div class="row">
        <button data-a="in" class="mk">⟦ Mark start</button>
        <button data-a="out" class="mk">Mark end ⟧</button>
      </div>
      <div class="sel">Play the video, pause where the unwanted part starts and click <b>Mark start</b>, then where it ends and click <b>Mark end</b>.</div>
      <div class="row">
        <button data-a="hear">▶ Hear it without this part</button>
        <button data-a="clear">Clear</button>
      </div>
      <div class="row"><button data-a="cut" class="go">✂ Remove this part</button></div>`;
    parentElement.appendChild(root);
    root.st = { a: null, b: null, src: null, start: null, hear: false };
    const v = root.querySelector('video');
    const st = root.st;
    const fmt = (x) => x.toFixed(2) + ' s';
    const show = () => {
      root.querySelector('[data-a=in]').classList.toggle('on', st.a !== null);
      root.querySelector('[data-a=out]').classList.toggle('on', st.b !== null);
      const sel = root.querySelector('.sel');
      if (st.a !== null && st.b !== null) {
        sel.innerHTML = `Cut <b>${fmt(st.a)} → ${fmt(st.b)}</b> (${(st.b - st.a).toFixed(2)} s). Click <b>Hear it</b> to check, then <b>Remove this part</b>.`;
      } else if (st.a !== null) {
        sel.innerHTML = `Start marked at <b>${fmt(st.a)}</b>. Now play on and click <b>Mark end</b> where the unwanted part ends.`;
      } else if (st.b !== null) {
        sel.innerHTML = `End marked at <b>${fmt(st.b)}</b>. Now go back and click <b>Mark start</b>.`;
      }
    };
    root.show = show;
    v.addEventListener('seeked', () => { root.querySelector('.t').textContent = fmt(v.currentTime); });
    v.addEventListener('timeupdate', () => {
      root.querySelector('.t').textContent = fmt(v.currentTime);
      if (st.hear && st.a !== null && st.b !== null) {
        if (v.currentTime >= st.a && v.currentTime < st.b) v.currentTime = st.b;
        else if (v.currentTime >= st.b + 2) { v.pause(); st.hear = false; }
      }
    });
    root.querySelectorAll('button').forEach((btn) => btn.addEventListener('click', () => {
      const a = btn.dataset.a;
      const t = Math.round(v.currentTime * 100) / 100;
      if (a === 'back') v.currentTime = Math.max(0, v.currentTime - 0.1);
      if (a === 'fwd') v.currentTime = Math.min(v.duration || 1e9, v.currentTime + 0.1);
      if (a === 'in') { st.a = t; if (st.b !== null && st.b <= st.a) st.b = null; }
      if (a === 'out') { st.b = t; if (st.a !== null && st.a >= st.b) st.a = null; }
      if (a === 'clear') { st.a = null; st.b = null;
        root.querySelector('.sel').innerHTML = 'Marks cleared. Mark a new start and end.'; }
      if (a === 'hear') {
        if (st.a === null || st.b === null) { root.querySelector('.sel').innerHTML = 'Mark a start and an end first.'; return; }
        st.hear = true; v.currentTime = Math.max(0, st.a - 2); v.play();
      }
      if (a === 'cut') {
        if (st.a === null || st.b === null || st.b - st.a < 0.04) {
          root.querySelector('.sel').innerHTML = 'Mark a start and an end first (end after start).'; return;
        }
        root.querySelector('.sel').innerHTML = 'Removing and rendering the new preview...';
        setTriggerValue('cut', { a: st.a, b: st.b });
        return;
      }
      if (a === 'in' || a === 'out') { v.pause(); show(); }
    }));
  }
  const v = root.querySelector('video');
  if (root.st.src !== data.id) {
    root.st.src = data.id; root.st.a = null; root.st.b = null; root.st.start = null;
    root.querySelectorAll('.mk').forEach((b) => b.classList.remove('on'));
    root.querySelector('.sel').innerHTML = 'Play the video, pause where the unwanted part starts and click <b>Mark start</b>, then where it ends and click <b>Mark end</b>.';
    v.src = data.src;
  }
  if (root.st.start !== data.start) {
    root.st.start = data.start;
    const seek = () => { try { v.currentTime = data.start || 0; } catch (e) {} };
    if (v.readyState >= 1) seek(); else v.addEventListener('loadedmetadata', seek, { once: true });
  }
}
"""


@st.cache_resource
def _cut_player_component():
    return st.components.v2.component("reelstudio_cut_player", html="", css=CUT_PLAYER_CSS, js=CUT_PLAYER_JS)


@st.cache_data(max_entries=4, show_spinner=False)
def _video_data_url(path_str, mtime):
    return "data:video/mp4;base64," + base64.b64encode(Path(path_str).read_bytes()).decode("ascii")


def cut_player(video_path, start, key):
    """Video player with Mark start / Mark end. Returns (a, b) seconds when the user clicks Remove."""
    p = Path(video_path)
    mtime = p.stat().st_mtime
    res = _cut_player_component()(data={"src": _video_data_url(str(p), mtime), "id": f"{p.name}:{mtime}",
                                        "start": float(start)},
                                  key=key, on_cut_change=lambda: None)
    cut = getattr(res, "cut", None)
    if isinstance(cut, dict) and cut.get("b") is not None and cut.get("a") is not None and cut["b"] > cut["a"]:
        return float(cut["a"]), float(cut["b"])
    return None


def step_review(project_dir, project):
    pid = project["project_id"]
    keep = ensure_keep(project_dir, project)
    if not keep:
        st.info(NO_PROJECT_MSG)
        return
    offs, total = _offsets(keep)
    dur = project["video_info"].get("duration_seconds") or total
    review = project_dir / "review_cut.mp4"
    if not review.exists():
        with st.spinner("Rendering the preview..."):
            render_review(project_dir, project)
    kv = project.get("keep_version", 0)
    jump_key = f"jump_{pid}_{kv}"

    words = review_words_now(project)
    clip_words, retake, ranges = find_repeats(keep, words)

    with st.expander("Find and remove repeats", expanded=True):
    # ---- find repeats (listen once; words are reused after every cut)
        a, b = st.columns([3, 1])
        if words:
            n_sugg = len(retake) + len(ranges)
            a.caption(f"{len(keep)} clips · {total:.1f}s (original {dur:.1f}s) · "
                      + (f"**{n_sugg} likely repeat(s) found**: pre-ticked below." if n_sugg else "No repeats found."))
        else:
            a.caption(f"{len(keep)} clips · {total:.1f}s (original {dur:.1f}s)")
        if b.button("🔎 Find repeats" if not project.get("review_words") else "🔎 Listen again", key=f"listen_{pid}",
                    type="primary" if not words else "secondary", use_container_width=True):
            try:
                with st.spinner("Listening to the cut..."):
                    listen_for_review(project_dir, project)
                st.rerun()
            except Exception as exc:
                st.error(str(exc))

        ticked_default = set(retake)

        left, right = st.columns([5, 7])
        with left:
            st.markdown("**Watch and mark a part to cut**")
            marked = cut_player(review, st.session_state.get(jump_key, 0.0), key=f"cutplayer_{pid}")
            if marked:
                try:
                    with st.spinner(f"Removing {marked[0]:.2f}–{marked[1]:.2f} s and rendering..."):
                        apply_keep(project_dir, project, remove_output_ranges(keep, [marked]))
                    st.session_state[f"jump_{pid}_{kv + 1}"] = float(max(0.0, marked[0] - 1.0))
                    st.rerun()
                except Exception as exc:
                    st.error(str(exc))
            b1, b2 = st.columns(2)
            if b1.button("Undo last change", disabled=not project.get("keep_history")):
                project["keep"] = project["keep_history"].pop()
                project["keep_version"] = kv + 1
                with st.spinner("Rendering..."):
                    render_review(project_dir, project)
                save_project(project_dir, project)
                st.rerun()
            if b2.button("Reset to draft", disabled=not project.get("draft_keep")):
                project["keep"] = project["draft_keep"]
                project["keep_history"] = []
                project["keep_version"] = kv + 1
                with st.spinner("Rendering..."):
                    render_review(project_dir, project)
                save_project(project_dir, project)
                st.rerun()
        with right:
            st.markdown("**Clips**: tick the ones to remove (suggested retakes are already ticked)")
            rows = []
            for i, (a_, b_) in enumerate(keep):
                note = f"⚠ retake of clip {retake[i] + 1}" if i in retake else ""
                rows.append({"Remove": i in ticked_default, "Clip": i + 1, "Starts (s)": round(offs[i], 2),
                             "Length (s)": round(b_ - a_, 2),
                             "What was said": " ".join(w["word"] for w in clip_words[i]) if words else "(click Find repeats)",
                             "Note": note})
            clips_df = st.data_editor(
                pd.DataFrame(rows), hide_index=True, use_container_width=True, height=35 * (len(rows) + 1) + 20,
                disabled=["Clip", "Starts (s)", "Length (s)", "What was said", "Note"], key=f"clips_{pid}_{kv}",
                column_config={"Remove": st.column_config.CheckboxColumn(width="small"),
                               "Clip": st.column_config.NumberColumn(width="small"),
                               "Starts (s)": st.column_config.NumberColumn(format="%.2f", width="small"),
                               "Length (s)": st.column_config.NumberColumn(format="%.2f", width="small"),
                               "What was said": st.column_config.TextColumn(width="large")})
            if st.button("Remove ticked clips", type="primary"):
                drop = {int(r["Clip"]) - 1 for _, r in clips_df.iterrows() if r["Remove"]}
                if not drop:
                    st.warning("Tick at least one clip.")
                else:
                    try:
                        with st.spinner("Applying and rendering..."):
                            apply_keep(project_dir, project, [k for i, k in enumerate(keep) if i not in drop])
                        st.rerun()
                    except Exception as exc:
                        st.error(str(exc))
            st.markdown("**Repeated words inside a clip**" + (" (found automatically, untick any you want to keep)"
                                                              if ranges else ""))
            rdf = pd.DataFrame([{"Remove": True, **r} for r in ranges] or [],
                               columns=["Remove", "From (s)", "To (s)", "Words"])
            st.caption("You can also add your own rows: From and To are seconds in the player.")
            ranges_df = st.data_editor(rdf, num_rows="dynamic", hide_index=True, use_container_width=True,
                                       height=35 * (max(len(rdf), 1) + 2) + 3, key=f"ranges_{pid}_{kv}",
                                       column_config={"Remove": st.column_config.CheckboxColumn(width="small", default=True),
                                                      "From (s)": st.column_config.NumberColumn(format="%.2f", step=0.05),
                                                      "To (s)": st.column_config.NumberColumn(format="%.2f", step=0.05),
                                                      "Words": st.column_config.TextColumn(width="large")})
            if st.button("Remove these parts"):
                sel = []
                for _, r in ranges_df.iterrows():
                    if (r.get("Remove") is not False and pd.notna(r["From (s)"]) and pd.notna(r["To (s)"])
                            and r["To (s)"] > r["From (s)"]):
                        sel.append((float(r["From (s)"]), float(r["To (s)"])))
                if not sel:
                    st.warning("Add or tick at least one row with To greater than From.")
                else:
                    try:
                        with st.spinner("Applying and rendering..."):
                            apply_keep(project_dir, project, remove_output_ranges(keep, sel))
                        st.rerun()
                    except Exception as exc:
                        st.error(str(exc))


def step_transcript(project_dir, project):
    pid = project["project_id"]
    keep = ensure_keep(project_dir, project)
    if not keep:
        st.info(NO_PROJECT_MSG)
        return
    stale = project.get("transcript") and project.get("transcript_keep_version") != project.get("keep_version")
    if stale:
        st.warning("You changed the cut after transcribing. The transcript below no longer matches the video. "
                   "Run the transcription again.")
    sources = ["Transcribe the video", "Use my script (.txt file or paste)"]
    src_col, prof_col = st.columns([3, 2])
    source = src_col.radio("Where should the caption words come from?", sources, horizontal=True,
                           index=1 if project.get("text_source") == "script" else 0, key=f"tsrc_{pid}",
                           help="With your script, the captions use your exact words. The app still listens to the "
                                "audio, only to find when each word is spoken.")
    prof_names = list(PROFILES)
    profile = prof_col.radio("Language", prof_names, horizontal=True, key=f"tprof_{pid}",
                             index=prof_names.index(project.get("profile")) if project.get("profile") in PROFILES
                             else prof_names.index("Kokni"),
                             help="\n\n".join(f"**{k}**: {v['description']}" for k, v in PROFILES.items()))
    # fixed: medium model on the GPU, language from the profile, no VAD (silence is already removed)
    model_size, device_choice, language_choice, use_vad = "medium", "Auto (GPU if available)", "Profile default", False
    custom_prompt = project.get("custom_prompt", "")
    spell = load_spellings()
    if not spell.get("seeded"):  # first time: learn from every project already made
        try:
            n = learn_all_projects()
            st.toast(f"Learned your spellings from {n} earlier project(s).")
        except Exception as exc:
            st.warning(f"Could not read the earlier projects for spellings: {exc}")
        spell = load_spellings()
    base = spell["profiles"].get(profile)
    fixes = spelling_fixes(base) if base else {}
    vocab = spelling_prompt(base, fixes) if base else ""
    if base:
        spellings_panel(profile)
    if st.session_state.get("spell_msg"):
        st.success(st.session_state.pop("spell_msg"))
    use_script = source == sources[1]
    script_text = ""
    if use_script:
        skey = f"script_{pid}"
        if skey not in st.session_state:
            st.session_state[skey] = project.get("script_text", "")
        up = st.file_uploader("Script file (.txt)", type=["txt"], key=f"script_file_{pid}")
        if up is not None and st.session_state.get(f"script_file_id_{pid}") != up.file_id:
            st.session_state[f"script_file_id_{pid}"] = up.file_id
            st.session_state[skey] = read_script_file(up.getvalue())
        script_text = st.text_area("Script (you can also paste or edit it here)", height=180, key=skey,
                                   help="Hindi, Marathi or Kokni, in Devanagari or Roman letters. Each line of the "
                                        "script becomes one caption line, then it is split into short captions "
                                        "using 'Words per caption'.")
        st.caption("Only include what is spoken in the video (in the same order). Notes or headings that are not "
                   "spoken will show up as lines marked ⚠ check.")
    bt1, bt2 = st.columns(2)
    if use_script and bt1.button("Make captions from my script", type="primary"):
        if not script_text.strip():
            st.error("Add your script first: choose a .txt file or paste the text.")
        else:
            try:
                heard_key = [project.get("keep_version", 0), profile, model_size, language_choice, use_vad,
                             custom_prompt]
                heard = project.get("script_heard") if project.get("script_heard_key") == heard_key else None
                info = project.get("script_heard_info") or {}
                if heard is None:
                    with st.spinner("Listening to the audio to find when each word is spoken..."):
                        wav = render_cut_audio(project_dir, project)
                        heard, info = transcribe(wav, profile, model_size, device_choice, custom_prompt,
                                                 language_choice, use_vad, vocab=vocab)
                _, total = _offsets(keep)
                segments, stats = align_script(script_text, heard, total)
                project.update(profile=profile, custom_prompt=custom_prompt, transcript=segments,
                               transcript_info={**info, "script": stats}, text_source="script",
                               script_text=script_text, script_heard=heard, script_heard_key=heard_key,
                               script_heard_info=info, transcript_keep_version=project.get("keep_version", 0),
                               status="Captions from script – review required")
                project.pop("english_segments", None)
                project.pop("transcript_raw", None)
                save_project(project_dir, project)
                learn_project(project)  # the script's spellings go into My spellings
                write_text_exports(project_dir, segments)
                st.rerun()
            except Exception as exc:
                st.error(str(exc))
    if not use_script and bt1.button("Transcribe the video", type="primary"):
        try:
            with st.spinner("Preparing audio and transcribing..."):
                wav = render_cut_audio(project_dir, project)
                raw, info = transcribe(wav, profile, model_size, device_choice, custom_prompt,
                                       language_choice, use_vad, vocab=vocab)
            segments, n_fixed = apply_spellings(raw, fixes)
            segments, n_roman = romanize_segments(segments, profile)  # any Devanagari line -> Roman letters
            info["spelling_fixes"], info["romanized_lines"] = n_fixed, n_roman
            project.update(profile=profile, custom_prompt=custom_prompt, transcript=segments, transcript_raw=raw,
                           transcript_info=info, transcript_keep_version=project.get("keep_version", 0),
                           text_source="transcribe", status="Transcribed – review required")
            project.pop("english_segments", None)
            save_project(project_dir, project)
            write_text_exports(project_dir, segments)
            st.rerun()
        except Exception as exc:
            st.error(str(exc))
    if not use_script and bt2.button("Quick test: first 25 seconds only"):
        try:
            with st.spinner("Testing the first 25 seconds..."):
                wav = render_cut_audio(project_dir, project)
                t_segs, t_info = transcribe(wav, profile, model_size, device_choice, custom_prompt,
                                            language_choice, use_vad, max_chunks=1, vocab=vocab)
                t_segs, _n = apply_spellings(t_segs, fixes)
                t_segs, _n = romanize_segments(t_segs, profile)
            st.session_state[f"ttest_{pid}"] = {"lang": t_info.get("detected_language"),
                                                "device": t_info.get("device_used"),
                                                "lines": [s["text"] for s in t_segs]}
        except Exception as exc:
            st.error(str(exc))
    tt = st.session_state.get(f"ttest_{pid}")
    if tt:
        st.caption(f"Quick test result (language {tt['lang']}). If it looks right, transcribe the whole video.")
        st.code("\n".join(tt["lines"]) or "(nothing recognised)", language="text")
    segs = project.get("transcript")
    if not segs:
        return
    info = project.get("transcript_info") or {}
    if info.get("fallback_reason"):
        st.warning("GPU was skipped: " + info["fallback_reason"])
    sc = info.get("script")
    low_n = sum(1 for x in segs if x.get("low"))
    if sc:
        found = sc["matched"] / max(1, sc["script_words"])
        msg = (f"Captions use your script. {sc['matched']} of {sc['script_words']} script words were found in the "
               "audio and timed exactly; the rest are timed by estimate between them.")
        if found < 0.5:
            st.warning(msg + " That is low: check that this script belongs to this video. If the words are right, "
                       "try the other language (Marathi or Hindi) in Timing settings and make the captions again.")
        else:
            st.success(msg)
        if low_n:
            st.warning(f"{low_n} line(s) could not be found in the audio (marked in the Check column). Watch them "
                       "and fix the times, or remove lines that are not spoken.")
    if info.get("spelling_fixes") and not sc:
        st.info(f"{info['spelling_fixes']} word(s) were changed to your spellings (from My spellings).")
    if not sc and low_n:
        st.warning(f"{low_n} line(s) look unreliable (marked in the Check column). Listen to them and correct the "
                   "text, or pick another language (Kokni / Hindi / English) and transcribe again.")
    _, total = _offsets(keep)
    if segs and total - segs[-1]["end"] > 3:
        st.warning(f"The transcript ends {total - segs[-1]['end']:.1f}s before the video does.")
    review = project_dir / "review_cut.mp4"
    vcol, ecol = st.columns([1, 2])
    with vcol:
        if review.exists():
            vtt = project_dir / "preview_subtitles.vtt"
            write_vtt(make_cues(caption_segments(project)), vtt)
            st.video(str(review), subtitles={"Subtitles": str(vtt)})
            st.caption("Press CC in the player if subtitles do not show.")
    with ecol:
        st.markdown("**Transcript editor** (times are in the cut video)")
        rows = [{"Start (sec)": s["start"], "End (sec)": s["end"], "Text": s["text"],
                 "Check": "⚠ check" if s.get("low") else ""} for s in segs]
        edited = st.data_editor(
            pd.DataFrame(rows), use_container_width=True, num_rows="dynamic", height=300, disabled=["Check"],
            column_config={"Start (sec)": st.column_config.NumberColumn(format="%.3f", min_value=0.0),
                           "End (sec)": st.column_config.NumberColumn(format="%.3f", min_value=0.0),
                           "Text": st.column_config.TextColumn(width="large")},
            key=f"editor_{pid}_{project.get('transcript_keep_version')}_"
                f"{zlib.crc32(json.dumps([[s['start'], s['text']] for s in segs]).encode('utf-8'))}")
        if any(_DEV_RE.search(s.get("text", "")) for s in segs) and st.button(
                "Change Devanagari lines to Roman letters",
                help="Spells out every Devanagari word in Roman letters, using your spellings from My spellings "
                     "where it knows the word. Check the changed lines, then save."):
            fixed, n_roman = romanize_segments(segs, project.get("profile", "Hindi"))
            project["transcript"] = fixed
            project.pop("english_segments", None)
            save_project(project_dir, project)
            write_text_exports(project_dir, fixed)
            st.session_state["spell_msg"] = f"{n_roman} line(s) changed to Roman letters. Check them, then save."
            st.rerun()
        if st.button("Save transcript corrections", type="primary"):
            cleaned = rebuild_segments(edited, segs)
            project["transcript"] = cleaned
            project.pop("english_segments", None)
            save_project(project_dir, project)
            write_text_exports(project_dir, cleaned)
            try:
                learn_project(project)
                st.session_state["spell_msg"] = "Saved, and your spellings were added to My spellings."
            except Exception as exc:
                st.warning(f"Saved, but My spellings could not be updated: {exc}")
            st.rerun()
    d1, d2 = st.columns(2)
    for col, fname in ((d1, "transcript.srt"), (d2, "transcript.txt")):
        p = project_dir / fname
        if p.exists():
            col.download_button(f"Download {fname.split('.')[-1].upper()}", p.read_bytes(), file_name=fname)



def go_next(label, idx):
    st.button(label, type="primary", key=f"next_{idx}", on_click=lambda: st.session_state.update(_goto=STEPS[idx]))


def render_setup(project_dir, project):
    keep = ensure_keep(project_dir, project)
    if not keep:
        st.info(NO_PROJECT_MSG)
        return None
    zoom_cfg = project.get("zoom") or {}
    plan = zoom_plan(keep, zoom_cfg)
    return keep, [], 0.5, 0.5


def ratios_for(project):
    info = project.get("video_info") or {}
    w, h = info.get("width"), info.get("height")
    out = {}
    if w and h:
        out[f"Same as original ({w // 2 * 2}x{h // 2 * 2})"] = (w // 2 * 2, h // 2 * 2)
    out.update(RATIOS)
    return out


def shared_format(project):
    """The aspect ratio and framing chosen once; used by the captions preview, the title preview and every export."""
    R = ratios_for(project)
    saved = project.get("format") or {}
    ratio_label = saved.get("ratio") if saved.get("ratio") in R else list(R)[0]
    fit_label = saved.get("fit") if saved.get("fit") in FITS else list(FITS)[0]
    return R[ratio_label], FITS[fit_label]


def format_choice(project_dir, project, key, show=True):
    """Aspect ratio / framing selectors that remember the choice for the whole project."""
    pid = project["project_id"]
    R = ratios_for(project)
    saved = project.get("format") or {}
    ratio_label = saved.get("ratio") if saved.get("ratio") in R else list(R)[0]
    fit_label = saved.get("fit") if saved.get("fit") in FITS else list(FITS)[0]
    if show:
        a, b = st.columns(2)
        ratio_label = a.selectbox("Aspect ratio", list(R), index=list(R).index(ratio_label), key=f"{key}_ratio_{pid}")
        fit_label = b.selectbox("Framing", list(FITS), index=list(FITS).index(fit_label), key=f"{key}_fit_{pid}")
        new = {"ratio": ratio_label, "fit": fit_label}
        if new != project.get("format"):
            project["format"] = new
            save_project(project_dir, project)
    return R[ratio_label], FITS[fit_label]


def font_picker(label, current, key):
    font_index = installed_fonts(st.session_state.get("font_refresh", 0))
    font_list = sorted(font_index.keys(), key=str.lower) or FONT_CHOICES
    default_font = current if current in font_list else ("Arial" if "Arial" in font_list else font_list[0])
    return st.selectbox(label, font_list, index=font_list.index(default_font), key=key)


def translation_panel(project_dir, project):
    pid = project["project_id"]
    if not project.get("transcript") or project.get("profile") == "English":
        return
    st.markdown("**English subtitles**")
    use_en = st.checkbox("Use English subtitles instead of the original", value=project.get("caption_source") == "english",
                         key=f"use_en_{pid}")
    new_src = "english" if use_en else "original"
    if project.get("caption_source") != new_src:
        project["caption_source"] = new_src
        save_project(project_dir, project)
        st.rerun()
    if not use_en:
        return
    method = st.radio("Translate with", ["Whisper on this laptop (free, no key)", "Claude (needs an API key)"],
                      key=f"tr_method_{pid}", horizontal=True)
    if method.startswith("Whisper"):
        model_size = st.selectbox("Model", WHISPER_MODELS, index=WHISPER_MODELS.index("medium"), key=f"tr_model_{pid}")
        if st.button("Create English subtitles", type="primary", key=f"tr_go_{pid}"):
            try:
                with st.spinner("Translating from the audio. This takes a few minutes..."):
                    wav = render_cut_audio(project_dir, project)
                    segs, _info = transcribe(wav, project.get("profile") or list(PROFILES)[0], model_size,
                                             "Auto (GPU if available)", project.get("custom_prompt", ""),
                                             "Profile default", True, task="translate")
                    project["english_segments"] = segs
                    save_project(project_dir, project)
                st.rerun()
            except Exception as exc:
                st.error(str(exc))
    else:
        api_key = st.text_input("Anthropic API key", type="password", value=os.environ.get("ANTHROPIC_API_KEY", ""),
                                help="Used only for this call. Never saved to the project.", key=f"tr_key_{pid}")
        tmodel = st.text_input("Translation model", value="claude-sonnet-5-5", key=f"tr_cm_{pid}")
        if st.button("Translate with Claude", disabled=not api_key, key=f"tr_cgo_{pid}"):
            try:
                with st.spinner("Translating..."):
                    english = translate_to_english([x["text"] for x in project["transcript"]], api_key, tmodel)
                    project["english_segments"] = [
                        {"start": x["start"], "end": x["end"], "text": en, "words": spread_words(en, x["start"], x["end"])}
                        for x, en in zip(project["transcript"], english)]
                    save_project(project_dir, project)
                st.rerun()
            except Exception as exc:
                st.error(str(exc))
    eng = project.get("english_segments")
    if not eng:
        st.warning("Create the English subtitles first. Until then, captions use the original transcript.")
        return
    rows = [{"Start": e["start"], "End": e["end"], "English": e["text"]} for e in eng]
    ed = st.data_editor(pd.DataFrame(rows), use_container_width=True, hide_index=True, disabled=["Start", "End"],
                        key=f"en_{pid}_{len(eng)}")
    if st.button("Save English edits", key=f"en_save_{pid}"):
        for e, txt in zip(eng, ed["English"]):
            txt = str(txt).strip()
            if txt != e["text"]:
                e["text"], e["words"] = txt, spread_words(txt, e["start"], e["end"])
        save_project(project_dir, project)
        st.success("English subtitles saved.")
        st.rerun()


def step_captions(project_dir, project):
    pid = project["project_id"]
    setup = render_setup(project_dir, project)
    if not setup:
        return None
    keep, plan, zfx, zfy = setup
    if project.get("transcript") and project.get("transcript_keep_version") != project.get("keep_version"):
        st.warning("The cut changed after the transcript was made. Transcribe again so captions line up.")
    sv = {**DEFAULT_STYLE, **(project.get("style") or {})}
    with st.expander("Text", expanded=True):
        show_subs = st.checkbox("Burn subtitles into the export", value=sv["show"], key=f"m3_show_{pid}")
        font_pick = font_picker("Font (type to search installed fonts)", sv["font"], f"m3_font_{pid}")
        if st.button("Refresh fonts", key=f"m3_fontrefresh_{pid}",
                     help="Click after installing a new font, then pick it from the list."):
            st.session_state["font_refresh"] = st.session_state.get("font_refresh", 0) + 1
            st.rerun()
        size = st.slider("Size", 20, 140, int(sv["size"]), key=f"m3_size_{pid}")
        ga, gb = st.columns(2)
        bold = ga.checkbox("Bold", value=sv["bold"], key=f"m3_bold_{pid}")
        upper = gb.checkbox("UPPERCASE", value=sv["upper"], key=f"m3_upper_{pid}")
        mw = st.slider("Max words per subtitle", 2, 8, int(sv["max_words"]), key=f"m3_mw_{pid}")
    with st.expander("Colours and outline"):
        ca, cb = st.columns(2)
        color = ca.color_picker("Text colour", sv["color"], key=f"m3_color_{pid}")
        ocolor = cb.color_picker("Outline colour", sv["outline_color"], key=f"m3_ocolor_{pid}")
        outline = st.slider("Outline thickness", 0, 10, int(sv["outline"]), key=f"m3_outline_{pid}")
        box = st.checkbox("Background box", value=sv["box"], key=f"m3_box_{pid}")
        if box:
            ba, bb = st.columns(2)
            bcolor = ba.color_picker("Box colour", sv["box_color"], key=f"m3_bcolor_{pid}")
            bop = bb.slider("Box opacity %", 0, 100, int(sv["box_opacity"]), key=f"m3_bop_{pid}")
        else:
            bcolor, bop = sv["box_color"], sv["box_opacity"]
    with st.expander("The word being spoken", expanded=True):
        names = list(HOT_STYLES)
        hot = HOT_STYLES[st.radio("How it stands out", names, horizontal=True, key=f"m3_hot_{pid}",
                                  index=next((i for i, n in enumerate(names) if HOT_STYLES[n] == sv["hot"]), 1))]
        hot_color = sv["hot_color"]
        if hot != "none":
            shades = list(HOT_COLOURS) + ["My own"]
            pick = st.radio("Highlight colour", shades, horizontal=True, key=f"m3_hotc_{pid}",
                            index=next((i for i, n in enumerate(shades) if HOT_COLOURS.get(n) == hot_color), len(shades) - 1))
            hot_color = HOT_COLOURS.get(pick) or st.color_picker("My own colour", sv["hot_color"], key=f"m3_hotown_{pid}")
    with st.expander("Position"):
        xp = st.slider("Horizontal position (%)", 0, 100, int(sv["x_pct"]), key=f"m3_x_{pid}")
        yp = st.slider("Vertical position (%)", 0, 100, int(sv["y_pct"]), key=f"m3_y_{pid}",
                       help="0 = top, 100 = bottom. Around 70-78 keeps text clear of Reels buttons.")
    style = dict(show=show_subs, font=font_pick, size=size, bold=bold, upper=upper, color=color,
                 outline_color=ocolor, outline=outline, box=box, box_color=bcolor, box_opacity=bop,
                 x_pct=xp, y_pct=yp, max_words=mw, hot=hot, hot_color=hot_color)
    if style != project.get("style"):
        project["style"] = style
        save_project(project_dir, project)
    st.divider()
    translation_panel(project_dir, project)
    return style


TITLE_PRESETS = {
    "Bold hook at top": dict(y=14.0, size=100.0, color="#FFD400", outline_color="#000000", outline=6,
                             upper=True, bold=True, box=False),
    "Centre hook": dict(y=40.0, size=120.0, color="#FFFFFF", outline_color="#000000", outline=7,
                        upper=True, bold=True, box=False),
    "Boxed title": dict(y=18.0, size=76.0, color="#FFFFFF", outline_color="#000000", outline=5,
                        upper=True, bold=True, box=True, box_color="#E11D48"),
    "Clean": dict(y=16.0, size=84.0, color="#FFFFFF", outline_color="#000000", outline=4,
                       upper=False, bold=True, box=False),
}
FULL_TITLE = 36000.0
TITLE_DEFAULT = dict(on=True, text="", start=0.0, dur=3.0, font="Arial", ver=0, x=50.0, anim="None", **TITLE_PRESETS["Bold hook at top"])


def step_title(project_dir, project):
    pid = project["project_id"]
    setup = render_setup(project_dir, project)
    if not setup:
        return None
    keep, plan, zfx, zfy = setup
    t = {**TITLE_DEFAULT, **(project.get("title") or {})}
    t["on"] = not t.get("off_by_user", False)      # on by default; off only if you switch it off yourself
    if not t.get("anim_chosen"):
        t["anim"] = "None"
    ver = int(t.get("ver", 0))

    def apply_preset(name):
        cur = {**TITLE_DEFAULT, **(project.get("title") or {})}
        cur.update(TITLE_PRESETS[name])
        cur["ver"] = int(cur.get("ver", 0)) + 1
        project["title"] = cur
        save_project(project_dir, project)

    with st.expander("Text and effect", expanded=True):
        on = st.checkbox("Add a title", value=bool(t["on"]), key=f"ti_on_{pid}_{ver}")
        text = st.text_area("Title text (Enter makes a new line)", value=t["text"], height=80, key=f"ti_text_{pid}_{ver}")
        anim = st.selectbox("Effect", MOTION_ANIMS, index=MOTION_ANIMS.index(t["anim"]) if t["anim"] in MOTION_ANIMS else 0,
                            key=f"ti_anim_{pid}_{ver}", help="None = the title simply stays on screen.")
    start, dur = 0.0, FULL_TITLE      # the title stays on screen for the whole video
    with st.expander("Font and colours"):
        pa = st.selectbox("Start from a style", list(TITLE_PRESETS), key=f"ti_preset_{pid}")
        st.button("Apply style", key=f"ti_apply_{pid}", on_click=apply_preset, args=(pa,))
        font = font_picker("Font", t["font"], f"ti_font_{pid}_{ver}")
        size = st.slider("Size", 30, 220, int(t["size"]), key=f"ti_size_{pid}_{ver}")
        g1, g2 = st.columns(2)
        color = g1.color_picker("Text colour", t["color"], key=f"ti_color_{pid}_{ver}")
        ocolor = g2.color_picker("Outline colour", t["outline_color"], key=f"ti_ocolor_{pid}_{ver}")
        g3, g4 = st.columns(2)
        bold = g3.checkbox("Bold", value=bool(t["bold"]), key=f"ti_bold_{pid}_{ver}")
        upper = g4.checkbox("UPPERCASE", value=bool(t["upper"]), key=f"ti_upper_{pid}_{ver}")
        outline = st.slider("Outline / box padding", 0, 12, int(t["outline"]), key=f"ti_out_{pid}_{ver}")
        box = st.checkbox("Coloured box behind text", value=bool(t["box"]), key=f"ti_box_{pid}_{ver}")
        bcolor = (st.color_picker("Box colour", t.get("box_color", "#E11D48"), key=f"ti_bcolor_{pid}_{ver}")
                  if box else t.get("box_color", "#000000"))
    with st.expander("Position"):
        x = st.slider("Horizontal position (%)", 0, 100, int(t["x"]), key=f"ti_x_{pid}_{ver}")
        y = st.slider("Vertical position (%)", 0, 100, int(t["y"]), key=f"ti_y_{pid}_{ver}",
                      help="0 = top, 100 = bottom. 12-20 sits under the top of a Reel.")
    new_t = dict(on=on, text=text, start=float(start), dur=float(dur), anim=anim, font=font, size=float(size),
                 color=color, outline_color=ocolor, bold=bold, upper=upper, outline=outline, box=box,
                 box_color=bcolor, x=float(x), y=float(y), ver=ver, off_by_user=not on,
                 anim_chosen=bool(t.get("anim_chosen")) or anim != "None")
    if new_t != project.get("title"):
        project["title"] = new_t
        save_project(project_dir, project)
    ms_now = dict(font=font, color=color, outline_color=ocolor, outline=outline, upper=upper, bold=bold, box=box,
                  box_color=bcolor)
    item_now = dict(text=text.strip() or "Your title here", start=float(start), dur=float(dur), anim=anim, x=float(x),
                    y=float(y), size=float(size))
    return (item_now if (on and text.strip()) else None), ms_now


def import_panel(idx, expanded):
    with st.expander("Import a new video for this section", expanded=expanded):
        st.caption("Videos up to 1 GB. Nothing leaves this computer. This creates a new project; "
                   "you can switch projects in 📁 Project and settings at the top.")
        n = st.session_state.get("imp_round", 0)  # new boxes after every import, so nothing old is reused
        uploaded = st.file_uploader("Choose a video file", type=VIDEO_TYPES, key=f"imp_file_{idx}_{n}")
        path_text = st.text_input("Or paste the full path of a video on this computer (faster for very large files)",
                                  placeholder=r"C:\Users\you\Videos\raw.mov", key=f"imp_path_{idx}_{n}")
        pname = st.text_input("Project name", key=f"imp_name_{idx}_{n}", placeholder="e.g. Diwali reel",
                              help="Used for the project folder and the names of the videos you download. "
                                   "Blank = the video's file name.")
        have = uploaded is not None or bool(path_text.strip())
        if st.button("Import video", type="primary", disabled=not have, key=f"imp_go_{idx}"):
            ok = False
            try:
                with st.spinner("Saving the video..."):
                    project_dir, project = new_project(uploaded, path_text, pname)
                with st.spinner("Reading audio and building the preview copy. Large files take a few minutes..."):
                    prepare_project(project_dir, project)
                ok = True
            except Exception as exc:
                st.error(str(exc))
            if ok:
                st.session_state["_select_pid"] = project["project_id"]
                st.session_state["imp_round"] = n + 1
                goto(STEPS[idx])


def reframe_panel(project_dir, project, idx, size_px, fit_val, style, still=True,
                  label="Zoom in and reposition the video (optional)"):
    """Optional manual zoom and reposition, saved for the whole project and used by every export.
    Captions and title are not zoomed."""
    pid = project["project_id"]
    saved = {"on": False, "zoom": 100, "x": 0, "y": 0, **(project.get("reframe") or {})}
    with st.expander(label, expanded=bool(saved["on"]) and not still):
        on = st.checkbox("Zoom in / reframe the video", value=saved["on"], key=f"rf_on_{pid}_{idx}")
        a, b, c = st.columns(3)
        zoom = a.slider("Zoom (%)", 100, 250, int(saved["zoom"]), 5, key=f"rf_z_{pid}_{idx}", disabled=not on)
        x = b.slider("Move left / right", -50, 50, int(saved["x"]), 1, key=f"rf_x_{pid}_{idx}", disabled=not on,
                     help="-50 shows the left edge, 0 the centre, 50 the right edge.")
        y = c.slider("Move up / down", -50, 50, int(saved["y"]), 1, key=f"rf_y_{pid}_{idx}", disabled=not on,
                     help="-50 shows the top edge, 0 the centre, 50 the bottom edge.")
        new = {"on": on, "zoom": zoom, "x": x, "y": y}
        if new != {k: saved[k] for k in new}:
            project["reframe"] = new
            save_project(project_dir, project)
        if on and zoom > 100 and x == 0 and y == 0:
            st.caption("Tip: at 0 / 0 the zoom stays centred. Move the sliders to reframe.")
        if not still and on:
            st.caption("The preview on the right shows the zoomed video. Place the captions and title after this.")
        if still and on:
            keep = project.get("keep") or []
            _, total = _offsets(keep) if keep else (None, 0.0)
            t = st.slider("Preview at (seconds)", 0.0, max(0.1, round(total - 0.1, 1)),
                          min(1.0, max(0.0, round(total - 0.1, 1))), 0.1, key=f"rf_t_{pid}_{idx}")
            try:
                png = export_still(project_dir, project, size_px, fit_val, style, t, [], 0.5, 0.5,
                                   reframe=reframe_values(project), name="reframe_preview.png")
                st.image(str(png), width=240 if size_px[1] > size_px[0] else 360,
                         caption="Exact export frame with captions and title")
            except Exception as exc:
                st.error(str(exc))


def section_footer(project_dir, project, idx, next_label):
    with st.expander("Finish this section: export or continue", expanded=False):
        _section_footer(project_dir, project, idx, next_label)


TEMPLATE_STEPS = ("capturedbytahaa", "poorvayy", "aarav", "vlogs")


def _section_footer(project_dir, project, idx, next_label):
    pid = project["project_id"]
    keep = ensure_keep(project_dir, project)
    if not keep:
        st.info(NO_PROJECT_MSG)
        return
    templates = [x for x in STEPS if x.split(" · ", 1)[-1] in TEMPLATE_STEPS]

    def _continue_to(col, options, placeholder):
        def _go():
            pick = st.session_state.get(f"sf_tpl_{pid}_{idx}")
            if pick:
                st.session_state["_goto"] = pick
                st.session_state[f"sf_tpl_{pid}_{idx}"] = None
        col.selectbox("Continue to", options, index=None, placeholder=placeholder, key=f"sf_tpl_{pid}_{idx}",
                      on_change=_go, format_func=lambda x: x.split(" · ", 1)[-1])

    if idx == SUBS_IDX - 1:  # Subtitles: on to basictemplate or a template
        c1, _ = st.columns(2)
        _continue_to(c1, [STEPS[SUBS_IDX]] + templates, "Pick basictemplate or a template")
        return
    style = {**DEFAULT_STYLE, **(project.get("style") or {})}
    parts = [f"pauses/repeats removed: {'yes' if not project.get('keep_is_full', True) else 'no (full video)'}",
             f"subtitles: {'on' if style['show'] and caption_segments(project) else 'none'}",
             f"title: {'yes' if motion_items(project) else 'none'}"]
    if (project.get("denoise") or {}).get("on"):
        parts.append("noise reduction: on")
    if project.get("audio_clean"):
        parts.append("audio cleaned: yes")
    if project.get("stabilise"):
        parts.append("stabilised: yes")
    st.caption("Export includes: " + " · ".join(parts))
    size_px, fit_val = format_choice(project_dir, project, f"sf{idx}", show=idx != SUBS_IDX)
    if idx == SUBS_IDX:
        st.caption(f"Export size and framing: as chosen in the captions preview above ({size_px[0]}x{size_px[1]}).")
    if idx != SUBS_IDX:
        reframe_panel(project_dir, project, idx, size_px, fit_val, style)
    elif reframe_values(project):
        z = project["reframe"]
        st.caption(f"Video zoom: {z['zoom']}% (left/right {z['x']}, up/down {z['y']}), as set in section A above.")
    c1, c2 = st.columns(2)
    if c1.button("Export video now", type="primary", key=f"sf_exp_{pid}_{idx}"):
        try:
            with st.spinner("Exporting from the original video. Large files take a few minutes..."):
                out, elog, check = export_final(project_dir, project, size_px, fit_val, style, [], 0.5, 0.5,
                                                reframe=reframe_values(project))
            st.session_state[f"sf_out_{pid}"] = (str(out), elog)
        except Exception as exc:
            st.error(str(exc))
    if idx == SUBS_IDX and templates:
        _continue_to(c2, templates, "Pick a template")
    elif idx + 1 < len(STEPS):
        c2.button(next_label, key=f"sf_next_{pid}_{idx}",
                  on_click=lambda: st.session_state.update(_goto=STEPS[idx + 1]))
    res = st.session_state.get(f"sf_out_{pid}")
    if res and Path(res[0]).exists():
        ev, ed_ = st.columns([1, 1])
        ev.video(res[0])
        ed_.success(f"Exported: {Path(res[0]).name}")
        ed_.caption(f"Saved in: {Path(res[0]).parent}")
        ed_.download_button("Download export", Path(res[0]).read_bytes(),
                            file_name=download_name(project, Path(res[0]).name),
                            key=f"sf_dl_{pid}_{idx}")
        with st.expander("Export log (for troubleshooting)"):
            st.code(res[1], language="text")


def step_subtitles(project_dir, project):
    with st.expander("Transcribe", expanded=True):
        step_transcript(project_dir, project)


def step_basic(project_dir, project):
    """basictemplate: video zoom, captions style (and English), title, with a live preview; exports below."""
    keep = ensure_keep(project_dir, project)
    if not keep:
        st.info(NO_PROJECT_MSG)
        return
    if not project.get("transcript"):
        st.info("Transcribe the video in Subtitles first; the captions here come from that transcript.")
    left, right = st.columns([3, 2])
    with left:
        size_now, fit_now = shared_format(project)
        reframe_panel(project_dir, project, SUBS_IDX, size_now, fit_now,
                      {**DEFAULT_STYLE, **(project.get("style") or {})}, still=False,
                      label="A. Video zoom and position")
        with st.expander("B. Captions style and English", expanded=True):
            cap_style = step_captions(project_dir, project)
        with st.expander("C. Title", expanded=True):
            title_res = step_title(project_dir, project)
    with right:
        st.markdown('<div class="sticky-preview"></div>', unsafe_allow_html=True)
        st.markdown("**Preview**")
        size_px, fit = format_choice(project_dir, project, "m3")
        try:
            base_clip = render_title_base(project_dir, project, keep, 1e9)
            item, ms = title_res if title_res else (None, None)
            style = cap_style or {**DEFAULT_STYLE, **(project.get("style") or {})}
            caps = None
            if style.get("show") and caption_segments(project):
                caps = {"cues": make_cues(caption_segments(project), style["max_words"]), "style": style}
            rf = reframe_values(project)
            components.html(title_player_html(base_clip, size_px, fit, item, ms, None, caps=caps, reframe=rf),
                            height=title_player_size(size_px)[1] + (56 if rf else 20))
        except Exception as exc:
            st.error(f"Preview could not be prepared: {exc}")


SECTIONS = [(step_draft, "Continue: remove repeats →"), (step_review, "Continue: subtitles →"),
            (step_subtitles, ""), (step_basic, "")]
if talking1_preset:  # Talking1 add-on
    SECTIONS[2] = (step_subtitles, "Continue: capturedbytahaa →")
    SECTIONS.append((lambda pdir_, pdata_: talking1_preset.step(pdir_, pdata_, globals()), None))
if talking1_preset and template2_preset:  # Template 2 add-on
    SECTIONS.append((lambda pdir_, pdata_: template2_preset.step(pdir_, pdata_, globals()), None))
if talking1_preset and talking3_preset:  # Talking3 add-on
    SECTIONS.append((lambda pdir_, pdata_: talking3_preset.step(pdir_, pdata_, globals()), None))
if talking1_preset and template2_preset and template3_preset:  # Template 3 add-on (after Talking3, as in STEPS)
    SECTIONS.append((lambda pdir_, pdata_: template3_preset.step(pdir_, pdata_, globals()), None))
if talking1_preset and visualhook_preset:  # Visual hook add-on
    SECTIONS.append((lambda pdir_, pdata_: visualhook_preset.step(pdir_, pdata_, globals()), None))
if talking1_preset and visualhook_preset and outro_preset:  # Outro add-on
    SECTIONS.append((lambda pdir_, pdata_: outro_preset.step(pdir_, pdata_, globals()), None))
if addaudio_preset:  # Add-audio add-on: the last tab
    SECTIONS.append((lambda pdir_, pdata_: addaudio_preset.step(pdir_, pdata_, globals()), None))
if stabilise_preset:  # Stabilise add-on: after Clean audio, as in STEPS
    SECTIONS.insert(0, (lambda pdir_, pdata_: stabilise_preset.step(pdir_, pdata_, globals()), None))
if clean_audio_preset:  # Clean-audio add-on: first step, with its own export / continue buttons
    SECTIONS.insert(0, (lambda pdir_, pdata_: clean_audio_preset.step(pdir_, pdata_, globals()), None))
MERGE_IDX = -1
if merge_preset:  # Merge add-on: works without a project (it makes one)
    SECTIONS.insert(0, (None, None))
    MERGE_IDX = 0
EXTRACT_IDX = -1
if extract_audio_preset:  # Extract-audio add-on: works without a project, before Merge clips
    SECTIONS.insert(0, (None, None))
    EXTRACT_IDX = 0
    MERGE_IDX += 1 if MERGE_IDX >= 0 else 0


# ================================================================ main script
if new_style:  # Old or new editing style; the new one opens in place of this page
    new_style.switch(st)
projects = list_projects()
label_to_dir = {}
for folder, d in projects:
    when = d.get("created_at", "")[:16].replace("T", " ")
    label = (f"{d['name']} · {when}" if d.get("name")
             else f"{when} · {d.get('original_filename', '')[:34]} · {folder.name[-6:]}")
    while label in label_to_dir:  # two projects with the same name and minute
        label += " ·"
    label_to_dir[label] = (folder, d)

if "_select_pid" in st.session_state:
    wanted = st.session_state.pop("_select_pid")
    for lbl, (folder, _d) in label_to_dir.items():
        if _d.get("project_id") == wanted or folder.name == wanted:
            st.session_state["project_select"] = lbl
if "_goto" in st.session_state:
    st.session_state["step"] = st.session_state.pop("_goto")

gpu_ok, gpu_msg = cuda_status()
current = None
with st.expander("📁 Project and settings", expanded=False):
    (st.success if gpu_ok else st.warning)(("🟢 " if gpu_ok else "🟠 ") + gpu_msg)
    if label_to_dir:
        chosen = st.selectbox("Project", list(label_to_dir), key="project_select")
        current = label_to_dir[chosen]
        cur_dir, cur = current
        rn1, rn2 = st.columns([3, 1])
        name_key = f"proj_name_{cur.get('project_id', cur_dir.name)}"
        new_name = rn1.text_input("Project name", value=cur.get("name") or cur_dir.name, key=name_key,
                                  on_change=lambda: st.session_state.update(_rename_now=name_key),
                                  help="Type a new name and press Enter (or click Rename): renames the project and "
                                       "its folder. Downloads are named after it.")
        rn2.markdown("<div style='height:1.75rem'></div>", unsafe_allow_html=True)
        changed = bool(new_name.strip()) and new_name.strip() != (cur.get("name") or cur_dir.name)
        enter = st.session_state.pop("_rename_now", None) == name_key
        if rn2.button("Rename", key="proj_rename", use_container_width=True, disabled=not changed) or (enter and changed):
            try:
                target = unique_folder(new_name, current=cur_dir)
                if target.resolve() != cur_dir.resolve():
                    cur_dir.rename(target)
                cur["name"] = new_name.strip()
                save_project(target, cur)
                st.session_state["_select_pid"] = cur.get("project_id") or target.name
                st.rerun()
            except OSError as exc:
                st.error(f"Could not rename the folder ({exc}). Close any program using a file in it "
                         "(a video player or File Explorer window) and try again.")
        st.caption(f"Folder: {cur_dir}")
        with st.expander("Delete this project"):
            confirm = st.checkbox("Yes, permanently delete this project folder", key="del_confirm")
            if st.button("Delete project", disabled=not confirm):
                shutil.rmtree(current[0], ignore_errors=True)
                st.session_state.pop("project_select", None)
                st.session_state.pop("del_confirm", None)
                st.rerun()
    else:
        st.caption("No projects yet.")
    st.caption("Your videos stay on this computer.")

st.title("🎬 Reel Studio AI")
step = st.radio("Workflow", STEPS, horizontal=True, key="step", label_visibility="collapsed")

idx = STEPS.index(step)
if "merge_done" in st.session_state:
    st.success(st.session_state.pop("merge_done"))
if idx == EXTRACT_IDX:
    extract_audio_preset.step(globals())
    st.stop()
if idx == MERGE_IDX:
    merge_preset.step(globals(), idx)
    st.stop()
import_panel(idx, expanded=current is None)
if current is None:
    st.info("Import a video above to start this section.")
else:
    pdir, pdata = current
    fn, nxt = SECTIONS[idx]
    fn(pdir, pdata)
    if nxt is not None:  # the Talking1 / Template 2 steps have their own render button
        section_footer(pdir, pdata, idx, nxt)
