'use strict';
// Phone bottom sheet: the tab content lives in a draggable sheet under the map. Snap points: closed (tabs only), mid (default, ~40% of the screen,
// map stays the big view) and full (~62%). Only the inside of the sheet scrolls; the map, controls and timeline stay pinned.
(() => {
  const app = $('#app'), sheet = $('#sheet'), grip = $('#sheetGrip');
  const PHONE = () => !DESK();
  const snaps = () => { const H = app.clientHeight, tabs = $('#tabs').offsetHeight, g = grip.offsetHeight || 0;
    const dock = $('#dock').offsetHeight, top = $('#top').offsetHeight;
    const mid = Math.round(Math.min(H * 0.40, H - top - dock - Math.ceil(H * 0.55)));
    return { closed: tabs + g, mid: Math.max(mid, tabs + g + 120), full: Math.round(H * 0.62) }; };
  let state = 'closed';
  function apply(st, animate = true) {
    state = st; app.dataset.sheet = st;
    if (!PHONE()) { sheet.style.height = ''; return; }
    sheet.style.transition = animate ? '' : 'none';
    sheet.style.height = snaps()[st] + 'px';
    app.style.setProperty('--sheetH', snaps()[st] + 'px');
    setTimeout(() => { resize(); }, animate ? 200 : 0);
  }
  window.sheetState = () => state;
  window.setSheet = (st) => apply(st);
  // tabs: opening a tab shows the sheet at mid; tapping the open tab closes it
  const baseSetTab = setTab;
  setTab = function (t) {
    const cur = app.dataset.tab;
    baseSetTab(t);
    if (!PHONE()) return;
    const now = app.dataset.tab;
    if (!now) apply('closed'); else if (!cur || state === 'closed') apply('mid');
    if (now && S.d) { setFollow(true); }
  };
  // drag the grip / tab bar
  let drag = null;
  const start = (e) => { if (!PHONE()) return; drag = { y: e.clientY, h: sheet.getBoundingClientRect().height, moved: false }; sheet.classList.add('drag'); try { e.target.setPointerCapture(e.pointerId); } catch {} };
  const move = (e) => { if (!drag) return; const dy = drag.y - e.clientY; if (Math.abs(dy) > 4) drag.moved = true; const s = snaps(); const h = Math.max(s.closed, Math.min(s.full, drag.h + dy)); sheet.style.height = h + 'px'; app.style.setProperty('--sheetH', h + 'px'); resize(); };
  const end = () => { if (!drag) return; const s = snaps(); const h = sheet.getBoundingClientRect().height; sheet.classList.remove('drag');
    const wasDrag = drag.moved; drag = null; if (!wasDrag) return;
    let best = 'closed', bd = 1e9; for (const k of ['closed', 'mid', 'full']) { const d = Math.abs(s[k] - h); if (d < bd) { bd = d; best = k; } }
    if (best === 'closed' && app.dataset.tab) { baseSetTab(app.dataset.tab); }
    if (best !== 'closed' && !app.dataset.tab) { baseSetTab('data'); }
    apply(best); };
  for (const el of [grip, $('#tabs')]) { el.addEventListener('pointerdown', (e) => { if (e.target.closest('button') && el.id === 'tabs') return; start(e); }); el.addEventListener('pointermove', move); el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end); }
  window.addEventListener('resize', () => apply(state, false));
  apply('closed', false);
})();

// speed chip (compact controls) + speed in the menu
(() => {
  const sync = () => { $('#speedChip').textContent = S.speed + '×'; $$('#speedM button').forEach((b) => b.classList.toggle('on', +b.dataset.s === S.speed)); };
  $('#speed').addEventListener('click', () => setTimeout(sync));
  $('#speedChip').onclick = (e) => { e.stopPropagation(); const order = [0.5, 1, 2, 4, 8]; const i = order.indexOf(S.speed); S.speed = order[(i + 1) % order.length];
    $$('#speed button').forEach((x) => x.classList.toggle('on', +x.dataset.s === S.speed)); if (S.hasVideo) $('#video').playbackRate = S.speed; sync(); };
  $('#speedM').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; S.speed = +b.dataset.s; $$('#speed button').forEach((x) => x.classList.toggle('on', x.dataset.s === b.dataset.s)); if (S.hasVideo) $('#video').playbackRate = S.speed; sync(); e.stopPropagation(); };
  sync();
})();
