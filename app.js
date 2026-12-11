'use strict';
const $ = (s) => document.querySelector(s), $$ = (s) => [...document.querySelectorAll(s)];
const S = { d: null, t: 0, playing: false, speed: 1, sel: null, follow: true, view: { cx: 0, cy: 0, sc: 0.002 }, events: [], offset: 0, hasVideo: false,
  skip: +(localStorage.skip || 5), mapImg: null, bounds: null, level: null };
const fmt = (t) => { t = Math.max(0, t); const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = Math.floor(t % 60); return h ? h + ':' + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0') : m + ':' + String(s).padStart(2, '0'); };
const nice = (s) => (s || '').replace(/^GE_/, '').replace(/_C$/, '').replace(/^(Debuff|Buff|GameplayCue)\./, '').replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2');
const NOISE = /^Immunity\.|StaminaRecoveryBlocked|SprintBlocked|Cost|LocalDelay|EndDelay|Charge\.|_Turn_C|InCombat|^GE_.*(Debuff|Effect)_?C?$/;
const fxName = (s) => { let n = (s || '').replace(/^GE_/, '').replace(/_C$/, '').replace(/^(Debuff|Buff|GameplayCue)\./, '').replace(/^Ability\.(Dino\.)?/, '').replace(/_/g, ' ').replace(/\./g, ' · ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/ Buff$/, ''); return n; };
const passive = (e) => /Available|Grant|Give ?Ability|GiveAbility|Generic\.\d+|\.Stack$|Active Buff|Is Clamping/.test(e.effect || '') || (e.end != null && e.end - e.start >= 300);
const isDebuff = (e) => /Debuff|Bleed|Fracture|Venom|Toxin|Paralys|Dazed|Deaf|Mud/i.test(e.effect || '');
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function bs(a, t, key) { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; (key(a[m]) <= t) ? lo = m + 1 : hi = m; } return lo - 1; }
const ico = (id) => '<svg class="i"><use href="#' + id + '"/></svg>';
const DESK = () => matchMedia('(min-width:1000px)').matches;

// ---------- map data (the map picture is bundled: Gondwa only; other levels can use the user's own image)
const GONDWA_B = { min_x: -403046.4, max_x: 403046.4, min_y: -403046.4, max_y: 403046.4 };
const LEVELS = { Island: { name: 'Gondwa', small: 'maps/Island-2048.webp', big: 'maps/Island-4096.webp', bounds: GONDWA_B } };
const loadImg = (url) => new Promise((ok, no) => { const im = new Image(); im.onload = () => ok(im); im.onerror = no; im.src = url; });
const idb = (mode, fn) => new Promise((ok, no) => { const q = indexedDB.open('potviewer', 1); q.onupgradeneeded = () => q.result.createObjectStore('kv');
  q.onerror = () => no(q.error); q.onsuccess = () => { const tx = q.result.transaction('kv', mode), st = tx.objectStore('kv'), r = fn(st); tx.oncomplete = () => ok(r.result); tx.onerror = () => no(tx.error); }; });
async function userMap(level) { try { const b = await idb('readonly', (st) => st.get('map:' + level)); if (!b) return null; return await loadImg(URL.createObjectURL(b)); } catch { return null; } }
async function setupMap() {
  const level = S.level, L = LEVELS[level]; S.mapImg = null; S.bounds = null; S.bigTried = false; S.custom = false;
  if (L) { S.bounds = L.bounds; try { S.mapImg = await loadImg(L.small); } catch {} }
  else { const im = await userMap(level); if (im) { S.mapImg = im; S.bounds = GONDWA_B; S.custom = true; } }
  mapNote(); draw();
}
function mapNote() {
  const n = $('#mapnote'), lv = S.level || 'this area';
  const noMe = S.d && !S.me ? "<b>Couldn't tell which player recorded this replay.</b><br>Everyone is still shown, but your own hits and health are missing." : '';
  if (S.mapImg && !noMe) { n.hidden = true; } else { n.hidden = false; n.innerHTML = noMe + (S.mapImg ? '' : (noMe ? '<br><br>' : '') + '<b>No map picture for ' + esc(lv) + ' yet.</b><br>Positions still show on a grid. You can add your own image from the ⋯ menu.'); }
  $('#credit').hidden = !(S.mapImg && !S.custom);
}

// ---------- replay name -> header
const LEVEL_NAME = { Island: 'Gondwa' };
function metaOf(name) {
  const m = /^(.+?) - (.+?) - (.+?) - (\d{4})\.(\d\d)\.(\d\d)-(\d\d)\.(\d\d)\.(\d\d)/.exec(name || '');
  if (!m) return { species: (name || '').replace(/\.replay$/i, ''), place: '', level: '', date: '' };
  const dt = new Date(+m[4], +m[5] - 1, +m[6], +m[7], +m[8], +m[9]);
  return { species: m[1], place: /^none$/i.test(m[2]) ? '' : m[2], level: LEVEL_NAME[m[3]] || m[3], date: dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) + ', ' + dt.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) };
}

// ---------- colors
const PALETTE = ['#f5a524', '#a78bfa', '#34d399', '#f472b6', '#60a5fa', '#fb923c', '#2dd4bf', '#c084fc', '#facc15', '#38bdf8'];
const hash = (s) => { let h = 7; for (let i = 0; i < (s || '').length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h; };
const colorOf = (p) => p.me ? '#ff5a5a' : p.player ? PALETTE[hash(p.player) % PALETTE.length] : '#7f8a9a';

// ---------- loading a replay (worker)
let worker = null;
function getWorker() { if (!worker) worker = new Worker('worker.js'); return worker; }
try { getWorker().postMessage({ type: 'warm' }); } catch (e) { $('#wnote').textContent = "This browser can't run the decoder: " + e.message; }
const STEPS = [[/Reading replay/, 8, 'Reading the file…'], [/Starting Python/, 14, 'Starting the decoder…'], [/hits, positions/, 30, 'Finding hits, positions and buffs…'],
  [/damage/, 42, 'Counting hits and damage…'], [/positions/, 62, 'Tracking where everyone moved…'], [/effects/, 82, 'Collecting buffs and debuffs…']];
function busy(on, name) { $('#busy').hidden = !on; if (on) { $('#bname').textContent = name || ''; setProg(4, 'Getting ready…'); } }
function setProg(p, txt) { $('#bbar').style.width = p + '%'; if (txt) $('#bstep').textContent = txt; }
function openReplay(file) {
  $('#welcome').hidden = true; busy(true, file.name); $('#wnote').textContent = '';
  const w = getWorker(); const t0 = performance.now();
  const fail = (msg) => { busy(false); $('#welcome').hidden = false; $('#wnote').textContent = msg; };
  w.onmessage = (ev) => {
    const m = ev.data;
    if (m.type === 'status') { for (const [re, p, txt] of STEPS) if (re.test(m.text)) { setProg(p, txt); break; } }
    else if (m.type === 'done') {
      setProg(96, 'Building the view…');
      setTimeout(() => {
        const d = JSON.parse(m.json); d.psState = m.ps ? m.ps.state : 'off'; if (m.ps && m.ps.plays.length) d.plays = (d.plays || []).filter((x) => x.src !== 'ps').concat(m.ps.plays).sort((a, b) => a.t - b.t); S.timing = m.timing; S.timing.wall = (performance.now() - t0) / 1000; d.replay = file.name;
        console.log('decode seconds', JSON.stringify(S.timing));
        load(d); busy(false); const pv = S.pendingVideo; S.pendingVideo = null; if (pv) setVideo(pv); setTimeout(window.regSW, 3000);
      }, 30);
    } else if (m.type === 'error') {
      const mm = /(?:ReplayError|Error): ([^\n]*)/.exec(m.text);
      fail('Could not open this replay: ' + (mm ? mm[1] : m.text) + (/layout changed/.test(m.text) ? ' (it was recorded on a different game version than this viewer knows.)' : ''));
    }
  };
  w.onerror = (ev) => fail('Decoder error: ' + ev.message);
  file.arrayBuffer().then((buf) => w.postMessage({ type: 'decode', name: file.name, buf, me: localStorage.me || null }, [buf]));
}
$('#fReplay').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) openReplay(f); };
$('#fVideo').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) setVideo(f); };
$('#fMap').onchange = async (e) => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return; const level = S.level || 'Island';
  try { let bmp; try { bmp = await createImageBitmap(f, { resizeWidth: 4096, resizeQuality: 'high' }); } catch { bmp = await createImageBitmap(f); }
    const sc = Math.min(1, 4096 / Math.max(bmp.width, bmp.height)); const c = document.createElement('canvas'); c.width = Math.round(bmp.width * sc); c.height = Math.round(bmp.height * sc);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height); const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.88));
    await idb('readwrite', (st) => st.put(blob, 'map:' + level));
    const im = await loadImg(URL.createObjectURL(blob)); S.mapImg = im; S.bounds = GONDWA_B; S.custom = true; S.bigTried = true; mapNote(); draw();
  } catch (er) { alert('Could not use that image: ' + er.message); }
};
const pickReplay = () => $('#fReplay').click(), pickVideo = () => $('#fVideo').click();
$('#bOpen').onclick = $('#wOpen').onclick = pickReplay; $('#bVideo2').onclick = pickVideo;

// ---------- load
function load(d) {
  S.d = d; S.t = 0; S.sel = null; S.follow = true; S.level = d.level;
  S.me = d.players.find((p) => p.me); for (const p of d.players) { p.label = p.player || p.character || p.species; p.src = p.me ? 'me' : p.player ? 'player' : 'npc'; }
  if (FX.on) FX.setFM(false, true); FX.prep(d);
  const mt = metaOf(d.replay);
  $('#t1').textContent = mt.species + (mt.place ? ' · ' + mt.place : '');
  $('#t2').textContent = [mt.level, mt.date].filter(Boolean).join(' · ');
  document.title = mt.species + ' replay · PoT Replay Viewer';
  setupMap();
  const pts = d.players.filter((p) => p.me || p.player).flatMap((p) => p.track); const all = pts.length ? pts : d.players.flatMap((p) => p.track);
  if (all.length) { const xs = all.map((q) => q[1]), ys = all.map((q) => q[2]); S.view.cx = (Math.min(...xs) + Math.max(...xs)) / 2; S.view.cy = (Math.min(...ys) + Math.max(...ys)) / 2; S.view.sc = 0.003; }
  S.hasVideo = false; S.offset = 0; S.offKey = null; const v = $('#video'); v.style.display = 'none'; $('#vbar').style.display = 'none'; v.removeAttribute('src'); v.load(); $('#vempty').hidden = false;
  buildData(); buildEvents(); renderPlayers(); $('#welcome').hidden = true;
  if (!DESK()) setTab(''); else setTab('data');
  resize(); seek(firstFight()); fitView();
}
const firstFight = () => S.d.fights.length ? Math.max(0, S.d.fights[0].start - 5) : 0;
function fitView() { const c = $('#map'); if (!c.clientWidth) return; S.view.sc = Math.max(0.0008, Math.min(0.01, 0.0042 * (devicePixelRatio || 1) * Math.min(1, c.clientWidth / 600))); if (S.me) { const q = pos(S.me, S.t) || (S.me.track[0] && { x: S.me.track[0][1], y: S.me.track[0][2] }); if (q) { S.view.cx = q.x; S.view.cy = q.y; } } draw(); }

// ---------- video
const STAMP = /(\d{4})[-.](\d\d)[-.](\d\d)[ _-](\d\d)[-.](\d\d)[-.](\d\d)/;
const stampSec = (n) => { const m = STAMP.exec(n || ''); return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() / 1000 : null; };
function setVideo(f) {
  if (!S.d) { S.pendingVideo = f; return; } S.pendingVideo = null; const v = $('#video'); if (S.vurl) URL.revokeObjectURL(S.vurl); S.vurl = URL.createObjectURL(f); v.src = S.vurl;
  const rs = stampSec(S.d.replay), vs = stampSec(f.name); let off = null, how = ''; if (rs != null && vs != null) { off = rs - vs; how = 'matched by the file names, about ±1 s'; }
  const k = 'off:' + S.d.replay + '|' + f.name; S.hasVideo = true; S.vname = f.name; S.offset = localStorage[k] != null ? +localStorage[k] : (off != null ? off : 0); S.offKey = k;
  v.style.display = 'block'; $('#vbar').style.display = 'flex'; $('#vempty').hidden = true; $('#vnote').textContent = f.name + (how ? ' (' + how + ')' : ' (no time in its name, use the sync buttons)');
  v.muted = $('#vmute').checked; $('#vidmsg').style.display = 'none'; showOff(); seek(S.t); setTab('video');
}
function showOff() { $('#offv').textContent = (S.offset >= 0 ? '+' : '−') + Math.abs(S.offset).toFixed(1) + ' s'; }
function nudge(x) { S.offset += x; if (S.offKey) localStorage[S.offKey] = S.offset.toFixed(2); showOff(); seek(S.t); }
$('#offm').onclick = () => nudge(-0.1); $('#offp').onclick = () => nudge(0.1); $('#vmute').onchange = (e) => $('#video').muted = e.target.checked;
$('#video').addEventListener('error', () => { const m = $('#vidmsg'); if (!S.hasVideo) return; m.style.display = 'block';
  m.textContent = /\.mkv$/i.test(S.vname || '') ? "This phone's browser can't play .mkv recordings. Map, health, hits and log still work. To watch the video, use an .mp4 copy of it." : 'The video could not be loaded.'; });

// ---------- events / log
function buildEvents() {
  const d = S.d, E = [];
  for (const h of d.hits) { const who = (h.name || h.species) ? ((h.name ? h.name + ' ' : '') + '(' + (h.species || '?') + ')') : h.source;
    E.push({ t: h.t, k: 'hit', c: h.kind + (h.killed ? ' kill' : ''), x: (h.kind == 'taken' ? 'Took ' + h.dmg + ' from ' + who : 'Hit ' + who + ' for ' + h.dmg) + (h.killed ? (h.kind == 'taken' ? ' — you were defeated' : ' — defeated!') : ''), name: h.name }); }
  for (const c of d.calls) E.push({ t: c.t, k: 'call', c: 'call', x: (c.role == 'recorder' ? 'You' : (c.player || 'Wild dino') + ' (' + c.species + ')') + ' called: ' + nice(c.call), guid: c.guid });
  for (const e of d.effects) if (e.role == 'recorder' && !NOISE.test(e.effect) && !passive(e)) E.push({ t: e.start, k: 'fx', c: 'fx', x: (isDebuff(e) ? '▼ ' : '▲ ') + fxName(e.effect) + (e.end != null ? ' (' + (e.end - e.start).toFixed(0) + ' s)' : '') + (e.source_species ? ' from ' + (e.source_player || '') + ' ' + e.source_species : '') });
  for (const p of d.plays) E.push({ t: p.t, k: 'play', c: 'play', x: (p.player || 'Wild dino') + ' (' + p.species + '): ' + p.ability.replace(/^AM_/, ''), name: p.player });
  E.sort((a, b) => a.t - b.t); S.events = E; renderLog();
}
function renderLog() {
  const on = new Set($$('#logtools .pill.on').map((i) => i.dataset.k)); const meName = S.d.me, selName = S.sel && S.sel.player;
  S.shown = S.events.filter((e) => on.has(e.k) && (e.k != 'play' || e.name == meName || (selName && e.name == selName)));
  $('#log').innerHTML = S.shown.length ? S.shown.map((e, i) => "<div class='ev " + e.c + "' data-i=" + i + "><span class=t>" + fmt(e.t) + "</span><span class=x>" + esc(e.x) + '</span></div>').join('') : "<div class=sub style='padding:14px'>Nothing to show with these filters.</div>";
  for (const el of $('#log').children) if (el.dataset.i) el.onclick = () => seek(S.shown[+el.dataset.i].t - 2); S.lastNow = -1;
}
$$('#logtools .pill').forEach((b) => b.onclick = () => { b.classList.toggle('on'); renderLog(); });

// ---------- data panel
function buildData() {
  const d = S.d, T = d.totals || {}, n = (x) => Math.round(x || 0).toLocaleString();
  const fights = d.fights.map((f, i) => { const en = (f.enemies || []).slice(0, 3).map((e) => esc(e.name ? e.name + ' (' + e.species + ')' : e.species + ' (wild)')).join(', '); const more = (f.enemies || []).length > 3 ? ' +' + ((f.enemies || []).length - 3) + ' more' : '';
    return "<button class=fight data-s=" + f.start + "><div class=h><span>Fight " + (i + 1) + "</span><em>" + fmt(f.start) + ' – ' + fmt(f.end) + ' · ' + Math.round(f.end - f.start) + " s</em></div>" + (en ? "<div class=s>vs " + en + more + "</div>" : '') +
      "<div class=n><span class=d>Dealt " + n(f.damage_dealt) + "</span><span class=t>Took " + n(f.damage_taken) + '</span>' + (f.kills ? '<span>Defeated ' + f.kills + '</span>' : '') + (f.deaths ? '<span>You fell</span>' : '') + '</div></button>'; }).join('');
  const kills = (d.kills || []).map((k) => "<button class=fight data-s=" + k.t + "><div class=h><span>" + esc(k.name || 'Wild dino') + "</span><em>" + fmt(k.t) + "</em></div><div class=s>" + esc(k.species) + (k.character ? ' · ' + esc(k.character) : '') + '</div></button>').join('');
  const by = (d.killed_by || []).map((k) => "<button class=fight data-s=" + k.t + "><div class=h><span>" + esc(k.name || 'Wild dino') + "</span><em>" + fmt(k.t) + "</em></div><div class=s>" + esc(k.species) + '</div></button>').join('');
  $('#pData').innerHTML = "<div class=dtop><div class=card id=dYou></div><div class=card id=dSel hidden></div></div>" +
    "<div class=grid6><div class='tile dealt'><b>" + n(T.dealt) + "</b><span>Damage dealt</span></div><div class='tile dealt'><b>" + (T.hits_dealt || 0) + "</b><span>Hits landed</span></div><div class=tile><b>" + (T.kills || 0) + "</b><span>Defeated</span></div>" +
    "<div class='tile taken'><b>" + n(T.taken) + "</b><span>Damage taken</span></div><div class='tile taken'><b>" + (T.hits_taken || 0) + "</b><span>Hits taken</span></div><div class=tile><b>" + (T.deaths || 0) + "</b><span>Times you fell</span></div></div>" +
    "<div class=sub style='margin:-2px 2px 8px'>Totals for the whole replay.</div><h2 class=sec>Your health, 45 s either side</h2><canvas id=hpwin></canvas>" +
    "<h2 class=sec>Fights (" + d.fights.length + ")</h2>" + (fights || "<div class=sub>No fights found in this replay.</div>") +
    (kills ? "<h2 class=sec>Defeated</h2>" + kills : '') + (by ? "<h2 class=sec>You were defeated by</h2>" + by : '');
  for (const b of $$('#pData .fight')) b.onclick = () => seek(+b.dataset.s - 5);
  $('#hpwin').onclick = (e) => { const r = e.target.getBoundingClientRect(); seek(S.t + ((e.clientX - r.left) / r.width - 0.5) * 90); };
  S.lastYou = null; resize();
}
function hpAt(series, t) { if (!series || !series.length) return null; let i = bs(series, t, (r) => r[0]); while (i >= 0 && !series[i][2]) i--; return i < 0 ? null : series[i]; }
const hpCol = (p) => p < 0.25 ? '#ff5a5a' : p < 0.55 ? '#ffb020' : '#3ddc84';
function chipsFor(ids, t) { return S.d.effects.filter((e) => ids.includes(e.guid) && e.start <= t && (e.end == null || e.end > t) && !NOISE.test(e.effect) && !passive(e)); }
function chipHtml(list) { const seen = new Set(); return list.map((e) => { const n = fxName(e.effect); if (seen.has(n)) return ''; seen.add(n); return "<span class='chip " + (isDebuff(e) ? 'debuff' : 'buff') + "'>" + esc(n) + '</span>'; }).join('') || "<span class=sub>None right now</span>"; }
function card(p, t, title) {
  const hp = hpAt(p.hp, t), pct = hp ? hp[1] / hp[2] : null;
  return '<h3>' + title + "</h3><div class=big>" + esc(p.player || 'Wild dino') + "</div><div class=sub>" + esc(p.species) + (p.growth != null ? ' · growth ' + Math.round(p.growth * 100) + '%' : '') + '</div>' +
    (pct != null ? "<div class=hpbar><i style='width:" + (100 * Math.max(0, Math.min(1, pct))).toFixed(1) + '%;background:' + hpCol(pct) + "'></i></div><div class=sub>Health " + Math.round(hp[1]) + ' / ' + Math.round(hp[2]) + ' (' + Math.round(pct * 100) + '%)</div>' : "<div class=sub style='margin-top:6px'>Health unknown: too far away to be recorded.</div>") +
    "<div class=sub style='margin-top:8px'>Buffs and debuffs now</div><div class=chips style='margin-top:4px'>" + chipHtml(chipsFor(p.ids || [p.id], t)) + '</div>';
}
function youCompact(t) {
  const p = S.me, hp = hpAt(p.hp, t), pct = hp ? hp[1] / hp[2] : null;
  return "<div class=yrow><span class=bd style='--c:" + colorOf(p) + "'>" + PotIcons.iconSvg(p.species, colorOf(p)) + "</span><div class=ym><div class=n><b>You</b> · " + esc(p.player || '') + "</div><div class=ysub><span>" + esc(p.species) + (p.growth != null ? ' · ' + Math.round(p.growth * 100) + '%' : '') + "</span>" +
    "<div class=hpbar><i style='width:" + (pct != null ? (100 * Math.max(0, Math.min(1, pct))).toFixed(1) : 0) + '%;background:' + (pct != null ? hpCol(pct) : '#333') + "'></i></div>" + "<div class=chips>" + chipHtml(chipsFor(p.ids || [p.id], t)) + "</div>" + (S.d.loadout.length ? "<details class='sub loadl'><summary>Loadout (" + S.d.loadout.length + ")</summary>" + esc(S.d.loadout.map(nice).join(', ')) + '</details>' : '') + "</div></div>" +
    "<div class=yp>" + (pct != null ? Math.round(pct * 100) + '%' : '–') + "</div></div>";
}
function sideCards() {
  if (!S.d) return; const t = S.t; if (!$('#dYou')) return;
  if (S.me) { const h = (!DESK() ? youCompact(t) : card(S.me, t, 'You')) + (DESK() && S.d.loadout.length ? "<div class=sub style='margin-top:10px'>Loadout: " + esc(S.d.loadout.map(nice).join(', ')) + '</div>' : ''); if (h !== S.lastYou) { $('#dYou').innerHTML = h; S.lastYou = h; } } else $('#dYou').hidden = true;
  const sc = $('#dSel'); if (S.sel && !S.sel.me) { sc.hidden = false; const h = FX.card(S.sel, t); if (h !== S.lastSel) { sc.innerHTML = h; S.lastSel = h; } } else { sc.hidden = true; S.lastSel = null; }
}
function hpWindow() {
  const c = $('#hpwin'); if (!c || !c.clientWidth) return; const g = c.getContext('2d'), dpr = devicePixelRatio || 1, W = c.width, H = c.height, t = S.t, span = 45;
  g.clearRect(0, 0, W, H); if (!S.me) return; const X = (x) => (x - (t - span)) / (2 * span) * W; const L = 3 * dpr;
  g.strokeStyle = '#ffffff12'; g.lineWidth = 1; for (let k = 0; k <= 4; k++) { g.beginPath(); g.moveTo(0, H * k / 4); g.lineTo(W, H * k / 4); g.stroke(); }
  const line = (hp, col) => { g.strokeStyle = col; g.lineWidth = 2.5 * dpr; g.lineJoin = 'round'; g.beginPath(); let st = false;
    for (let i = Math.max(0, bs(hp, t - span, (r) => r[0])); i < hp.length; i++) { const r = hp[i]; if (!r[2]) continue; const x = X(r[0]), y = H - 6 * dpr - (H - 12 * dpr) * r[1] / r[2]; if (x > W) { g.lineTo(W, y); break; } st ? g.lineTo(x, y) : g.moveTo(Math.max(0, x), y); st = true; } g.stroke(); };
  line(S.me.hp, '#3ddc84'); if (S.sel && !S.sel.me && S.sel.hp.length) line(S.sel.hp, '#4dd2ff');
  for (const h of S.d.hits) { if (h.t < t - span) continue; if (h.t > t + span) break; g.fillStyle = h.kind == 'taken' ? '#ff5a5a' : '#5ab8ff'; g.fillRect(X(h.t) - dpr, h.kind == 'taken' ? H - 10 * dpr : 0, 2 * dpr, 10 * dpr); }
  g.strokeStyle = '#fff'; g.lineWidth = 2 * dpr; g.beginPath(); g.moveTo(W / 2, 0); g.lineTo(W / 2, H); g.stroke();
  g.fillStyle = '#93a0b8'; g.font = (11 * dpr) + 'px system-ui'; g.fillText('green = you' + (S.sel && !S.sel.me ? ', blue = selected' : '') + ' · red/blue ticks = hits', 6 * dpr, 13 * dpr);
}

// ---------- players list
function renderPlayers() {
  if (!S.d) return; const f = $('#pfilter').value.toLowerCase(); const ps = S.d.players.filter((p) => !f || (p.label + ' ' + p.species).toLowerCase().includes(f));
  const row = (p) => "<div class='pl" + (isSel(p) ? ' sel' : '') + "' data-id=" + p.id + "><span class=bd style='--c:" + colorOf(p) + "'>" + PotIcons.iconSvg(p.species, colorOf(p)) + "</span><span class=m><div class=n>" + esc(p.label) + (p.me ? ' (you)' : '') + "</div><div class=s>" + esc(p.species) + (p.growth != null ? ' · ' + Math.round(p.growth * 100) + '% grown' : '') + "</div></span><span class=h data-h=" + p.id + '></span></div>';
  const me = ps.filter((p) => p.me), seenN = new Set(), rest = [];
  for (const p of ps) { if (p.me) continue; if (!p.player) { rest.push(p); continue; } if (seenN.has(p.player)) continue; seenN.add(p.player); const L = FX.entries(p); rest.push(L.find((e) => pos(e, S.t)) || L[L.length - 1]); }
  const near = rest.filter((p) => pos(p, S.t)), far = rest.filter((p) => !pos(p, S.t));
  const dist = (p) => { const q = pos(p, S.t), m = S.me && pos(S.me, S.t); return q && m ? Math.hypot(q.x - m.x, q.y - m.y) : 1e12; };
  near.sort((a, b) => dist(a) - dist(b));
  const head = "<div class=plistHead><span>" + (near.length ? 'Near you (' + near.length + ')' : 'Nobody near you right now') + "</span><button id=psearchBtn aria-label=Search>⌕ Search</button></div>";
  $('#plist').innerHTML = (me.length ? me.map(row).join('') : '') + (f ? '' : head) + near.map(row).join('') +
    (far.length ? "<details class=grp2 id=others" + (S.showOthers || f ? ' open' : '') + "><summary class=more>" + far.length + " other" + (far.length == 1 ? '' : 's') + " out of range ▾</summary>" + far.map(row).join('') + '</details>' : '');
  for (const el of $$('#plist .pl')) el.onclick = () => select(S.d.players.find((p) => p.id == el.dataset.id), true);
  const sb = $('#psearchBtn'); if (sb) sb.onclick = () => { $('#psearch').hidden = false; $('#pfilter').focus(); };
  const od = $('#others'); if (od) od.ontoggle = () => { S.showOthers = od.open; };
  S.hpStamp = 0; S.nearKey = near.map((p) => p.id).join(',') + '|' + far.length;
}
$('#psearchX').onclick = () => { $('#pfilter').value = ''; $('#psearch').hidden = true; renderPlayers(); };
$('#pfilter').oninput = renderPlayers;
function updateHpTexts() { const now = performance.now(); if (now - (S.hpStamp || 0) < 400) return; S.hpStamp = now;
  for (const el of $$('#plist .h')) { const p = S.d.players[S.d.players.findIndex((x) => String(x.id) === el.dataset.h)]; const q = p && pos(p, S.t); const h = q && hpAt(p.hp, S.t); el.textContent = h ? Math.round(100 * h[1] / h[2]) + '%' : (q ? '' : 'out of range'); el.style.color = h ? hpCol(h[1] / h[2]) : ''; el.parentElement.classList.toggle('off', !q); }
  if (DESK() || $('#app').dataset.tab === 'players') { const near = S.d.players.filter((p) => !p.me && pos(p, S.t)).map((p) => p.id).join(',') + '|' + S.d.players.filter((p) => !p.me && !pos(p, S.t)).length; if (near !== S.nearKey) renderPlayers(); }
}
function select(p, center) {
  S.sel = isSel(p) ? null : p;
  if (S.sel && center && !S.fmode) { const q = pos(S.sel, S.t) || (S.sel.track[0] && { x: S.sel.track[0][1], y: S.sel.track[0][2] }); if (q) { S.view.cx = q.x; S.view.cy = q.y; setFollow(false); } if (!pos(S.sel, S.t) && S.sel.track.length) seek(S.sel.track[0][0]); }
  if (S.sel && !S.sel.me && !DESK() && $('#app').dataset.tab !== 'data') setTab('data');
  renderPlayers(); renderLog(); draw(); sideCards();
}
function pos(p, t) { const a = p.track; if (!a.length || t < a[0][0] - 0.1 || t > a[a.length - 1][0] + 0.5) return null; let i = bs(a, t, (q) => q[0]); if (i < 0) i = 0; const A = a[i], B = a[Math.min(i + 1, a.length - 1)];
  if (B[0] - A[0] > 3 && t > A[0] + 1.5) return null; const f = B[0] > A[0] ? Math.min(1, (t - A[0]) / (B[0] - A[0])) : 0; return { x: A[1] + (B[1] - A[1]) * f, y: A[2] + (B[2] - A[2]) * f, yaw: A[4] }; }

// ---------- map drawing
const isSel = (p) => !!S.sel && (p === S.sel || (!!S.sel.player && p.player === S.sel.player));
const zmax = () => 5 * (devicePixelRatio || 1) / (806092.8 / 4096);
const W2S = (x, y) => { const c = $('#map'); return [(x - S.view.cx) * S.view.sc + c.width / 2, (y - S.view.cy) * S.view.sc + c.height / 2]; };
function placeholder(g, c, dpr) {
  const gr = g.createLinearGradient(0, 0, 0, c.height); gr.addColorStop(0, '#16202e'); gr.addColorStop(1, '#0c1119'); g.fillStyle = gr; g.fillRect(0, 0, c.width, c.height);
  g.strokeStyle = '#ffffff10'; g.lineWidth = dpr; const step = Math.pow(10, Math.ceil(Math.log10(90 * dpr / S.view.sc))); const xa = S.view.cx - c.width / 2 / S.view.sc, ya = S.view.cy - c.height / 2 / S.view.sc;
  for (let x = Math.floor(xa / step) * step; x < xa + c.width / S.view.sc; x += step) { const [sx] = W2S(x, 0); g.beginPath(); g.moveTo(sx, 0); g.lineTo(sx, c.height); g.stroke(); }
  for (let y = Math.floor(ya / step) * step; y < ya + c.height / S.view.sc; y += step) { const [, sy] = W2S(0, y); g.beginPath(); g.moveTo(0, sy); g.lineTo(c.width, sy); g.stroke(); }
}
function rr(g, x, y, w, h, r) { g.beginPath(); if (g.roundRect) g.roundRect(x, y, w, h, r); else g.rect(x, y, w, h); }
function marker(g, x, y, R, p, q, pct, dpr, sel) {
  const col = colorOf(p), ring = 3 * dpr, a = (q.yaw || 0) * Math.PI / 180;
  g.save();
  // facing arrow
  const d0 = R + ring + 1 * dpr, tip = d0 + 8 * dpr; g.fillStyle = p.me ? '#fff' : col; g.strokeStyle = '#000b'; g.lineWidth = 1.5 * dpr; g.beginPath();
  g.moveTo(x + Math.cos(a) * tip, y + Math.sin(a) * tip); g.lineTo(x + Math.cos(a + 0.5) * d0, y + Math.sin(a + 0.5) * d0); g.lineTo(x + Math.cos(a - 0.5) * d0, y + Math.sin(a - 0.5) * d0); g.closePath(); g.stroke(); g.fill();
  g.shadowColor = p.me ? '#ff5a5acc' : '#000c'; g.shadowBlur = (p.me ? 12 : 5) * dpr;
  g.beginPath(); g.arc(x, y, R + ring / 2, 0, 7); g.fillStyle = '#0f141c'; g.fill(); g.shadowBlur = 0;
  g.lineWidth = ring; g.strokeStyle = '#2a3447'; g.beginPath(); g.arc(x, y, R + ring / 2, 0, 7); g.stroke();
  if (pct != null) { g.strokeStyle = hpCol(pct); g.lineCap = 'round'; g.beginPath(); g.arc(x, y, R + ring / 2, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.max(0.02, Math.min(1, pct))); g.stroke(); g.lineCap = 'butt'; }
  g.beginPath(); g.arc(x, y, R - 1 * dpr, 0, 7); g.lineWidth = 2 * dpr; g.strokeStyle = col; g.stroke();
  const k = R * 1.5 / 24, flip = Math.cos(a) < 0 ? -1 : 1; g.translate(x, y + 0.5 * dpr); g.scale(k * flip, k); g.translate(-12, -12); g.fillStyle = col; g.fill(PotIcons.bodyPath(PotIcons.bodyType(p.species)));
  g.restore();
  if (sel) { g.strokeStyle = '#4dd2ff'; g.lineWidth = 2.5 * dpr; g.setLineDash([5 * dpr, 4 * dpr]); g.beginPath(); g.arc(x, y, R + ring + 11 * dpr, 0, 7); g.stroke(); g.setLineDash([]); }
}
function draw() {
  if (!S.d) return; const c = $('#map'), g = c.getContext('2d'), dpr = devicePixelRatio || 1, d = S.d, t = S.t;
  if (S.follow && S.me) { const q = pos(S.me, t); if (q) { S.view.cx = q.x; S.view.cy = q.y; } }
  const b = S.bounds; g.fillStyle = '#0b1016'; g.fillRect(0, 0, c.width, c.height);
  if (S.mapImg && b) { const [x0, y0] = W2S(b.min_x, b.min_y), [x1, y1] = W2S(b.max_x, b.max_y); g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high'; g.drawImage(S.mapImg, x0, y0, x1 - x0, y1 - y0);
    if (LEVELS[S.level] && !S.bigTried && (x1 - x0) > 2048 * 1.1) { S.bigTried = true; loadImg(LEVELS[S.level].big).then((im) => { S.mapImg = im; draw(); }).catch(() => {}); } }
  else placeholder(g, c, dpr);
  const live = []; for (const p of d.players) { const q = pos(p, t); if (q) live.push([p, q]); }
  for (const [p, q] of live) { if (p.src == 'npc' && !isSel(p)) continue; const a = p.track; const i = bs(a, t, (r) => r[0]); g.strokeStyle = colorOf(p) + '99'; g.lineWidth = 2.5 * dpr; g.lineCap = 'round'; g.beginPath(); let first = true;
    for (let j = Math.max(0, i - 24); j <= i; j++) { if (a[j][0] < t - 10) continue; const [sx, sy] = W2S(a[j][1], a[j][2]); first ? g.moveTo(sx, sy) : g.lineTo(sx, sy); first = false; } if (!first) { const [sx, sy] = W2S(q.x, q.y); g.lineTo(sx, sy); g.stroke(); } }
  const meq = S.me && pos(S.me, t);
  const rank = (p) => p.me ? 3 : isSel(p) ? 2 : p.src == 'player' ? 1 : 0; live.sort((A, B) => rank(A[0]) - rank(B[0]));
  const rects = [], cand = [], items = [];
  for (const [p, q] of live) { const [sx, sy] = W2S(q.x, q.y); if (sx < -60 || sy < -60 || sx > c.width + 60 || sy > c.height + 60) continue;
    const R = (p.me ? 19 : isSel(p) ? 19 : p.src == 'player' ? 15 : 10.5) * dpr; const h = hpAt(p.hp, t); items.push({ p, q, sx, sy, x: sx, y: sy, R, pct: h ? Math.max(0, Math.min(1, h[1] / h[2])) : null }); }
  // keep stacked players readable: nudge lower-priority players off whoever is already drawn on top of them
  const placed = [];
  for (const it of items.slice().sort((A, B) => rank(B.p) - rank(A.p))) {
    if (rank(it.p) >= 1 && !it.p.me) { const free = (x, y) => placed.every((o) => Math.hypot(x - o.x, y - o.y) >= (it.R + o.R) * 0.95);
      if (!free(it.x, it.y)) for (let k = 0; k < 16; k++) { const ang = k * 0.9 + hash(it.p.label) % 6, dd = it.R * (1.9 + Math.floor(k / 8) * 0.9); const nx = it.sx + Math.cos(ang) * dd, ny = it.sy + Math.sin(ang) * dd; if (free(nx, ny)) { it.x = nx; it.y = ny; break; } } }
    placed.push(it); }
  S.screen = items;
  for (const it of items) if (it.x !== it.sx || it.y !== it.sy) { g.strokeStyle = '#ffffffaa'; g.lineWidth = 1.5 * dpr; g.beginPath(); g.moveTo(it.sx, it.sy); g.lineTo(it.x, it.y); g.stroke(); g.fillStyle = '#fff'; g.beginPath(); g.arc(it.sx, it.sy, 2.5 * dpr, 0, 7); g.fill(); }
  for (const it of items) { marker(g, it.x, it.y, it.R, it.p, it.q, it.pct, dpr, isSel(it.p)); rects.push([it.x - it.R - 8 * dpr, it.y - it.R - 8 * dpr, it.x + it.R + 8 * dpr, it.y + it.R + 8 * dpr]); if (rank(it.p) >= 1) cand.push([it.p, it.x, it.y, it.R]); }
  g.font = '600 ' + (12.5 * dpr) + 'px system-ui,sans-serif'; g.textBaseline = 'middle'; cand.sort((A, B) => rank(B[0]) - rank(A[0]));
  const hit = (r) => rects.some((o) => r[0] < o[2] && r[2] > o[0] && r[1] < o[3] && r[3] > o[1]) || r[0] < 2 || r[1] < 2 || r[2] > c.width - 2 || r[3] > c.height - 2; let shown = 0;
  for (const [p, sx, sy, R] of cand) { if (shown >= 14 && !p.me && !isSel(p)) break; let txt = p.me ? 'You' : p.label; if (txt.length > 16) txt = txt.slice(0, 15) + '…'; const w = g.measureText(txt).width + 14 * dpr, h = 20 * dpr, off = R + 14 * dpr;
    const opts = [[sx + off, sy - h / 2], [sx - off - w, sy - h / 2], [sx - w / 2, sy - R - 12 * dpr - h], [sx - w / 2, sy + R + 12 * dpr]];
    for (const [lx, ly] of opts) { const r = [lx, ly, lx + w, ly + h]; if (hit(r)) continue; rects.push(r); shown++; rr(g, lx, ly, w, h, 10 * dpr); g.fillStyle = 'rgba(10,14,20,.82)'; g.fill(); g.lineWidth = 1.5 * dpr; g.strokeStyle = colorOf(p); g.stroke();
      g.fillStyle = p.me ? '#ffd0d0' : '#f3f6fb'; g.fillText(txt, lx + 7 * dpr, ly + h / 2 + 0.5 * dpr); break; } }
  FX.overlay(g, c, dpr, t);
  // hud + scale
  const hudTxt = (S.mapImg && LEVELS[S.level] ? LEVELS[S.level].name : (S.level || '')) + ' · <b>' + live.length + '</b> dino' + (live.length == 1 ? '' : 's') + ' near you'; if (hudTxt !== S.lastHud) { $('#hud').innerHTML = hudTxt; S.lastHud = hudTxt; }
  const ppm = S.view.sc * 100 / dpr; let m = 10; for (const v of [10, 20, 50, 100, 200, 500, 1000, 2000, 5000]) if (v * ppm <= 120) m = v; if (m * ppm < 36) m = 10; $('#scaleBar').style.width = (m * ppm) + 'px'; const sT = m >= 1000 ? (m / 1000) + ' km' : m + ' m'; if ($('#scaleTxt').textContent !== sT) $('#scaleTxt').textContent = sT;
  $('#recenter').classList.toggle('on', S.follow);
}
function setFollow(v) { S.follow = v; $('#recenter').classList.toggle('on', v); }
function zoomBy(f, mx, my) { const c = $('#map'); mx = mx == null ? c.width / 2 : mx; my = my == null ? c.height / 2 : my; const wx = (mx - c.width / 2) / S.view.sc + S.view.cx, wy = (my - c.height / 2) / S.view.sc + S.view.cy;
  S.view.sc = Math.min(zmax(), Math.max(2e-4, S.view.sc * f)); if (!S.follow) { S.view.cx = wx - (mx - c.width / 2) / S.view.sc; S.view.cy = wy - (my - c.height / 2) / S.view.sc; } draw(); }
$('#zin').onclick = () => zoomBy(1.5); $('#zout').onclick = () => zoomBy(1 / 1.5);
$('#recenter').onclick = () => { if (!S.me) return; setFollow(!S.follow); if (S.follow) { const q = pos(S.me, S.t); if (q) { S.view.cx = q.x; S.view.cy = q.y; } } draw(); };
// pointers: one finger/mouse pans, two fingers pinch, tap selects
(() => { const c = $('#map'), pts = new Map(); let moved = false, pinch = null, start = null; const dpr = () => devicePixelRatio || 1; const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y); const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  c.addEventListener('pointerdown', (e) => { try { c.setPointerCapture(e.pointerId); } catch {} pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); if (pts.size === 1) { moved = false; start = { x: e.clientX, y: e.clientY, cx: S.view.cx, cy: S.view.cy }; } if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch = { d: dist(a, b), sc: S.view.sc }; } });
  c.addEventListener('pointermove', (e) => { if (!pts.has(e.pointerId)) return; pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 1 && start) { const dx = e.clientX - start.x, dy = e.clientY - start.y; if (Math.abs(dx) + Math.abs(dy) > 6) { moved = true; setFollow(false); } if (moved) { S.view.cx = start.cx - dx * dpr() / S.view.sc; S.view.cy = start.cy - dy * dpr() / S.view.sc; draw(); } }
    else if (pts.size === 2 && pinch) { moved = true; const [a, b] = [...pts.values()], m = mid(a, b), r = c.getBoundingClientRect(); const ns = Math.min(zmax(), Math.max(2e-4, pinch.sc * dist(a, b) / Math.max(1, pinch.d))); setFollow(false); zoomBy(ns / S.view.sc, (m.x - r.left) * dpr(), (m.y - r.top) * dpr()); } });
  const up = (e) => { if (pts.size === 1 && !moved && pts.has(e.pointerId)) clickMap(e); pts.delete(e.pointerId); if (pts.size < 2) pinch = null; if (pts.size === 1) { const [p] = [...pts.values()]; start = { x: p.x, y: p.y, cx: S.view.cx, cy: S.view.cy }; } };
  c.addEventListener('pointerup', up); c.addEventListener('pointercancel', (e) => { pts.delete(e.pointerId); pinch = null; });
  c.addEventListener('wheel', (e) => { e.preventDefault(); const r = c.getBoundingClientRect(); zoomBy(Math.pow(1.0015, -e.deltaY), (e.clientX - r.left) * dpr(), (e.clientY - r.top) * dpr()); }, { passive: false }); })();
function clickMap(e) { if (!S.d) return; const c = $('#map'), dpr = devicePixelRatio || 1, r = c.getBoundingClientRect(), mx = (e.clientX - r.left) * dpr, my = (e.clientY - r.top) * dpr; let best = null, bd = 1e9;
  for (const it of S.screen || []) { const dd = Math.hypot(it.x - mx, it.y - my); if (dd <= it.R + 10 * dpr && dd < bd) { bd = dd; best = it.p; } } if (best) select(best, false); else if (S.sel) select(S.sel, false); }

// ---------- timeline
function timeline() {
  const c = $('#tl'), g = c.getContext('2d'), dpr = devicePixelRatio || 1, W = c.width, H = c.height, d = S.d; g.clearRect(0, 0, W, H); rr(g, 0, 0, W, H, 12 * dpr); g.fillStyle = '#10151d'; g.fill(); if (!d) return;
  const pad = 14 * dpr, x0 = pad, x1 = W - pad, top = 24 * dpr, bot = H - 20 * dpr, D = d.duration || 1, X = (t) => x0 + t / D * (x1 - x0);
  g.save(); rr(g, 0, 0, W, H, 12 * dpr); g.clip();
  let lastR = -1e9;
  d.fights.forEach((f, i) => { const a = X(Math.max(0, f.start - 2)), w = Math.max(3 * dpr, X(f.end + 2) - a); g.fillStyle = 'rgba(255,176,32,.16)'; g.fillRect(a, top - 4 * dpr, w, bot - top + 8 * dpr);
    const label = String(i + 1), pw = Math.max(18 * dpr, g.measureText(label).width + 10 * dpr); g.font = '700 ' + (11 * dpr) + 'px system-ui'; const px = Math.min(x1 - pw, Math.max(x0, a + w / 2 - pw / 2)); if (px < lastR + 3 * dpr) return; lastR = px + pw;
    rr(g, px, 4 * dpr, pw, 16 * dpr, 8 * dpr); g.fillStyle = '#b5791a'; g.fill(); g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(label, px + pw / 2, 12.5 * dpr); g.textAlign = 'left'; });
  if (S.me) { const hp = S.me.hp; g.beginPath(); let st = false, lx = x0; for (const r of hp) { if (!r[2]) continue; const x = X(r[0]), y = bot - (bot - top - 6 * dpr) * r[1] / r[2]; st ? g.lineTo(x, y) : g.moveTo(x, y); st = true; lx = x; }
    g.strokeStyle = '#3ddc84'; g.lineWidth = 2 * dpr; g.lineJoin = 'round'; g.stroke(); g.lineTo(lx, bot); g.lineTo(X(hp.length ? hp[0][0] : 0), bot); g.closePath(); g.fillStyle = 'rgba(61,220,132,.12)'; g.fill(); }
  for (const h of d.hits) { g.fillStyle = h.kind == 'taken' ? '#ff5a5a' : '#5ab8ff'; g.fillRect(X(h.t), h.kind == 'taken' ? bot - 9 * dpr : top, 1.6 * dpr, 9 * dpr); }
  for (const k of d.kills || []) { const x = X(k.t), y = top + 14 * dpr; g.fillStyle = '#fff'; g.beginPath(); g.moveTo(x, y - 6 * dpr); g.lineTo(x + 5 * dpr, y); g.lineTo(x, y + 6 * dpr); g.lineTo(x - 5 * dpr, y); g.closePath(); g.fill(); }
  for (const k of d.killed_by || []) { const x = X(k.t), y = top + 14 * dpr; g.strokeStyle = '#ff5a5a'; g.lineWidth = 3 * dpr; g.beginPath(); g.moveTo(x - 5 * dpr, y - 5 * dpr); g.lineTo(x + 5 * dpr, y + 5 * dpr); g.moveTo(x + 5 * dpr, y - 5 * dpr); g.lineTo(x - 5 * dpr, y + 5 * dpr); g.stroke(); }
  g.fillStyle = 'rgba(77,210,255,.10)'; g.fillRect(x0, top - 4 * dpr, X(S.t) - x0, bot - top + 8 * dpr);
  g.fillStyle = '#93a0b8'; g.font = (11 * dpr) + 'px system-ui'; g.textBaseline = 'alphabetic'; const steps = [30, 60, 120, 300, 600, 900, 1800, 3600]; let step = steps[steps.length - 1]; for (const s of steps) if (s / D * (x1 - x0) >= 70 * dpr) { step = s; break; }
  for (let s = 0; s <= D; s += step) { const x = X(s); g.fillRect(x, bot + 1 * dpr, 1 * dpr, 4 * dpr); const lab = fmt(s); g.fillText(lab, Math.min(x1 - g.measureText(lab).width, Math.max(x0 - 4 * dpr, x - g.measureText(lab).width / 2)), H - 4 * dpr); }
  g.restore();
  const px = X(S.t); g.strokeStyle = '#fff'; g.lineWidth = 2 * dpr; g.beginPath(); g.moveTo(px, 22 * dpr); g.lineTo(px, bot + 2 * dpr); g.stroke();
  g.beginPath(); g.arc(px, (top + bot) / 2, 8 * dpr, 0, 7); g.fillStyle = '#fff'; g.shadowColor = '#000a'; g.shadowBlur = 6 * dpr; g.fill(); g.shadowBlur = 0; g.lineWidth = 3 * dpr; g.strokeStyle = '#4dd2ff'; g.stroke();
}
(() => { const c = $('#tl'); let down = false; const go = (e) => { if (!S.d) return; const r = c.getBoundingClientRect(), pad = 14; seek(Math.max(0, Math.min(1, (e.clientX - r.left - pad) / (r.width - 2 * pad))) * S.d.duration); };
  c.addEventListener('pointerdown', (e) => { down = true; try { c.setPointerCapture(e.pointerId); } catch {} go(e); }); c.addEventListener('pointermove', (e) => { if (down) go(e); }); c.addEventListener('pointerup', () => down = false); c.addEventListener('pointercancel', () => down = false); })();

// ---------- clock / playback
const v = $('#video');
function seek(t) { if (!S.d) return; S.t = Math.max(0, Math.min(S.d.duration, t)); if (S.hasVideo) { const vt = S.t + S.offset; if (vt >= 0 && (!v.duration || vt <= v.duration)) v.currentTime = vt; } render(); }
function setPlaying(p) { S.playing = p; $('#play').innerHTML = ico(p ? 'i-pause' : 'i-play') + '<span>' + (p ? 'Pause' : 'Play') + '</span>'; if (S.hasVideo) { v.playbackRate = S.speed; p ? v.play().catch(() => {}) : v.pause(); } }
$('#play').onclick = () => setPlaying(!S.playing);
$('#speed').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; S.speed = +b.dataset.s; $$('#speed button').forEach((x) => x.classList.toggle('on', x === b)); if (S.hasVideo) v.playbackRate = S.speed; };
v.addEventListener('seeked', () => { if (!S.playing) { S.t = v.currentTime - S.offset; render(); } });
v.addEventListener('play', () => { if (!S.playing) setPlaying(true); }); v.addEventListener('pause', () => { if (S.playing && !v.seeking) setPlaying(false); });
$('#prevf').onclick = () => { if (!S.d) return; const f = [...S.d.fights].reverse().find((f) => f.start - 5 < S.t - 3); seek(f ? f.start - 5 : 0); };
$('#nextf').onclick = () => { if (!S.d) return; const f = S.d.fights.find((f) => f.start - 5 > S.t + 1); if (f) seek(f.start - 5); };
$('#back').onclick = () => seek(S.t - S.skip); $('#fwd').onclick = () => seek(S.t + S.skip);
function setSkip(k) { S.skip = k; localStorage.skip = k; $('#backL').textContent = $('#fwdL').textContent = k + ' s'; $$('#skipseg button').forEach((b) => b.classList.toggle('on', +b.dataset.k === k)); }
setSkip(S.skip);
document.addEventListener('keydown', (e) => { if (e.target.tagName == 'INPUT') return; if (e.code == 'Space') { e.preventDefault(); setPlaying(!S.playing); } else if (e.code == 'ArrowLeft') seek(S.t - S.skip); else if (e.code == 'ArrowRight') seek(S.t + S.skip); else if (e.key == 'f') $('#followBtn').click(); });
let last = performance.now();
function tick(now) { const dt = Math.min(0.25, (now - last) / 1000); last = now;
  if (S.d && S.playing) { const vt = v.currentTime - S.offset; if (S.hasVideo && !v.paused && vt >= 0 && vt <= S.d.duration) S.t = vt; else S.t = Math.min(S.d.duration, S.t + dt * S.speed);
    if (S.hasVideo && v.paused && S.t + S.offset >= 0 && S.t + S.offset < (v.duration || 1e9)) { v.currentTime = S.t + S.offset; v.play().catch(() => {}); }
    if (S.t >= S.d.duration) setPlaying(false); render(); }
  requestAnimationFrame(tick); }
function render() {
  const D = S.d ? S.d.duration : 0; $('#clock').innerHTML = fmt(S.t) + ' <small>/ ' + fmt(D) + '</small>'; draw(); timeline(); sideCards(); hpWindow(); if (S.d) updateHpTexts();
  if (S.shown && (DESK() || $('#app').dataset.tab == 'log')) { const i = bs(S.shown, S.t + 0.01, (e) => e.t); if (i !== S.lastNow) { const L = $('#log'); if (L.children[S.lastNow]) L.children[S.lastNow].classList.remove('now'); const el = L.children[i]; if (el && el.dataset.i) { el.classList.add('now'); if (S.playing || true) L.scrollTop = el.offsetTop - L.offsetTop - L.clientHeight / 2; } S.lastNow = i; } }
}
function resize() { for (const id of ['#map', '#tl', '#hpwin']) { const c = $(id); if (!c) continue; const dpr = devicePixelRatio || 1; const w = Math.round(c.clientWidth * dpr), h = Math.round(c.clientHeight * dpr); if (w && (c.width !== w || c.height !== h)) { c.width = w; c.height = h; } } render(); }
new ResizeObserver(() => resize()).observe($('#stage')); new ResizeObserver(() => resize()).observe($('#tlwrap')); window.addEventListener('resize', resize); requestAnimationFrame(tick);

// ---------- tabs, menu, dialogs
function setTab(t) { const app = $('#app'); if (DESK() && (t === 'players' || !t)) t = 'data'; const cur = app.dataset.tab; if (cur === t && !DESK()) t = ''; app.dataset.tab = t || ''; $$('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === app.dataset.tab)); S.lastNow = -1; setTimeout(resize, 0); }
$$('#tabs button').forEach((b) => b.onclick = () => setTab(b.dataset.tab));
const menu = $('#menu'); const closeMenu = () => menu.hidden = true;
$('#bMenu').onclick = (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; }; document.addEventListener('click', (e) => { if (!menu.contains(e.target)) closeMenu(); });
$('#mOpen').onclick = () => { closeMenu(); pickReplay(); }; $('#mVideo').onclick = () => { closeMenu(); pickVideo(); }; $('#mMap').onclick = () => { closeMenu(); $('#fMap').click(); };
$('#skipseg').onclick = (e) => { const b = e.target.closest('button'); if (b) setSkip(+b.dataset.k); e.stopPropagation(); };
function showAbout() { closeMenu(); const t = ['theropod', 'spino', 'raptor', 'sauropod', 'ceratopsian', 'stego', 'ankylo', 'hadro', 'dome', 'ornitho', 'ptero', 'croc', 'marine'];
  const ex = { theropod: 'Tyrannosaurus', spino: 'Spinosaurus', raptor: 'Deinonychus', sauropod: 'Amargasaurus', ceratopsian: 'Triceratops', stego: 'Stegosaurus', ankylo: 'Ankylosaurus', hadro: 'Barsboldia', dome: 'Pachycephalosaurus', ornitho: 'Struthiomimus', ptero: 'Hatzegopteryx', croc: 'Sarcosuchus', marine: 'Tylosaurus' };
  $('#legend').innerHTML = t.map((k) => "<span><i class=bd style='--c:#9aa7bd'>" + PotIcons.iconSvg(ex[k], '#cfd8e6') + '</i>' + PotIcons.TYPE_NAME[k] + '</span>').join(''); $('#about').hidden = false; }
$('#mAbout').onclick = $('#wAbout').onclick = showAbout; $('#aClose').onclick = () => $('#about').hidden = true;
$('#logo').innerHTML = $('#wlogo').innerHTML = PotIcons.iconSvg('Tyrannosaurus', 'currentColor');
$('#welcome').hidden = false; resize();
// Build label + self-update. The service worker is registered right away (it no longer competes with the decoder: the page itself is network-first).
const BUILD = '2026.12.10-7';
$('#buildLbl').textContent = BUILD;
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  let refreshing = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (refreshing || sessionStorage.getItem('swReload') === BUILD) return;
    refreshing = true; sessionStorage.setItem('swReload', BUILD);
    // a new version took over: reload once, unless a replay is open (then it applies on the next open)
    if (!S.d) location.reload();
  });
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => {
    const check = () => reg.update().catch(() => {});
    check(); setInterval(check, 5 * 60 * 1000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
  }).catch(() => {});
}
