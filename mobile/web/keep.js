// Keeps the work, so it can be continued after the app was closed or stopped. The choices are small and go into a file on
// the Android side straight away. What took long to work out (cleaned sound, measured shake) goes into the browser's
// database; when that fails it is simply worked out again.
const phone = window.Phone;
export const keepWork = (text) => { if (phone?.keep) phone.keep(text); else localStorage.setItem('work', text); };
export function keptWork() {
  try { return JSON.parse(phone?.kept ? phone.kept() : localStorage.getItem('work')); } catch (e) { console.error(e); return null; }
}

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
export const keepPart = (name, of, value) => use('readwrite', (s) => s.put({ of, value }, name));
export const keptPart = async (name, of) => { const p = await use('readonly', (s) => s.get(name)); return p?.of === of ? p.value : null; };
export const forgetParts = () => use('readwrite', (s) => s.clear());
