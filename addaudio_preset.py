"""Add audio tab for Reel Studio AI: the last step. Puts a naat / song under the voice of a finished video.

The voice is never touched. The added audio is made to sit behind it:
  * its loud and soft parts are evened out, and the range where speech is understood (about 1-4 kHz) is turned down
  * its loudness is measured and set a fixed distance under the measured loudness of the voice
  * it is lowered just before someone speaks and comes up a little in the pauses and on the outro
The picture is copied, not re-encoded, so this takes seconds. The result is a new file (..._audio.mp4).
A project carried forward from the Outro page that isn't rendered yet is rendered first, once; another audio after
that only takes seconds again. The preview plays the video live with the audio at its final level.
"""
import datetime
import hashlib
import re
import subprocess
import tempfile
import time
import wave
from pathlib import Path

import numpy as np
import streamlit as st

import extract_audio_preset as xa
import outro_preset as outro
import talking1_preset as t1
import visualhook_preset as vh

KEY = "add_audio"
DEFAULT_DIR = xa.AUDIO_DIR / "naat"  # used when no other folder is chosen
FOLDER_FILE = Path(__file__).resolve().parent / "add_audio_folder.txt"  # remembers the chosen folder
TYPES = {".mp3", ".wav", ".m4a", ".aac", ".ogg", ".opus", ".flac", ".mka"}
LEVELS = {"Soft": 24, "Balanced": 20, "Louder": 16}  # dB under the voice while someone speaks
PAUSE_LIFT = 7.0  # dB louder when nobody speaks
ALONE = -16.0  # loudness (LUFS) when the video has no sound of its own
RATE = 48000
FRAME = RATE // 50  # 20 ms
BED_FILTER = "equalizer=f=2200:t=o:w=2:g=-5,dynaudnorm=f=400:g=21:r=0.12:m=4"


def settings(project):
    return {"video": None, "carried": False, "file": None, "level": "Balanced", "start": 0.0, "repeat": True,
            **(project.get(KEY) or {})}


def finished_videos(project_dir):
    """Every finished render of the project, newest first (not the ones that already have audio added)."""
    vids = {p for pat in (*outro.SOURCES, "*export_*.mp4") for p in project_dir.glob(pat)
            if not any(x in p.stem for x in ("talking1_source", "_preview", "_still"))
            and not p.stem.endswith("_audio")}
    return sorted(vids, key=lambda p: p.stat().st_mtime, reverse=True)


def label(p):
    parts = [vh.PRETTY.get(vh._template_key(p.stem), "basictemplate")]
    parts += [x for x in ("hook", "outro") if x in p.stem.split("_")]
    when = datetime.datetime.fromtimestamp(p.stat().st_mtime).strftime("%d %b %H:%M")
    return f"{' + '.join(parts)} · {p.name} · rendered {when}"


def audio_files(folder):
    """The folder's audio files; 18_x before 108_y."""
    return sorted((p for p in folder.iterdir() if p.is_file() and p.suffix.lower() in TYPES),
                  key=lambda p: [(0, int(x), "") if x.isdecimal() else (1, 0, x.lower())
                                 for x in re.split(r"(\d+)", p.name) if x])


# ------------------------------------------------------------------ the mix
def decode(A, path, filters, start=0.0):
    """The sound of a file as float32 samples [n, 2] at 48 kHz."""
    r = subprocess.run([A["FFMPEG"], "-v", "error", "-ss", f"{start:.3f}", "-i", str(path), "-map", "0:a:0", "-vn",
                        "-af", filters, "-ac", "2", "-ar", str(RATE), "-f", "f32le", "-"], capture_output=True)
    if r.returncode:
        raise RuntimeError(f"Could not read the sound of {Path(path).name}: "
                           + r.stderr.decode("utf-8", "replace")[-400:])
    return np.frombuffer(r.stdout, np.float32).reshape(-1, 2).copy()


def loudness(A, x):
    """Integrated loudness in LUFS, or None for silence."""
    r = subprocess.run([A["FFMPEG"], "-hide_banner", "-f", "f32le", "-ar", str(RATE), "-ac", "2", "-i", "-",
                        "-af", "ebur128=framelog=quiet", "-f", "null", "-"], input=x.tobytes(), capture_output=True)
    m = re.findall(r"I:\s+(-?[\d.]+) LUFS", r.stderr.decode("utf-8", "replace"))
    return float(m[-1]) if m and float(m[-1]) > -60 else None


def frame_db(x):
    n = len(x) // FRAME
    return 10 * np.log10((x[:n * FRAME].reshape(n, -1).astype(np.float64) ** 2).mean(axis=1) + 1e-10)


def speaking(voice):
    """Per 20 ms frame: is there speech, from 0.25 s before it to 0.5 s after (so short gaps count as speech)."""
    db = frame_db(voice)
    on = db > max(np.percentile(db, 90) - 22, -50)
    out = np.zeros_like(on)
    for i in np.flatnonzero(on):
        out[max(0, i - 12):i + 26] = True
    return out


def bed(A, audio, n, start, repeat):
    """The added audio, evened out, 'n' samples long."""
    x = decode(A, audio, BED_FILTER, start)
    if len(x) < RATE // 2:
        raise RuntimeError("The audio is already over at that start time. Choose an earlier start.")
    if len(x) < n:  # soft end, so a repeat or the stop doesn't click
        f = min(len(x), RATE // 2)
        x[-f:] *= np.linspace(1, 0, f, dtype=np.float32)[:, None]
        x = np.tile(x, (-(-n // len(x)), 1)) if repeat else np.pad(x, ((0, n - len(x)), (0, 0)))
    x = x[:n].copy()
    a, b = min(n, RATE * 3 // 10), min(n, RATE * 7 // 10)  # fade in 0.3 s, fade out 0.7 s
    x[:a] *= np.linspace(0, 1, a, dtype=np.float32)[:, None]
    x[-b:] *= np.linspace(1, 0, b, dtype=np.float32)[:, None]
    return x


def make_mix(A, video, audio, under, start=0.0, repeat=True, extra=0.0):
    """(mix, voice, added audio as mixed), each [n, 2]. extra: seconds after the video (an outro not rendered yet)."""
    info = A["probe_video"](Path(video))
    n = round((float(info["duration_seconds"] or 0) + extra) * RATE)
    if n < RATE // 2:
        raise RuntimeError("Could not read the length of the video.")
    voice = (decode(A, video, "aresample=async=1:first_pts=0")[:n] if info["has_audio"]
             else np.zeros((0, 2), np.float32))
    voice = np.pad(voice, ((0, n - len(voice)), (0, 0)))
    music = bed(A, audio, n, start, repeat)
    lv, lm = loudness(A, voice), loudness(A, music)
    if lm is None:
        raise RuntimeError("That audio is silent in this part.")
    if lv is None:
        gain = np.full(n, ALONE - lm)
    else:
        db = np.where(speaking(voice), 0.0, PAUSE_LIFT)
        db = np.convolve(np.pad(db, 10, mode="edge"), np.ones(21) / 21, mode="valid")  # glide over 0.4 s
        gain = lv - under - lm + np.interp(np.arange(n), (np.arange(len(db)) + 0.5) * FRAME, db)
    music *= (10 ** (gain / 20)).astype(np.float32)[:, None]
    mix = voice + music
    peak = float(np.abs(mix).max())
    if peak > 0.98:  # never distort: turn the whole mix down a touch
        mix *= 0.98 / peak
    return mix, voice, music


def write_wav(path, x):
    with wave.open(str(path), "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes((np.clip(x, -1, 1) * 32767).astype("<i2").tobytes())


def preview_bed(A, project_dir, video, audio, under, start, repeat, extra):
    """The added audio alone, at its final level, for the live preview (reused until something changes)."""
    key = hashlib.md5(repr([str(video), video.stat().st_mtime_ns, str(audio), audio.stat().st_mtime_ns, under, start,
                            repeat, extra]).encode()).hexdigest()[:12]
    out = project_dir / "addaudio_preview.wav"
    if st.session_state.get("aa_bed") != (str(out), key) or not out.exists():
        write_wav(out, make_mix(A, video, audio, under, start, repeat, extra)[2])
        st.session_state["aa_bed"] = (str(out), key)
    return out, key


def add_audio(A, video, audio, under, start=0.0, repeat=True):
    """Make '<video>_audio.mp4' next to the video. Returns it."""
    video = Path(video)
    mix, _, _ = make_mix(A, video, audio, under, start, repeat)
    out = video.with_name(f"{video.stem}_audio.mp4")
    with tempfile.TemporaryDirectory(dir=video.parent, prefix="_audio_") as tmp:
        wav, part = Path(tmp) / "mix.wav", Path(tmp) / "out.mp4"
        write_wav(wav, mix)
        A["run_ffmpeg"](["-i", str(video), "-i", str(wav), "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy",
                         "-c:a", "aac", "-b:a", "320k", "-movflags", "+faststart", str(part)])
        out = _put(part, out)
    return out


def _put(part, out):
    """Move the new file into place. On Windows the old one can't be replaced while it is open (a video player,
    the Explorer preview): try again for a few seconds, then save it under a new name next to it instead."""
    for _ in range(6):
        try:
            part.replace(out)
            return out
        except PermissionError:
            time.sleep(0.5)
    for n in range(2, 100):
        alt = out.with_name(f"{out.stem}_{n}{out.suffix}")
        try:
            part.replace(alt)
            st.session_state["aa_renamed"] = (f"{out.name} is open in another program (a video player?), so it "
                                              f"couldn't be replaced. The new video is saved as {alt.name}.")
            return alt
        except PermissionError:
            continue
    raise PermissionError(f"Couldn't save the video: {out.name} is open in another program. Close it and try again.")


# ------------------------------------------------------------------ the step (UI)
def remember_folder():
    FOLDER_FILE.write_text(st.session_state["aa_folder"].strip(), encoding="utf-8")


def browse(start):
    try:
        picked = xa.pick_folder(start, "Choose the folder with your audio files")
    except RuntimeError as exc:
        st.session_state["aa_problem"] = str(exc)
        return
    if picked:
        st.session_state["aa_folder"] = picked
        remember_folder()


def step(project_dir, project, A):
    pid = project["project_id"]
    vids = finished_videos(project_dir)
    s = settings(project)
    carried = None
    if s["carried"]:
        try:
            carried = outro.current(project_dir, project, A)
        except Exception as exc:
            st.warning(f"The project carried forward from Outro could not be prepared: {exc}")
    if not vids and not carried:
        st.info("Nothing to add audio to yet. On the Outro page use **Carry forward to Add audio**, or render a video "
                "first.")
        return

    def save(**ch):
        project[KEY] = {**(project.get(KEY) or {}), **ch}
        A["save_project"](project_dir, project)

    with st.expander("1 · Video", expanded=True):
        names = {p.name: label(p) for p in vids}
        if carried:
            done = outro.rendered(project_dir, project, carried[1])
            names = {"carry": "Carried forward from Outro · " + (f"already rendered: {done.name}" if done else
                                                                 "not rendered yet (renders once here)"), **names}
        options = list(names)
        pick = st.selectbox("Add the audio to", options, format_func=names.get, key=f"aa_vid_{pid}",
                            index=options.index(s["video"]) if s["video"] in options else 0,
                            help="The project carried forward from the Outro page (with its latest settings), then "
                                 "your finished videos, newest first.")
        if pick != s["video"]:
            save(video=pick)
        if pick == "carry":
            props_path, props, out_name, fmt, total = carried
            base, extra = project_dir / props["baseProps"]["src"], props["outro"]["seconds"]
        else:
            base, extra, fmt, out_name = project_dir / pick, 0.0, None, pick
            props = {"base": "Video", "baseProps": {"src": pick}}
            total = float(A["probe_video"](base).get("duration_seconds") or 1)
        st.caption(f"This video is {total + extra:.0f} seconds long.")

    with st.expander("2 · Audio", expanded=True):
        if "aa_folder" not in st.session_state:
            st.session_state["aa_folder"] = (FOLDER_FILE.read_text(encoding="utf-8").strip()
                                             if FOLDER_FILE.exists() else "")
        a, b = st.columns([4, 1], vertical_alignment="bottom")
        typed = a.text_input("Audio folder", key="aa_folder", on_change=remember_folder,
                             placeholder=f"Blank = {DEFAULT_DIR}",
                             help="Where your audio files are. Remembered for next time. Clear the box to go back to "
                                  "the naat folder.")
        folder = Path(A["clean_path"](typed)) if typed.strip() else DEFAULT_DIR
        b.button("📁 Choose folder", key="aa_browse", on_click=browse, args=(folder,), use_container_width=True)
        if "aa_problem" in st.session_state:
            st.error(st.session_state.pop("aa_problem"))
        files = audio_files(folder) if folder.is_absolute() and folder.is_dir() else None
        if not files:
            st.warning(f"No audio files in {folder}." if files is not None else f"This folder was not found: {folder}")
            return
        options = [p.name for p in files]
        name = st.selectbox(f"Audio ({len(options)} files)", options, key=f"aa_file_{pid}_{folder}",
                            index=options.index(s["file"]) if s["file"] in options else None,
                            placeholder="Choose an audio file (type to search)")
        if name:
            st.audio(str(folder / name))
        c, d = st.columns(2)
        levels = list(LEVELS)
        level = c.radio("Audio level under your voice", levels, horizontal=True, key=f"aa_level_{pid}",
                        index=levels.index(s["level"]) if s["level"] in levels else 1,
                        help="Your voice stays as it is, on top. While you speak the audio is kept "
                             + ", ".join(f"{v} dB ({k})" for k, v in LEVELS.items())
                             + " under it; in pauses and on the outro it comes up a little.")
        start = d.number_input("Start the audio from (seconds)", 0.0, 3600.0, float(s["start"]), 1.0,
                               key=f"aa_start_{pid}", help="Skip the beginning of the audio, e.g. to start at the "
                                                           "best line. 0 = from its beginning.")
        repeat = d.checkbox("Repeat the audio if it is shorter than the video", value=bool(s["repeat"]),
                            key=f"aa_repeat_{pid}")
        new = dict(file=name, level=level, start=float(start), repeat=repeat)
        if any(new[k] != s[k] for k in new):
            save(**new)

    with st.expander("3 · Preview", expanded=True):
        left, _ = st.columns([1, 1])
        with left:
            ready = None if t1.remotion_problem() else outro.live_opts(project_dir, project, A, pid, props, fmt, total)
            if ready:
                opts = {**ready[1], "comp": "FinishAudio"}
                if name:
                    try:
                        with st.spinner("Mixing the audio under your voice..."):
                            wav, key = preview_bed(A, project_dir, base, folder / name, LEVELS[level], float(start),
                                                   repeat, extra)
                        url = f"a/{pid}_{key}.wav"
                        t1._LiveHandler.files[url] = str(wav)
                        opts["props"]["bed"] = f"{ready[0].split('/live.js')[0]}/{url}"
                    except Exception as exc:
                        st.error(str(exc))
                t1._live_component()(data={"bundle": ready[0], "opts": opts}, key=f"aa_live_{pid}")
                st.caption("Live preview: your video with the audio under your voice, without rendering. It follows "
                           "every change above." if name else "Choose an audio file above to hear it here.")

    with st.expander("4 · Add the audio", expanded=True):
        todo = pick == "carry" and not outro.rendered(project_dir, project, props)
        st.caption(f"Makes {Path(out_name).stem}_audio.mp4" + (
            f". The video is not rendered yet, so it is rendered first ({out_name}, about 2-4 minutes for 35 s); "
            "trying another audio after that takes seconds." if todo else
            " in a few seconds. Your video itself is not changed; doing it again replaces the file with the added "
            "audio."))
        if st.button("Add the audio", type="primary", key=f"aa_go_{pid}", disabled=not name):
            st.session_state.pop(f"aa_out_{pid}", None)
            st.session_state.pop("aa_renamed", None)
            try:
                video = project_dir / out_name
                if todo:
                    with st.spinner("Rendering the video with Remotion (once)..."):
                        video = outro.render(project_dir, project, A, props_path, props, out_name)
                with st.spinner("Adding the audio under your voice..."):
                    out = add_audio(A, video, folder / name, LEVELS[level], float(start), repeat)
                st.session_state[f"aa_out_{pid}"] = (str(out), name, level)
            except Exception as exc:
                st.error(str(exc))
        res = st.session_state.get(f"aa_out_{pid}")
        if res and Path(res[0]).exists():
            out = Path(res[0])
            data = out.read_bytes()
            v, dl = st.columns([1, 1])
            v.video(data)
            dl.success(f"Done: {out.name}")
            renamed = st.session_state.get("aa_renamed")
            if renamed:
                dl.warning(renamed)
            dl.caption(f"With {res[1]} ({res[2]}). Saved in: {out.parent}")
            dl.download_button("Download video", data, file_name=A["download_name"](project, out.name),
                               key=f"aa_dl_{pid}")
