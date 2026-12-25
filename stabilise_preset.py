"""Stabilise step for Reel Studio AI: takes the shake out of handheld video with as little cropping as possible.

It comes right after Clean audio. The steadied picture becomes the project's main video, so every later step (remove
pauses, repeats, subtitles, templates and all exports) uses it automatically. The sound is copied untouched.

How it works (the same method as the Stabilise tool in the MobileReelStudio phone app):
  1. measure: follow a few hundred points from frame to frame and work out how the camera moved, turned and zoomed.
     The result is kept (stabilise_motion.npz), so trying another strength does not measure again.
  2. plan: find a smooth way through that movement that never needs more cropping than the chosen strength allows,
     then enlarge the whole video once, by only as much as is really needed.
  3. render: move every frame of the original onto that smooth way.
It can't remove blur inside a frame, or the jelly-like wobble some phone sensors give.

Files: video_stable.mp4 is always steady picture + ORIGINAL sound. With Clean audio on, the main video is
video_clean.mp4 = steady picture + clean sound. Both steps keep to this, so they work in any order and undo separately.
Kept in its own file so app updates keep it (update.ps1 installs it).
"""
import queue
import re
import shutil
import subprocess
import tempfile
import threading
import time
from pathlib import Path

import numpy as np
import streamlit as st

try:
    import cv2
except Exception:  # not installed yet: the step explains it, the rest of the app keeps working
    cv2 = None

STABLE_VIDEO = "video_stable.mp4"
CLEAN_VIDEO = "video_clean.mp4"
MOTION_FILE = "stabilise_motion.npz"
MOTION_VERSION = 1
PREVIEW_LEN = 10.0
TRACK_SIZE = 640  # long side of the small copy that is measured
# crop: most of the width and height that may be given up; calm: seconds of movement that are evened out
STRENGTHS = {
    "Balanced (recommended)": dict(crop=0.09, calm=1.2),
    "Least cropping": dict(crop=0.04, calm=0.6),
    "Steadiest": dict(crop=0.16, calm=2.5),
}
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)


# ------------------------------------------------------------------ measuring the camera's movement
# A movement is x, y, turn, size: a point p goes to p * e^size, turned, then moved. Points count from the middle.
def _fit(p, q, w):
    """The movement that fits p -> q best (complex numbers), as (a, b) with q = a * p + b."""
    s = w.sum()
    if not s > 0:
        return None
    pm, qm = (w * p).sum() / s, (w * q).sum() / s
    d = p - pm
    n = (w * np.abs(d) ** 2).sum()
    if n < 1e-6:
        return None
    a = (w * np.conj(d) * (q - qm)).sum() / n
    return a, qm - a * pm


class Tracker:
    def __init__(self, w, h):
        self.w, self.h, self.cell = w, h, max(8, max(w, h) // 22)
        self.mid = complex(w / 2 - 0.5, h / 2 - 0.5)
        self.pts, self.trust, self.before = np.zeros((0, 2), np.float32), np.zeros(0), None
        self.rng = np.random.default_rng(1)

    def next(self, gray):
        """Movement since the frame before: (x, y, turn, size), and whether this frame starts another shot."""
        move, cut = (0.0, 0.0, 0.0, 0.0), False
        if self.before is not None and len(self.pts):
            new, ok, err = cv2.calcOpticalFlowPyrLK(
                self.before, gray, self.pts, None, winSize=(17, 17), maxLevel=3,
                criteria=(cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 20, 0.005))
            good = (ok.ravel() == 1) & (err.ravel() < 14)
            had = len(self.pts)
            p = self.pts[good, 0] + 1j * self.pts[good, 1] - self.mid
            q = new[good, 0] + 1j * new[good, 1] - self.mid
            trust = self.trust[good]
            m = self._agree(p, q, trust)
            lost = had > 20 and good.sum() < 0.3 * had
            if m:
                a, b = m
                move = (b.real, b.imag, float(np.angle(a)), float(np.log(abs(a))))
                # a point that keeps moving with the rest is believed more, so the tracker does not switch
                # between the background and a moving person
                trust = trust * 0.9 + 0.1 * (np.abs(a * p + b - q) < 0.8)
            # hardly anything moved together, and the picture itself is different: a jump cut, not a shake
            together = (np.abs(m[0] * p + m[1] - q) < 1.5).sum() / had if m else 0.0
            other = together < 0.1 and self._differs(gray, m) > 12
            cut = bool(lost or other or abs(move[2]) > 0.08 or abs(move[3]) > 0.05)  # no hand does this in one frame
            if cut:
                move = (0.0, 0.0, 0.0, 0.0)
            self.pts, self.trust = new[good].astype(np.float32), trust
        self._fill(gray)
        self.before = gray
        return move, cut

    def _differs(self, gray, m):
        """How different this frame looks from the one before, once the movement is taken out (0 to 255)."""
        a, b = m or (1 + 0j, 0j)
        t = self.mid + b - a * self.mid
        prev = cv2.warpAffine(self.before, np.array([[a.real, -a.imag, t.real], [a.imag, a.real, t.imag]]),
                              (self.w, self.h), borderMode=cv2.BORDER_REPLICATE)
        small = [cv2.resize(x, (self.w // 8, self.h // 8), interpolation=cv2.INTER_AREA) for x in (prev, gray)]
        return float(cv2.absdiff(*small).mean())

    def _agree(self, p, q, trust):
        if len(p) < 12:
            return None
        trust = trust ** 4  # long-trusted points count far more: a moving person can't pull the background along
        i, j = self.rng.integers(0, len(p), (2, 150))
        far = np.abs(p[i] - p[j]) > self.cell * 2
        i, j = i[far], j[far]
        if not len(i):
            return None
        a = (q[j] - q[i]) / (p[j] - p[i])
        b = q[i] - a * p[i]
        sane = (np.abs(np.abs(a) - 1) < 0.15) & (np.abs(a.imag) < 0.2)
        if not sane.any():
            return None
        a, b = a[sane], b[sane]
        miss = np.abs(a[:, None] * p + b[:, None] - q)
        score = (trust * np.clip(1 - miss ** 2, 0, None)).sum(1)
        k = int(score.argmax())
        best = (a[k], b[k])
        for wide in (1.2, 1.2, 1.2, 0.8, 0.8, 0.8):
            d = np.abs(best[0] * p + best[1] - q) / wide
            best = _fit(p, q, trust * np.clip(1 - d ** 2, 0, None) ** 2) or best
        return best

    def _fill(self, gray):
        """New points where the picture has none, on spots that are easy to follow."""
        c, edge = self.cell, 10
        across, down = self.w // c, self.h // c
        x, y = self.pts[:, 0], self.pts[:, 1]
        ok = (x > edge) & (y > edge) & (x < self.w - edge) & (y < self.h - edge)
        self.pts, self.trust = self.pts[ok], self.trust[ok]
        key = (np.minimum(across - 1, self.pts[:, 0] // c) + across * np.minimum(down - 1, self.pts[:, 1] // c)).astype(int)
        order = np.argsort(-self.trust, kind="stable")  # the most trusted point of a cell stays
        _, first = np.unique(key[order], return_index=True)
        keep = order[first]
        self.pts, self.trust, key = self.pts[keep], self.trust[keep], key[keep]
        empty = np.ones(across * down, bool)
        empty[key] = False
        if not empty.any():
            return
        r = cv2.cornerMinEigenVal(gray, 7, ksize=3)
        r[:edge + 1], r[-edge - 1:], r[:, :edge + 1], r[:, -edge - 1:] = 0, 0, 0, 0
        r = r[:down * c, :across * c].reshape(down, c, across, c).transpose(0, 2, 1, 3).reshape(across * down, -1)
        at = r.argmax(1)
        k = np.flatnonzero(empty & (r[np.arange(len(r)), at] > 2e-4))
        new = np.stack([(k % across) * c + at[k] % c, (k // across) * c + at[k] // c], 1).astype(np.float32)
        self.pts = np.concatenate([self.pts, new])
        self.trust = np.concatenate([self.trust, np.full(len(new), 0.5)])


# ------------------------------------------------------------------ planning the smooth way
def _smooth(path, sigma):
    """Three running means along the frames (very close to a bell curve), with the ends mirrored through the end point."""
    r = max(1, round((np.sqrt(4 * sigma * sigma + 1) - 1) / 2))
    r = min(r, len(path) - 1)
    for _ in range(3):
        a = np.concatenate([2 * path[0] - path[r:0:-1], path, 2 * path[-1] - path[-2:-r - 2:-1]])
        s = np.cumsum(np.concatenate([np.zeros((1, path.shape[1])), a]), axis=0)
        path = (s[2 * r + 1:] - s[:-2 * r - 1]) / (2 * r + 1)
    return path


def _covers(fix, zoom, w, h):
    """For each frame: does the picture still fill the screen, moved by fix and enlarged by zoom?"""
    k = np.exp(-fix[:, 3])
    cos, sin = np.cos(fix[:, 2]) * k, np.sin(fix[:, 2]) * k
    ok = np.ones(len(fix), bool)
    for cx, cy in ((1, 1), (1, -1), (-1, 1), (-1, -1)):
        u, v = cx * w / 2 / zoom - fix[:, 0], cy * h / 2 / zoom - fix[:, 1]
        ok &= (np.abs(cos * u + sin * v) <= w / 2 + 1e-6) & (np.abs(cos * v - sin * u) <= h / 2 + 1e-6)
    return ok


def _within(fix, zoom, w, h):
    """The same corrections, each made smaller where it would show the edge of the picture."""
    bad = ~_covers(fix, zoom, w, h)
    if bad.any():
        f = fix[bad]
        lo, hi = np.zeros(len(f)), np.ones(len(f))
        for _ in range(12):
            m = (lo + hi) / 2
            ok = _covers(f * m[:, None], zoom, w, h)
            lo, hi = np.where(ok, m, lo), np.where(ok, hi, m)
        fix = fix.copy()
        fix[bad] = f * lo[:, None]
    return fix


def _left_over(moves, fix):
    """What the viewer still sees move from frame to frame once the corrections are applied (exact)."""
    a = np.exp(moves[:, 3] + 1j * moves[:, 2])
    b = moves[:, 0] + 1j * moves[:, 1]
    ca, cb = np.exp(fix[:, 3] + 1j * fix[:, 2]), fix[:, 0] + 1j * fix[:, 1]
    out = np.zeros_like(moves)
    ra = ca[1:] * a[1:] / ca[:-1]
    rb = ca[1:] * b[1:] + cb[1:] - ra * cb[:-1]
    out[1:] = np.stack([rb.real, rb.imag, np.angle(ra), np.log(np.abs(ra))], 1)
    return out


def shots(cuts):
    at = [0] + [i for i in range(1, len(cuts)) if cuts[i]] + [len(cuts)]
    return [(a, b) for a, b in zip(at, at[1:]) if b > a]


def plan_path(moves, cuts, fps, w, h, crop, calm):
    """The correction for every frame (x, y, turn, size; in measured pixels) and the one zoom for the whole video."""
    most = 1 / (1 - crop)
    fix = np.zeros_like(moves)
    for a, b in shots(cuts):  # a new shot starts afresh
        if b - a < 3:
            continue
        mv, f = moves[a:b].copy(), np.zeros((b - a, 4))
        mv[0] = 0
        for _ in range(3):  # adding movements up is slightly wrong when there is turning: put that right and repeat
            path = np.cumsum(_left_over(mv, f), axis=0) - f
            calmer = path + _within(_smooth(path, calm * fps) - path, most, w, h)
            for s in range(40):
                calmer = _smooth(calmer, 0.25 * calm * fps * (1 - s / 45))
                calmer = path + _within(calmer - path, most, w, h)
            f = calmer - path
        fix[a:b] = f
    lo, hi = 1.0, most
    for _ in range(14):
        m = (lo + hi) / 2
        if _covers(fix, m, w, h).all():
            hi = m
        else:
            lo = m
    return fix, hi


def shake(moves, cuts, fps, w):
    """Size of the quick movements, as a part of the width (0.001 = one pixel in a 1000 pixel wide video)."""
    total = n = 0
    for a, b in shots(cuts):
        if b - a < 8:
            continue
        p = moves[a:b].copy()
        p[0] = 0
        p = np.cumsum(p, axis=0)
        d = p - _smooth(p, 0.25 * fps)
        total += (d[:, 0] ** 2 + d[:, 1] ** 2 + (d[:, 2] * w / 3) ** 2 + (d[:, 3] * w / 3) ** 2).sum()
        n += b - a
    return float(np.sqrt(total / n) / w) if n else 0.0


# ------------------------------------------------------------------ video in and out
def _quit(*procs):
    for p in procs:
        if p.poll() is None:
            p.kill()
        for s in (p.stdin, p.stdout):
            try:
                if s:
                    s.close()
            except OSError:
                pass
        p.wait()


def _frames(A, src, vf, size, start=None, length=None):
    """Yields every decoded frame as bytes. Read ahead in the background, so decoding and drawing run side by side."""
    cut = ["-ss", f"{start:.3f}", "-t", f"{length:.3f}"] if start is not None else []
    log = tempfile.TemporaryFile()
    p = subprocess.Popen([A["FFMPEG"], "-v", "error", "-nostdin", *cut, "-i", str(src), "-map", "0:v:0", "-an", "-sn",
                          "-vf", vf, "-f", "rawvideo", "-"], stdout=subprocess.PIPE, stderr=log,
                         creationflags=NO_WINDOW)
    q, stop = queue.Queue(4), threading.Event()

    def put(x):
        while not stop.is_set():
            try:
                return q.put(x, timeout=0.2)
            except queue.Full:
                pass

    def read():
        try:
            while not stop.is_set():
                b = p.stdout.read(size)
                if len(b) < size:
                    break
                put(b)
        except (OSError, ValueError):
            pass
        put(None)

    t = threading.Thread(target=read, daemon=True)
    t.start()
    try:
        while (b := q.get()) is not None:
            yield b
        if p.wait() != 0:
            log.seek(0)
            raise RuntimeError("Could not read the video: " + log.read().decode("utf-8", "replace")[-1200:])
    finally:
        stop.set()
        if p.poll() is None:
            p.kill()
        t.join(5)
        _quit(p)
        log.close()


def _grid(fps):
    """Phone videos have irregular frames: put them on an even grid that starts with the sound, as the exports do."""
    return f"fps={fps:.6f}:start_time=0"


def _about(A, src):
    return subprocess.run([A["FFMPEG"], "-hide_banner", "-i", str(src)], capture_output=True, text=True,
                         encoding="utf-8", errors="replace", creationflags=NO_WINDOW).stderr


def _colour_tags(err):
    """Keeps the colours as they are: the picture passes through as plain numbers, so its labels are put back."""
    tags = ["range=tv"]
    m = re.search(r"Video:.*?yuv\w*\(([^)]*)\)", err)
    for part in (m.group(1).split(",") if m else []):
        part = part.strip()
        names = part.split("/")
        if len(names) == 1 and part.startswith(("bt", "smpte")):
            names = names * 3
        if len(names) == 3:
            for key, name in zip(("colorspace", "color_primaries", "color_trc"), names):
                if name not in ("unknown", "reserved"):
                    tags.append(f"{key}={name}")
    return "setparams=" + ":".join(tags)


def video_size(A, src):
    info = A["probe_video"](Path(src))
    if not info["width"]:
        raise RuntimeError("Could not read the size of this video.")
    return info["width"] // 2 * 2, info["height"] // 2 * 2


def measure(A, src, fps, start=None, length=None, progress=None, total=None):
    W, H = video_size(A, src)
    k = min(1.0, TRACK_SIZE / max(W, H))
    w, h = round(W * k / 2) * 2, round(H * k / 2) * 2
    tracker, moves, cuts = Tracker(w, h), [], []
    vf = f"{_grid(fps)},scale={w}:{h}:flags=area:out_range=tv,format=gray"
    for i, raw in enumerate(_frames(A, src, vf, w * h, start, length)):
        m, c = tracker.next(np.frombuffer(raw, np.uint8).reshape(h, w))
        moves.append(m)
        cuts.append(c)
        if progress and i % 15 == 0:
            progress(i / max(1, total or 1))
    if len(moves) < 3:
        raise RuntimeError("This video is too short to stabilise.")
    return dict(moves=np.array(moves, float), cuts=np.array(cuts, bool), w=w, h=h, fps=float(fps))


def _warp(raw, w, h, fix, zoom):
    """One yuv420p frame, moved. fix is in pixels of this frame."""
    out = []
    y, c = w * h, (w // 2) * (h // 2)
    data = np.frombuffer(raw, np.uint8)
    k = np.exp(-fix[3])
    cos, sin = np.cos(fix[2]) * k, np.sin(fix[2]) * k
    for at, pw, ph, s in ((0, w, h, 1.0), (y, w // 2, h // 2, 0.5), (y + c, w // 2, h // 2, 0.5)):
        mx, my = pw / 2 - 0.5, ph / 2 - 0.5
        # where each point of the new picture comes from in the old one
        a, b = cos / zoom, sin / zoom
        tx = mx - (a * mx + b * my) - (cos * fix[0] + sin * fix[1]) * s
        ty = my - (a * my - b * mx) - (cos * fix[1] - sin * fix[0]) * s
        out.append(cv2.warpAffine(data[at:at + pw * ph].reshape(ph, pw), np.array([[a, b, tx], [-b, a, ty]]), (pw, ph),
                                  flags=cv2.INTER_CUBIC | cv2.WARP_INVERSE_MAP, borderMode=cv2.BORDER_REPLICATE))
    return out


def render(A, src, out, motion, fix, zoom, start=None, length=None, progress=None):
    """Steady picture + the sound of src, untouched."""
    W, H = video_size(A, src)
    fps, n = motion["fps"], len(fix)
    big = fix * np.array([W / motion["w"], H / motion["h"], 1, 1])
    cut = ["-ss", f"{start:.3f}", "-t", f"{length:.3f}"] if start is not None else []
    about = _about(A, src)
    tags = _colour_tags(about)
    aac = "Audio: aac" in about  # other sound types may not play from an MP4, so they are converted
    vf = f"{_grid(fps)},scale={W}:{H}:out_range=tv,format=yuv420p"
    err = ""
    for sound in (["-c:a", "copy"], ["-c:a", "aac", "-b:a", "320k"]):
        if sound[1] == "copy" and (start is not None or not aac):
            continue  # a piece of the video needs its sound cut exactly
        log = tempfile.TemporaryFile()
        enc = subprocess.Popen([A["FFMPEG"], "-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "yuv420p",
                                "-s", f"{W}x{H}", "-r", f"{fps:.6f}", "-i", "-", *cut, "-i", str(src),
                                "-map", "0:v:0", "-map", "1:a:0", "-vf", tags, "-c:v", "libx264", "-preset", "veryfast",
                                "-crf", "16", "-pix_fmt", "yuv420p", *sound, "-movflags", "+faststart", str(out)],
                               stdin=subprocess.PIPE, stderr=log, creationflags=NO_WINDOW)
        frames = _frames(A, src, vf, W * H * 3 // 2, start, length)
        try:
            for i, raw in enumerate(frames):
                for plane in _warp(raw, W, H, big[min(i, n - 1)], zoom):
                    enc.stdin.write(plane)
                if progress and i % 10 == 0:
                    progress(i / n)
            enc.stdin.close()
            if enc.wait() == 0:
                return out
        except (BrokenPipeError, OSError):  # the encoder stopped: its own message below says why
            enc.wait()
        finally:
            frames.close()
            _quit(enc)
            log.seek(0)
            err = log.read().decode("utf-8", "replace")
            log.close()
    raise RuntimeError("Could not write the steady video: " + err[-1500:])


# ------------------------------------------------------------------ the project's files
def original_video(project):
    return project.get("video_file_original") or project["video_file"]


def _motion_key(path, fps):
    s = path.stat()
    return f"{MOTION_VERSION}|{path.name}|{s.st_size}|{fps:.4f}"


def project_motion(project_dir, project, A, progress):
    src, saved = project_dir / original_video(project), project_dir / MOTION_FILE
    key = _motion_key(src, project["fps"])
    try:
        with np.load(saved) as z:
            if str(z["key"]) == key:
                return dict(moves=z["moves"], cuts=z["cuts"], w=int(z["w"]), h=int(z["h"]), fps=float(z["fps"]))
    except Exception:
        pass
    total = (project["video_info"].get("duration_seconds") or 1) * project["fps"]
    m = measure(A, src, project["fps"], progress=progress, total=total)
    np.savez(saved, key=key, **m)
    return m


def _summary(motion, fix, zoom):
    before = shake(motion["moves"], motion["cuts"], motion["fps"], motion["w"])
    after = shake(_left_over(motion["moves"], fix), motion["cuts"], motion["fps"], motion["w"])
    return {"crop": round(100 * (1 - 1 / zoom), 1), "before": round(before, 6), "after": round(after, 6)}


def describe(s):
    if s["before"] < 0.0004:
        return f"This video was already steady. {s['crop']:.1f}% cropped."
    gone = max(0, round(100 * (1 - s["after"] / s["before"])))
    return f"{gone}% of the shake removed, {s['crop']:.1f}% of the width and height cropped."


def make_preview(project_dir, project, A, start, strength, progress):
    src, fps, cfg = project_dir / original_video(project), project["fps"], STRENGTHS[strength]
    m = measure(A, src, fps, start, PREVIEW_LEN, lambda f: progress(0.3 * f), PREVIEW_LEN * fps)
    fix, zoom = plan_path(m["moves"], m["cuts"], fps, m["w"], m["h"], **cfg)
    outs = []
    for name, f, z, base in (("preview_shaky.mp4", np.zeros_like(fix), 1.0, 0.3), ("preview_steady.mp4", fix, zoom, 0.65)):
        outs.append(render(A, src, project_dir / name, m, f, z, start, PREVIEW_LEN,
                           lambda x, base=base: progress(base + 0.35 * x)))
    return outs, _summary(m, fix, zoom)


def _use_picture(project_dir, project, A, picture):
    """Make `picture` (a file name) the project's picture; the sound stays as it is, cleaned or not."""
    if project.get("audio_clean") and (project_dir / CLEAN_VIDEO).exists():
        tmp = project_dir / "video_clean_tmp.mp4"
        A["run_ffmpeg"](["-i", str(project_dir / picture), "-i", str(project_dir / CLEAN_VIDEO), "-map", "0:v:0",
                         "-map", "1:a:0", "-c", "copy", "-movflags", "+faststart", str(tmp)])
        A["replace_file"](tmp, project_dir / CLEAN_VIDEO)
        project["video_file"] = CLEAN_VIDEO
    else:
        project["video_file"] = picture
    # the small preview copy, and what earlier renders kept from the old picture
    tmp = project_dir / "proxy_stab_tmp.mp4"
    A["make_proxy"](project_dir / project["video_file"], tmp, project["fps"])
    A["replace_file"](tmp, project_dir / project["proxy_file"])
    for name in ("talking1_source.mp4", "title_base.mp4"):
        (project_dir / name).unlink(missing_ok=True)
    project.pop("title_base", None)
    if project.get("keep") and not project.get("keep_is_full"):
        A["render_review"](project_dir, project)
    elif project.get("keep"):
        shutil.copyfile(project_dir / project["proxy_file"], project_dir / "review_cut.mp4")


def apply_stable(project_dir, project, A, strength, progress):
    cfg, orig, out = STRENGTHS[strength], original_video(project), project_dir / STABLE_VIDEO
    with A["file_lock"](out):
        m = project_motion(project_dir, project, A, lambda f: progress(0.25 * f, "Measuring the shake..."))
        progress(0.25, "Finding the smoothest way...")
        fix, zoom = plan_path(m["moves"], m["cuts"], m["fps"], m["w"], m["h"], **cfg)
        tmp = project_dir / "video_stable_tmp.mp4"
        try:
            render(A, project_dir / orig, tmp, m, fix, zoom,
                   progress=lambda f: progress(0.25 + 0.65 * f, "Making the steady video..."))
            A["replace_file"](tmp, out)
        finally:
            tmp.unlink(missing_ok=True)
        progress(0.9, "Updating the preview copy...")
        project["video_file_original"] = orig
        project["stabilise"] = {"strength": strength, "at": time.strftime("%Y-%m-%d %H:%M"), **_summary(m, fix, zoom)}
        _use_picture(project_dir, project, A, STABLE_VIDEO)
        A["save_project"](project_dir, project)


def undo_stable(project_dir, project, A):
    project.pop("stabilise", None)
    _use_picture(project_dir, project, A, original_video(project))
    A["save_project"](project_dir, project)
    (project_dir / STABLE_VIDEO).unlink(missing_ok=True)


# ------------------------------------------------------------------ the step UI
def _bar():
    bar = st.progress(0.0)
    return bar, lambda f, text="Working on the preview...": bar.progress(min(1.0, max(0.0, float(f))), text=text)


def step(project_dir, project, A):
    pid = project["project_id"]
    if "proxy_file" not in project:
        st.info(A["NO_PROJECT_MSG"])
        return
    if cv2 is None:
        st.warning("One part of this step (OpenCV) is not installed yet. Close the app and start it again with "
                   "run_windows.bat while connected to the internet; it installs by itself.")
        return
    cfg = project.get("stabilise")
    if cfg:
        st.success(f"Video stabilised ({cfg['strength'].split(' (')[0]}, {cfg['at']}). {describe(cfg)} "
                   "Every next step uses the steady video.")

    names = list(STRENGTHS)
    cur = cfg["strength"] if cfg and cfg.get("strength") in names else names[0]
    strength = st.radio("Strength", names, index=names.index(cur), horizontal=True, key=f"sb_str_{pid}",
                        help="Steadying needs a little room at the edges. Least cropping gives up at most 4% of the "
                             "width and height, Balanced 9%, Steadiest 16%. Only as much as needed is used.")

    # ---- 1. preview
    with st.expander("1 · Preview 10 seconds (before vs after)", expanded=True):
        dur = float(project["video_info"].get("duration_seconds") or 0)
        max_start = max(0, int(dur - PREVIEW_LEN))
        start = st.slider("Preview starts at (seconds)", 0, max_start, 0, 1, key=f"sb_st_{pid}",
                          help="Pick the shakiest part.") if max_start > 0 else 0
        if st.button("Make preview", key=f"sb_prev_{pid}"):
            bar, progress = _bar()
            try:
                outs, info = make_preview(project_dir, project, A, float(start), strength, progress)
                st.session_state[f"sb_prev_{pid}_out"] = ([str(o) for o in outs], strength, info)
            except Exception as exc:
                st.error(str(exc))
            bar.empty()
        prev = st.session_state.get(f"sb_prev_{pid}_out")
        if prev and all(Path(p).exists() for p in prev[0]):
            b, a, _sp = st.columns([1, 1, 1])
            b.caption("Before (original video)")
            b.video(Path(prev[0][0]).read_bytes())
            a.caption(f"After ({prev[1].split(' (')[0]})")
            a.video(Path(prev[0][1]).read_bytes())
            st.caption(describe(prev[2]))

    # ---- 2. the whole video
    with st.expander("2 · Stabilise the whole video", expanded=True):
        if cfg:
            label = "Stabilise again" if cfg["strength"] == strength else f"Stabilise again: {strength.split(' (')[0]}"
        else:
            label = "Stabilise the whole video"
        c1, c2 = st.columns(2)
        go = c1.button(label, type="primary" if not cfg else "secondary", key=f"sb_go_{pid}")
        undo = cfg and c2.button("Go back to the original picture", key=f"sb_undo_{pid}")
        st.caption("Always made from the original video, so trying another strength never loses quality.")
        if go or undo:
            bar, progress = _bar()
            try:
                if go:
                    apply_stable(project_dir, project, A, strength, progress)
                else:
                    progress(0.5, "Restoring the original picture...")
                    undo_stable(project_dir, project, A)
                ok = True
            except Exception as exc:
                ok = False
                st.error(str(exc))
            bar.empty()
            if ok:
                st.rerun()

    steps = A["STEPS"]
    me = next((i for i, x in enumerate(steps) if x.endswith("· Stabilise")), 0)
    nxt = steps[me + 1] if me + 1 < len(steps) else None
    if not cfg:
        if nxt:
            st.button("Skip: keep the video as it is and continue →", key=f"sb_skip_{pid}",
                      on_click=lambda: st.session_state.update(_goto=nxt))
        return

    # ---- 3. watch, then export or continue
    with st.expander("3 · Watch the steady video", expanded=True):
        vc, _ = st.columns([1, 2])
        vc.video(str(project_dir / project["proxy_file"]))
        st.caption("This is a small preview copy. The export below is full quality.")

    with st.expander("4 · Export now, or continue editing", expanded=True):
        e1, e2 = st.columns(2)
        main = project_dir / project["video_file"]
        with e1:
            st.markdown("**Export the steady video now**")
            st.caption("Full length and size" + (", with the cleaned audio." if project.get("audio_clean") else ".")
                       + " Use this if you don't need the other steps.")
            stem = Path(project.get("original_filename") or "video").stem
            if main.exists():
                with open(main, "rb") as fh:
                    st.download_button("Download steady video", fh, mime="video/mp4", type="primary", key=f"sb_save_{pid}",
                                       file_name=(f"{A['folder_name'](project['name'])} - steady.mp4"
                                                  if project.get("name") else f"{stem}_steady.mp4"))
                st.caption(f"Also saved in: {main}")
        with e2:
            st.markdown("**Continue editing**")
            st.caption("Remove pauses, repeats, add subtitles and templates. All of them use the steady video.")
            if nxt:
                st.button(f"Continue: {nxt.split(' · ', 1)[-1].lower()} →", key=f"sb_next_{pid}",
                          on_click=lambda: st.session_state.update(_goto=nxt))
