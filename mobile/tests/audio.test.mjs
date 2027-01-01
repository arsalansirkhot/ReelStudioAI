import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { fileName, reelLink } from '../web/audio.js';

const code = 'DAbc_12-xYz', to = `https://www.instagram.com/reel/${code}/`;
for (const s of [to, `https://www.instagram.com/reel/${code}/?igsh=abc==`, `Look at this https://instagram.com/reels/${code}?x=1 wow`, `www.instagram.com/some.one_1/reel/${code}/`]) assert.equal(reelLink(s), to);
assert.equal(reelLink(`https://www.instagram.com/p/${code}/`), `https://www.instagram.com/p/${code}/`);
assert.equal(reelLink('https://www.instagram.com/share/reel/BAabc123?x'), 'https://www.instagram.com/share/reel/BAabc123/');
for (const s of ['https://www.instagram.com/reels/audio/1115325974042641?hvrq=MTN0cmZtYmIxNDl4bA==', 'https://instagram.com/reel/audio/1115325974042641/some-song/']) assert.equal(reelLink(s), 'https://www.instagram.com/reels/audio/1115325974042641/');
for (const s of ['', 'hello', 'https://www.instagram.com/someone/', 'https://www.instagram.com/reels/audio/', 'https://example.com/reel/abcdefg/']) assert.equal(reelLink(s), null);
assert.equal(fileName(' a/b\\c: "d"?. '), 'a b c d');
assert.equal(fileName('मासळी बाजार'), 'मासळी बाजार');

// Finding the video in Instagram's page: always the wanted reel, never one of the others on the page
const find = readFileSync(new URL('../web/reelfind.js', import.meta.url), 'utf8');
const look = (scripts, { path = '/reel/x/', videos = [], og } = {}) => {
  const document = { scripts: scripts.map((textContent) => ({ textContent })), querySelector: () => (og ? { content: og } : null), querySelectorAll: () => videos };
  const window = { reelAsked: { begun: true, answer: null } };               // Instagram's direct answer did not help here
  return JSON.parse(vm.runInNewContext(`${find}(${JSON.stringify(code)}, false)`, { window, document, location: { pathname: path }, URL }));
};
const cdn = (n) => `https://scontent.cdninstagram.com/o1/${n}.mp4?a=1&b=2`, item = (c, n, by) => ({ code: c, user: { username: by }, video_versions: [{ width: 720, url: cdn(n) }, { width: 480, url: cdn(`${n}small`) }] });
const json = (o) => JSON.stringify(o).replace(/\//g, '\\/').replace(/&/g, '\\u0026');
assert.deepEqual(look(['x', json({ items: [item('other1', 'one', 'anna'), item(code, 'mine', 'sea.man'), item('other2', 'two', 'bob')] })]), { url: cdn('mine'), by: 'sea.man' });
assert.equal(look([json({ a: json({ shortcode_media: { shortcode: code, video_url: cdn('inner') } }) })]).url, cdn('inner'));   // text inside text, as in the embed page
assert.equal(look([json([item('other1', 'one', 'a'), item('other2', 'two', 'b')])]), null);
assert.equal(look([json({ video_url: 'https://evil.example/a.mp4' })]), null);
assert.equal(look([], { videos: [{ currentSrc: 'blob:https://x/1' }, { currentSrc: cdn('tag') }] }).url, cdn('tag'));
assert.deepEqual(look([], { path: '/accounts/login/' }), { login: true });

// Asking Instagram directly, as on the phone: nothing at first, then the answer
const askFor = async (sound, answer) => {
  let asked;
  const window = {}, document = { scripts: [{ textContent: '["LSD",[],{"token":"tok"},323]' }], cookie: 'a=b; csrftoken=cs', readyState: 'complete', querySelector: () => null, querySelectorAll: () => [] };
  const fetch = async (path, how) => { asked = { path, how }; return { text: async () => `for (;;);${JSON.stringify(answer)}` }; };
  const c = vm.createContext({ window, document, location: { pathname: '/x/' }, URL, URLSearchParams, fetch }), run = () => JSON.parse(vm.runInContext(`${find}(${JSON.stringify(sound ? '1115325974042641' : 'Chunk8-jurw')}, ${sound})`, c));
  assert.equal(run(), null);
  await new Promise((ok) => setTimeout(ok, 5));
  return [run(), asked];
};
const music = (metadata) => ({ payload: { metadata } });
let [r, q] = await askFor(true, music({ original_sound_info: { progressive_download_url: cdn('own'), original_audio_title: 'Original audio', ig_artist: { username: 'sea.man' } }, music_info: null }));
assert.deepEqual(r, { url: cdn('own'), name: 'Original audio - sea.man' });
assert.equal(q.how.headers['X-CSRFToken'], 'cs'); assert.equal(q.how.body.get('lsd'), 'tok');
[r] = await askFor(true, music({ original_sound_info: null, music_info: { music_asset_info: { title: 'Allo allo', display_artist: 'Squad vibes', progressive_download_url: cdn('whole'), web_30s_preview_download_url: cdn('short') } } }));
assert.deepEqual(r, { url: cdn('short'), name: 'Allo allo - Squad vibes', preview: true });   // never the whole song
assert.deepEqual((await askFor(true, music({ original_sound_info: null, music_info: null })))[0], { gone: true });
assert.deepEqual((await askFor(true, {}))[0], { login: true });
[r, q] = await askFor(false, { data: { xig_polaris_media: { if_not_gated_logged_out: { user: { username: 'instagram' }, video_versions: [{ url: cdn('v') }, { url: cdn('v') }, { url: cdn('v2') }] } } } });
assert.deepEqual(r, { url: cdn('v'), more: [cdn('v2')], by: 'instagram' });
assert.equal(JSON.parse(q.how.body.get('variables')).media_id, '2913440072144448240');
console.log('audio: ok');
