// Audio download: saves only the sound, of a video on the device or of an Instagram reel, in a folder the person chooses.
// The device side fetches the reel (phone.reel); it is the only thing in the app that uses the internet.
import * as MB from './vendor/mediabunny.min.mjs';
import { registerMp3Encoder } from './vendor/mediabunny-mp3-encoder.min.mjs';

/** The address of the reel, or of the page of a sound, in a text, in one fixed form, or null. Apps share links with more text and tracking around them. */
export function reelLink(text) {
  const sound = /instagram\.com\/reels?\/audio\/(\d{5,25})(?!\d)/i.exec(text || '');
  if (sound) return `https://www.instagram.com/reels/audio/${sound[1]}/`;
  const m = /instagram\.com\/(?:(?!share\/)[\w.]+\/)?(share\/(?:reel\/|p\/)?|reels?\/|p\/|tv\/)([\w-]{5,})/i.exec(text || '');
  if (!m || m[2].toLowerCase() === 'audio') return null;
  return `https://www.instagram.com/${m[1].toLowerCase().replace('reels/', 'reel/')}${m[2]}/`;
}
/** A name that Windows and Android both take. */
export const fileName = (s) => s.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80).replace(/[. ]+$/, '');
/** How a sound is kept as it is: the kind of file that holds it. */
export function holder(codec) {
  if (codec === 'aac') return ['m4a', new MB.Mp4OutputFormat()];
  if (codec === 'mp3') return ['mp3', new MB.Mp3OutputFormat()];
  if (codec === 'opus' || codec === 'vorbis') return ['ogg', new MB.OggOutputFormat()];
  if (codec === 'flac') return ['flac', new MB.FlacOutputFormat()];
  if (codec?.startsWith('pcm')) return ['wav', new MB.WavOutputFormat()];
  return ['mka', new MB.MkvOutputFormat()];
}

/** Opens a file for its sound. */
export async function openSound(file) {
  const input = new MB.Input({ source: new MB.BlobSource(file), formats: MB.ALL_FORMATS });
  let track;
  try { track = await input.getPrimaryAudioTrack(); } catch { throw new Error('This file could not be read. Choose a video.'); }
  if (!track) throw new Error('This video has no sound.');
  return { file, input, track, codec: await track.getCodec(), duration: await input.computeDuration() };
}
async function pictureOf({ input, duration }) {
  try {
    const video = await input.getPrimaryVideoTrack();
    if (!video || !(await video.canDecode())) return null;
    return (await new MB.CanvasSink(video, { width: 192, height: 258, fit: 'cover' }).getCanvas(duration / 3))?.canvas ?? null;
  } catch (e) { console.error(e); return null; }
}
/** Writes the sound to target. kind: mp3, wav or same (not changed at all). Returns the ending for the file's name. */
export async function writeSound(sound, kind, targetFor, onProgress, signal) {
  const { input, track, codec } = sound;
  let end = kind, format, how = {};
  if (kind === 'same') [end, format] = holder(codec);
  else {
    if (!(await track.canDecode())) throw new Error(`this sound (${codec}) can only be saved as “Original sound” here`);
    const rate = await track.getSampleRate(), sides = await track.getNumberOfChannels();
    if (kind === 'mp3') {
      if (!(await MB.canEncodeAudio('mp3'))) registerMp3Encoder();
      format = new MB.Mp3OutputFormat();
      how = { codec: 'mp3', bitrate: 192e3, ...(![32000, 44100, 48000].includes(rate) && { sampleRate: 48000 }) };
    } else { format = new MB.WavOutputFormat(); how = { codec: 'pcm-s16' }; }
    if (sides > 2) how.numberOfChannels = 2;
  }
  const output = new MB.Output({ format, target: targetFor() });
  const work = await MB.Conversion.init({ input, output, video: { discard: true }, audio: (t) => (t.id === track.id ? how : { discard: true }), showWarnings: false });
  if (!work.isValid) throw new Error(`this kind of sound (${codec}) cannot be saved this way`);
  work.onProgress = onProgress;
  const stop = () => work.cancel();
  signal.addEventListener('abort', stop);
  try { await work.execute(); } catch (e) { signal.throwIfAborted(); throw e; } finally { signal.removeEventListener('abort', stop); }
  signal.throwIfAborted();
  return end;
}

/** The screen. tools: what app.js shares: busy, tick, toast, b64 and home, which shows the start screen. */
export function audioScreen(phone, { busy, tick, toast, b64, home }) {
  const $ = (id) => document.getElementById(id), player = new Audio(), got = { video: null, link: null };
  const remembered = (key, usual) => localStorage.getItem(key) || usual;
  let from = 'video', kind = remembered('audioKind', 'mp3'), folder = {}, savedAs = null, waiting = null, turn = 0;
  const now = () => got[from];
  const long = (t) => `${Math.floor(Math.round(t) / 60)}:${String(Math.round(t) % 60).padStart(2, '0')}`;
  const choose = (id, v) => { for (const b of $(id).children) b.setAttribute('aria-checked', b.dataset.v === v); };
  const say = (m = '') => { $('auMsg').textContent = m; };

  function quiet() { player.pause(); player.removeAttribute('src'); if (player.url) URL.revokeObjectURL(player.url); player.url = null; }
  function drawPlay() { $('auPlay').innerHTML = `<svg class="i" aria-hidden="true"><use href="#i-${player.paused ? 'play' : 'pause'}"/></svg>`; $('auPlay').setAttribute('aria-label', player.paused ? 'Listen' : 'Stop'); drawTime(); }
  function drawTime() { const s = now(); if (s) $('auLong').textContent = player.url && (player.currentTime || !player.paused) ? `${long(player.currentTime)} of ${long(s.duration)}` : `${long(s.duration)} long. Tap to listen.`; }
  player.onplay = player.onpause = player.onended = drawPlay; player.ontimeupdate = drawTime;

  function draw() {
    const s = now();
    choose('auFrom', from); choose('auKind', kind);
    $('auVideo').hidden = from !== 'video'; $('auLinkBox').hidden = $('auLinkNote').hidden = from !== 'link';
    $('auVideo').lastChild.textContent = got.video ? 'Choose another video' : 'Choose a video';
    $('auVideo').classList.toggle('main', !got.video);
    $('auPaste').textContent = $('auLink').value.trim() ? 'Get it' : 'Paste';
    $('auFound').hidden = $('auSet').hidden = $('auEnd').hidden = !s || !!savedAs;
    $('auFrom').hidden = !!savedAs; if (savedAs) $('auVideo').hidden = $('auLinkBox').hidden = $('auLinkNote').hidden = true;
    $('auSaved').hidden = $('auMore').hidden = !savedAs;
    $('auPreview').hidden = !s?.preview || !!savedAs;
    if (savedAs) { $('auSavedName').textContent = `${savedAs}, ${long(s.duration)}`; $('auSavedIn').textContent = folder.name; $('auSavedPlace').textContent = folder.place || ''; $('auShare').hidden = !phone; return; }
    if (!s) return;
    $('auTitle').textContent = s.title; $('auName').value = s.name;
    $('auPic').replaceChildren(s.picture || Object.assign(document.createElement('span'), { innerHTML: '<svg class="i" aria-hidden="true"><use href="#i-music"/></svg>' }));
    const chosen = !!folder.name;
    $('auFolder').textContent = chosen ? folder.name : 'No folder chosen yet'; $('auPlace').textContent = chosen ? folder.place || '' : '';
    $('auFolderNote').hidden = chosen; $('auChange').textContent = chosen ? 'Change' : 'Choose';
    $('auSave').lastChild.textContent = chosen || !phone ? 'Save audio' : 'Choose a folder';
    $('auFolderRow').hidden = $('auFolderTitle').hidden = !phone; if (!phone) $('auFolderNote').hidden = true;
    drawPlay();
  }
  function readFolder() { folder = phone?.audioFolder ? JSON.parse(phone.audioFolder()) : {}; }
  function show(which) { quiet(); savedAs = null; from = which; say(); draw(); }

  /** Takes a file in. name: what to call it; without one the file's own name is used. */
  async function take(file, where, title, name) {
    const mine = ++turn;
    say(); busy('Opening the sound…');
    try {
      const s = await openSound(file);
      s.picture = await pictureOf(s);
      if (mine !== turn) return;
      const own = file.name.replace(/\.[^.]+$/, '');
      s.name = fileName(name || (/^\d*$/.test(own) ? '' : own)) || 'Audio'; s.title = title || s.name;   // Android's gallery gives only a number
      quiet(); got[where] = s; savedAs = null; draw();
      return s;
    } catch (e) { console.error(e); if (mine === turn) say(e.message); } finally { if (mine === turn) busy(); }
  }

  async function fetchReel() {
    const link = reelLink($('auLink').value);
    $('auLink').blur(); quiet(); got.link = null; savedAs = null; draw();
    if (!link) return say('This is not the link of a reel or of a sound. In Instagram, tap Share under the reel or on the page of the sound, then Copy link.');
    if (!phone?.reel) return say('Links work in the installed app.');
    const sound = link.includes('/audio/');
    say(); $('auLink').value = link; draw();
    phone.awake(true);
    try {
      const answer = await new Promise((ok, no) => {
        waiting = { ok, no };
        busy(sound ? 'Getting the sound…' : 'Getting the reel…', () => { phone.reelStop(); no(new DOMException('', 'AbortError')); });
        phone.reel(link);
      });
      const at = phone.reelAddress?.() || 'reel', r = await fetch(`${at}`, { cache: 'no-store' });
      if (!r.ok) throw new Error('The sound could not be opened.');
      const name = answer.name || (sound ? 'Sound' : answer.by ? `Reel by ${answer.by}` : 'Reel');
      const s = await take(new File([await r.blob()], 'reel.mp4'), 'link', sound ? 'Sound found' : 'Reel found', name);
      if (s && answer.preview) { s.preview = true; draw(); }
      if (s && !s.picture && answer.picture) {
        const img = new Image(); img.alt = ''; img.src = `${at}&picture=1`;
        try { await img.decode(); s.picture = img; draw(); } catch { /* the note sign stays */ }
      }
    } catch (e) { if (e.name !== 'AbortError') { console.error(e); say(e.message); } } finally { waiting = null; busy(); phone.awake(false); }
  }
  window.onReel = (r) => {
    if (!waiting) return;
    if (r.error) waiting.no(new Error(r.error));
    else if (r.ready) waiting.ok(r);
    else { if (r.say) busy(r.say, $('busyCancel').onclick); if (r.part !== undefined) tick(r.part); }
  };

  async function save() {
    const s = now();
    if (phone && !folder.name) return pickFolder();
    quiet(); say(); drawPlay();
    const stop = new AbortController(), check = (r) => { if (r) throw new Error(r); };
    busy('Saving the audio…', () => stop.abort());
    phone?.awake(true);
    let target;
    const targetFor = () => {
      if (!phone) return (target = new MB.BufferTarget());
      check(phone.begin());
      return new MB.StreamTarget(new WritableStream({
        async write({ data, position }) { for (let i = 0; i < data.length; i += 1 << 20) check(phone.write(String(position + i), await b64(data.subarray(i, i + (1 << 20))))); },
      }), { chunked: true, chunkSize: 1 << 20 });
    };
    try {
      const end = await writeSound(s, kind, targetFor, tick, stop.signal), name = `${fileName(s.name) || 'Audio'}.${end}`;
      if (phone) {
        const r = JSON.parse(phone.audioSave(name));
        if (r.error) throw new Error(r.error);
        savedAs = r.name;
      } else {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([target.buffer])); a.download = savedAs = name; a.click(); folder = { name: 'Downloads' };
      }
      draw();
    } catch (e) {
      phone?.discard();
      if (e.name !== 'AbortError') { console.error(e); say(`The audio could not be saved: ${e.message.replace(/\.$/, '')}.`); }
    } finally { busy(); phone?.awake(false); }
  }
  function pickFolder() { const e = phone.audioPick(); if (e) toast(`The folder could not be chosen: ${e}`); }
  window.onAudioFolder = (r) => { if (r?.error) toast(`This folder cannot be used: ${r.error}`); readFolder(); draw(); };

  $('auFrom').onclick = (e) => { const b = e.target.closest('button'); if (b) show(b.dataset.v); };
  $('auKind').onclick = (e) => { const b = e.target.closest('button'); if (b) { kind = b.dataset.v; localStorage.setItem('audioKind', kind); draw(); } };
  $('auVideo').onclick = () => $('audioFile').click();
  $('audioFile').onchange = () => { const f = $('audioFile').files[0]; $('audioFile').value = ''; if (f) take(f, 'video'); };
  $('auLink').oninput = () => { say(); $('auPaste').textContent = $('auLink').value.trim() ? 'Get it' : 'Paste'; };
  $('auLink').onkeydown = (e) => { if (e.key === 'Enter') fetchReel(); };
  $('auPaste').onclick = async () => {
    if (!$('auLink').value.trim()) {
      try { $('auLink').value = (phone?.paste ? phone.paste() : await navigator.clipboard.readText()).trim(); } catch { /* not allowed: it can still be typed */ }
      if (!$('auLink').value) { $('auLink').focus(); return say('Copy the link in Instagram first: tap Share under the reel or on the page of the sound, then Copy link.'); }
    }
    fetchReel();
  };
  $('auPlay').onclick = () => {
    if (!player.paused) return player.pause();
    if (!player.url) player.src = player.url = URL.createObjectURL(now().file);
    player.play().catch((e) => { if (e.name !== 'AbortError') { console.error(e); say('This sound cannot be played here, but it can be saved.'); } });
  };
  $('auName').oninput = () => { now().name = $('auName').value; };
  $('auName').onkeydown = (e) => { if (e.key === 'Enter') e.target.blur(); };
  $('auChange').onclick = pickFolder;
  $('auSave').onclick = save;
  $('auShare').onclick = () => phone.share();
  $('auShare').lastChild.textContent = phone?.laptop ? 'Show it in the folder' : 'Share';
  $('auAgain').onclick = () => { got[from] = null; if (from === 'link') $('auLink').value = ''; show(from); };
  const close = () => { turn++; quiet(); got.video = got.link = null; $('auLink').value = ''; savedAs = null; say(); $('audio').hidden = true; home(); };
  $('auBack').onclick = close;
  return {
    open() { $('start').hidden = true; $('audio').hidden = false; readFolder(); show('video'); },
    hide() { player.pause(); },
    /** Android's Back button: true when this screen was open. */
    back() { if ($('audio').hidden) return false; if (savedAs) { savedAs = null; draw(); } else close(); return true; },
  };
}
