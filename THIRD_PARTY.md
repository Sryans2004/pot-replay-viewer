# Third-party notices

- replay-reader (xNocken/replay-reader, npm fortnite-replay-parser): MIT License, copyright xNocken. Bundled and slightly patched for Path of Titans (license text in licenses/replay-reader-MIT.txt). Used in parse.bundle.js.
- Pyodide 0.27.7: Mozilla Public License 2.0, hosted unmodified in pyodide/ (source and license: https://github.com/pyodide/pyodide). It runs the Python decoders in py/.
- buffer (feross/buffer): MIT License, bundled into parse.bundle.js.
- events (browserify/events): MIT License, bundled into parse.bundle.js.

Not affiliated with Alderon Games. No game files, game memory or map art are included; the map image is loaded by the user from their own device.

- UI icons (play, skip, zoom, menu and similar) are Material Design icons by Google, Apache License 2.0.
- Dino map markers and the app logo are original artwork made for this viewer (no game assets).
- Map image maps/Island-*.webp: Gondwa map render from potservers.net, Path of Titans (c) Alderon Games. Included as a credited fan-tool asset; the rights holder can ask for it to be removed at any time.
- Visit counter: GoatCounter (https://www.goatcounter.com), loaded from gc.zgo.at, no cookies. It is not cached by the service worker and the app works without it.
- Ability and call icons (abicons/): Path of Titans icon art (c) Alderon Games, as served by potservers.net (https://potservers.net/api/dinos and https://potservers.net/static/dino-calls/catalog.json), taken from the PoT fight tracker's existing icon pack and resized to 64 px WebP. Official creatures only. Credited fan-tool assets; the rights holder can ask for them to be removed at any time.
- Other players' ability uses ("their moves"): data from Potservers (https://potservers.net). The replay reader ps/ps_replay.wasm was made by Hawk (BrokenBird) of Potservers; it is bundled here and run in your browser on your own .replay file, only to read other players' ability uses. Nothing is uploaded and everything else is decoded by our own code. Used with credit, as Potservers' terms ask (https://potservers.net/developers#terms: credit Potservers with a link). The credit "Data from Potservers" with that link is shown in About and next to their moves in the player card and the menu. The reader is Potservers' own work and is not covered by this project's licence; the rights holder can ask for it to be removed at any time.
