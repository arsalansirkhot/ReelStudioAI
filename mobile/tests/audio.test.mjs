import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { fileName, reelLink } from '../web/audio.js';

const code = 'DAbc_12-xYz', to = `https://www.instagram.com/reel/${code}/`;
for (const s of [to, `https://www.instagram.com/reel/${code}/?igsh=abc==`, `Look at this https://instagram.com/reels/${code}?x=1 wow`, `www.instagram.com/some.one_1/reel/${code}/`]) assert.equal(reelLink(s), to);
assert.equal(reelLink(`https://www.instagram.com/p/${code}/`), `https://www.instagram.com/p/${code}/`);
assert.equal(reelLink('https://www.instagram.com/share/reel/BAabc123?x'), 'https://www.instagram.com/share/reel/BAabc123/');
for (const s of ['', 'hello', 'https://www.instagram.com/someone/', 'https://www.instagram.com/reels/audio/12345678/', 'https://example.com/reel/abcdefg/']) assert.equal(reelLink(s), null);
assert.equal(fileName(' a/b\\c: "d"?. '), 'a b c d');
assert.equal(fileName('मासळी बाजार'), 'मासळी बाजार');

// Finding the video in Instagram's page: always the wanted reel, never one of the others on the page
const find = readFileSync(new URL('../web/reelfind.js', import.meta.url), 'utf8');
const look = (scripts, { path = '/reel/x/', videos = [], og } = {}) => {
  const document = { scripts: scripts.map((textContent) => ({ textContent })), querySelector: () => (og ? { content: og } : null), querySelectorAll: () => videos };
  return JSON.parse(vm.runInNewContext(`${find}(${JSON.stringify(code)})`, { document, location: { pathname: path }, URL }));
};
const cdn = (n) => `https://scontent.cdninstagram.com/o1/${n}.mp4?a=1&b=2`, item = (c, n, by) => ({ code: c, user: { username: by }, video_versions: [{ width: 720, url: cdn(n) }, { width: 480, url: cdn(`${n}small`) }] });
const json = (o) => JSON.stringify(o).replace(/\//g, '\\/').replace(/&/g, '\\u0026');
assert.deepEqual(look(['x', json({ items: [item('other1', 'one', 'anna'), item(code, 'mine', 'sea.man'), item('other2', 'two', 'bob')] })]), { url: cdn('mine'), by: 'sea.man' });
assert.equal(look([json({ a: json({ shortcode_media: { shortcode: code, video_url: cdn('inner') } }) })]).url, cdn('inner'));   // text inside text, as in the embed page
assert.equal(look([json([item('other1', 'one', 'a'), item('other2', 'two', 'b')])]), null);
assert.equal(look([json({ video_url: 'https://evil.example/a.mp4' })]), null);
assert.equal(look([], { videos: [{ currentSrc: 'blob:https://x/1' }, { currentSrc: cdn('tag') }] }).url, cdn('tag'));
assert.deepEqual(look([], { path: '/accounts/login/' }), { login: true });
console.log('audio: ok');
