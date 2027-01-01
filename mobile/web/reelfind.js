// Runs inside Instagram's own public page of a reel or of a sound, in a hidden page of the phone's browser engine
// (Reel.java), never in the app's page. It is asked again and again. Gives {url, more, by} for a reel (more: other addresses of the same) and {url, name, preview}
// for a sound once that is known, {login: true} when there is nothing without logging in, {gone: true}, or null.
((code, sound) => {
  const ours = (u) => { try { const h = new URL(u); return h.protocol === 'https:' && /\.(cdninstagram\.com|fbcdn\.net)$/.test(h.hostname); } catch { return false; } };
  // The page asks Instagram for these itself; the answer says more clearly where the video is than the page does.
  const ask = async (path, fields, headers = {}) => {
    const lsd = [...document.scripts].map((s) => /"LSD",\[\],\{"token":"([^"]+)"/.exec(s.textContent)?.[1]).find(Boolean) || '';
    const r = await fetch(path, {
      method: 'POST', body: new URLSearchParams({ lsd, ...fields }),
      headers: { 'X-IG-App-ID': '936619743392459', 'X-CSRFToken': /csrftoken=([^;]+)/.exec(document.cookie)?.[1] || '', 'X-FB-LSD': lsd, 'X-Requested-With': 'XMLHttpRequest', ...headers },
    });
    return JSON.parse((await r.text()).replace(/^for \(;;\);/, ''));
  };
  const reel = async () => {
    let id = 0n;
    for (const c of code.length > 28 ? code.slice(0, -28) : code) id = id * 64n + BigInt('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'.indexOf(c));
    const query = 'PolarisLoggedOutDesktopWWWPostRootContentQuery';
    const media = (await ask('/api/graphql', { fb_api_caller_class: 'RelayModern', fb_api_req_friendly_name: query, server_timestamps: 'true', variables: JSON.stringify({ media_id: String(id) }), doc_id: '27130156389949648' }, { 'X-FB-Friendly-Name': query })).data?.xig_polaris_media?.if_not_gated_logged_out;
    const versions = [media, ...(media?.carousel_media || [])].map((m) => m?.video_versions).find((v) => v?.length);
    if (!versions) return null;
    const [url, ...more] = new Set(versions.map((v) => v.url).filter(ours));
    return url && { url, more, by: media.user?.username };
  };
  /** A sound that a person made is given whole. Of a song from the music library only the preview for visitors is taken: Instagram does not let the whole song be saved. */
  const song = async () => {
    const r = await ask('/api/v1/clips/music/', { audio_cluster_id: code, original_sound_audio_asset_id: code }), about = (r.payload || r).metadata;
    if (!about) return null;
    const own = about.original_sound_info, library = about.music_info?.music_asset_info;
    if (own?.progressive_download_url) return { url: own.progressive_download_url, name: [own.original_audio_title, own.ig_artist?.username].filter(Boolean).join(' - ') };
    if (library?.web_30s_preview_download_url) return { url: library.web_30s_preview_download_url, name: [library.title, library.display_artist].filter(Boolean).join(' - '), preview: true };
    return { gone: true };
  };
  const asked = window.reelAsked ??= { answer: undefined };
  if (!asked.begun && document.readyState !== 'loading') {
    asked.begun = true;
    (sound ? song() : reel()).then((r) => { asked.answer = r || null; }, () => { asked.answer = null; });
  }
  if (asked.answer) return JSON.stringify(asked.answer);
  if (sound) return asked.answer === null ? JSON.stringify({ login: true }) : null;
  const plain = (s) => s.replace(/\\+u([0-9a-f]{4})/gi, (_, x) => String.fromCharCode(parseInt(x, 16))).replace(/\\+\//g, '/').replace(/&amp;/g, '&');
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
  if (asked.answer === null && /^\/(accounts\/login|challenge)/.test(location.pathname)) return JSON.stringify({ login: true });
  return null;
})
