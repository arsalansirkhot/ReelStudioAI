// Stands in for the Android side when the app is tried out on a laptop: the same window.Phone, answered by phone.py.
(() => {
  const token = document.currentScript.dataset.token;
  /** Android answers these calls straight away, so the page waits for the answer here too. */
  const ask = (name, ...args) => {
    const r = new XMLHttpRequest();
    r.open('POST', `/phone/${name}`, false); r.setRequestHeader('X-Phone', token);
    r.send(JSON.stringify(args));
    if (r.status !== 200) throw new Error(`the laptop side failed: ${r.responseText || r.status}`);
    return JSON.parse(r.responseText);
  };
  const names = ['projects', 'keep', 'keepCard', 'kept', 'own', 'drop', 'musicPick', 'musicList', 'begin', 'write', 'finish', 'discard', 'share', 'where', 'packReady', 'packGet', 'packOpen', 'packRemove', 'hear', 'hearDone'];
  window.Phone = Object.fromEntries(names.map((n) => [n, (...a) => ask(n, ...a)]));
  let same = null;
  Object.assign(window.Phone, { awake() {}, restarted: () => false, again(id) { same = id; } });
  new EventSource(`/events?token=${token}`).onmessage = ({ data }) => { const [name, what] = JSON.parse(data); window[name]?.(what); };

  // Videos are chosen with a window of the laptop, so that the same video can be opened again later, as on the phone.
  document.addEventListener('click', async (e) => {
    if (e.target.id !== 'file') return;
    e.preventDefault(); e.stopPropagation();
    const input = e.target, last = same;
    same = null;
    const r = await fetch('/phone/video', { method: 'POST', headers: { 'X-Phone': token }, body: JSON.stringify([last]) }), v = await r.json();
    if (!v) { if (last) window.onLost?.(); return; }
    const file = new File([await (await fetch(`/video?token=${token}&${v.id}`)).blob()], v.name, { type: v.type, lastModified: v.time }), list = new DataTransfer();
    list.items.add(file); input.files = list.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') window.onBack?.(); });    // the phone's Back
})();
