"""Exact fight data from Path of Titans .replay files (#293). Read-only: reads replay files, never the game.

PoT saves in-game replays as Unreal Engine local-file replays (%LOCALAPPDATA%\\PathOfTitans\\Saved\\Demos). Each dino
actor replicates a damage record on every hit it takes (amount, instigating pawn, timestamp, killed) and its Health, so
hits, damage, DoT, kills, deaths and the enemy's name and species come straight from the file instead of the screen.

    capture(path)        runs tools/replay_capture.js (Node + the vendored, patched xNocken/replay-reader) on a temporary
                         COPY of the replay and returns its damage / health properties
    analyze(cap, me)     turns a capture into totals (the potservers analyzer's rules) and per-fight records
    fight_records(...)   the per-fight records in the format of pottracker.replay_import (PR #303)

Counting rules (checked against the analyzer on three replays, #252 truth, tools/data/replay_truth.json):
  - one Timestamp update on an actor's damage record = one hit on it. ActualDamage replicates only when it changes,
    so the last value carries over.
  - stale records are not hits: an actor that comes back into network range (and every actor at the start of the
    replay) re-sends its last damage record. Its Timestamp (server time) is then older than the replay clock says, so
    a record whose Timestamp - replay time is more than STALE_S off the real hits' offset (the densest STALE_WINDOW of offsets) is skipped.
    (00.30.08: 7 stale hits, 314 HP, made dealt 54 / 3233 instead of the analyzer's 47 / 2913; 1 stale hit taken.)
  - a hit is credited to PawnInstigator, else DamageCauser (a DoT kill has no causer but keeps its instigator).
  - DoT = Health drops on an actor between hits, credited to the last instigator that hit it, except the first drop
    after each hit and drops more than DOT_MAX_S after the last hit (fitted to the analyzer: 190 / 191, 77.5 / 78,
    132 / 133, 1 / 1; the 40 s cap rests on 00.30.08 only, the one replay with bleeds that long).
  - totals (analyzer rules): dealt = hits + DoT on named players; taken = every hit + DoT on the recorder, whatever the
    source (players, AI, fall). kills / deaths = killing hits.
  - hit source (#327): `player` (a pawn that sends ReplayPlayerName), `npc` (Official servers have NPC dinos since Dec 1-7:
    normal BP_<Sp>_C pawns that never send CharacterName / ReplayPlayerName) or `fall` (credited to the recorder's own
    pawn or to no pawn: falls and other environment damage). 00.30.08: 64 taken = 48 player + 14 npc (Tyrannosaurus) + 2 fall.
  - fight records: every hit and DoT on the recorder (player, npc, fall) and every hit the recorder dealt to a player or an
    NPC, grouped into one fight while the gap between them is FIGHT_GAP s or less. A fight's `source` is player if any
    player took part, else npc, else fall. hits_dealt / damage_dealt count players only (the analyzer's rule);
    npc_dealt / npc_damage_dealt are the hits on NPCs.
  - NPC rows carry the actor id and when the actor was in the replay (first_seen / last_seen: the server spawns it out of
    network range, so its real spawn time is not in the file) and when it died (died_t, None if not in the replay).
"""
from __future__ import annotations

from bisect import bisect_left, bisect_right
import gzip
import json
import os
import re
import shutil
import struct
import subprocess
import tempfile
from collections import defaultdict
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CAPTURE_JS = ROOT / "tools" / "replay_capture.js"
DEMOS = Path(os.environ.get("LOCALAPPDATA", str(Path.home() / "AppData" / "Local"))) / "PathOfTitans" / "Saved" / "Demos"
FIGHT_GAP = 30.0                # s between player hits that still counts as the same fight
DOT_HIT_EPS = 0.002             # s: a health drop this close to a hit on the actor is that hit, not DoT
DOT_MAX_S = 40.0                # s after the last hit on an actor that its health drops still count as DoT
STALE_S = 1.0                   # s a damage record's server Timestamp may be off the replay's clock offset
STALE_WINDOW = 2.0              # s: width of the window that finds the real hits' clock offset
DRIFT_CLUSTER_S = 120.0         # s: longest run of hits that sets one clock offset (the offset drifts ~0.5 s in 2 min at most)
DRIFT_MIN_HITS = 5              # records that must agree within STALE_WINDOW before a cluster sets an offset
DRIFT_RATE = 0.01               # s per s: fastest real offset drift allowed between clusters (measured <= 0.004, Rex 2026.12.09)

# damage-record handles on /Game/Dinosaur/<Sp>/BP_<Sp> actors (PoT 0.0.0.53835, UE 5.7): checked against the names in
# every capture, so a game update that moves them stops the import instead of producing wrong numbers
H_NAME, H_DAMAGE, H_INSTIGATOR, H_CAUSER, H_TIME, H_KILLED, H_TYPE, H_PLAYER = 52, 177, 179, 180, 185, 186, 188, 258
H_HEALTH = 3                    # CoreAttributeSet: Health CurrentValue
LAYOUT = {H_NAME: "CharacterName", H_DAMAGE: "ActualDamage", H_INSTIGATOR: "PawnInstigator", H_CAUSER: "DamageCauser",
          H_TIME: "Timestamp", H_KILLED: "bKilled", H_TYPE: "DamageType", H_PLAYER: "ReplayPlayerName"}
_STAMP = re.compile(r"(\d{4})\.(\d{2})\.(\d{2})-(\d{2})\.(\d{2})\.(\d{2})")


class ReplayError(RuntimeError):
    pass


# ---------------------------------------------------------------- bits
class Bits:
    """Little-endian bit reader over a '0101...' string (bit 0 first), as the capture writes them."""

    def __init__(self, bits: str):
        self.b, self.i = bits, 0

    def u(self, n: int) -> int:
        v = 0
        for k in range(n):
            v |= (self.b[self.i] == "1") << k
            self.i += 1
        return v

    def raw(self, n: int) -> bytes:
        return bytes(self.u(8) for _ in range(n))

    def f32(self) -> float:
        return struct.unpack("<f", self.raw(4))[0]

    def i32(self) -> int:
        return struct.unpack("<i", self.raw(4))[0]

    def intpacked(self) -> int:
        v = shift = 0
        while True:
            x = self.u(8)
            v |= (x >> 1) << shift
            shift += 7
            if not x & 1:
                return v

    def fstring(self) -> str:
        n = self.i32()
        if n == 0:
            return ""
        if n < 0:
            return self.raw(-2 * n).decode("utf-16-le", "replace").rstrip("\0")
        return self.raw(n).decode("utf-8", "replace").rstrip("\0")


# ---------------------------------------------------------------- capture
def node_exe() -> str | None:
    return shutil.which("node")


def capture(replay: Path, node: str | None = None, timeout: float = 600.0) -> dict:
    """Damage / health properties of one replay. The replay is copied to a temp folder first; only the copy is parsed."""
    node = node or node_exe()
    if not node:
        raise ReplayError("Node.js not found (needed to decode replays): install it from nodejs.org")
    with tempfile.TemporaryDirectory(prefix="pot_replay_") as tmp:
        copy = Path(tmp) / "copy.replay"
        shutil.copyfile(replay, copy)
        out = Path(tmp) / "capture.json"
        p = subprocess.run([node, str(CAPTURE_JS), str(copy), str(out)], capture_output=True, text=True, timeout=timeout,
                           creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        if p.returncode != 0 or not out.is_file():
            raise ReplayError(f"capture failed for {replay.name}: {(p.stderr or p.stdout).strip()[-400:]}")
        return json.loads(out.read_text(encoding="utf-8"))


def load_capture(path: Path) -> dict:
    """A capture saved as .json or .json.gz (test fixtures)."""
    opener = gzip.open if str(path).endswith(".gz") else open
    with opener(path, "rt", encoding="utf-8") as f:
        return json.load(f)


def check_layout(cap: dict) -> None:
    dinos = {p: g for p, g in cap.get("groups", {}).items() if p.startswith("/Game/Dinosaur/")}
    if not dinos:
        return                                  # nothing replicated (an empty replay)
    seen = defaultdict(set)
    for g in dinos.values():
        for h, name in g.items():
            seen[int(h)].add(name)
    for h, name in LAYOUT.items():
        got = seen.get(h) or set()
        # A handle that never replicated here (ActualDamage/bKilled in a combat-free prefix: single player with no fight, or
        # the first seconds of any fight before the first damage event lands) is NOT a layout change: there is simply no data
        # on it. Only a handle that IS present and maps to a DIFFERENT property means the game renumbered handles (#293).
        # Verified on build 53835: a live single-player replay with no combat has handle 177 absent, while Dec 8 combat
        # replays of the same build carry ActualDamage on 177 (Titan Tracker, 2026-12-09).
        if got and got != {name}:
            raise ReplayError(f"replay layout changed (handle {h} is {sorted(got)}, expected {name}): "
                              "the game was updated, the decoder needs updating (#293)")


# ---------------------------------------------------------------- analysis
def _species(path: str) -> str:
    return path.split("/")[3]


def analyze(cap: dict, me: str) -> dict:
    """Totals and fights of one capture, from the point of view of player `me` (the replay's recordedBy)."""
    check_layout(cap)
    actors: dict[int, dict] = {}
    critters: set[int] = set()        # /Game/Critters pawns: not dinos, never an enemy ID (#369)
    hits: list[dict] = []
    health = defaultdict(list)                  # channel -> [(t, hp, actor guid)]
    on_channel: dict[int, int] = {}
    for r in cap["rows"]:
        path, h, g, t = r["path"], r["h"], r["guid"], r["t"]
        if path.startswith("/Game/Critters"):
            critters.add(g)
        if path.startswith("/Game/Dinosaur/"):
            a = actors.setdefault(g, {"guid": g, "species": _species(path), "rec": {}, "first": t})
            a["last"] = t
            on_channel[r["ch"]] = g
            if h < 0:
                continue
            b, rec = Bits(r["bits"]), a["rec"]
            if h == H_NAME:
                a["name"] = b.fstring()
            elif h == H_PLAYER:
                a["player"] = b.fstring()
            elif h == H_DAMAGE:
                rec["dmg"] = b.f32()
            elif h == H_CAUSER:
                rec["causer"] = b.intpacked()
            elif h == H_INSTIGATOR:
                rec["inst"] = b.intpacked()
            elif h == H_TYPE:
                rec["type"] = b.u(r["n"])
            elif h == H_KILLED:
                rec["killed"] = r["bits"][:1] == "1"
                if rec["killed"] and hits and hits[-1]["victim"] == g and hits[-1]["t"] == t:
                    hits[-1]["killed"] = True
            elif h == H_TIME:                    # one damage-record timestamp = one hit
                hits.append({"t": t, "victim": g, "by": rec.get("inst") or rec.get("causer"), "dmg": rec.get("dmg", 0.0),
                             "killed": bool(rec.get("killed")), "ts": b.f32()})
        elif h == H_HEALTH:
            health[r["ch"]].append((t, Bits(r["bits"]).f32(), on_channel.get(r["ch"])))

    hits = [x for x in hits if not x["stale"]] if _mark_stale(hits) else hits
    mine = {g for g, a in actors.items() if a.get("player") == me}
    is_player = lambda g: bool(actors.get(g, {}).get("player"))          # noqa: E731

    def who(g):
        a = actors.get(g) or {}
        return {"name": a.get("player"), "species": a.get("species"), "character": a.get("name")}

    died = {x["victim"]: x["t"] for x in hits if x["killed"]}

    def source(g):
        """player | npc | critter | fall for the pawn credited with a hit on the recorder (#327, critters #369)."""
        if g is None or g in mine:
            return "fall"
        if g in actors:
            return "player" if is_player(g) else "npc"
        if g in critters:
            return "critter"                    # /Game/Critters pawn: real damage, but not an enemy to identify
        return "fall"

    def npc_info(g):
        a = actors.get(g) or {}
        return {"actor": g, "first_seen": a.get("first"), "last_seen": a.get("last"), "died_t": died.get(g)}

    by_victim = defaultdict(list)
    for x in hits:
        by_victim[x["victim"]].append(x)
    dots = []                                    # {"t", "victim", "by", "dmg"}
    for series in health.values():
        prev, after_hit, last = None, None, None  # after_hit: drops since the last hit (None once health rose)
        for t, hp, g in series:
            if prev is not None and prev[2] == g and g is not None:
                on = by_victim.get(g, [])
                at = [x for x in on if abs(x["t"] - t) < DOT_HIT_EPS]
                if at:
                    after_hit, last = 0, at[-1]
                elif hp < prev[1]:
                    if after_hit is not None:
                        after_hit += 1
                    if last is None or last["victim"] != g:
                        before = [x for x in on if x["t"] <= t]
                        last = before[-1] if before else None
                    if last is not None and after_hit != 1 and t - last["t"] <= DOT_MAX_S:
                        dots.append({"t": t, "victim": g, "by": last["by"], "dmg": prev[1] - hp})
                elif hp > prev[1]:
                    after_hit = None
            elif prev is not None:
                after_hit, last = None, None     # another actor on this channel
            prev = (t, hp, g)

    taken = [x for x in hits if x["victim"] in mine]
    dealt = [x for x in hits if x["by"] in mine and x["victim"] not in mine and is_player(x["victim"])]
    npc_dealt = [x for x in hits if x["by"] in mine and x["victim"] not in mine and x["victim"] in actors
                 and not is_player(x["victim"])]
    dot_taken = [d for d in dots if d["victim"] in mine]
    dot_dealt = [d for d in dots if d["by"] in mine and d["victim"] not in mine and is_player(d["victim"])]
    s = lambda xs: round(sum(x["dmg"] for x in xs), 1)                    # noqa: E731
    totals = {"dealt": round(s(dealt) + s(dot_dealt), 1), "hits_dealt": len(dealt), "dot_dealt": s(dot_dealt),
              "taken": round(s(taken) + s(dot_taken), 1), "hits_taken": len(taken), "dot_taken": s(dot_taken),
              "kills": sum(x["killed"] for x in dealt), "deaths": sum(x["killed"] for x in taken),
              "hits_taken_player": sum(source(x["by"]) == "player" for x in taken),
              "hits_taken_npc": sum(source(x["by"]) == "npc" for x in taken),
              "hits_taken_fall": sum(source(x["by"]) == "fall" for x in taken),
              "hits_taken_critter": sum(source(x["by"]) == "critter" for x in taken),
              "npc_dealt": len(npc_dealt), "npc_damage_dealt": s(npc_dealt)}

    # fights (#327): every hit / DoT on the recorder (player, npc, fall) and its hits on players and NPCs, grouped by
    # gaps <= FIGHT_GAP. Player DoT on the recorder and the recorder's DoT on players as before; NPC DoT on the recorder too.
    ev = sorted([(x["t"], "taken", x) for x in taken]
                + [(d["t"], "dot_taken", d) for d in dot_taken if source(d["by"]) not in ("fall", "critter")]
                + [(x["t"], "dealt", x) for x in dealt] + [(d["t"], "dot_dealt", d) for d in dot_dealt]
                + [(x["t"], "npc_dealt", x) for x in npc_dealt],
                key=lambda e: e[0])
    fights: list[dict] = []
    for t, kind, x in ev:
        if not fights or t - fights[-1]["end"] > FIGHT_GAP:
            fights.append({"start": t, "end": t, "enemies": {}, "own": defaultdict(float), "hits_dealt": 0, "damage_dealt": 0.0,
                           "hits_taken": 0, "damage_taken": 0.0, "dot_damage": 0.0, "dot_dealt": 0.0, "kills": 0, "deaths": 0,
                           "hits_taken_player": 0, "hits_taken_npc": 0, "hits_taken_fall": 0, "hits_taken_critter": 0,
                           "npc_dealt": 0, "npc_damage_dealt": 0.0})
        f = fights[-1]
        f["end"] = t
        enemy, own = (x["by"], x["victim"]) if kind in ("taken", "dot_taken") else (x["victim"], x["by"])
        src = source(enemy)
        if src not in ("fall", "critter"):
            e = who(enemy)
            key = e["name"] if src == "player" else ("npc", enemy)
            row = f["enemies"].setdefault(key, {"name": e["name"], "species": e["species"], "source": src, "exchanged": 0.0,
                                                **(npc_info(enemy) if src == "npc" else {})})
            row["exchanged"] += x["dmg"]
        if own in actors:
            f["own"][actors[own]["species"]] += x["dmg"]
        if kind == "taken":
            f["hits_taken"] += 1; f["damage_taken"] += x["dmg"]; f["deaths"] += x["killed"]
            f["hits_taken_" + src] += 1
        elif kind == "dot_taken":
            f["damage_taken"] += x["dmg"]; f["dot_damage"] += x["dmg"]
        elif kind == "dealt":
            f["hits_dealt"] += 1; f["damage_dealt"] += x["dmg"]; f["kills"] += x["killed"]
        elif kind == "npc_dealt":
            f["npc_dealt"] += 1; f["npc_damage_dealt"] += x["dmg"]
        else:
            f["damage_dealt"] += x["dmg"]; f["dot_dealt"] += x["dmg"]
    for f in fights:
        srcs = {e["source"] for e in f["enemies"].values()}
        f["source"] = "player" if "player" in srcs else "npc" if "npc" in srcs else "fall"
        # players first (the fight's named enemy), then NPCs, each by damage exchanged
        f["enemies"] = sorted(f["enemies"].values(), key=lambda e: (e["source"] != "player", -e["exchanged"]))
        own = f.pop("own")
        f["own_species"] = max(own.items(), key=lambda kv: kv[1])[0] if own else None
        for k in ("damage_dealt", "damage_taken", "dot_damage", "dot_dealt", "npc_damage_dealt"):
            f[k] = round(f[k], 1)
        for e in f["enemies"]:
            e["exchanged"] = round(e["exchanged"], 1)

    # per-hit rows (#252 part B labels, #327 sources): every hit on the recorder (player, npc, fall) and every hit it dealt
    # to a player or an NPC; no DoT. Fall rows have no enemy (name / species None), so enemy_labels.py skips them.
    hit_rows = sorted([{"t": x["t"], "kind": "taken", "enemy": x["by"], "dmg": x["dmg"], "killed": x["killed"]} for x in taken]
                      + [{"t": x["t"], "kind": "dealt", "enemy": x["victim"], "dmg": x["dmg"], "killed": x["killed"]}
                         for x in dealt + npc_dealt],
                      key=lambda r: r["t"])

    def row(r):
        src = source(r["enemy"])
        e = who(r["enemy"]) if src not in ("fall", "critter") else {"name": None, "species": None}
        out = {"t": r["t"], "kind": r["kind"], "name": e["name"], "species": e["species"], "dmg": round(r["dmg"], 1),
               "killed": r["killed"], "source": src}
        return out | npc_info(r["enemy"]) if src == "npc" else out
    hit_rows = [row(r) for r in hit_rows]
    return {"me": me, "totals": totals, "fights": fights, "errors": cap.get("errors", 0), "hits": hit_rows,
            "killed_by": [who(x["by"]) | {"t": x["t"]} for x in taken if x["killed"]],
            "kills": [who(x["victim"]) | {"t": x["t"]} for x in dealt if x["killed"]],
            "players_seen": len({a["player"] for a in actors.values() if a.get("player")})}


def _densest_offset(offs: list[float]) -> tuple[float, int]:
    """Middle of the densest STALE_WINDOW of sorted offsets (the later one on a tie), and how many offsets are in it."""
    best, j = (0, 0, 0), 0
    for i in range(len(offs)):
        while offs[i] - offs[j] > STALE_WINDOW:
            j += 1
        best = max(best, (i - j + 1, i, j))
    _, i, j = best
    window = offs[j:i + 1]
    return window[len(window) // 2], len(window)


def _clusters(by_t: list[dict]) -> list[list[dict]]:
    """Hits split where the replay-time gap exceeds FIGHT_GAP, and capped at DRIFT_CLUSTER_S long (drift inside stays << STALE_S)."""
    out: list[list[dict]] = []
    for x in by_t:
        if out and x["t"] - out[-1][-1]["t"] <= FIGHT_GAP and x["t"] - out[-1][0]["t"] <= DRIFT_CLUSTER_S:
            out[-1].append(x)
        else:
            out.append([x])
    return out


def _anchors(by_t: list[dict]) -> list[tuple[float, float]]:
    """(replay t, clock offset) of every cluster of hits whose own densest STALE_WINDOW holds DRIFT_MIN_HITS agreeing records,
    minus clusters that sit BELOW the drift envelope. Stale re-sends always carry an older server Timestamp, so their offset is
    lower than the real one by seconds to minutes; real offsets move slowly (<= DRIFT_RATE s per s). A cluster more than
    STALE_WINDOW below what another cluster allows at its time (that one's offset minus DRIFT_RATE * gap) is a burst of re-sends
    (e.g. several actors re-entering network range together, or the start-of-replay re-sends), not a fight (#379)."""
    cand = []
    for c in _clusters(by_t):
        off, n = _densest_offset(sorted(x["ts"] - x["t"] for x in c))
        if n >= DRIFT_MIN_HITS:
            near = [x["t"] for x in c if abs(x["ts"] - x["t"] - off) <= STALE_S]
            cand.append((sorted(near)[len(near) // 2], off))
    return [(t, o) for t, o in cand
            if not any(o2 - DRIFT_RATE * abs(t2 - t) - o > STALE_WINDOW for t2, o2 in cand)]


def _mark_stale(hits: list[dict]) -> bool:
    """Set hit["stale"] for re-sent old damage records (see STALE_S). Returns False when there is nothing to judge."""
    offs = sorted(x["ts"] - x["t"] for x in hits)
    if not offs:
        return False
    # Real hits share one offset (server clock - replay clock); stale re-sends are older by 2 s to minutes and scattered, and
    # can be most of the records (Spinosaurus 2026.12.01: 234 of 367). The offset DRIFTS over a long recording (Ryan's Island
    # replays 2026.12.09: Tyrannosaurus 6250 -> 6265 s over 62 min, Allosaurus 10175 -> 10179 s over 37 min), so one whole-file
    # offset dropped every real hit after the drift passed STALE_S (#375). The reference for a hit is the offset of its own
    # cluster of hits (a fight, <= DRIFT_CLUSTER_S long), from clusters that pass the drift-envelope check (_anchors), linearly
    # interpolated between them for hits in clusters too small to set one (a lone fall); the whole-file densest offset only when
    # the replay has no anchor at all (#379: it no longer keeps a re-send that happens to match it after the drift).
    by_t = sorted(hits, key=lambda x: x["t"])
    anchors = _anchors(by_t)
    if not anchors:
        anchors = [(by_t[0]["t"], _densest_offset(offs)[0])]
    at = [t for t, _ in anchors]
    for x in by_t:
        k = bisect_left(at, x["t"])
        if 0 < k < len(anchors):
            (t0, o0), (t1, o1) = anchors[k - 1], anchors[k]
            ref = o0 + (o1 - o0) * (x["t"] - t0) / (t1 - t0) if t1 > t0 else o1
        elif k >= len(anchors) and len(anchors) >= 2:   # after the last fight (the live edge): carry its drift on, capped
            (t0, o0), (t1, o1) = anchors[-2], anchors[-1]
            rate = min(max((o1 - o0) / (t1 - t0), 0.0), DRIFT_RATE) if t1 > t0 else 0.0
            ref = o1 + rate * (x["t"] - t1)
        else:
            ref = anchors[min(k, len(anchors) - 1)][1]
        x["stale"] = abs(x["ts"] - x["t"] - ref) > STALE_S
    return True


# ---------------------------------------------------------------- records
def replay_start(replay: Path) -> float:
    """Epoch seconds the recording started: the local time in PoT's file name, else the file's creation time."""
    m = _STAMP.search(replay.name)
    if m:
        return datetime(*map(int, m.groups())).timestamp()
    return replay.stat().st_ctime


def recorded_by(replay: Path) -> str | None:
    """The recording player's name from PoT's Details\\<name>.json next to the replay (or in the Demos folder)."""
    for d in (replay.parent / "Details", DEMOS / "Details"):
        p = d / (replay.stem + ".json")
        if p.is_file():
            try:
                return json.loads(p.read_text(encoding="utf-8-sig")).get("recordedBy") or None
            except (OSError, ValueError):
                return None
    return None


def hit_rows(result: dict, replay_name: str) -> list[dict]:
    """One row per hit in the label format of tools/enemy_labels.py --replay (#252 part B, #301):
    {replay, t, kind: taken|dealt, name, species, dmg, killed, source: player|npc|fall, decoder}, NPC rows also
    {actor, first_seen, last_seen, died_t} (#327). Every hit on the recorder and every hit it dealt to a player or NPC; no
    DoT; stale re-sent damage records are already gone. `decoder` is the provenance (it used to be in `source`)."""
    return [{"replay": replay_name, **r, "decoder": "replay_decode"} for r in result["hits"]]


def fight_records(result: dict, start: float, replay_name: str = "") -> list[dict]:
    """pottracker.replay_import records (one dict per fight). Extra keys (ignored by the importer): dot_dealt, source
    (player | npc | fall), hits_taken_player / _npc / _fall, npc_dealt, npc_damage_dealt, enemies, replay, offset.
    enemy_name is the fight's main enemy player (None in an NPC-only or fall fight); enemy_species its species, else the
    main NPC's."""
    out = []
    for f in result["fights"]:
        main = f["enemies"][0] if f["enemies"] else {}
        out.append({"start": round(start + f["start"], 3), "end": round(start + f["end"], 3),
                    "enemy_name": main.get("name"), "enemy_species": main.get("species"), "own_species": f["own_species"],
                    "hits_dealt": f["hits_dealt"], "damage_dealt": f["damage_dealt"],
                    "hits_taken": f["hits_taken"], "damage_taken": f["damage_taken"], "dot_damage": f["dot_damage"],
                    "kills": f["kills"], "deaths": f["deaths"],
                    "dot_dealt": f["dot_dealt"], "source": f["source"],
                    "hits_taken_player": f["hits_taken_player"], "hits_taken_npc": f["hits_taken_npc"],
                    "hits_taken_fall": f["hits_taken_fall"], "npc_dealt": f["npc_dealt"],
                    "npc_damage_dealt": f["npc_damage_dealt"],
                    "enemies": [{k: e.get(k) for k in ("name", "species", "source", "actor", "first_seen", "last_seen", "died_t")
                                 if k in e} for e in f["enemies"]],
                    "replay": replay_name, "offset": round(f["start"], 3)})
    return out

