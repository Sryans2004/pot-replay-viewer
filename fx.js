'use strict';
// Player card, Follow mode and event pop-ups (calls, your moves, hits between you and others).
// Everything comes from the replay file itself. Pop-ups are driven by replay time, so they behave the same when seeking,
// paused or at any speed. Ability icons: the tracker's Potservers/wiki icon pack (THIRD_PARTY.md), via AbMatch.
const FX = (() => {
  const U = 100;                                   // replay units per metre
  const MAP_UPP = 806092.8 / 4096;                 // replay units per pixel of the 4096 Gondwa map
  const NEAR_CALL_M = 40;                          // calls float up from you and from players this close, or in a fight with you
  const FIGHT_S = 20;                              // a hit with that player within this many seconds = "in a fight with you"
  const LS = (k, d) => { const v = localStorage['fx_' + k]; return v == null ? d : v === '1'; };
  const opt = { calls: LS('calls', true), mine: LS('mine', true), hits: LS('hits', true), theirs: LS('theirs', true) };
  // moves that can damage (used to pick the ability behind a hit and for other players' pop-ups); the card hides only dodges and rest stops
  const NOHIT = /dodge|dash|rest|call|cry|bellow|hustle|rally|roar|rampage|deathrattle|heal|swim|buff|howl/i, NOSHOW = /dodge|reststop/i;
  const isAtk = (p) => !NOHIT.test(p.ability || '');
  const dprOf = () => devicePixelRatio || 1;
  const ub = (a, t, key) => { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (key(a[m]) <= t) lo = m + 1; else hi = m; } return lo; }; // first index with key > t
  let D = null, EV = [], fm = false, cardKey = '', cardHtml = '';

  // ---------- icons
  const imgs = new Map();
  function img(file) {
    if (!file) return null; let im = imgs.get(file);
    if (!im) { im = new Image(); im.decoding = 'async'; im.onload = () => { if (!S.playing) draw(); cardKey = ''; }; im.src = file; imgs.set(file, im); }
    return im.complete && im.naturalWidth ? im : null;
  }
  const initials = (n) => (n || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
  const abOf = (play) => play ? AbMatch.ability(play.ability, play.species) : null;
  const iconHtml = (a, cls) => a && a.file ? "<img class='" + (cls || 'ai') + "' src='" + a.file + "' alt='' loading=lazy>" : "<i class='" + (cls || 'ai') + " gen'>" + esc(initials(a ? a.name : '?')) + '</i>';

  // ---------- data
  function push(m, k, v) { let L = m.get(k); if (!L) m.set(k, L = []); L.push(v); }
  function prep(d) {
    const byName = new Map(), byId = new Map(), playsBy = new Map(), callsBy = new Map();
    for (const p of d.players) { byId.set(p.id, p); if (p.player) push(byName, p.player, p); }
    for (const p of d.plays || []) if (p.player) push(playsBy, p.player, p);
    for (const L of playsBy.values()) L.sort((a, b) => a.t - b.t);
    for (const c of d.calls || []) push(callsBy, c.player || 'guid:' + c.guid, c);
    const me = d.me;
    // the move behind a hit: the latest damaging move just before it (1.2 s for other players, 1.6 s for yours); a dash or call is only a fallback for yours
    const lastPlay = (name, t, win, any) => { const L = name && playsBy.get(name); if (!L) return null; let i = ub(L, t + 0.15, (x) => x.t) - 1, fb = null;
      for (; i >= 0 && L[i].t >= t - win; i--) { if (isAtk(L[i])) return L[i]; if (!fb) fb = L[i]; } return any ? fb : null; };
    const hits = d.hits.map((h) => Object.assign({}, h, { play: h.kind === 'dealt' ? lastPlay(me, h.t, 1.6, true) : lastPlay(h.name, h.t, 1.2, false) }));
    const used = new Set(); for (const h of hits) if (h.play) used.add(h.play);
    D = { byName, byId, playsBy, callsBy, hits, used, me, state: d.psState || 'off', hasOthersPlays: (d.plays || []).some((x) => x.player && x.player !== me) };
    buildEvents();
  }
  const entries = (p) => (p && p.player && D && D.byName.get(p.player)) || (p ? [p] : []);
  function live(p, t) { for (const e of entries(p)) { const q = pos(e, t); if (q) return [e, q]; } return [null, null]; }
  function oppAt(h, t) {
    if (h.name) { const L = D.byName.get(h.name); if (L) for (const e of L) if (pos(e, t)) return e; return null; }
    const e = h.actor != null ? D.byId.get(h.actor) : null; return e && pos(e, t) ? e : null;
  }
  function inFightWith(name, t) { if (!name) return false; for (const h of D.hits) if (h.name === name && Math.abs(h.t - t) <= FIGHT_S) return true; return false; }
  function buildEvents() {
    if (!D) return; const d = S.d, ev = [];
    if (opt.hits) for (const h of D.hits) ev.push({ t: h.t, k: 'hit', h });
    for (const p of d.plays || []) { const mine = p.player === D.me;
      if (mine ? opt.mine : (opt.theirs && p.player && isAtk(p) && !D.used.has(p) && inFightWith(p.player, p.t))) ev.push({ t: p.t, k: 'ab', p, mine }); }   // theirs: only players fighting you, and not the move already shown on a hit
    if (opt.calls) for (const c of d.calls || []) {
      const caller = D.byId.get(c.guid) || (c.player && D.byName.get(c.player) && D.byName.get(c.player)[0]); if (!caller) continue;
      let ok = caller.me || c.player === D.me;
      if (!ok && S.me) { const a = pos(S.me, c.t), [, b] = live(caller, c.t); if (a && b && Math.hypot(a.x - b.x, a.y - b.y) <= NEAR_CALL_M * U) ok = true; }
      if (!ok && inFightWith(c.player, c.t)) ok = true;
      if (ok) ev.push({ t: c.t, k: 'call', c, caller });
    }
    ev.sort((a, b) => a.t - b.t); EV = ev;
  }

  // ---------- pop-ups (drawn on the map canvas after the markers)
  const life = () => 1.7 * Math.max(1, S.speed / 1.5);     // replay seconds a pop-up lives
  function active(t) {
    const L = life(), from = ub(EV, t - L, (e) => e.t), out = [], fast = S.speed >= 4;
    for (let i = from; i < EV.length && EV[i].t <= t + 1e-3; i++) { const e = EV[i]; if (e.k === 'ab' && (fast || (!e.mine && !fm))) continue; out.push(e); }   // their moves show in follow mode only
    if (!fast) return out;
    // 4x and faster: one pop-up per opponent and direction, summed, so it never spams
    const merged = new Map(), rest = [];
    for (const e of out) { if (e.k !== 'hit') { rest.push(e); continue; } const key = e.h.kind + '|' + (e.h.name || 'a' + e.h.actor); const m = merged.get(key);
      if (!m) merged.set(key, { t: e.t, k: 'hit', h: e.h, sum: e.h.dmg, n: 1 }); else { m.sum += e.h.dmg; m.n++; if (e.t > m.t) { m.t = e.t; m.h = e.h; } } }
    return rest.concat([...merged.values()]);
  }
  function anchorOf(e, t) {
    if (e.k === 'hit') return oppAt(e.h, t);
    if (e.k === 'ab') return e.mine ? S.me : live(D.byName.get(e.p.player) ? D.byName.get(e.p.player)[0] : null, t)[0];
    if (e.k === 'call') return live(e.caller, t)[0];
    return null;
  }
  function screenOf(p) { const it = (S.screen || []).find((x) => x.p === p); if (it) return [it.x, it.y, it.R]; const q = pos(p, S.t); if (!q) return null; const [x, y] = W2S(q.x, q.y); return [x, y, 15 * dprOf()]; }
  function pill(g, dpr, x, y, o) {
    // o: { icon, file, text, col, txtCol, alpha, scale }
    const desk = DESK(), H = 26 * dpr * o.scale, ic = 20 * dpr * o.scale, pad = 4 * dpr * o.scale;
    g.font = '700 ' + (13 * dpr * o.scale) + 'px system-ui,sans-serif'; const tw = o.text ? g.measureText(o.text).width : 0;
    g.font = '600 ' + (11.5 * dpr * o.scale) + 'px system-ui,sans-serif'; const nw = desk && o.name ? g.measureText(o.name).width : 0;
    const W = pad + ic + (nw ? 5 * dpr + nw : 0) + (tw ? 5 * dpr + tw : 0) + pad + (o.icon === false ? -ic : 0);
    if (o.measure) return [W, H];
    const x0 = x - W / 2, y0 = y - H / 2; g.globalAlpha = o.alpha;
    rr(g, x0, y0, W, H, H / 2); g.fillStyle = 'rgba(9,13,19,.88)'; g.fill(); g.lineWidth = 1.5 * dpr; g.strokeStyle = o.col; g.stroke();
    let cx = x0 + pad;
    if (o.icon !== false) { const im = img(o.file); g.save(); g.beginPath(); g.arc(cx + ic / 2, y, ic / 2, 0, 7); g.clip();
      if (o.dino) { g.fillStyle = '#0f141c'; g.fillRect(cx, y - ic / 2, ic, ic); const dc = colorOf(o.dino), kk = ic * 0.8 / 24; g.translate(cx + ic / 2, y); g.scale(kk, kk); g.translate(-12, -12); g.fillStyle = dc; g.fill(PotIcons.bodyPath(PotIcons.bodyType(o.dino.species))); }
      else if (im) g.drawImage(im, cx, y - ic / 2, ic, ic); else { g.fillStyle = '#2a3547'; g.fillRect(cx, y - ic / 2, ic, ic); g.fillStyle = '#e8ecf4'; g.font = '700 ' + (9.5 * dpr * o.scale) + 'px system-ui'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(initials(o.gname), cx + ic / 2, y + 0.5 * dpr); g.textAlign = 'left'; }
      g.restore(); cx += ic; }
    g.textBaseline = 'middle';
    if (nw) { cx += 5 * dpr; g.font = '600 ' + (11.5 * dpr * o.scale) + 'px system-ui,sans-serif'; g.fillStyle = '#dfe6f1'; g.fillText(o.name, cx, y + 0.5 * dpr); cx += nw; }
    if (tw) { cx += 5 * dpr; g.font = '700 ' + (13 * dpr * o.scale) + 'px system-ui,sans-serif'; g.fillStyle = o.txtCol || '#fff'; g.lineWidth = 3 * dpr; g.strokeStyle = '#000a'; g.strokeText(o.text, cx, y + 0.5 * dpr); g.fillText(o.text, cx, y + 0.5 * dpr); }
    g.globalAlpha = 1; return H;
  }
  function overlay(g, c, dpr, t) {
    if (!D || !S.d) return; const L = life(), act = active(t); S.fxActive = [];
    const meS = S.me && pos(S.me, t) ? screenOf(S.me) : null;
    // hit lines first (thin, fade fast), so pop-ups sit on top
    for (const e of act) { if (e.k !== 'hit') continue; const age = t - e.t, la = 1 - age / (0.55 * L); if (la <= 0 || !meS) continue; const o = oppAt(e.h, t); const os = o && screenOf(o); if (!os) continue;
      const taken = e.h.kind === 'taken', [ax, ay] = taken ? os : meS, [bx, by, bR] = taken ? meS : os, col = taken ? '255,90,90' : '255,214,90';
      const ang = Math.atan2(by - ay, bx - ax), ex = bx - Math.cos(ang) * (bR + 4 * dpr), ey = by - Math.sin(ang) * (bR + 4 * dpr);
      g.strokeStyle = 'rgba(' + col + ',' + (0.9 * la).toFixed(3) + ')'; g.lineWidth = 1.6 * dpr; g.beginPath(); g.moveTo(ax, ay); g.lineTo(ex, ey); g.stroke();
      g.fillStyle = g.strokeStyle; g.beginPath(); g.moveTo(ex, ey); g.lineTo(ex - Math.cos(ang - 0.45) * 8 * dpr, ey - Math.sin(ang - 0.45) * 8 * dpr); g.lineTo(ex - Math.cos(ang + 0.45) * 8 * dpr, ey - Math.sin(ang + 0.45) * 8 * dpr); g.closePath(); g.fill(); }
    // group pop-ups by the marker they float from, newest closest to the marker
    const groups = new Map(), placed = [];
    { const mi = (S.screen || []).find((x) => x.p.me); if (mi) placed.push([mi.x - mi.R, mi.y - mi.R, mi.x + mi.R, mi.y + mi.R]); }
    const clash = (r) => placed.some((q) => r[0] < q[2] && r[2] > q[0] && r[1] < q[3] && r[3] > q[1]);
    for (const e of act) { const a = anchorOf(e, t); if (!a) continue; const s = screenOf(a); if (!s) continue; let G = groups.get(a); if (!G) groups.set(a, G = { s, list: [] }); G.list.push(e); }
    for (const [, G] of groups) {
      G.list.sort((a, b) => b.t - a.t); const [x, y, R] = G.s; let prevY = 1e9;
      for (const e of G.list.slice(0, 4)) {
        const age = Math.max(0, t - e.t), k = age / L, alpha = Math.min(1, age / (0.08 * L) + 0.6) * (k < 0.6 ? 1 : Math.max(0, 1 - (k - 0.6) / 0.4)), scale = 0.9 + 0.1 * Math.min(1, age / (0.1 * L));
        let py = y - R - 18 * dpr - k * 54 * dpr; py = Math.min(py, prevY - 28 * dpr); prevY = py; if (py < -20 * dpr) continue;
        let o;
        if (e.k === 'hit') { const a = abOf(e.h.play), taken = e.h.kind === 'taken', dmg = e.sum != null ? e.sum : e.h.dmg;
          const opp = oppAt(e.h, t);
          o = { file: a && a.file, gname: a ? a.name : 'Hit', icon: true, dino: !(a && a.file) && opp ? opp : null, name: a ? a.name : (DESK() && opp ? (opp.player || opp.species) : ''), text: (taken ? '−' : '') + Math.round(dmg) + (e.n > 1 ? ' ×' + e.n : ''), col: taken ? '#ff5a5a' : '#ffd65a', txtCol: taken ? '#ff8a8a' : '#ffe58a' };
          S.fxActive.push({ k: 'hit', kind: e.h.kind, t: e.h.t, dmg: Math.round(dmg), n: e.n || 1, ability: a ? a.name : null, who: e.h.name || e.h.species }); }
        else if (e.k === 'ab') { const a = abOf(e.p); o = { file: a.file, gname: a.name, name: a.name, col: e.mine ? '#ff9a9a' : colorOf(anchorOf(e, t) || {}), text: '' }; S.fxActive.push({ k: 'ab', t: e.t, ability: a.name, who: e.p.player }); }
        else { const a = AbMatch.call(e.c.call, e.c.species); o = { file: a.file, gname: a.name, icon: !!a.file, name: a.name, text: a.file ? '' : a.name, col: '#9fd8ff', txtCol: '#d8efff' };
          if (!DESK() && !a.file) o.text = a.name; S.fxActive.push({ k: 'call', t: e.t, call: a.name, who: e.c.player }); }
        Object.assign(o, { alpha, scale }); const [W, H] = pill(g, dpr, x, py, Object.assign({}, o, { measure: true }));
        let free = false;
        for (let k = 0; k < 14; k++) { const r = [x - W / 2 - 2 * dpr, py - H / 2 - 2 * dpr, x + W / 2 + 2 * dpr, py + H / 2 + 2 * dpr]; if (!clash(r)) { free = true; break; } py -= H * 0.55; }
        if (!free) continue;
        placed.push([x - W / 2, py - H / 2, x + W / 2, py + H / 2]); prevY = Math.min(prevY, py); if (py < -20 * dpr) continue;
        const base = y - R - 18 * dpr - k * 54 * dpr;
        if (base - py > 20 * dpr) { g.globalAlpha = alpha * 0.7; g.strokeStyle = o.col; g.lineWidth = 1.2 * dpr; g.setLineDash([2 * dpr, 3 * dpr]); g.beginPath(); g.moveTo(x, py + H / 2); g.lineTo(x, y - R - 2 * dpr); g.stroke(); g.setLineDash([]); g.globalAlpha = 1; }
        pill(g, dpr, x, py, o);
      }
    }
  }

  // ---------- follow mode
  const capSc = (k) => k * dprOf() / MAP_UPP;
  function followZoom() { const c = $('#map'); const m = Math.min(c.clientWidth || 400, c.clientHeight || 400); return Math.min(capSc(3), m / (240 * U) * dprOf()); }
  let anim = 0;
  function animZoom(target) { const from = S.view.sc, t0 = performance.now(), id = ++anim; const step = (now) => { if (id !== anim) return; const k = Math.min(1, (now - t0) / 380), e = 1 - Math.pow(1 - k, 3); S.view.sc = from * Math.pow(target / from, e); draw(); if (k < 1) requestAnimationFrame(step); }; requestAnimationFrame(step); }
  function setFM(on, keepZoom) {
    fm = on; S.fmode = on; const b = $('#followBtn'); b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); $('#followTxt').textContent = on ? 'Following' : 'Follow';
    if (on) { S.prevSc = S.view.sc; baseSetFollow(true); const q = S.me && pos(S.me, S.t); if (q) { S.view.cx = q.x; S.view.cy = q.y; } animZoom(followZoom()); }
    else if (!keepZoom && S.prevSc) animZoom(Math.min(S.prevSc, S.view.sc));
  }
  const baseSetFollow = setFollow;
  setFollow = function (v) { baseSetFollow(v); if (!v && fm) setFM(false, true); };

  // ---------- player card
  function card(p, t) {
    const desk = DESK(), key = (p.player || p.id) + '|' + Math.floor(t * 3) + '|' + desk + '|' + Math.round(S.speed);
    if (key === cardKey) return cardHtml;
    const [e, q] = live(p, t), cur = e || p, name = p.player || ('Wild ' + p.species), col = colorOf(cur);
    let hp = null; for (const x of entries(p)) { const h = pos(x, t) && hpAt(x.hp, t); if (h) { hp = h; break; } }
    const pct = hp ? hp[1] / hp[2] : null, mq = S.me && pos(S.me, t), dist = q && mq ? Math.hypot(q.x - mq.x, q.y - mq.y) / U : null;
    const ids = entries(p).flatMap((x) => x.ids || [x.id]);
    const myHits = D.hits.filter((h) => h.t <= t && (p.player ? h.name === p.player : h.actor === p.id));
    const dealt = myHits.filter((h) => h.kind === 'dealt'), taken = myHits.filter((h) => h.kind === 'taken'), sum = (L) => Math.round(L.reduce((a, h) => a + h.dmg, 0));
    const plays = (p.player && D.playsBy.get(p.player) || []).filter((x) => x.t <= t && !NOSHOW.test(x.ability));
    const ab = new Map(); for (const x of plays) { const a = abOf(x), k = a.name; const o = ab.get(k) || { a, n: 0, last: 0 }; o.n++; o.last = x.t; ab.set(k, o); }
    const abl = [...ab.values()].sort((A, B) => B.n - A.n).slice(0, desk ? 8 : 5), recent = plays.slice(-(desk ? 8 : 6)).reverse();
    const theirs = p.player && p.player !== D.me;
    const calls = (D.callsBy.get(p.player || 'guid:' + p.id) || []).filter((c) => c.t <= t).slice(-4).reverse();
    const growth = cur.growth != null ? Math.round(cur.growth * 100) + '% grown' : '';
    let h = "<div class=pc><div class=pchead><span class=bd style='--c:" + col + "'>" + PotIcons.iconSvg(cur.species, col) + "</span><div class=pcm><div class=pcn><b>" + esc(name) + '</b>' + (cur.character && cur.character !== p.player ? " <span class=sub>“" + esc(cur.character) + "”</span>" : '') + '</div>' +
      "<div class=pcs>" + [esc(cur.species), growth, dist != null ? Math.round(dist) + ' m away' : 'out of range'].filter(Boolean).join(' · ') + '</div>' +
      "<div class=hpbar><i style='width:" + (pct != null ? (100 * Math.max(0, Math.min(1, pct))).toFixed(1) : 0) + '%;background:' + (pct != null ? hpCol(pct) : '#333') + "'></i></div></div>" +
      "<div class=yp>" + (pct != null ? Math.round(pct * 100) + '%' + (desk ? "<small>" + Math.round(hp[1]) + ' / ' + Math.round(hp[2]) + '</small>' : '') : '–') + "</div><button class=pcx aria-label='Close'>✕</button></div>";
    h += "<div class=pcvs><span class=d title='Damage you dealt to them'>You hit them <b>" + sum(dealt) + '</b>' + (desk ? ' (' + dealt.length + (dealt.length === 1 ? ' hit)' : ' hits)') : ' ×' + dealt.length) + "</span><span class=t title='Damage they dealt to you'>They hit you <b>" + sum(taken) + '</b>' + (desk ? ' (' + taken.length + (taken.length === 1 ? ' hit)' : ' hits)') : ' ×' + taken.length) + '</span></div>';
    const st = chipsFor(ids, t); if (st.length) h += "<div class='chips pcchips'>" + chipHtml(st) + '</div>';
    if (p.player) {
      if (theirs && D.state !== 'ok') h += "<div class='sub pcnone'>" + (D.state === 'wait' ? "Potservers' reader asked us to wait, so their moves weren't read." : "Their moves couldn't be read from this replay.") + '</div>';
      else {
        h += "<div class=pcsec>Recent moves<span>" + plays.length + (plays.length === 1 ? ' move' : ' moves') + ' so far</span>' + (theirs ? "<a class=pcr href='https://potservers.net' target=_blank rel=noopener>Data from Potservers</a>" : '') + '</div>';
        if (!plays.length) h += "<div class='sub pcnone'>No moves seen yet at this point.</div>";
        else {
          const mk = (o) => { const a = abOf(o); return "<span class='ab rc' title='" + esc(a.name) + ' at ' + fmt(o.t) + "'>" + iconHtml(a) + (desk ? '<em>' + esc(a.name) + '</em>' : '') + '</span>'; };
          h += "<div class='abl rcl'>" + recent.map(mk).join('') + '</div>';
          if (desk) h += "<div class=pcsec>Most used</div><div class=abl>" + abl.map((o) => "<span class=ab title='" + esc(o.a.name) + ' · used ' + o.n + "×'>" + iconHtml(o.a) + (desk ? '<em>' + esc(o.a.name) + '</em>' : '') + '<b>' + o.n + '</b></span>').join('') + '</div>';
        } }
      if (calls.length) h += "<div class=pcsec>Calls</div><div class=abl>" + calls.map((c) => { const a = AbMatch.call(c.call, c.species); return "<span class='ab call' title='" + esc(a.name) + ' at ' + fmt(c.t) + "'>" + (a.file ? iconHtml(a) : '') + (desk || !a.file ? '<em>' + esc(a.name) + '</em>' : '') + '<b>' + fmt(c.t) + '</b></span>'; }).join('') + '</div>';
      if (desk && theirs) h += "<div class='sub pcnote'>Subspecies, full kit, stamina, hunger and thirst aren't in the replay file, so they aren't shown.</div>";
    } else h += "<div class='sub pcnote'>Wild AI dino.</div>";
    h += '</div>'; cardKey = key; cardHtml = h; return h;
  }
  document.addEventListener('click', (ev) => { if (ev.target.closest('.pcx') && S.sel) { select(S.sel, false); } });

  // ---------- menu toggles
  function syncMenu() { $$('#fxseg button').forEach((b) => b.classList.toggle('on', !!opt[b.dataset.o])); }
  $('#fxseg').onclick = (ev) => { const b = ev.target.closest('button'); if (!b) return; ev.stopPropagation(); const k = b.dataset.o; opt[k] = !opt[k]; localStorage['fx_' + k] = opt[k] ? '1' : '0'; syncMenu(); buildEvents(); draw(); };
  syncMenu();
  $('#followBtn').onclick = () => { if (!S.me) return; setFM(!fm); };

  return { _d: () => D, _act: active, prep, overlay, card, entries, live, setFM, active: (t) => { overlay($('#map').getContext('2d'), $('#map'), dprOf(), t); return S.fxActive; }, get on() { return fm; }, opt, capSc };
})();
