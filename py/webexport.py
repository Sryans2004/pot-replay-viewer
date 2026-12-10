"""Browser glue: runs the tracker's own Python decoders (unchanged copies) on captures handed over by the JS parser.

JS (parse.bundle.js) parses the .replay once and exposes the three captures the decoders expect as JSON text. This module
points the decoders' capture() functions at that text instead of at Node, then calls tools/viewer/export.export().
Nothing is read from disk but the bundled .py files, and nothing leaves the device.
"""
import json
import sys
from pathlib import Path

import os
ROOT = Path(os.environ.get("POT_APP", "/app"))
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tools" / "viewer"))
sys.path.insert(0, str(ROOT / "tools" / "gt"))

from pottracker import replay_decode as rd  # noqa: E402
from pottracker import replay_positions as rp  # noqa: E402
import export as ex  # noqa: E402
import extract_effects as ee  # noqa: E402

_STAGE = {"fn": None}


def _get(which):
    return json.loads(_STAGE["fn"](which))


rd.capture = lambda replay: _get("damage")
rp.capture = lambda replay: _get("positions")
ee.capture = lambda replay, cache: _get("effects")


def player_of_guid(guid):
    """ReplayPlayerName of one pawn guid (small: the damage capture only has name / damage rows)."""
    cap = _get("damage")
    for r in cap["rows"]:
        if r["guid"] == guid and r["path"].startswith("/Game/Dinosaur/") and r["h"] == rd.H_PLAYER and r["bits"]:
            return rd.Bits(r["bits"]).fstring()
    return None


def run(replay_name, stage_fn, recorder_guid, me=None):
    _STAGE["fn"] = stage_fn
    me = me or (player_of_guid(recorder_guid) if recorder_guid is not None else None)
    doc = ex.export(Path(replay_name), me=me, video=None, cache=None)
    doc["detected_me"] = me
    return json.dumps(doc, separators=(",", ":"))
