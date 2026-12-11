"""Personal replay viewer export (tools/viewer): one Path of Titans .replay (+ optional OBS recording) -> one JSON file.

Read-only. Every replay is COPIED to a temp folder before it is parsed (the existing readers do that); nothing here touches the
game, its memory or its install. Reuses the repo's decoders unchanged:

    pottracker/replay_decode.py     hits dealt / taken, DoT, kills, players, every pawn's HP   (tools/replay_capture.js)
    pottracker/replay_positions.py  every dino's position + facing over time                    (tools/replay_positions.js)
    tools/gt/extract_effects.py     Ryan's buffs / debuffs / cooldowns, status meters, every pawn's vocal calls (#390)

    python tools/viewer/export.py REPLAY --out session.json [--video CLIP.mkv] [--offset S] [--cache DIR] [--ps-json F]
    (the app, tools/viewer/serve.py, calls export() on demand; this command line is for one-off exports and tests)

--offset is "video seconds at replay t=0". Without it: the trainer's audio alignment (Documents/PoT-Trainer/pairs/*/align.json)
when one exists for this recording + replay, else recording start (OBS file name) minus replay start (PoT file name), ~+-1 s.
--ps-json: an optional potservers-reader decode of the same replay; only its "plays" (ability montages of every pawn) are used.
Map: tools/viewer/maps/<level>.json (image + world bounds) is copied into the export when it exists.
"""
from __future__ import annotations

import argparse
import gzip
import json
import re
import sys
from bisect import bisect_right
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tools" / "gt"))

from pottracker import replay_decode as rd  # noqa: E402
from pottracker import replay_positions as rp  # noqa: E402

MAPS = Path(__file__).resolve().parent / "maps"
FORMAT = 2                # bump when the export changes (the app caches exports by replay size + mtime + FORMAT)
POS_STEP = 0.5            # s between exported position samples per pawn (the viewer interpolates)
HP_EPS = 0.05
MKV_STAMP = re.compile(r"(\d{4})-(\d\d)-(\d\d)[ _](\d\d)-(\d\d)-(\d\d)")
LEVEL_OF = re.compile(r" - ([A-Za-z]+) - \d{4}\.\d\d\.\d\d-\d\d\.\d\d\.\d\d$")
KEEP_KINDS = {"status", "ability_buff", "combat_state"}   # effect kinds shown as chips (loadout / cooldowns are listed apart)


# ------------------------------------------------------------------------------------------------ captures (cached)
def _cached(cache: Path | None, sub: str, replay: Path, make):
    if cache:
        for ext in (".json", ".json.gz"):
            c = cache / sub / (replay.stem + ext)
            if c.is_file() and c.stat().st_mtime >= replay.stat().st_mtime:
                return rd.load_capture(c)
    cap = make(replay)
    if cache:
        (cache / sub).mkdir(parents=True, exist_ok=True)
        with gzip.open(cache / sub / (replay.stem + ".json.gz"), "wt", encoding="utf-8") as f:
            json.dump(cap, f)
    return cap


def _effects(replay: Path, cache: Path | None, me: str | None) -> list[dict]:
    import extract_effects as ee                         # tools/gt/extract_effects.py (#390), unchanged
    cap = ee.capture(replay, (cache / "effects") if cache else None)
    events, _loadout, _cov = ee.extract(cap, replay.name, me)
    return events


# ------------------------------------------------------------------------------------------------ pieces
def actors_and_hp(cap: dict) -> tuple[dict, dict]:
    """{guid: {species, character, player}} and {guid: [[t, hp, max]]} from a replay_capture.js capture."""
    actors, hp, maxhp, growth, on_ch = {}, {}, {}, {}, {}
    for r in cap["rows"]:
        p, h, g, t = r["path"], r["h"], r["guid"], r["t"]
        if p.startswith("/Game/Dinosaur/"):
            a = actors.setdefault(g, {"species": rd._species(p)})
            on_ch[r["ch"]] = g
            if h == rd.H_NAME and r["bits"]:
                a["character"] = rd.Bits(r["bits"]).fstring()
            elif h == rd.H_PLAYER and r["bits"]:
                a["player"] = rd.Bits(r["bits"]).fstring()
        elif p.endswith("CoreAttributeSet") and h in (3, 5, 103) and r["bits"]:
            g = on_ch.get(r["ch"])
            if g is None:
                continue
            v = rd.Bits(r["bits"]).f32()
            if h == 5:
                maxhp[g] = v
            elif h == 103:
                growth.setdefault(g, []).append([round(t, 2), round(v, 3)])
                continue
            s = hp.setdefault(g, [])
            cur = v if h == 3 else (s[-1][1] if s else v)
            row = [round(t, 2), round(cur, 1), round(maxhp.get(g, 0.0), 1)]
            if s and abs(s[-1][1] - row[1]) < HP_EPS and s[-1][2] == row[2]:
                continue
            s.append(row)
    return actors, {"hp": hp, "growth": growth}


def tracks_out(trs: dict, step: float = POS_STEP) -> dict:
    """{guid: {species, name, track: [[t, x, y, z, yaw], ...]}} decimated to one sample per step (plus the last)."""
    out = {}
    for g, tr in trs.items():
        pts, last = [], -1e9
        for i, t in enumerate(tr.t):
            if t - last >= step or i == len(tr.t) - 1:
                x, y, z = tr.xyz[i]
                pts.append([round(t, 2), round(x), round(y), round(z), round(tr.yaw[i])])
                last = t
        out[g] = {"species": tr.species, "name": tr.name, "track": pts}
    return out


def effect_intervals(events: list[dict]) -> tuple[list[dict], list[dict], list[dict]]:
    """(intervals for chips, vocal calls of every pawn, loadout list) from extract_effects events."""
    open_: dict = {}
    spans, calls, loadout = [], [], []
    for e in sorted(events, key=lambda e: e["t_seconds"]):
        t, k, ph = e["t_seconds"], e.get("kind"), e.get("phase")
        if k == "call" and ph == "applied":
            calls.append({"t": round(t, 2), "guid": e.get("actor_guid"), "species": e.get("species"), "player": e.get("player"),
                          "call": e.get("effect"), "role": e.get("role")})
            continue
        if k == "loadout" and ph == "applied" and e.get("role") == "recorder":
            loadout.append(e.get("effect"))
            continue
        if k not in KEEP_KINDS:
            continue
        key = (e.get("actor_guid"), e.get("effect"), e.get("channel"))
        if ph == "applied":
            open_.setdefault(key, e)
        elif ph == "removed" and key in open_:
            s = open_.pop(key)
            spans.append(_span(s, t))
        elif ph == "tick":
            continue
    spans += [_span(s, None) for s in open_.values()]
    spans.sort(key=lambda s: s["start"])
    return spans, calls, sorted(set(loadout))


COOLDOWN_GE = re.compile(r"^GE_(\w+?)_Cooldown(?:_Default)?_C$")


def plays_from_cooldowns(events: list[dict], me: str | None, species: str | None) -> list[dict]:
    """The recorder's own ability uses: each one starts that ability's cooldown GameplayEffect (owner-only data, so only
    for the player who recorded). Checked on Salt Flats 2026.12.08: 53 FrontKick / 51 TailSlamV2 cooldowns = 53 / 51
    potservers-reader montages at the same times (+-0.05 s)."""
    out = []
    for e in events:
        if e.get("kind") != "cooldown" or e.get("phase") != "applied" or e.get("role") != "recorder":
            continue
        m = COOLDOWN_GE.match(e.get("effect") or "")
        if m:
            out.append({"t": round(e["t_seconds"], 2), "player": me, "species": species, "ability": "GE_" + m.group(1), "src": "cooldown"})
    return sorted(out, key=lambda x: x["t"])


def _span(e: dict, end: float | None) -> dict:
    return {"guid": e.get("actor_guid"), "role": e.get("role"), "effect": e.get("effect"), "kind": e.get("kind"),
            "start": round(e["t_seconds"], 2), "end": None if end is None else round(end, 2),
            "channel": e.get("channel"), "source_species": e.get("source_species"), "source_player": e.get("source_player"),
            "magnitude": e.get("magnitude"), "stacks": e.get("stacks")}


def plays_from_ps(ps: dict) -> list[dict]:
    """Ability montages of every pawn from a potservers-reader decode ({characters: [{plays: [[t, ability_index], ...]}]})."""
    ab = ps.get("abilities") or []
    out = []
    for c in ps.get("characters") or []:
        for p in c.get("plays") or []:
            t, i = p[0], p[1]
            out.append({"t": round(float(t), 2), "player": c.get("name"), "species": c.get("species"),
                        "ability": ab[i] if isinstance(i, int) and 0 <= i < len(ab) else str(i)})
    return sorted(out, key=lambda x: x["t"])


def merge_players(players: list[dict]) -> list[dict]:
    """One entry per (player name, species): a player who leaves network range and comes back gets a new pawn (new guid);
    their tracks and HP are joined in time order. NPC dinos and the recorder's pawns of other species stay separate."""
    out, by = [], {}
    for p in players:
        key = (p["player"], p["species"], p["me"]) if p["player"] else None
        if key is None or key not in by:
            q = dict(p, ids=[p["id"]])
            out.append(q)
            if key:
                by[key] = q
            continue
        q = by[key]
        q["ids"].append(p["id"])
        q["track"] = sorted(q["track"] + p["track"], key=lambda r: r[0])
        q["hp"] = sorted(q["hp"] + p["hp"], key=lambda r: r[0])
        q["growth"] = p["growth"] if p["growth"] is not None else q["growth"]
        q["character"] = q["character"] or p["character"]
    return out


def video_start(video: Path) -> float | None:
    m = MKV_STAMP.search(video.name)
    return datetime(*map(int, m.groups())).timestamp() if m else None


def auto_offset(video: Path, replay: Path, trainer: Path | None) -> tuple[float | None, str]:
    vs = video_start(video)
    m = MKV_STAMP.search(video.name)
    rm = rd._STAMP.search(replay.name)
    if trainer and m and rm:
        p = trainer / "pairs" / ("".join(m.groups()) + "__" + "".join(rm.groups())) / "align.json"
        try:
            al = json.loads(p.read_text(encoding="utf-8"))
            if al.get("offset") is not None:
                return float(al["offset"]), f"trainer audio alignment ({al.get('confidence', '?')} confidence)"
        except (OSError, ValueError):
            pass
    if vs is None:
        return None, "unknown (no time in the recording's file name)"
    return rd.replay_start(replay) - vs, "file-name times (about +-1 s)"


def map_config(level: str | None) -> dict | None:
    if not level:
        return None
    p = MAPS / f"{level}.json"
    return json.loads(p.read_text(encoding="utf-8")) if p.is_file() else None


# ------------------------------------------------------------------------------------------------ export
def export(replay: Path, me: str | None = None, video: Path | None = None, offset: float | None = None,
           cache: Path | None = None, ps_json: Path | None = None, trainer: Path | None = None,
           effects: bool = True) -> dict:
    me = me or rd.recorded_by(replay)
    dcap = _cached(cache, "damage", replay, rd.capture)
    res = rd.analyze(dcap, me or "")
    actors, hpd = actors_and_hp(dcap)
    trs = rp.tracks(_cached(cache, "positions", replay, rp.capture))
    pos = tracks_out(trs)
    mine = {g for g, a in actors.items() if me and a.get("player") == me} | {g for g, t in trs.items() if me and t.name == me}

    players = []
    for g in sorted(set(actors) | set(pos), key=lambda g: (pos.get(g, {}).get("track") or [[1e9]])[0][0]):
        a, p = actors.get(g, {}), pos.get(g, {})
        gr = hpd["growth"].get(g) or []
        players.append({"id": g, "species": a.get("species") or p.get("species"), "player": a.get("player") or p.get("name"),
                        "character": a.get("character"), "me": g in mine, "growth": gr[-1][1] if gr else None,
                        "track": p.get("track") or [], "hp": hpd["hp"].get(g) or []})

    players = merge_players(players)
    spans, calls, loadout, my_plays = ([], [], [], [])
    if effects:
        evs = _effects(replay, cache, me)
        spans, calls, loadout = effect_intervals(evs)
        my_sp = next((pl["species"] for pl in players if pl["me"]), None)
        my_plays = plays_from_cooldowns(evs, me, my_sp)

    off, how = (offset, "given") if offset is not None else ((None, "no video") if not video else auto_offset(video, replay, trainer))
    lm = LEVEL_OF.search(replay.stem)
    level = lm.group(1) if lm else None
    my_hp = sorted((r for g in mine for r in (hpd["hp"].get(g) or []) if r[2] > 0), key=lambda r: r[0])
    t_end = max([r["t"] for r in res["hits"]] + [pl["track"][-1][0] for pl in players if pl["track"]] + [0.0])
    return {
        "format": FORMAT, "kind": "pot-replay-viewer", "replay": replay.name, "level": level, "me": me, "duration": round(t_end, 2),
        "video": {"file": video.name if video else None, "offset": None if off is None else round(off, 3), "offset_method": how},
        "map": map_config(level),
        "totals": res["totals"], "fights": res["fights"], "hits": res["hits"], "kills": res["kills"], "killed_by": res["killed_by"],
        "my_hp": my_hp, "players": players, "effects": spans, "calls": calls, "loadout": loadout,
        "plays": plays_from_ps(json.loads(Path(ps_json).read_text(encoding="utf-8"))) if ps_json else my_plays,
    }


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("replay", type=Path)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--me")
    ap.add_argument("--video", type=Path)
    ap.add_argument("--offset", type=float)
    ap.add_argument("--cache", type=Path)
    ap.add_argument("--ps-json", type=Path)
    ap.add_argument("--trainer", type=Path, default=Path.home() / "Documents" / "PoT-Trainer")
    ap.add_argument("--no-effects", action="store_true")
    a = ap.parse_args(argv)
    doc = export(a.replay, a.me, a.video, a.offset, a.cache, a.ps_json, a.trainer, not a.no_effects)
    a.out.parent.mkdir(parents=True, exist_ok=True)
    a.out.write_text(json.dumps(doc, separators=(",", ":")), encoding="utf-8")
    print(f"{a.out}: {len(doc['players'])} pawns, {len(doc['hits'])} hits, {len(doc['effects'])} effect spans, "
          f"{len(doc['calls'])} calls, {len(doc['plays'])} plays, offset {doc['video']['offset']} ({doc['video']['offset_method']})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
