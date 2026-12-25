// Mixes the music under the voice away from the screen: for a 3-minute video that is too much work to do in between two
// touches. The song stays here, so it is handed over only once.
import { mix } from './music.js';

let song = null;
onmessage = ({ data: { id, sides, voice, seconds, music, hook } }) => {
  if (sides) { song = sides; return; }
  try {
    const out = mix(voice, seconds, music && song ? { ...music, sides: song } : null, hook), both = out[0] === out[1] ? [out[0]] : out;
    postMessage({ id, sides: both }, both.map((x) => x.buffer));
  } catch (e) { postMessage({ id, error: String(e?.message || e) }); }
};
