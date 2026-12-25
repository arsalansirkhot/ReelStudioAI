// Shows the picture for the preview. The edited sound is the clock and the picture has to follow it.
// Jumping inside a video can take a phone a second or more, so a second copy of the video waits at the start of
// the next part and the two swap at each cut. A copy is never told to jump again while it is still jumping: that
// is what froze the picture while the sound went on.
export class Picture {
  /** videos: two <video> elements on top of each other. */
  constructor(videos, onFrame) {
    this.front = videos[0]; this.back = videos[1]; this.wanted = null; this.playing = false;
    for (const v of videos) {
      v.addEventListener('seeked', () => {
        v.since = 0;
        if (v === this.front && !this.playing) { this.settle(); onFrame(); }
      });
      v.addEventListener('error', () => { if (v === this.back) this.single = true; });
      v.addEventListener('loadeddata', () => { if (v === this.front) onFrame(); });
    }
  }

  open(url) { this.stop(); this.wanted = null; this.single = false; for (const v of [this.front, this.back]) { v.since = 0; v.cue = null; v.shownAt = undefined; v.src = url; } }

  jump(v, t) { v.since = performance.now(); v.currentTime = t; }

  /** Still picture. While dragging, only the newest place counts once the last jump is done. */
  still(t) { this.wanted = t; if (!this.front.seeking) this.settle(); }

  settle() {
    const t = this.wanted;
    if (t === null) return;
    this.wanted = null;
    if (Math.abs(this.front.currentTime - t) > 0.01) this.jump(this.front, t);
  }

  start(parts, pos) {
    this.playing = true; this.wanted = null; this.part = -1; this.back.cue = null;
    this.follow(parts, pos);
  }

  stop() { this.playing = false; for (const v of [this.front, this.back]) { v.pause(); v.playbackRate = 1; } }

  /**
   * Called for every screen refresh while playing. pos: place in the edited video. Returns true while the right
   * picture is not ready yet, so the sound can wait for it.
   */
  follow(parts, pos) {
    let i = 0, o = 0;
    while (i < parts.length - 1 && pos >= o + parts[i][1] - parts[i][0]) { o += parts[i][1] - parts[i][0]; i++; }
    const want = parts[i][0] + pos - o, aim = Math.min(want + 0.2, parts[i][1] - 0.05);
    const near = (v) => Math.abs(want - v.currentTime) < (v === this.front ? 0.12 : 0.6);
    const f = this.front, b = this.back;
    // Some phones cannot open the same video twice; then the one copy does all the jumps.
    if (b.since && performance.now() - b.since > 4000) this.single = true;
    if (i !== this.part) {
      if (!f.seeking && near(f)) this.part = i;
      else if (!this.single && b.cue === i && !b.seeking && near(b)) {
        this.front = b; this.back = f; this.part = i;
        b.style.zIndex = 1; f.style.zIndex = 0;
        f.pause(); f.playbackRate = 1;
      } else {
        if (!f.paused) f.pause();                                          // hold the last good picture, not cut material
        if (!this.single && !b.seeking) this.cue(i, aim);
        else if ((this.single || b.cue !== i) && !f.seeking) { this.jump(f, aim); this.part = i; }
        return true;
      }
    }
    const v = this.front, late = want - v.currentTime;
    if (v.seeking) return true;
    if (v.paused) v.play().catch(() => {});
    if (Math.abs(late) > 2) { this.part = -1; return true; }
    this.pace(v, late);
    if (!this.single && i + 1 < parts.length && this.back.cue !== i + 1 && !this.back.seeking) this.cue(i + 1, parts[i + 1][0]);
    return false;
  }

  /** Small differences are caught up by playing a little faster or slower, never by jumping. */
  pace(v, late) {
    const rate = late > 0.35 ? 2 : late > 0.09 ? 1.25 : late < -0.35 ? 0.5 : late < -0.09 ? 0.8 : Math.abs(late) < 0.03 ? 1 : v.playbackRate;
    if (v.playbackRate !== rate) v.playbackRate = rate;
  }

  cue(i, t) { this.back.pause(); this.back.cue = i; this.jump(this.back, t); }
}
