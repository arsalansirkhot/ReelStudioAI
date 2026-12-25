"""Talking3 style for Reel Studio AI (reference: talking3.mp4, a night vlog).

  * the plain cut video, no zoom or colour grade
  * captions: white bold lowercase near the face, a short phrase at a time, no animation
  * big words: words you pick, shown alone and about twice the size
  * opening: the first seconds build up word by word in big text

Rendered with the Remotion composition "Talking3" in D:\\ClaudeAIVideoEdit\\remotion. Reuses talking1_preset
(word grid, live preview, Remotion runner, carry forward). The words come from the step 4 transcript.
"""
import json
from pathlib import Path

import pandas as pd
import streamlit as st

import talking1_preset as t1

KEY = "talking3"
COMPOSITION = "Talking3"
FORMATS = {"9:16 · Reels": "9:16", "4:5 · Instagram feed": "4:5", "1:1 · Square": "1:1", "16:9 · Landscape": "16:9", "Same as the video": "source"}
DEFAULTS = dict(format="9:16", chunk=4, opening=2.0, text_line=0.45, size=1.0, lower=True, focus=0.4,
                romanize=t1.DEFAULTS.get("romanize", True), pop_on=True, pop_volume=0.5)
SHOW = ["Caption", "Big word"]
KIND_COLOURS = ["#5f6670", "#c99a06"]
LINE_COLS = ["Time", "Line", "Big words", t1.POP_COL]


def settings(project):
    return {**DEFAULTS, **(project.get(KEY) or {})}


def save_settings(project_dir, project, A, **changes):
    project[KEY] = {**(project.get(KEY) or {}), **changes}
    A["save_project"](project_dir, project)


def build_props(project_dir, project, A, src):
    s = settings(project)
    words = t1.spoken_words(project, A, s["romanize"])
    big = []
    for p in s.get("big") or []:
        if not str(p.get("Text", "")).strip():
            continue
        item = {"start": float(p["Start"]), "end": float(p["End"]), "text": str(p["Text"]).strip()}
        if p.get("Pop") is False:
            item["pop"] = False
        big.append(item)
    big.sort(key=lambda x: x["start"])
    props = {"src": src, "format": s["format"],
             "words": [{"start": w["start"], "end": w["end"], "text": w["text"], "line": w["line"]} for w in words],
             "big": big, "chunk": int(s["chunk"]), "opening": float(s["opening"]), "textLine": float(s["text_line"]),
             "size": float(s["size"]), "lower": bool(s["lower"]), "focus": float(s["focus"])}
    if s.get("full_subs", True):
        props["subs"] = t1.full_sub_lines(project, A, s["romanize"])
    pop = t1.pop_props(project_dir, s)
    if pop:
        props["pop"] = pop
    path = project_dir / "talking3_props.json"
    path.write_text(json.dumps(props, ensure_ascii=False, indent=1), encoding="utf-8")
    return path


def render_video(project_dir, project, A):
    src = t1.source_video(project_dir, project, A)
    props = build_props(project_dir, project, A, src)
    s = settings(project)
    out = project_dir / A["final_name"](project, f"talking3_{s['format'].replace(':', 'x')}.mp4")
    t1.run_remotion(["render", "src/index.ts", COMPOSITION, str(out), f"--props={props}", "--crf=18"], project_dir)
    return out


# ------------------------------------------------------------------ the grid (one row per line)
def _line_rows(words, groups, rows, owner, big):
    lines = t1.t1_line_rows(words, groups, rows, owner, big)
    for ln, v in zip(lines, t1.pop_values(words, groups, big, lambda it: True)):
        ln[t1.POP_COL] = v
    return lines


def _as_t1(rec):
    """A grid row in the shape talking1's line logic expects (no colour / B&W columns here)."""
    text = str(t1.cell(rec.get("Big words"))).strip()
    return {"Punch words": text, "Colour": "Main" if text else None, "B&W": False,
            t1.POP_COL: rec.get(t1.POP_COL)}


def _grid(pid, rev, words, rows, owner, big, store):
    groups = t1.line_groups(words)
    changed = t1.word_picker("t3k", pid, words, groups, owner)
    if changed:
        store(t1.t1_apply_picks(words, groups, rows, owner, [None] * len(words), big, [], changed))
    st.markdown("**Sound and exact text of each line**")
    lines = _line_rows(words, groups, rows, owner, big)
    table = [{"Time": ln["Time"], "Line": ln["Line"], "Big words": ln["Punch words"], t1.POP_COL: ln[t1.POP_COL]}
             for ln in lines]
    df = pd.DataFrame(table, columns=LINE_COLS)
    edited = t1.grid_editor(
        df, f"t3k_grid_{pid}_{rev}",
        {"Time": st.column_config.NumberColumn(format="%.2f", width="small"),
         "Line": st.column_config.TextColumn(width="medium"),
         "Big words": st.column_config.TextColumn(
             width="medium", help="The word(s) of this line shown alone, big (e.g. 'exponentially'). Several: "
                                  "separate with commas. Empty = only the normal captions."),
         t1.POP_COL: st.column_config.CheckboxColumn(help=t1.POP_COL_HELP)},
        disabled=["Time", "Line"])
    if t1.grid_changed(edited, df, ["Big words", t1.POP_COL]):
        recs = edited.to_dict("records")
        b2, notes = big, []
        if t1.grid_changed(edited, df, ["Big words"]):
            old = [_as_t1({"Big words": ln["Punch words"], t1.POP_COL: ln[t1.POP_COL]}) for ln in lines]
            b2, _, notes = t1.t1_apply_line_rows(words, groups, rows, owner, [None] * len(words), big, [],
                                                 old, [_as_t1(r) for r in recs])
        if t1.grid_changed(edited, df, [t1.POP_COL]):
            b2, n2 = t1.apply_pop_col(words, groups, b2, lines, recs, lambda it: True)
            notes += n2
        store(b2, ("⚠ " + " ".join(notes)) if notes else None, grid=edited)


# ------------------------------------------------------------------ the step (UI)
def step(project_dir, project, A):
    pid = project["project_id"]

    def save(**ch):
        save_settings(project_dir, project, A, **ch)

    s = settings(project)
    # ---- 1. look
    with st.expander("1 · Output", expanded=True):
        labels = list(FORMATS)
        cur = next((k for k, v in FORMATS.items() if v == s["format"]), labels[0])
        fmt = FORMATS[st.radio("Output", labels, index=labels.index(cur), horizontal=True, key=f"t3k_fmt_{pid}")]
        if fmt != s["format"]:
            save(format=fmt)
            s = settings(project)

        problem = t1.remotion_problem()
        if problem:
            st.error(problem)
            return
        keep = A["ensure_keep"](project_dir, project)
        if not keep:
            st.info(A["NO_PROJECT_MSG"])
            return
        if not project.get("transcript"):
            st.info("First transcribe the video in Subtitles and correct the words there. "
                    "The words here come from that transcript.")
            return
        if project.get("transcript_keep_version") != project.get("keep_version"):
            st.warning("You changed the cut after transcribing. Transcribe again in Subtitles before using this style.")
            return
        _, total = A["_offsets"](keep)
        try:
            with st.spinner("Preparing the cut video..."):
                src = t1.source_video(project_dir, project, A)
        except Exception as exc:
            st.error(str(exc))
            return

    # ---- 2. words
    with st.expander("2 · Words", expanded=True):
        words = t1.spoken_words(project, A, s["romanize"])
        if "big" not in s:  # starts as plain captions: you pick the big words
            save(big=[])
            s = settings(project)
        big = s.get("big") or []
        rows, owner, _ = t1.t1_plan_rows(words, big, [])
        rev_key = f"t3k_grid_rev_{pid}"
        rev = st.session_state.get(rev_key, 0)

        def store(new_big, note=None, grid=None):
            changed = new_big != big
            if changed:
                save(big=new_big)
            if grid is None or not t1.grid_keep(f"t3k_applied_{pid}", grid, changed):
                st.session_state[rev_key] = rev + 1
            if note:
                st.session_state[f"t3k_note_{pid}"] = note
            st.rerun()

        c1, c2, c3 = st.columns([4, 1, 1])
        c1.caption(t1.PICK_HELP.format(big="big") + " The rest shows in the captions, a few at a time. "
                   "Changes save straight away and show in the live "
                   "preview.")
        if c2.button("✨ Suggest for me", key=f"t3k_sugg_{pid}", use_container_width=True,
                     help="Pick big words for you (the strongest word of a few lines)."):
            store([{**p, "Pop": False} for p in t1.suggest_punch(project, A, s["romanize"])], "New suggestion made.")
        if c3.button("⌫ All captions", key=f"t3k_clear_{pid}", use_container_width=True,
                     help="Remove every big word: all lines back to plain captions."):
            store([], "All lines are plain captions now.")
        note = st.session_state.pop(f"t3k_note_{pid}", None)
        if note:
            st.toast(note.lstrip("⚠ "), icon="⚠️" if note.startswith("⚠") else "✅")

        sel, idx = None, []  # no timeline selection (the timeline was removed)
        grid_col, live_col = st.columns([5, 3])
        with live_col:
            t1.sticky_column(f"t3k_livebox_{pid}")
            live_slot = st.container(key=f"t3k_livebox_{pid}")
        with grid_col:
            _grid(pid, rev, words, rows, owner, big, store)

        # ---- settings
        a, b = st.columns(2)
        opening = a.slider("Word-by-word opening (seconds)", 0.0, 6.0, float(s["opening"]), 0.5, key=f"t3k_open_{pid}",
                           help="For this long at the start, the words appear one by one in big text. 0 = off.")
        chunk = b.slider("Most words in one caption", 1, 7, int(s["chunk"]), 1, key=f"t3k_chunk_{pid}",
                         help="The reference shows 2-5 words at a time. Long lines are split evenly.")
        t1.pop_controls(pid, "t3k", s, save, "big words")
        s = settings(project)
        t1.full_subs_control(pid, "t3k", s, save, "While a big word is up, the whole spoken line shows at the bottom. "
                                                  "The rest of the time the short captions stay near your face. "
                                                  "Off = like the reference.")
        with st.expander("⚙ More settings: text height and size, lowercase, crop"):
            c, d = st.columns(2)
            line = c.slider("Text height (put it near the face)", 0.15, 0.85, float(s["text_line"]), 0.01,
                            key=f"t3k_line_{pid}", help="0 = top, 1 = bottom. The reference has it at about 0.45.")
            size = c.slider("Text size", 0.6, 1.8, float(s["size"]), 0.05, key=f"t3k_size_{pid}",
                            help="1 = like the reference.")
            lower = d.checkbox("lowercase, like the reference", value=bool(s["lower"]), key=f"t3k_lower_{pid}")
            focus = d.slider("Which part of the picture to keep when cropping", 0.0, 1.0, float(s["focus"]), 0.05,
                             key=f"t3k_focus_{pid}", help="When the frame is a different shape from your video "
                                                          "(e.g. 16:9 from square footage): 0 = keep the top, "
                                                          "1 = keep the bottom.")
            rom = d.checkbox("Write Devanagari words in Roman letters", value=bool(s["romanize"]), key=f"t3k_rom_{pid}")
        new = dict(opening=opening, chunk=chunk, text_line=line, size=size, lower=lower, focus=focus, romanize=rom)
        if any(new[k] != s.get(k) for k in new):
            save(**new)
            st.rerun()
        s = settings(project)

        with live_slot:
            try:
                t1.live_preview(project_dir, project, A, "t3k", COMPOSITION, build_props(project_dir, project, A, src),
                                s["format"], total, t1.tapped("t3k", pid))
            except Exception as exc:
                st.warning(f"Live preview is not available: {exc}")

    # ---- 3. render
    with st.expander("3 · Render or carry forward", expanded=True):
        st.caption("Render the video now (about 2-4 minutes for 35 s), or carry it forward to the Visual hook page "
                   "and render it there once, with the hook (and the outro).")
        rc, cc = st.columns(2)
        t1.carry_button(project_dir, project, A, KEY, cc)
        if rc.button("Render aarav video", type="primary", key=f"t3k_render_{pid}", use_container_width=True):
            try:
                with st.spinner("Rendering with Remotion..."):
                    out = render_video(project_dir, project, A)
                st.session_state[f"t3k_out_{pid}"] = str(out)
            except Exception as exc:
                st.error(str(exc))
        res = st.session_state.get(f"t3k_out_{pid}")
        if res and Path(res).exists():
            v, d = st.columns([1, 1])
            v.video(res)
            d.success(f"Rendered: {Path(res).name}")
            d.caption(f"Saved in: {Path(res).parent}")
            d.download_button("Download video", Path(res).read_bytes(),
                                file_name=A["download_name"](project, Path(res).name), key=f"t3k_dl_{pid}")
