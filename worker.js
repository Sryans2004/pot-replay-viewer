'use strict';
// Decodes one .replay entirely on this device: the vendored replay-reader (parse.bundle.js) reads the file, the tracker's own
// Python decoders (py/, run by Pyodide) turn it into the viewer data. Nothing is uploaded.
importScripts('parse.bundle.js', 'pyodide/pyodide.js');
const PYFILES = ['webexport.py', 'pottracker/__init__.py', 'pottracker/replay_decode.py', 'pottracker/replay_positions.py',
  'tools/gt/extract_effects.py', 'tools/viewer/export.py'];
let pyReady = null;
const say = (m) => postMessage({ type: 'status', text: m });

function loadPy() {
  if (pyReady) return pyReady;
  pyReady = (async () => {
    say('Starting Python…');
    const py = await loadPyodide({ indexURL: 'pyodide/' });
    const fs = py.FS;
    for (const f of PYFILES) {
      const parts = f.split('/'); let dir = '/app';
      try { fs.mkdir(dir); } catch (e) {}
      for (const p of parts.slice(0, -1)) { dir += '/' + p; try { fs.mkdir(dir); } catch (e) {} }
      let txt = null;
      for (let k = 0; k < 4 && txt === null; k++) { try { txt = await (await fetch('py/' + f)).text(); } catch (e) { if (k === 3) throw e; await new Promise((r) => setTimeout(r, 400 * (k + 1))); } }
      fs.writeFile('/app/' + f, txt);
    }
    py.runPython('import sys; sys.path.insert(0, "/app")');
    return py;
  })();
  return pyReady;
}

// Other players' ability uses ("plays") come from Potservers' replay reader (ps/ps_replay.wasm, Hawk / BrokenBird, https://potservers.net),
// used with credit (THIRD_PARTY.md). It runs here on this device on the same file; nothing is uploaded. Everything else is our own decoders.
// Any failure (or the reader asking us to wait) just means no "their moves" - the rest of the viewer is unaffected.
async function psPlays(buf) {
  try {
    const resp = await fetch('ps/ps_replay.wasm'); if (!resp.ok) return { state: 'missing', plays: [] };
    const { instance } = await WebAssembly.instantiate(await resp.arrayBuffer(), {}); const r = instance.exports;
    const text = (p, n) => new TextDecoder().decode(new Uint8Array(r.memory.buffer, p, n));
    const file = new Uint8Array(buf), PIECE = 4194304;
    r.rp_begin(); const p = r.rp_alloc(PIECE);
    try { for (let n = 0; n < file.length; n += PIECE) { const part = file.subarray(n, n + PIECE); new Uint8Array(r.memory.buffer, p, part.length).set(part); if (!r.rp_feed(p, part.length)) throw Error(text(r.rp_error(), r.rp_error_len())); } }
    finally { r.rp_free(p, PIECE); }
    if (!r.rp_finish()) throw Error(text(r.rp_error(), r.rp_error_len()));
    const wait = r.rp_wait(Date.now() / 1e3, new Date().getTimezoneOffset()); if (wait > 0) return { state: 'wait', wait, plays: [] };
    const j = JSON.parse(text(r.rp_json(), r.rp_json_len())), ab = j.abilities || [], out = [];
    for (const c of j.characters || []) {
      if (c.kind !== 'dino' || c.viewer || !c.name) continue;                  // your own moves come from our decoder (cooldowns)
      for (const q of c.plays || []) { const i = q[1]; if (typeof i === 'number' && ab[i]) out.push({ t: Math.round(q[0] * 100) / 100, player: c.name, species: c.species, ability: ab[i], src: 'ps' }); }
    }
    out.sort((a, b) => a.t - b.t); return { state: 'ok', plays: out };
  } catch (e) { return { state: 'error', error: String(e && e.message || e).slice(0, 200), plays: [] }; }
}

onmessage = async (ev) => {
  const m = ev.data;
  if (m.type === 'warm') { loadPy().catch(() => {}); return; }
  if (m.type !== 'decode') return;
  const t0 = performance.now(); const tm = {};
  try {
    const pyP = loadPy();
    say('Reading replay (' + (m.buf.byteLength / 1048576).toFixed(0) + ' MB)…');
    await new Promise((r) => setTimeout(r, 20));
    const info = await PotParse.run(m.buf);
    tm.parse = (performance.now() - t0) / 1000;
    const py = await pyP;
    tm.pyready = (performance.now() - t0) / 1000;
    say('Reading other players’ moves…'); const ps = await psPlays(m.buf); tm.ps = (performance.now() - t0) / 1000 - tm.pyready;
    say('Decoding hits, positions and effects…');
    await new Promise((r) => setTimeout(r, 20));
    const stage = (w) => { say('Decoding ' + w + '…'); return PotParse.stage(w); };
    const web = py.pyimport('webexport');
    const out = web.run(m.name, stage, PotParse.recorderGuid(), m.me || null);
    web.destroy();
    PotParse.free();
    tm.total = (performance.now() - t0) / 1000;
    postMessage({ type: 'done', json: out, ps: { state: ps.state, wait: ps.wait, error: ps.error, plays: ps.plays }, timing: tm, rows: info.rows, errors: info.errors });
  } catch (e) {
    try { PotParse.free(); } catch (_) {}
    postMessage({ type: 'error', text: String((e && e.stack) || e).slice(0, 1500) });
  }
};
