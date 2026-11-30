"""Merge clips tab for Reel Studio AI: the first step, before Clean audio.

Add several videos (upload, or paste their paths), they are put in name order (clip2 before clip10), move them
around if needed, then merge them into one video. The merged video becomes a new project, ready for Clean audio
and the other steps.

Clips that match (same codec, size, frame rate and audio) are joined without re-encoding: instant and lossless.
Otherwise they are re-encoded to the first clip's size and frame rate (other shapes get black bars).
The clips wait in projects/_merge until they are merged.
"""
import json
import os
import re
import shutil
import subprocess
from pathlib import Path

import streamlit as st

STAGE_NAME = "_merge"
SAVE_DIR = Path.home() / "Videos" / "Reel Studio merged"  # "Merge and save the video only" goes here


def stage_dir(A):
    d = A["PROJECTS_DIR"] / STAGE_NAME
    d.mkdir(parents=True, exist_ok=True)
    return d


def natural_key(name):
    """clip2 before clip10; case doesn't matter."""
    return [int(p) if p.isdigit() else p.lower() for p in re.split(r"(\d+)", name)]


def load(A):
    return A["load_json"](stage_dir(A) / "clips.json", {"clips": []})


def save(A, data):
    (stage_dir(A) / "clips.json").write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")


def stream_info(A, path):
    """Size, fps, duration and a signature of the streams (to know whether the clips can be joined as they are)."""
    err = subprocess.run([A["FFMPEG"], "-hide_banner", "-i", str(path)], capture_output=True, text=True).stderr
    info = A["probe_video"](Path(path))
    v = re.search(r"Stream #\S+.*?Video: (\w+)[^,]*, (\w+)", err)
    a = re.search(r"Stream #\S+.*?Audio: (\w+).*?, (\d+) Hz, ([\w.()]+)", err)
    rot = re.search(r"rotation of (-?\d+(?:\.\d+)?) degrees", err)
    # phones record a variable frame rate (the average differs per clip), so compare the nominal rate and timebase
    tb = re.search(r"([\d.k]+) tbr, ([\d.k]+) tbn", err)
    sig = [v.group(1) if v else "", v.group(2) if v else "", info["width"], info["height"],
           tb.groups() if tb else info["fps"],
           rot.group(1) if rot else "0", a.group(1) if a else "", a.group(2) if a else "", a.group(3) if a else ""]
    return {"w": info["width"], "h": info["height"], "fps": info["fps"], "dur": info["duration_seconds"] or 0.0,
            "audio": bool(a), "sig": sig}


def add_clip(A, data, src_path=None, uploaded=None):
    stage = stage_dir(A)
    name = uploaded.name if uploaded is not None else Path(src_path).name
    n = 1 + max([int(c["id"][1:]) for c in data["clips"]] or [0])
    cid = f"C{n}"
    dest = stage / f"{cid}_{A['safe_name'](name)}"
    if uploaded is not None:
        uploaded.seek(0)
        with open(dest, "wb") as f:
            shutil.copyfileobj(uploaded, f, 16 * 1024 * 1024)
    else:
        try:
            os.link(src_path, dest)  # instant on the same drive
        except Exception:
            shutil.copyfile(src_path, dest)
    info = stream_info(A, dest)
    thumb = stage / f"{cid}.jpg"
    try:
        A["run_ffmpeg"](["-ss", str(min(1.0, info["dur"] / 2)), "-i", str(dest), "-frames:v", "1",
                         "-vf", "scale=200:-2", str(thumb)])
    except Exception:
        thumb = None
    data["clips"].append({"id": cid, "name": name, "file": dest.name, "thumb": thumb.name if thumb else None,
                          "size_mb": round(dest.stat().st_size / 1048576, 1), **info})


def remove_clip(A, data, cid):
    stage = stage_dir(A)
    for c in [c for c in data["clips"] if c["id"] == cid]:
        for f in (c["file"], c.get("thumb")):
            if f and (stage / f).exists():
                (stage / f).unlink()
        data["clips"].remove(c)


def clear_stage(A):
    shutil.rmtree(stage_dir(A), ignore_errors=True)


def fmt_fps(f):
    return f"{float(f):.2f}".rstrip("0").rstrip(".") if f else "?"


def fmt_dur(s):
    s = float(s or 0)
    return f"{int(s // 60)}:{s % 60:04.1f}"


# ------------------------------------------------------------------ merging
def merge(A, clips, out):
    stage = stage_dir(A)
    files = [stage / c["file"] for c in clips]
    total = sum(float(c["dur"]) for c in clips)
    same = all(c["audio"] for c in clips) and all(c["sig"] == clips[0]["sig"] for c in clips)
    if same:  # join as they are: instant, no quality loss
        lst = stage / "concat.txt"
        lst.write_text("".join(f"file '{f.as_posix()}'\n" for f in files), encoding="utf-8")
        try:
            A["run_ffmpeg"](["-f", "concat", "-safe", "0", "-i", str(lst), "-c", "copy", "-movflags", "+faststart",
                             str(out)])
            got = A["probe_video"](out)["duration_seconds"] or 0
            if abs(got - total) <= 0.3 * len(clips) + 0.5:
                return "joined without re-encoding"
        except Exception:
            pass
    # re-encode to the first clip's size and frame rate
    w, h = int(clips[0]["w"] or 1080) // 2 * 2, int(clips[0]["h"] or 1920) // 2 * 2
    fps = float(clips[0]["fps"] or 30)
    pre, parts, k = [], [], 0
    for c, f in zip(clips, files):
        pre += ["-i", str(f)]
    for i, c in enumerate(clips):
        d = max(0.05, float(c["dur"]))
        parts.append(f"[{i}:v]scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,"
                     f"setsar=1,fps={fps},format=yuv420p,trim=0:{d:.3f},setpts=PTS-STARTPTS[v{i}]")
        if c["audio"]:
            parts.append(f"[{i}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad,"
                         f"atrim=0:{d:.3f},asetpts=PTS-STARTPTS[a{i}]")
        else:  # a silent clip: add silence so the sound stays in sync
            pre += ["-f", "lavfi", "-t", f"{d:.3f}", "-i", "anullsrc=r=48000:cl=stereo"]
            parts.append(f"[{len(clips) + k}:a]asetpts=PTS-STARTPTS[a{i}]")
            k += 1
    graph = ";".join(parts) + ";" + "".join(f"[v{i}][a{i}]" for i in range(len(clips))) + \
        f"concat=n={len(clips)}:v=1:a=1[v][a]"
    A["run_graph"](pre, graph, ["-map", "[v]", "-map", "[a]", "-c:v", "libx264", "-preset", "veryfast", "-crf", "18",
                                "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", str(out)],
                   str(stage), stage / "merge_graph.txt")
    return f"re-encoded to {w}×{h} at {fps:g} fps"


# ------------------------------------------------------------------ the step (UI)
def step(A, idx):
    data = load(A)
    clips = data["clips"]

    # ---- 1. add
    with st.expander("1 · Add videos", expanded=True):
        up_rev = st.session_state.get("merge_up_rev", 0)
        ups = st.file_uploader("Choose videos (you can pick several at once)", type=A["VIDEO_TYPES"],
                               accept_multiple_files=True, key=f"merge_up_{up_rev}")
        paths = st.text_area("Or paste full paths of videos on this computer, one per line (faster for big files)",
                             placeholder="C:\\Users\\you\\Videos\\clip1.mp4\nC:\\Users\\you\\Videos\\clip2.mp4",
                             key=f"merge_paths_{up_rev}", height=90)
        plist = [A["clean_path"](p) for p in paths.splitlines() if p.strip()]
        if st.button("Add these videos", type="primary", disabled=not (ups or plist), key="merge_add"):
            in_name_order = [c["id"] for c in clips] == [c["id"] for c in sorted(clips, key=lambda c: natural_key(c["name"]))]
            before = {c["id"] for c in clips}
            problems = []
            with st.spinner("Saving the videos..."):
                for u in ups or []:
                    try:
                        add_clip(A, data, uploaded=u)
                    except Exception as exc:
                        problems.append(f"{u.name}: {exc}")
                for p in plist:
                    if not Path(p).is_file():
                        problems.append(f"Not found: {p}")
                        continue
                    try:
                        add_clip(A, data, src_path=p)
                    except Exception as exc:
                        problems.append(f"{Path(p).name}: {exc}")
            new = sorted([c for c in data["clips"] if c["id"] not in before], key=lambda c: natural_key(c["name"]))
            old = [c for c in data["clips"] if c["id"] in before]
            # name order, unless you already moved clips around: then the new ones go at the end (in name order)
            data["clips"] = sorted(old + new, key=lambda c: natural_key(c["name"])) if in_name_order else old + new
            save(A, data)
            st.session_state["merge_up_rev"] = up_rev + 1
            if problems:
                st.session_state["merge_problems"] = problems
            st.rerun()
        for p in st.session_state.pop("merge_problems", []):
            st.error(p)
        if not clips:
            st.info("No videos added yet.")
            return

    # ---- 2. order
    with st.expander("2 · Order", expanded=True):
        total = sum(float(c["dur"]) for c in clips)
        top = st.columns([3, 1, 1])
        top[0].caption(f"{len(clips)} videos · {fmt_dur(total)} in total. They play top to bottom. Use the arrows to "
                       "move a video.")
        if top[1].button("↺ Sort by name", key="merge_sort", use_container_width=True):
            data["clips"] = sorted(clips, key=lambda c: natural_key(c["name"]))
            save(A, data)
            st.rerun()
        if top[2].button("🗑 Remove all", key="merge_clear", use_container_width=True):
            clear_stage(A)
            st.rerun()
        stage = stage_dir(A)
        for i, c in enumerate(clips):
            row = st.columns([0.4, 1.1, 4, 0.55, 0.55, 0.55, 0.55], vertical_alignment="center")
            row[0].markdown(f"**{i + 1}**")
            if c.get("thumb") and (stage / c["thumb"]).exists():
                row[1].image(str(stage / c["thumb"]), use_container_width=True)
            shape = f"{c['w']}×{c['h']}" if c.get("w") else "?"
            row[2].markdown(f"**{c['name']}**  \n{fmt_dur(c['dur'])} · {shape} · {fmt_fps(c.get('fps'))} fps · "
                            f"{c['size_mb']} MB" + ("" if c["audio"] else " · no sound"))
            move = None
            if row[3].button("⬆", key=f"merge_up_{c['id']}", disabled=i == 0, help="Move up"):
                move = (i, i - 1)
            if row[4].button("⬇", key=f"merge_dn_{c['id']}", disabled=i == len(clips) - 1, help="Move down"):
                move = (i, i + 1)
            watching = st.session_state.get("merge_watch") == c["id"]
            if row[5].button("⏹" if watching else "▶", key=f"merge_pv_{c['id']}",
                             help="Close the preview" if watching else "Preview this video"):
                st.session_state["merge_watch"] = None if watching else c["id"]
                st.rerun()
            if row[6].button("✕", key=f"merge_rm_{c['id']}", help="Remove this video"):
                remove_clip(A, data, c["id"])
                save(A, data)
                st.rerun()
            if watching and (stage / c["file"]).exists():
                pv, _ = st.columns([1, 2])
                pv.video(str(stage / c["file"]), autoplay=True)
            if move:
                a, b = move
                clips[a], clips[b] = clips[b], clips[a]
                save(A, data)
                st.rerun()

    # ---- 3. merge
    with st.expander("3 · Merge", expanded=True):
        same = all(c["audio"] for c in clips) and all(c["sig"] == clips[0]["sig"] for c in clips)
        if len(clips) < 2:
            st.caption("Add at least two videos to merge.")
        elif same:
            st.caption("These videos match (same size, frame rate and sound), so they are joined as they are: "
                       "quick and with no quality loss.")
        else:
            st.caption(f"These videos differ in size, frame rate or sound, so they are re-encoded to the first video's "
                       f"size ({clips[0]['w']}×{clips[0]['h']}). This takes a while (roughly the length of the video).")
        default_name = f"merged_{Path(clips[0]['name']).stem}"
        typed = st.text_input("Project name", key="merge_pname", placeholder=f"e.g. Diwali reel (blank = {default_name})",
                              help="Used for the merged video, the project folder and the names of the videos you "
                                   "download.")
        name = typed.strip() or default_name
        go, save_only = st.columns([1, 1])
        if save_only.button("Merge and save the video only", disabled=len(clips) < 2, key="merge_save",
                            use_container_width=True,
                            help="Just the merged video, no project. The clips stay listed here, so you can "
                                 "still start a project from them."):
            try:
                SAVE_DIR.mkdir(parents=True, exist_ok=True)
                out = SAVE_DIR / (A["safe_name"](Path(name.strip() or "merged").stem) + ".mp4")
                if out.exists():
                    out.unlink()
                with st.spinner("Merging the videos..."):
                    how = merge(A, clips, out)
                st.session_state["merge_saved"] = (str(out), f"Merged {len(clips)} videos ({how}).")
            except Exception as exc:
                st.error(str(exc))
        saved = st.session_state.get("merge_saved")
        if saved and Path(saved[0]).exists():
            f = Path(saved[0])
            v, info = st.columns([1, 1])
            v.video(str(f))
            info.success(f"{saved[1]} Saved: {f.name}")
            info.caption(f"Saved in: {f.parent}")
            if f.stat().st_size < 500 * 1024 * 1024:
                info.download_button("Download video", f.read_bytes(), file_name=f.name, key="merge_dl")
            else:
                info.caption("Too large to download through the browser; open it from the folder above.")
        if go.button("Merge and start a project", type="primary", disabled=len(clips) < 2, key="merge_go",
                     use_container_width=True):
            ok = False
            try:
                out = stage / (A["safe_name"](Path(name.strip() or "merged").stem) + ".mp4")
                with st.spinner("Merging the videos..."):
                    how = merge(A, clips, out)
                with st.spinner("Starting the project..."):
                    project_dir, project = A["new_project"](None, str(out), name.strip())
                with st.spinner("Reading audio and building the preview copy. Large files take a few minutes..."):
                    A["prepare_project"](project_dir, project)
                project["merged_from"] = [c["name"] for c in clips]
                A["save_project"](project_dir, project)
                clear_stage(A)
                st.session_state.pop("merge_pname", None)  # the next merge starts with an empty name
                st.session_state["merge_done"] = f"Merged {len(clips)} videos ({how}) into {out.name}."
                st.session_state["_select_pid"] = project["project_id"]
                ok = True
            except Exception as exc:
                st.error(str(exc))
            if ok:  # on to the next step (Clean audio) with the new project selected
                A["goto"](A["STEPS"][idx + 1])
