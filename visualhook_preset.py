"""Visual hook tab for Reel Studio AI: an opening effect put on top of a finished template video.

Two ways in:
  * Carried forward: a template page's "Carry forward" button sends its settings here without rendering. This
    page then renders the template and the hook together, once (Remotion composition "Finish").
  * A finished render: pick one of the videos rendered in the template steps and render a new copy with the
    hook (composition "VisualHook"). The template video itself is not changed.

Hook styles (more can be added to HOOKS):
  * Flash in (reference: visualhook.mp4): black frame, a warm flash, 2-3 blown-out frames that settle into the
    picture.
  * Intro words (reference: introhook.mp4): the picture opens from a thin strip to the full frame while the
    first words you say show in big capitals behind you (you are cut out of each frame with Robust Video
    Matting, tools/models/rvm_mobilenetv3_fp32.onnx); then the template starts.

Rendered with the Remotion composition "VisualHook" in D:\\ClaudeAIVideoEdit\\remotion. Reuses talking1_preset
(Remotion runner, live preview server).
"""
import datetime
import json
from pathlib import Path

import streamlit as st

import talking1_preset as t1

KEY = "visualhook"
COMPOSITION = "VisualHook"
HOOKS = {
    "Flash in": {
        "style": "flash",
        "about": "A black frame, a warm flash and a few blown-out frames that settle into your video in about "
                 "0.2 s, like the visualhook reference.",
    },
    "Intro words": {
        "style": "intro",
        "about": "Like the introhook reference: the picture opens from a thin strip to the full frame while "
                 "the first words you say show in big capitals behind you, 2-3 at a time. Then the template "
                 "starts. Your template's own captions are hidden during the intro.",
    },
}
SPEEDS = {"Like the reference": 1.0, "A bit slower": 1.5, "Slow": 2.0}
# flash sound, played on the flash frame (files in the app's sfx folder, copied into the project to render)
SFX_DIR = Path(__file__).resolve().parent / "sfx"
SOUNDS = {"Camera shutter": "flash_shutter.wav", "Whoosh": "flash_whoosh.wav", "No sound": None}
SOUND_FILE = "hook_sfx.wav"
# finished template renders in the project folder (previews and hooked copies left out)
# finished videos, with or without the project name in front ("maanjhi_talking1_9x16.mp4")
SOURCES = ("*talking1_*.mp4", "*template2_*.mp4", "*template3_*.mp4", "*talking3_*.mp4")
SKIP = ("talking1_source", "_preview", "_hook", "_still")
PRETTY = {"talking1": "capturedbytahaa", "template2": "poorvayy", "template3": "vlogs", "talking3": "aarav"}


def settings(project):
    return {"hook": next(iter(HOOKS)), "speed": "Like the reference", "sound": next(iter(SOUNDS)),
            "sound_volume": 0.6, "intro_seconds": 2.5, "intro_line": 0.47, "intro_color": "#A9D3DF", **(project.get(KEY) or {})}


# ---- Intro words (reference: introhook.mp4): the person cut out of the first seconds, so the words sit behind
MODEL = Path(__file__).resolve().parent / "tools" / "models" / "rvm_mobilenetv3_fp32.onnx"
INTRO_DIR = "intro_hook"  # in the project folder: bg_000.jpg (the picture) + fg_000.png (the person, transparent)


def intro_size(src_wh, out_wh):
    """Frame size for the intro pictures: big enough to cover the output frame (never upscaled)."""
    sw, sh = src_wh
    f = min(1.0, max(out_wh[0] / sw, out_wh[1] / sh))
    return int(round(sw * f / 2) * 2), int(round(sh * f / 2) * 2)


def intro_frames(project_dir, src_name, seconds, out_wh, A, progress=None):
    """The first `seconds` of the cut as pictures + person cut-outs (Robust Video Matting, CPU). Cached: made
    again only when the video, length or size changes. Returns {"count", "stamp"}."""
    import subprocess

    import numpy as np
    import onnxruntime as ort
    from PIL import Image

    src = project_dir / src_name
    info = A["probe_video"](src)
    w, h = intro_size((int(info.get("width") or 1080), int(info.get("height") or 1080)), out_wh)
    count = max(1, int(round(seconds * 30)))
    key = f"{src_name}|{int(src.stat().st_mtime)}|{src.stat().st_size}|{count}|{w}x{h}|q97"
    d = project_dir / INTRO_DIR
    meta = d / "key.json"
    if meta.exists():
        old = json.loads(meta.read_text(encoding="utf-8"))
        if old.get("key") == key and (d / f"fg_{count - 1:03d}.png").exists():
            return {"count": count, "stamp": old["stamp"]}
    if not MODEL.exists():
        raise RuntimeError(f"The person cut-out model is missing: {MODEL}")
    d.mkdir(exist_ok=True)
    for f in d.glob("*.*"):
        f.unlink()
    ff = A.get("FFMPEG") or __import__("imageio_ffmpeg").get_ffmpeg_exe()
    raw = subprocess.run([ff, "-v", "error", "-i", str(src), "-t", f"{seconds + 0.1:.2f}",
                          "-vf", f"fps=30,scale={w}:{h}:flags=lanczos", "-frames:v", str(count),
                          "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], capture_output=True)
    if raw.returncode != 0:
        raise RuntimeError("Could not read the video: " + raw.stderr.decode("utf-8", "replace")[-500:])
    frames = np.frombuffer(raw.stdout, np.uint8)
    n = frames.size // (w * h * 3)
    if n == 0:
        raise RuntimeError("Could not read the video's first seconds.")
    frames = frames[: n * w * h * 3].reshape(n, h, w, 3)
    sess = ort.InferenceSession(str(MODEL), providers=["CPUExecutionProvider"])
    rec = [np.zeros((1, 1, 1, 1), np.float32)] * 4
    ratio = np.array([min(1.0, 512 / max(w, h))], np.float32)  # the model sees about 512 px
    for i in range(count):
        rgb = frames[min(i, n - 1)]
        x = (rgb.astype(np.float32) / 255).transpose(2, 0, 1)[None]
        _, pha, *rec = sess.run(None, {"src": x, "r1i": rec[0], "r2i": rec[1], "r3i": rec[2], "r4i": rec[3],
                                       "downsample_ratio": ratio})
        a = (np.clip(pha[0, 0], 0, 1) * 255).astype(np.uint8)
        Image.fromarray(rgb).save(d / f"bg_{i:03d}.jpg", quality=97, subsampling=0)
        fg = np.dstack([rgb * (a[..., None] > 0), a]).astype(np.uint8)
        Image.fromarray(fg, "RGBA").save(d / f"fg_{i:03d}.png", compress_level=3)
        if progress:
            progress((i + 1) / count)
    stamp = int(__import__("time").time())
    meta.write_text(json.dumps({"key": key, "stamp": stamp}), encoding="utf-8")
    return {"count": count, "stamp": stamp}


def intro_phrases(words, seconds, edits=None):
    """The words said in the first `seconds`, 2-3 at a time (like the reference), each shown until the next.
    edits: {start as "%.2f": replacement text} from the page."""
    ws = [w for w in words if w["start"] < seconds - 0.15]
    groups, cur = [], []
    for w in ws:
        txt = " ".join(x["text"] for x in cur + [w])
        if cur and (len(cur) >= 3 or len(txt) > 14 or w.get("line") != cur[-1].get("line")):
            groups.append(cur)
            cur = []
        cur.append(w)
    if cur:
        groups.append(cur)
    out = []
    for k, g in enumerate(groups):
        start = 0.0 if k == 0 else round(g[0]["start"], 2)
        text = " ".join(x["text"] for x in g)
        text = (edits or {}).get(f"{round(g[0]['start'], 2):.2f}", text)
        out.append({"start": start, "said": round(g[0]["start"], 2), "text": text})
    for k, p in enumerate(out):
        p["end"] = out[k + 1]["start"] if k + 1 < len(out) else seconds
    return [p for p in out if p["end"] > p["start"]]


def save_settings(project_dir, project, A, **changes):
    project[KEY] = {**(project.get(KEY) or {}), **changes}
    A["save_project"](project_dir, project)


def finished_videos(project_dir):
    vids = []
    for pat in SOURCES:
        for p in project_dir.glob(pat):
            if not p.stem.endswith("_audio") and not any(s in p.stem for s in SKIP) and p not in vids:
                vids.append(p)
    return sorted(vids, key=lambda p: p.stat().st_mtime, reverse=True)


def label(p):
    name = PRETTY.get(_template_key(p.stem), p.stem)
    when = datetime.datetime.fromtimestamp(p.stat().st_mtime).strftime("%d %b %H:%M")
    return f"{name} · {p.name} · rendered {when}"


def sound_props(project_dir, s):
    """The flash sound ({src, volume}) copied into the project folder, or None for no sound."""
    f = SOUNDS.get(s.get("sound"))
    if not f or not (SFX_DIR / f).exists() or float(s.get("sound_volume", 0.6)) <= 0:
        return None
    path = project_dir / SOUND_FILE
    data = (SFX_DIR / f).read_bytes()
    if not path.exists() or path.read_bytes() != data:
        path.write_bytes(data)
    return {"src": SOUND_FILE, "volume": round(float(s.get("sound_volume", 0.6)), 2)}


def intro_props(project_dir, project, A, s, out_wh):
    """The intro: its frames + cut-outs (made once) and the phrases from the transcript."""
    words = t1.spoken_words(project, A, True)
    if not words:
        raise RuntimeError("Intro words needs the transcript: transcribe the video in Subtitles first.")
    secs = round(float(s["intro_seconds"]), 2)
    src = t1.source_video(project_dir, project, A)
    bar = {}

    def progress(x):
        if "b" not in bar:
            bar["b"] = st.progress(0.0)
        bar["b"].progress(x, text=f"Cutting you out of the first {secs:g} s (only once; about 30 s)...")

    fr = intro_frames(project_dir, src, secs, out_wh, A, progress)
    if "b" in bar:
        bar["b"].empty()
    phrases = intro_phrases(words, secs, s.get("intro_edits"))
    return {"seconds": secs, "phrases": [{k: p[k] for k in ("start", "end", "text")} for p in phrases],
            "bg": f"{INTRO_DIR}/bg_", "fg": f"{INTRO_DIR}/fg_", "count": fr["count"],
            "line": round(float(s["intro_line"]), 3), "color": s.get("intro_color") or "#A9D3DF"}


def hook_props(project_dir, s, project=None, A=None, out_wh=None):
    hook = HOOKS.get(s["hook"]) or next(iter(HOOKS.values()))
    props = {"style": hook["style"], "speed": SPEEDS.get(s["speed"], 1.0)}
    if hook["style"] == "intro":
        props["intro"] = intro_props(project_dir, project, A, s, out_wh)
    snd = sound_props(project_dir, s)
    if snd:
        props["sound"] = snd
    return props


def build_props(project_dir, s, src_name, project=None, A=None, out_wh=None):
    props = {"src": src_name, **hook_props(project_dir, s, project, A, out_wh)}
    path = project_dir / "visualhook_props.json"
    path.write_text(json.dumps(props, ensure_ascii=False, indent=1), encoding="utf-8")
    return path, props


# ---- carried-forward template (rendered here once, with the hook)
def _template_module(key):
    if key == "talking1":
        return t1
    if key == "template2":
        import template2_preset as m
        return m
    if key == "talking3":
        import talking3_preset as m
        return m
    import template3_preset as m
    return m


def carried(project):
    key = (project.get("carry") or {}).get("template")
    return key if key in t1.CARRY_TEMPLATES else None


def build_finish(project_dir, project, A, key, s):
    """finish_props.json: the carried template's own props (its latest settings) + the hook."""
    mod = _template_module(key)
    src = t1.source_video(project_dir, project, A)
    base_props = json.loads(Path(mod.build_props(project_dir, project, A, src)).read_text(encoding="utf-8"))
    fmt = mod.settings(project)["format"]
    hook = hook_props(project_dir, s, project, A, t1.frame_size(fmt, project))
    props = {"base": t1.CARRY_TEMPLATES[key][0], "baseProps": base_props, "hook": hook}
    path = project_dir / "finish_props.json"
    path.write_text(json.dumps(props, ensure_ascii=False, indent=1), encoding="utf-8")
    return path, props, src, fmt


def _template_key(stem):
    return next((x for x in str(stem).split("_") if x in PRETTY), None)


def render_finish(project_dir, props_path, key, fmt, out_name=None):
    out = project_dir / (out_name or f"{key}_{fmt.replace(':', 'x')}_hook.mp4")
    if out.exists():
        out.unlink()
    t1.run_remotion(["render", "src/index.ts", "Finish", str(out), f"--props={props_path}", "--crf=18"], project_dir)
    return out


def render(project_dir, props_path, src):
    out = project_dir / f"{src.stem}_hook.mp4"
    if out.exists():
        out.unlink()
    t1.run_remotion(["render", "src/index.ts", COMPOSITION, str(out), f"--props={props_path}", "--crf=18"], project_dir)
    return out


def _sound_url(project_dir, pid, port, hook):
    """The hook's files (sound, intro frames) as URLs from the live preview server."""
    intro = hook.get("intro")
    if intro and not str(intro["bg"]).startswith("http"):
        meta = project_dir / INTRO_DIR / "key.json"
        stamp = json.loads(meta.read_text(encoding="utf-8"))["stamp"] if meta.exists() else 0
        for k, ext in (("bg", "jpg"), ("fg", "png")):
            pre = f"ih/{pid}_{stamp}/{k}_"
            for i in range(int(intro["count"])):
                t1._LiveHandler.files[f"{pre}{i:03d}.{ext}"] = str(project_dir / f"{intro[k]}{i:03d}.{ext}")
            intro = {**intro, k: f"http://127.0.0.1:{port}/{pre}"}
        hook = {**hook, "intro": intro}
    snd = hook.get("sound")
    if snd and not str(snd["src"]).startswith("http"):
        f = project_dir / snd["src"]
        if f.exists():
            name = f"p/{pid}_hook_{int(f.stat().st_mtime)}.wav"
            t1._LiveHandler.files[name] = str(f)
            hook["sound"] = {**snd, "src": f"http://127.0.0.1:{port}/{name}"}
    return hook


def live(project_dir, project, A, pid, props, src, info, finish=None):
    """The hook playing live (Remotion Player): on a finished video, or (finish = (fmt, total)) on the
    carried template drawn live."""
    try:
        with st.spinner("Preparing the live preview..."):
            bundle = t1.live_bundle()
            port = t1._live_server()
            video = t1.live_source(project_dir, project, A, "vh") if finish else None
    except Exception as exc:
        st.warning(f"Live preview is not available: {exc}")
        return
    t1._LiveHandler.files["live.js"] = str(bundle)
    if finish:
        fmt, total = finish
        props = json.loads(json.dumps(props))
        props["baseProps"] = t1.live_props(project_dir, pid, port, props["baseProps"], video)
        props["hook"] = _sound_url(project_dir, pid, port, props["hook"])
        comp, (w, h) = "Finish", t1.frame_size(fmt, project)
    else:
        vname = f"h/{pid}_{src.stem}_{int(src.stat().st_mtime)}.mp4"
        t1._LiveHandler.files[vname] = str(src)
        props = _sound_url(project_dir, pid, port, {**props, "src": f"http://127.0.0.1:{port}/{vname}"})
        comp, w, h = COMPOSITION, int(info.get("width") or 1080), int(info.get("height") or 1080)
        total = float(info.get("duration_seconds") or 1)
    seek_key = f"vh_seek_{pid}"
    opts = {"comp": comp, "props": props, "frames": max(1, int(total * 30)),
            "w": w // 2 * 2, "h": h // 2 * 2, "seek": 0.0, "seekId": st.session_state.get(seek_key, 0)}
    t1._live_component()(data={"bundle": f"http://127.0.0.1:{port}/live.js?v={int(bundle.stat().st_mtime)}",
                               "opts": opts}, key=f"vh_live_{pid}_{comp}")
    if st.button("▶ Play the hook again", key=f"vh_replay_{pid}", use_container_width=True):
        st.session_state[seek_key] = st.session_state.get(seek_key, 0) + 1
        st.rerun()
    st.caption("Live preview: the hook on your video, without rendering. Render below for the final file.")


# ------------------------------------------------------------------ the step (UI)
def intro_controls(project, A, pid, s, save):
    """Intro words: length, height and the words (from the transcript; each phrase can be retyped)."""
    a, b = st.columns([1, 1])
    secs = a.slider("Intro length (seconds)", 1.5, 4.0, float(s["intro_seconds"]), 0.1, key=f"vh_isec_{pid}",
                    help="How long the intro lasts before the template starts. The reference: about 2.5 s.")
    line = b.slider("Words height", 0.15, 0.85, float(s["intro_line"]), 0.01, key=f"vh_iline_{pid}",
                    help="0 = top, 1 = bottom. Put the words at about your eyes, so your head covers part of "
                         "them like the reference.")
    c, r, _ = st.columns([1, 1, 2])
    color = c.color_picker("Words colour", s.get("intro_color") or "#A9D3DF", key=f"vh_icol_{pid}",
                           help="Colour of the big words behind you. The reference: light blue #A9D3DF.")
    if r.button("Reference colour", key=f"vh_icolr_{pid}", help="Back to the reference light blue."):
        st.session_state.pop(f"vh_icol_{pid}", None)
        save(intro_color="#A9D3DF")
        st.rerun()
    if abs(secs - float(s["intro_seconds"])) > 1e-6 or abs(line - float(s["intro_line"])) > 1e-6             or color.upper() != (s.get("intro_color") or "#A9D3DF").upper():
        save(intro_seconds=round(secs, 2), intro_line=round(line, 3), intro_color=color.upper())
    words = t1.spoken_words(project, A, True)
    if not words:
        st.warning("Intro words needs the transcript: transcribe the video in Subtitles first.")
        return
    edits = dict(s.get("intro_edits") or {})
    phrases = intro_phrases(words, secs, edits)
    if not phrases:
        st.warning(f"Nothing is said in the first {secs:g} s, so there are no words for the intro.")
        return
    import pandas as pd
    said = [f"{p['said']:.2f}" for p in phrases]
    df = pd.DataFrame({"Time": [f"{p['start']:.1f}–{p['end']:.1f} s" for p in phrases],
                       "Words": [p["text"] for p in phrases]})
    st.caption("The words you say in the intro, 2-3 at a time (from the transcript). Retype any of them here; "
               "they show in capitals.")
    edited = st.data_editor(df, key=f"vh_iwords_{pid}_{'_'.join(said)}", hide_index=True, num_rows="fixed",
                            use_container_width=False, disabled=["Time"],
                            column_config={"Time": st.column_config.TextColumn(width="small"),
                                           "Words": st.column_config.TextColumn(width="large")})
    new = dict(edits)
    for k, (old, txt) in enumerate(zip(df["Words"], edited["Words"])):
        txt = str(txt or "").strip()
        if txt and txt != old:
            new[said[k]] = txt
    if st.button("↺ Words from the transcript again", key=f"vh_ireset_{pid}", disabled=not edits):
        save(intro_edits={})
        st.session_state.pop(f"vh_iwords_{pid}_{'_'.join(said)}", None)
        st.rerun()
    if new != edits:
        save(intro_edits=new)


def step(project_dir, project, A):
    pid = project["project_id"]

    def save(**ch):
        save_settings(project_dir, project, A, **ch)

    problem = t1.remotion_problem()
    if problem:
        st.error(problem)
        return
    key = carried(project)
    vids = finished_videos(project_dir)
    if not key and not vids:
        st.info("Nothing to put the hook on yet. In capturedbytahaa, poorvayy, aarav or vlogs, use **Carry forward "
                "to Visual hook** (their last step) to render it here once with the hook, or **Render** it first.")
        return
    s = settings(project)

    # ---- 1. video
    with st.expander("1 · Video", expanded=True):
        CARRY = "carry"
        options = ([CARRY] if key else []) + [p.name for p in vids]
        names = {p.name: label(p) for p in vids}
        if key:
            names[CARRY] = (f"{t1.CARRY_TEMPLATES[key][1]} · carried forward (not rendered yet; renders once here, "
                            "with the hook)")
        cur = s.get("video") if s.get("video") in options else options[0]
        pick = st.selectbox("Put the hook on", options, index=options.index(cur), format_func=names.get,
                            key=f"vh_vid_{pid}", help="The carried-forward template (always with its page's latest "
                                                        "settings), then your finished videos, newest first.")
        if pick != s.get("video"):
            save(video=pick)
        is_carry = pick == CARRY
        if is_carry:
            st.caption(f"Change the words, colours or B-roll on the {t1.CARRY_TEMPLATES[key][1]} page; this page "
                       "always uses its latest settings.")

    # ---- 2. hook
    with st.expander("2 · Hook", expanded=True):
        hooks = list(HOOKS)
        hook = st.radio("Hook style", hooks, index=hooks.index(s["hook"]) if s["hook"] in hooks else 0,
                        key=f"vh_hook_{pid}", horizontal=True)
        st.caption(HOOKS[hook]["about"])
        speeds = list(SPEEDS)
        speed = st.radio("Speed", speeds, index=speeds.index(s["speed"]) if s["speed"] in speeds else 0,
                         key=f"vh_speed_{pid}", horizontal=True)
        sounds = list(SOUNDS)
        a, b = st.columns([1, 1])
        sound = a.radio("Hook sound", sounds, index=sounds.index(s["sound"]) if s["sound"] in sounds else 0,
                        key=f"vh_sound_{pid}", horizontal=True, help="Played on the flash (Flash in) or at the very start (Intro words).")
        vol = b.slider("Sound volume", 0.1, 1.0, float(s.get("sound_volume", 0.6)), 0.05, key=f"vh_svol_{pid}",
                       disabled=SOUNDS.get(sound) is None)
        if (hook, speed, sound) != (s["hook"], s["speed"], s["sound"]) or abs(vol - float(s["sound_volume"])) > 1e-6:
            save(hook=hook, speed=speed, sound=sound, sound_volume=vol)
            s = settings(project)
        if HOOKS[hook]["style"] == "intro":
            intro_controls(project, A, pid, s, save)
            s = settings(project)

        try:
            if is_carry:
                props_path, props, src_name, fmt = build_finish(project_dir, project, A, key, s)
                total = float(A["probe_video"](project_dir / src_name).get("duration_seconds") or 1)
                src, info = None, None
            else:
                src = project_dir / pick
                info = A["probe_video"](src)
                props_path, props = build_props(project_dir, s, src.name, project, A,
                                                (int(info.get("width") or 1080), int(info.get("height") or 1080)))
        except Exception as exc:
            st.error(f"Could not prepare the video: {exc}")
            return

    # ---- 3. preview
    with st.expander("3 · Preview", expanded=True):
        left, _ = st.columns([1, 1])
        with left:
            live(project_dir, project, A, pid, props, src, info, finish=(fmt, total) if is_carry else None)

    # ---- 4. render
    with st.expander("4 · Render", expanded=True):
        if is_carry:
            out_name = A["final_name"](project, f"{key}_{fmt.replace(':', 'x')}_hook.mp4")
            st.caption(f"Renders {t1.CARRY_TEMPLATES[key][1]} with the hook in one go: {out_name}. About 2-4 minutes "
                       "for a 35 s video.")
        else:
            st.caption(f"Makes {src.stem}_hook.mp4 next to the template video. About 1-3 minutes for a 35 s video.")
        rc, cc = st.columns(2)
        outro_step = next((x for x in A.get("STEPS", []) if x.endswith("Outro")), None)
        if is_carry and outro_step and cc.button("➡ Carry forward to Outro (no render)", key=f"vh_carry_{pid}",
                                                 use_container_width=True,
                                                 help="Don't render now. The Outro page renders the template, this "
                                                      "hook and the outro in one go."):
            project.setdefault("outro", {})["with_hook"] = True
            project["outro"]["video"] = "carry"
            A["save_project"](project_dir, project)
            st.session_state["_goto"] = outro_step
            st.rerun()
        if rc.button("Render with the hook", type="primary", key=f"vh_render_{pid}", use_container_width=True):
            try:
                with st.spinner("Rendering with Remotion..."):
                    out = (render_finish(project_dir, props_path, key, fmt,
                                         A["final_name"](project, f"{key}_{fmt.replace(':', 'x')}_hook.mp4"))
                           if is_carry
                           else render(project_dir, props_path, src))
                st.session_state[f"vh_out_{pid}"] = str(out)
            except Exception as exc:
                st.error(str(exc))
        res = st.session_state.get(f"vh_out_{pid}")
        if res and Path(res).exists():
            v, dl = st.columns([1, 1])
            v.video(res)
            dl.success(f"Rendered: {Path(res).name}")
            dl.caption(f"Saved in: {Path(res).parent}")
            dl.download_button("Download video", Path(res).read_bytes(),
                                file_name=A["download_name"](project, Path(res).name), key=f"vh_dl_{pid}")
