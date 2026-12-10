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
    say('Decoding hits, positions and effects…');
    await new Promise((r) => setTimeout(r, 20));
    const stage = (w) => { say('Decoding ' + w + '…'); return PotParse.stage(w); };
    const web = py.pyimport('webexport');
    const out = web.run(m.name, stage, PotParse.recorderGuid(), m.me || null);
    web.destroy();
    PotParse.free();
    tm.total = (performance.now() - t0) / 1000;
    postMessage({ type: 'done', json: out, timing: tm, rows: info.rows, errors: info.errors });
  } catch (e) {
    try { PotParse.free(); } catch (_) {}
    postMessage({ type: 'error', text: String((e && e.stack) || e).slice(0, 1500) });
  }
};
