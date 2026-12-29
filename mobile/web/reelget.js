// Runs inside Instagram's own page, after reelfind.js, in the hidden page of the phone's browser engine (Reel.java).
// Downloads the video there, because what the engine can reach, a plain download by the app sometimes cannot. Is called
// again and again: the first call starts, and each one gives the next piece: {data (base64), done, size}, then {end: true},
// or {error} when none of the addresses worked.
((urls) => {
  const got = window.reelGot ??= (() => {
    const state = { pieces: [], done: 0, size: 0, why: [] };
    (async () => {
      for (const url of urls) {
        try {
          const stop = new AbortController();
          let timer = setTimeout(() => stop.abort(), 20000);                // 20 s without anything new is too long
          const r = await fetch(url, { signal: stop.signal, credentials: 'omit' });
          if (!r.ok) { clearTimeout(timer); throw new Error(r.status); }
          state.size = Number(r.headers.get('content-length')) || 0;
          for (const from = r.body.getReader(); ;) {
            const { done, value } = await from.read();
            clearTimeout(timer);
            if (done) break;
            timer = setTimeout(() => stop.abort(), 20000);
            state.pieces.push(value); state.done += value.length;
          }
          if (!state.done || state.done < state.size) throw new Error('cut off');
          state.end = true;
          return;
        } catch (e) {
          state.why.push(`${new URL(url).hostname}: ${e.message || e.name}`);
          if (state.done) break;                                           // a part was handed over already
        }
      }
      state.error = state.why.join(', ');
    })();
    return state;
  })();
  if (got.error) return JSON.stringify({ error: got.error });
  let text = '', room = 1500000;
  while (got.pieces.length && room > 0) {
    let piece = got.pieces.shift();
    if (piece.length > room) { got.pieces.unshift(piece.subarray(room)); piece = piece.subarray(0, room); }
    room -= piece.length;
    for (let i = 0; i < piece.length; i += 8192) text += String.fromCharCode.apply(null, piece.subarray(i, i + 8192));
  }
  return JSON.stringify({ data: btoa(text), done: got.done, size: got.size, end: !!got.end && !got.pieces.length });
})
