// What the mobile editor needs on a laptop besides its own page: the Old / New switch, a panel that stays open, and the
// mouse and keyboard. It only presses the page's own buttons, so a newer mobile version keeps working with it.
const $ = (id) => document.getElementById(id);
const wide = matchMedia('(min-width: 1000px) and (min-aspect-ratio: 13/10)');
const busy = () => !$('busy').hidden || $('editor').hidden;

// The old style runs on its own port, which it passes along when it opens this page.
const given = new URLSearchParams(location.search).get('old');
if (/^\d{2,5}$/.test(given)) { sessionStorage.setItem('old', given); history.replaceState(null, '', '/'); }
const switcher = () => {
  const box = document.createElement('div');
  box.className = 'choices styles'; box.setAttribute('role', 'radiogroup'); box.setAttribute('aria-label', 'Editing style');
  box.innerHTML = '<button role="radio" aria-checked="false">Old style</button><button role="radio" aria-checked="true">New style</button>';
  box.firstChild.onclick = () => { window.onHide?.(); location.href = `http://localhost:${sessionStorage.getItem('old') || 8501}/?style=old`; };
  return box;
};
$('start').prepend(switcher());
document.querySelector('#editor header').prepend(switcher());
$('sheet').insertAdjacentHTML('beforebegin', '<p id="hint">Choose a tool on the left.</p>');

// The panel next to the tools: it shows the tool used last again when nothing else is there.
let last = 'noise';
const opened = () => document.querySelector('#panels > section:not([hidden])')?.dataset.tab;
const buttonOf = (name) => document.querySelector(`#tools [data-tab="${name}"]`) || $({ shape: 'shape', export: 'save' }[name]);
function follow() {
  const open = !$('sheet').hidden;
  if (open) last = opened() || last;
  for (const b of $('tools').children) b.toggleAttribute('aria-current', open && b.dataset.tab === last);
  if (wide.matches && !open && $('pickBar').hidden && !busy()) buttonOf(last)?.click();
}
const watch = new MutationObserver(follow);
for (const id of ['sheet', 'pickBar', 'busy', 'editor']) watch.observe($(id), { attributes: true, attributeFilter: ['hidden'] });
for (const s of document.querySelectorAll('#panels > section')) watch.observe(s, { attributes: true, attributeFilter: ['hidden'] });
wide.addEventListener('change', follow);

// Upright videos stand at the right side in full height, wide ones above the timeline.
const upright = () => { const { offsetWidth: w, offsetHeight: h } = $('frame'); if (w && h) $('editor').classList.toggle('tall', w / h < 1.2); };
new ResizeObserver(upright).observe($('frame'));
// The phone gives the whole screen to its keyboard while typing. A laptop has a real one.
new MutationObserver(() => { if (wide.matches && document.body.classList.contains('typing')) document.body.classList.remove('typing'); })
  .observe(document.body, { attributes: true, attributeFilter: ['class'] });

// The wheel moves along the timeline, and with Ctrl it stretches it. Sliding is done as a finger would do it.
const line = $('line'), held = line.setPointerCapture.bind(line);
line.setPointerCapture = (id) => { if (id !== WHEEL) held(id); };
const WHEEL = 7777;
function slide(by) {
  if (!by) return;
  const box = line.getBoundingClientRect(), x = box.left + box.width / 2, y = box.top + 5;
  const touch = (type, clientX) => line.dispatchEvent(new PointerEvent(type, { pointerId: WHEEL, clientX, clientY: y }));
  touch('pointerdown', x);
  touch('pointermove', x - Math.sign(by) * 8);                            // the first bit only tells a slide from a tap
  touch('pointermove', x - by);
  touch('pointercancel', x - by);
}
line.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (busy()) return;
  const by = (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) * (e.deltaMode ? 30 : 1);
  if (!e.ctrlKey) return slide(by);
  const s = $('stretch');
  s.value = Number(s.value) - by / 12; s.dispatchEvent(new Event('input'));
}, { passive: false });

document.addEventListener('keydown', (e) => {
  if (busy() || e.altKey || e.target.matches('textarea, input[type=text], input:not([type])')) return;
  const key = e.key.toLowerCase(), press = (id) => { e.preventDefault(); if (!e.repeat || id !== 'play') $(id).click(); };
  if (e.ctrlKey || e.metaKey) {
    if (key === 'z') press(e.shiftKey ? 'redo' : 'undo'); else if (key === 'y') press('redo');
  } else if (key === ' ') press('play');
  else if (key.startsWith('arrow') && !e.target.matches('input') && /left|right/.test(key)) { e.preventDefault(); slide((key === 'arrowleft' ? -1 : 1) * (e.shiftKey ? 60 : 9)); }
});
