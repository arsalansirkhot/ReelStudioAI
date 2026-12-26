// Keeps the work as projects, one for each video, so it can be continued after the app was closed or stopped. The choices
// are small and go into files on the Android side straight away. What took long to work out (cleaned sound, measured shake,
// the light copy for the preview) goes into the browser's database; when that fails it is simply worked out again.
const phone = window.Phone, onPhone = !!phone?.projects;
const read = (text) => { try { return JSON.parse(text); } catch (e) { console.error(e); return null; } };

/** What the list shows: [{id, name, of, duration, edited, picture}], the newest first. */
export function projects() {
  const list = onPhone ? read(phone.projects()) || [] : Object.keys(localStorage).filter((k) => k.startsWith('card:')).map((k) => read(localStorage.getItem(k))).filter(Boolean);
  for (const p of list) if (!p.name) Object.assign(p, { name: keptWork(p.id)?.name || 'Video', of: keptWork(p.id)?.of, edited: p.edited || 0 });   // from before there were projects
  return list.sort((a, b) => b.edited - a.edited);
}
export const newProject = () => Date.now().toString(36) + Math.floor(Math.random() * 1296).toString(36).padStart(2, '0');
/** Both throw when the work could not be written, for example because the phone is full. */
export function keepWork(id, text) { if (!onPhone) return localStorage.setItem(`work:${id}`, text); const e = phone.keep(id, text); if (e) throw new Error(e); }
export function keepCard(card) { const text = JSON.stringify(card); if (!onPhone) return localStorage.setItem(`card:${card.id}`, text); const e = phone.keepCard(card.id, text); if (e) throw new Error(e); }
export const keptWork = (id) => read(onPhone ? phone.kept(id) : localStorage.getItem(`work:${id}`));
export async function dropProject(id) {
  if (onPhone) phone.drop(id); else for (const k of ['work', 'card']) localStorage.removeItem(`${k}:${id}`);
  await use('readwrite', (s) => { for (const name of PARTS) s.delete(`${id}|${name}`); });
}

const PARTS = ['clean', 'shake', 'light'];
const open = () => new Promise((ok, no) => {
  const r = indexedDB.open('work', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('parts');
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
});
async function use(mode, fn) {
  try {
    const db = await open();
    try {
      return await new Promise((ok, no) => { const t = db.transaction('parts', mode), r = fn(t.objectStore('parts')); t.oncomplete = () => ok(r?.result); t.onerror = t.onabort = () => no(t.error); });
    } finally { db.close(); }
  } catch (e) { console.warn('The work could not be kept', e); return undefined; }
}
/** of: which video it belongs to. Parts of other videos are not given back. */
export const keepPart = (id, name, of, value) => use('readwrite', (s) => { s.put({ of, value }, `${id}|${name}`); });
export async function keptPart(id, name, of) {
  const p = await use('readonly', (s) => s.get(`${id}|${name}`));
  if (p) return p.of === of ? p.value : null;
  const old = await use('readonly', (s) => s.get(name));                   // kept by a version without projects
  if (old?.of !== of) return null;
  await use('readwrite', (s) => { s.put(old, `${id}|${name}`); s.delete(name); });
  return old.value;
}
/** The light copies are the largest part. Only the last few projects keep theirs; for the others it is made again. */
export async function trimParts(ids) {
  const keys = await use('readonly', (s) => s.getAllKeys()) || [], gone = keys.filter((k) => k.endsWith('|light') && !ids.slice(0, 8).includes(k.split('|')[0]));
  if (gone.length) await use('readwrite', (s) => { for (const k of gone) s.delete(k); });
}
