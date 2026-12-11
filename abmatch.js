'use strict';
// Maps a replay ability montage name (e.g. AM_Allosaurus_HatchetBite) to an icon from abicons/index.json.
// Icons are the tracker's existing Potservers/wiki icon pack (see THIRD_PARTY.md); unmatched abilities get a generic icon.
const AbMatch = (() => {
  const DROP = new Set(['am', 'ge', 'cooldown', 'tlc', 'l', 'r', 'f', 'b', 'left', 'right', 'ground', 'air', 'loop', 'biped', 'bipedal', 'quad', 'quadrupedal', 'start', 'end', 'land',
    'swim', 'water', 'in', 'out', 'fwd', 'forward', 'back', 'backward', 'v2', 'new', 'montage', 'anim', 'combat', 'ability', 'pvp', 'success', 'grouped', 'pounced', 'tlc']);
  const words = (s) => String(s || '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const slugOf = (sp) => String(sp || '').toLowerCase().replace(/[^a-z]/g, '');
  let idx = null, cache = new Map();
  const ready = (window.fetch ? fetch('abicons/index.json').then((r) => r.json()).then((j) => { idx = j; }).catch(() => { idx = { abilities: {}, calls: {}, species: {} }; }) : Promise.resolve());
  const same = (a, b) => a === b || (a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a)));
  function core(montage, species) {
    const sp = slugOf(species); let w = words(String(montage).replace(/^(AM|GE)_/, '').replace(/_Cooldown(_Default)?_C$/, ''));
    w = w.filter((x) => !DROP.has(x) && !(x.length >= 4 && sp.startsWith(x)) && x !== sp && !/^\d+$/.test(x));
    return w;
  }
  function ability(montage, species) {
    const key = species + '|' + montage; if (cache.has(key)) return cache.get(key);
    const sp = slugOf(species), w = core(montage, species);
    const label = w.map((x) => x[0].toUpperCase() + x.slice(1)).join(' ') || 'Ability';
    let best = null, bs = 0;
    if (idx) for (const [id, name, slot] of idx.abilities[sp] || []) {
      const aw = [...new Set([...words(name), ...words(id.replace(/_/g, ' '))])].filter((x) => !DROP.has(x) && x !== 'none' && x !== 'slot');
      let hit = 0; for (const x of w) if (aw.some((y) => same(x, y))) hit++;
      if (!hit) continue;
      const miss = aw.filter((y) => !w.some((x) => same(x, y))).length;
      const iw = words(id.replace(/_/g, ' ')).filter((x) => !DROP.has(x) && x !== 'none' && x !== 'slot');
      const sc = hit * 10 - miss * 3 - (slot === 'other' ? 1 : 0) + (iw.length && iw.every((y) => w.some((x) => same(x, y))) ? 5 : 0) + (aw.some((y) => same(w[0], y)) ? 2 : 0);
      if (sc > bs) { bs = sc; best = { id, name, file: 'abicons/' + sp + '/' + id + '.webp' }; }
    }
    const r = best && bs >= 7 ? { name: best.name, file: best.file, matched: true } : { name: label, file: null, matched: false };
    cache.set(key, r); return r;
  }
  function call(callId, species) {
    const sp = slugOf(species), c = idx && idx.calls[sp] && idx.calls[sp][callId];
    const fallback = { Help: 'Alert', Extra5: 'Call', Extra6: 'Call', Extra7: 'Call', Extra8: 'Call', Extra9: 'Call' };
    if (c) return { name: c[0], file: 'abicons/calls/' + c[1] + '.webp' };
    const any = idx && Object.values(idx.calls).find((o) => o[callId]);
    return { name: fallback[callId] || callId, file: any && /^(Broadcast|Threaten|Help|Friendly|Generic)$/.test(callId) ? 'abicons/calls/' + any[callId][1] + '.webp' : null };
  }
  return { ready, ability, call, words, core };
})();
if (typeof module !== 'undefined') module.exports = AbMatch;
