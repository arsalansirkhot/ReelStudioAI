"""Extract Audio tab for Reel Studio AI: the very first step. Works without a project.

Pick one or more videos (upload, or paste their paths); the sound of each is saved as its own file in the
"audio" folder next to app.py, or in the folder chosen on the page (remembered). File names start with the length in
seconds (26_name.mp3). The last seconds (4 unless changed) are left out. The videos themselves are not changed, and an
existing audio file is never overwritten ("26_name (2).mp3" is used instead).
"""
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import streamlit as st

AUDIO_DIR = Path(__file__).resolve().parent / "audio"  # used when no other folder is chosen
FOLDER_FILE = Path(__file__).resolve().parent / "extract_audio_folder.txt"  # remembers the chosen folder
CUT_END = 4.0  # seconds left out at the end of every video, unless changed on the page
FORMATS = {"MP3 (plays everywhere)": "mp3", "WAV (full quality, big file)": "wav",
           "Original sound (exact copy from the video)": "copy"}
# file type for an exact copy, by the codec inside the video (anything else fits in .mka)
COPY_EXT = {"aac": ".m4a", "alac": ".m4a", "mp3": ".mp3", "opus": ".opus", "vorbis": ".ogg", "flac": ".flac",
            "pcm_s16le": ".wav", "pcm_s24le": ".wav"}
MIME = {".mp3": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4", ".opus": "audio/ogg", ".ogg": "audio/ogg",
        ".flac": "audio/flac"}


def audio_codec(A, video):
    """The codec of the video's first sound track, or None when it has no sound."""
    err = subprocess.run([A["FFMPEG"], "-hide_banner", "-i", str(video)], capture_output=True, text=True,
                         encoding="utf-8", errors="replace").stderr
    m = re.search(r"Stream #\S+.*?Audio: (\w+)", err)
    return m.group(1) if m else None


def seconds(A, audio):
    """Length in whole seconds, as a player shows it (25.9 s -> 25)."""
    err = subprocess.run([A["FFMPEG"], "-hide_banner", "-i", str(audio)], capture_output=True, text=True,
                         encoding="utf-8", errors="replace").stderr
    m = re.search(r"Duration: (\d+):(\d+):(\d+)", err)
    return int(m[1]) * 3600 + int(m[2]) * 60 + int(m[3]) if m else None


def saved_folder():
    return FOLDER_FILE.read_text(encoding="utf-8").strip() if FOLDER_FILE.exists() else ""


def remember_folder():
    FOLDER_FILE.write_text(st.session_state["xa_folder"].strip(), encoding="utf-8")


# Windows' own folder window, in its own process: tkinter must not run inside Streamlit's threads
PICKER = """
import sys, tkinter
from tkinter import filedialog
root = tkinter.Tk()
root.withdraw()
root.attributes("-topmost", True)
p = filedialog.askdirectory(parent=root, title=sys.argv[2], initialdir=sys.argv[1])
sys.stdout.buffer.write(p.encode("utf-8"))
"""


def pick_folder(start, title):
    """The folder chosen in Windows' folder window, or None when cancelled (the Add audio tab uses it too)."""
    r = subprocess.run([sys.executable, "-c", PICKER, str(start), title], capture_output=True)
    if r.returncode:
        raise RuntimeError("The folder window could not open. Paste the folder's path instead.")
    picked = r.stdout.decode("utf-8").strip()
    return str(Path(picked)) if picked else None


def browse(start):
    try:
        picked = pick_folder(start, "Save the audio files in")
    except RuntimeError as exc:
        st.session_state["xa_problems"] = [str(exc)]
        return
    if picked:
        st.session_state["xa_folder"] = picked
        remember_folder()


def free_path(folder, stem, ext):
    out, k = folder / f"{stem}{ext}", 2
    while out.exists():
        out, k = folder / f"{stem} ({k}){ext}", k + 1
    return out


def extract(A, video, name, kind, folder=AUDIO_DIR, cut_end=0.0):
    """Save the sound of 'video' in 'folder', without its last 'cut_end' seconds. Returns the new file."""
    codec = audio_codec(A, video)
    if not codec:
        raise RuntimeError("this video has no sound.")
    if kind == "mp3":
        ext, args = ".mp3", ["-c:a", "libmp3lame", "-b:a", "320k"]
    elif kind == "wav":
        ext, args = ".wav", ["-c:a", "pcm_s16le"]
    else:
        ext, args = COPY_EXT.get(codec, ".mka"), ["-c:a", "copy"]
    if cut_end:
        total = A["probe_video"](Path(video))["duration_seconds"]
        if not total:
            raise RuntimeError("could not read its length, so the end can't be removed.")
        if total - cut_end < 1:
            raise RuntimeError(f"it is only {total:.0f} seconds long, so removing the last {cut_end:g} leaves nothing.")
        args = ["-t", f"{total - cut_end:.3f}", *args]
    folder.mkdir(parents=True, exist_ok=True)
    # made in a temporary folder first, so a failed run never leaves half a file in the folder
    with tempfile.TemporaryDirectory(dir=folder, prefix="_making_") as tmp:
        part = Path(tmp) / f"audio{ext}"
        A["run_ffmpeg"](["-i", str(video), "-map", "0:a:0", "-vn", *args, str(part)])
        sec = seconds(A, part)  # the file name starts with the length: 26_name.mp3
        out = free_path(folder, ("" if sec is None else f"{sec}_") + A["folder_name"](name), ext)
        part.replace(out)
    return out


# ------------------------------------------------------------------ the step (UI)
def step(A):
    with st.expander("1 · Video", expanded=True):
        rev = st.session_state.get("xa_rev", 0)
        types = A["VIDEO_TYPES"] + ["webm", "avi"]
        ups = st.file_uploader("Choose a video (or several)", type=types, accept_multiple_files=True,
                               key=f"xa_up_{rev}")
        paths = st.text_area("Or paste the full path of a video on this computer, one per line (faster for big files)",
                             placeholder="C:\\Users\\you\\Videos\\clip1.mp4", key=f"xa_paths_{rev}", height=70)
        plist = [A["clean_path"](p) for p in paths.splitlines() if p.strip()]
        a, b = st.columns(2)
        fmt = a.radio("Save as", list(FORMATS), key="xa_fmt")
        one = len(ups or []) + len(plist) <= 1
        name = b.text_input("Audio name", key=f"xa_name_{rev}", disabled=not one,
                            placeholder="Blank = the video's name",
                            help="The length in seconds is put in front, for example 26_name.mp3. "
                                 "This box is for one video. Several videos: each audio file gets its video's name.")
        cut_end = b.number_input("Remove from the end (seconds)", 0.0, 60.0, CUT_END, 1.0, key="xa_cut", format="%g",
                                 help="The last seconds of each video are left out of the audio. The length in the "
                                      "file name is what remains. 0 = keep everything.")
        if "xa_folder" not in st.session_state:
            st.session_state["xa_folder"] = saved_folder()
        c, d = st.columns([4, 1], vertical_alignment="bottom")
        typed = c.text_input("Save in folder", key="xa_folder", on_change=remember_folder,
                             placeholder=f"Blank = {AUDIO_DIR}",
                             help="Where the audio files go. Remembered for next time. Clear the box to go back to the "
                                  "app's audio folder. A folder that doesn't exist yet is created.")
        folder = Path(A["clean_path"](typed)) if typed.strip() else AUDIO_DIR
        d.button("📁 Choose folder", key="xa_browse", on_click=browse, args=(folder,), use_container_width=True)
        ok = folder.is_absolute()
        if not ok:
            st.error("Type the folder's full path, for example D:\Songs.")
        if st.button("Extract audio", type="primary", disabled=not (ok and (ups or plist)), key="xa_go"):
            done, problems = [], []
            with st.spinner("Extracting the audio..."):
                for item in [*(ups or []), *plist]:
                    is_path = isinstance(item, (str, Path))
                    label = Path(item).name if is_path else item.name
                    try:
                        out_name = (name.strip() if one else "") or Path(label).stem
                        if is_path:
                            if not Path(item).is_file():
                                raise RuntimeError("file not found.")
                            done.append(str(extract(A, item, out_name, FORMATS[fmt], folder, cut_end)))
                        else:
                            with tempfile.TemporaryDirectory() as tmp:
                                video = Path(tmp) / f"video{Path(label).suffix.lower()}"
                                item.seek(0)
                                with open(video, "wb") as f:
                                    shutil.copyfileobj(item, f, 16 * 1024 * 1024)
                                done.append(str(extract(A, video, out_name, FORMATS[fmt], folder, cut_end)))
                    except Exception as exc:
                        problems.append(f"{label}: {exc}")
            st.session_state["xa_done"], st.session_state["xa_problems"] = done, problems
            if done and not problems:
                st.session_state["xa_rev"] = rev + 1  # ready for the next video
            st.rerun()

    # ---- result (outside the collapsible section, so it is always visible)
    for p in st.session_state.get("xa_problems") or []:
        st.error(p)
    files = [Path(p) for p in st.session_state.get("xa_done") or [] if Path(p).exists()]
    if files:
        st.success(f"Saved {len(files)} audio file{'s' if len(files) > 1 else ''} in {files[0].parent}")
        for i, f in enumerate(files):
            c1, c2 = st.columns([3, 1], vertical_alignment="center")
            c1.markdown(f"**{f.name}** · {f.stat().st_size / 1048576:.1f} MB")
            if f.suffix in MIME:
                c1.audio(str(f), format=MIME[f.suffix])
            c2.download_button("Download", f.read_bytes(), file_name=f.name, key=f"xa_dl_{i}",
                               use_container_width=True)
    if ok and folder.is_dir() and st.button("📂 Open the audio folder", key="xa_open"):
        os.startfile(folder)
