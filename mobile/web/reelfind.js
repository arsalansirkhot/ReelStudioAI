// Runs inside Instagram's own public page of a reel, in a hidden page of the phone's browser engine (Reel.java), never in
// the app's page. Gives {url, by} once the page names the reel's video, {login: true} when it only offers to log in, or null.
((code) => {
  const plain = (s) => s.replace(/\\+u([0-9a-f]{4})/gi, (_, x) => String.fromCharCode(parseInt(x, 16))).replace(/\\+\//g, '/').replace(/&amp;/g, '&');
  const ours = (u) => { try { const h = new URL(u); return h.protocol === 'https:' && /\.(cdninstagram\.com|fbcdn\.net)$/.test(h.hostname); } catch { return false; } };
  const all = (text, re) => [...text.matchAll(re)].map((m) => ({ at: m.index, what: plain(m[1]) }));
  const near = (list, places) => {
    if (places.length) return list.map((x) => ({ ...x, far: Math.min(...places.map((p) => Math.abs(p - x.at))) })).sort((a, b) => a.far - b.far)[0];
    return new Set(list.map((x) => x.what)).size === 1 ? list[0] : undefined;   // other reels are on the page too: rather none than a wrong one
  };
  for (const s of document.scripts) {
    const text = s.textContent;
    if (!/video_(url|versions)/.test(text)) continue;
    const places = all(text, new RegExp(`code\\\\*"\\s*:\\s*\\\\*"(${code})\\\\*"`, 'g')).map((x) => x.at);
    const found = [...all(text, /video_url\\*"\s*:\s*\\*"(https:[^"]+?)\\*"/g), ...all(text, /video_versions\\*"\s*:\s*\[[^\]]*?\burl\\*"\s*:\s*\\*"(https:[^"]+?)\\*"/g)].filter((x) => ours(x.what));
    const hit = near(found, places);
    if (hit) return JSON.stringify({ url: hit.what, by: near(all(text, /username\\*"\s*:\s*\\*"([\w.]+)\\*"/g), [hit.at])?.what });
  }
  const shown = document.querySelector('meta[property="og:video"]')?.content || [...document.querySelectorAll('video')].map((v) => v.currentSrc || v.src).find(ours);
  if (shown && ours(shown)) return JSON.stringify({ url: shown });
  if (/^\/(accounts\/login|challenge)/.test(location.pathname)) return JSON.stringify({ login: true });
  return null;
})
