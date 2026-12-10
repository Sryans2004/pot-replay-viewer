"""Where every dino is, from Path of Titans .replay files (#293). Read-only: reads replay files, never the game.

replay_decode.py reads the damage records; this module reads movement, so enemies can be placed in OBS frames between
hits too. Each dino pawn replicates FRepMovement (UE 5.7, PoT 0.0.0.53835) under `ReplicatedMovement`:

    4 flag bits   bSimulatedPhysicSleep, bRepPhysics, bRepServerFrame, bRepServerHandle
    Location      quantized vector: SerializeInt(7) = component bits (low 6) + scaled flag; 3 sign-extended components.
                  PoT replicates whole centimetres (the decoded displacement per second matches the replicated
                  velocity: median ratio 1.00 over 11,586 sample pairs of the Kentro 01.04.44 replay)
    Rotation      pitch, yaw, roll: 1 bit present + 8 bits (x 360/256) each
    LinearVelocity quantized vector, cm/s
    [AngularVelocity if bRepPhysics] [ServerFrame / ServerHandle if flagged, packed ints]
    1 trailing bit (always present in PoT; 0 in every sample seen)

Each pawn also replicates the aim the replay viewer uses to turn its head: RemoteDesiredAimYawReplay /
RemoteDesiredAimPitchReplay (one signed byte each, x 360/256, relative to the body) and RemoteViewPitch16.

    capture(path)          runs tools/replay_positions.js on a temporary COPY of the replay
    tracks(cap)            {guid: Track} with species, player name (None for NPC dinos) and time-ordered samples
    Track.at(t)            interpolated Pose (x, y, z, yaw, pitch, aim_yaw, aim_pitch, speed) or None outside its span
    recorder(tracks, own)  the recording player's pawn: their species, in the replay from start to end
    project(...)           where a world point lands on a 16:9 frame for a third-person camera behind a pawn

Nothing here changes replay_decode.py or its outputs.
"""
from __future__ import annotations

import bisect
import json
import math
import shutil
import struct
import subprocess
import tempfile
from dataclasses import dataclass, field
from pathlib import Path

from pottracker.replay_decode import Bits, ReplayError, node_exe

ROOT = Path(__file__).resolve().parents[1]
CAPTURE_JS = ROOT / "tools" / "replay_positions.js"
MAX_GAP_S = 1.5             # no interpolation across a longer gap: the pawn left network range or respawned
FOV_H_DEG = 90.0            # PoT default horizontal field of view (16:9). Fitted in fit_camera when frames exist.
BOOM_CM = 900.0             # camera distance behind the pawn's root along the view direction (zoom varies)
LIFT_CM = 250.0             # camera height above the pawn's root


# ---------------------------------------------------------------- capture
def capture(replay: Path, node: str | None = None, timeout: float = 900.0) -> dict:
    """Movement properties of one replay. The replay is copied to a temp folder first; only the copy is parsed."""
    node = node or node_exe()
    if not node:
        raise ReplayError("Node.js not found (needed to decode replays): install it from nodejs.org")
    with tempfile.TemporaryDirectory(prefix="pot_replay_pos_") as tmp:
        copy = Path(tmp) / "copy.replay"
        shutil.copyfile(replay, copy)
        out = Path(tmp) / "movement.json"
        p = subprocess.run([node, str(CAPTURE_JS), str(copy), str(out)], capture_output=True, text=True, timeout=timeout,
                           creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        if p.returncode != 0 or not out.is_file():
            raise ReplayError(f"movement capture failed for {replay.name}: {(p.stderr or p.stdout).strip()[-400:]}")
        return json.loads(out.read_text(encoding="utf-8"))


# ---------------------------------------------------------------- FRepMovement
def _ser_int(b: Bits, mx: int) -> int:
    """FArchive::SerializeInt(Value, Max): bits LSB first while the value could still grow below Max."""
    v, mask = 0, 1
    while v + mask < mx:
        if b.u(1):
            v |= mask
        mask <<= 1
    return v


def _qvec(b: Bits, scale: int = 1) -> tuple[float, float, float]:
    info = _ser_int(b, 128)
    bits, scaled = info & 63, info >> 6
    if bits:
        sb = 1 << (bits - 1)
        xs = [((b.u(bits) ^ sb) - sb) for _ in range(3)]
        return tuple(x / scale for x in xs) if (scaled and scale != 1) else tuple(float(x) for x in xs)
    if scaled:
        return tuple(struct.unpack("<d", b.raw(8))[0] for _ in range(3))
    return tuple(b.f32() for _ in range(3))


def _rot8(b: Bits) -> tuple[float, float, float]:
    return tuple((b.u(8) * 360.0 / 256.0) if b.u(1) else 0.0 for _ in range(3))


def decode_movement(bits: str, n: int | None = None) -> dict | None:
    """One ReplicatedMovement update -> {loc, rot (pitch, yaw, roll), vel}. None when the bits do not parse to the
    length the replay gave (n): a layout change or a cut-off capture, never a guessed position."""
    try:
        b = Bits(bits)
        fl = b.u(4)
        loc = _qvec(b)
        rot = _rot8(b)
        vel = _qvec(b)
        if fl & 2:
            _qvec(b)
        if fl & 4:
            b.intpacked()
        if fl & 8:
            b.intpacked()
    except (IndexError, struct.error):
        return None
    if n is not None and b.i not in (n, n - 1):
        return None
    return {"loc": loc, "rot": rot, "vel": vel, "flags": fl}


def signed_deg(byte_val: int) -> float:
    a = byte_val * 360.0 / 256.0
    return a - 360.0 if a >= 180.0 else a


def wrap(a: float) -> float:
    """Angle in (-180, 180]."""
    a = (a + 180.0) % 360.0 - 180.0
    return 180.0 if a == -180.0 else a


# ---------------------------------------------------------------- tracks
@dataclass
class Pose:
    t: float
    x: float
    y: float
    z: float
    yaw: float              # body yaw, degrees (UE: 0 = +X, 90 = +Y)
    pitch: float
    aim_yaw: float          # head/aim yaw relative to the body
    aim_pitch: float
    speed: float            # cm/s, horizontal


@dataclass
class Track:
    guid: int
    species: str
    name: str | None = None          # ReplayPlayerName; None for an NPC dino
    t: list = field(default_factory=list)
    xyz: list = field(default_factory=list)
    yaw: list = field(default_factory=list)
    pitch: list = field(default_factory=list)
    vel: list = field(default_factory=list)
    aim_t: list = field(default_factory=list)
    aim_yaw: list = field(default_factory=list)
    aimp_t: list = field(default_factory=list)
    aim_pitch: list = field(default_factory=list)

    @property
    def source(self) -> str:
        return "player" if self.name else "npc"

    @property
    def span(self) -> tuple[float, float]:
        return (self.t[0], self.t[-1]) if self.t else (math.inf, -math.inf)

    def _held(self, ts, vs, t, default=0.0):
        i = bisect.bisect_right(ts, t) - 1
        return vs[i] if i >= 0 else default

    def at(self, t: float, max_gap: float = MAX_GAP_S) -> Pose | None:
        """Pose at replay time t: positions interpolated between samples no more than max_gap apart, yaw by the
        shortest turn; aim is held from its last update. None outside the track or inside a longer gap."""
        if not self.t or t < self.t[0] - 0.05 or t > self.t[-1] + 0.25:
            return None
        i = bisect.bisect_right(self.t, t)
        if i == 0:
            j = k = 0
        elif i >= len(self.t):
            j = k = len(self.t) - 1
        else:
            j, k = i - 1, i
        if self.t[k] - self.t[j] > max_gap:
            return None
        f = 0.0 if k == j else (t - self.t[j]) / (self.t[k] - self.t[j])
        xyz = [a + f * (b - a) for a, b in zip(self.xyz[j], self.xyz[k])]
        yaw = wrap(self.yaw[j] + f * wrap(self.yaw[k] - self.yaw[j]))
        pitch = wrap(self.pitch[j] + f * wrap(self.pitch[k] - self.pitch[j]))
        v = self.vel[j]
        return Pose(t, *xyz, yaw, pitch, self._held(self.aim_t, self.aim_yaw, t), self._held(self.aimp_t, self.aim_pitch, t),
                    math.hypot(v[0], v[1]))


def tracks(cap: dict) -> dict[int, Track]:
    """Per-pawn movement from a replay_positions.js capture. Rows that fail decode_movement's length check are dropped."""
    names = {p: {int(h): n for h, n in hs.items()} for p, hs in cap.get("groups", {}).items()}
    out: dict[int, Track] = {}
    bad = 0
    for r in sorted(cap.get("rows", []), key=lambda r: r["t"]):
        if r["h"] < 0 or r.get("guid") is None:
            continue
        path = r["path"]
        if not path.startswith("/Game/Dinosaur/"):
            continue
        tr = out.get(r["guid"])
        if tr is None:
            tr = out[r["guid"]] = Track(r["guid"], path.split("/")[3])
        prop = names.get(path, {}).get(r["h"])
        if prop == "ReplicatedMovement":
            m = decode_movement(r["bits"], r["n"])
            if m is None:
                bad += 1
                continue
            if tr.t and r["t"] <= tr.t[-1]:
                tr.t[-1], tr.xyz[-1], tr.yaw[-1], tr.pitch[-1], tr.vel[-1] = r["t"], m["loc"], m["rot"][1], m["rot"][0], m["vel"]
                continue
            tr.t.append(r["t"]); tr.xyz.append(m["loc"]); tr.yaw.append(wrap(m["rot"][1])); tr.pitch.append(wrap(m["rot"][0]))
            tr.vel.append(m["vel"])
        elif prop == "RemoteDesiredAimYawReplay" and r["n"] == 8:
            tr.aim_t.append(r["t"]); tr.aim_yaw.append(signed_deg(Bits(r["bits"]).u(8)))
        elif prop == "RemoteDesiredAimPitchReplay" and r["n"] == 8:
            tr.aimp_t.append(r["t"]); tr.aim_pitch.append(signed_deg(Bits(r["bits"]).u(8)))
        elif prop == "ReplayPlayerName" and r["bits"]:
            try:
                tr.name = Bits(r["bits"]).fstring() or tr.name
            except (IndexError, UnicodeDecodeError, struct.error):
                pass
    for tr in out.values():
        tr.bad_rows = bad
    return {g: tr for g, tr in out.items() if tr.t}


def recorder(trs: dict[int, Track], own_species: str | None = None, me: str | None = None) -> Track | None:
    """The recording player's pawn: the named one when `me` is given, else the pawn of their species that covers the
    most of the replay (the recorder is in network range of themself from the first packet to the last)."""
    if me:
        cand = [t for t in trs.values() if t.name == me]
        if cand:
            return max(cand, key=lambda t: len(t.t))
    cand = [t for t in trs.values() if own_species is None or t.species == own_species]
    if not cand:
        return None
    return max(cand, key=lambda t: (t.span[1] - t.span[0], len(t.t)))


def same_player(trs: dict[int, Track], tr: Track) -> list[Track]:
    """Every pawn of one player (a respawn or a re-entry into range gets a new actor)."""
    if not tr.name:
        return [tr]
    return sorted((t for t in trs.values() if t.name == tr.name and t.species == tr.species), key=lambda t: t.span[0])


def pose(trs: list[Track], t: float) -> Pose | None:
    for tr in trs:
        p = tr.at(t)
        if p is not None:
            return p
    return None


MELEE_M = 12.5              # farthest attacker seen at a hit on Ryan (Kentro 40/40, Salt Flats 48/48 within this)


def attribute(trs: dict[int, Track], mine: set, me: Pose, t: float, max_m: float = MELEE_M) -> Track | None:
    """The pawn that most likely landed a hit on Ryan at replay time t: the nearest other pawn within melee range."""
    best, bd = None, max_m
    for tr in trs.values():
        if tr.guid in mine:
            continue
        p = tr.at(t)
        if p is None:
            continue
        d = math.dist((me.x, me.y, me.z), (p.x, p.y, p.z)) / 100.0
        if d <= bd:
            best, bd = tr, d
    return best


def attacker_key(tr: Track | None) -> str | None:
    """One key per player (all their pawns) or per AI dino actor."""
    if tr is None:
        return None
    return tr.name if tr.name else f"NPC:{tr.species}#{tr.guid}"


# ---------------------------------------------------------------- camera
@dataclass
class Camera:
    fov_h: float = FOV_H_DEG
    boom: float = BOOM_CM
    lift: float = LIFT_CM
    use_aim: bool = True            # camera yaw = body yaw + aim yaw (else body yaw alone)
    yaw_offset: float = 0.0


def camera_yaw(p: Pose, cam: Camera) -> float:
    return wrap(p.yaw + (p.aim_yaw if cam.use_aim else 0.0) + cam.yaw_offset)


def project(me: Pose, target: tuple[float, float, float], cam: Camera = Camera(), aspect: float = 16 / 9) -> dict | None:
    """Normalised frame position (u, v in 0..1, from the top-left) of a world point, with distance and bearing.
    None when it is behind the camera. Vertical placement is rough (camera pitch is the aim pitch only)."""
    yaw = math.radians(camera_yaw(me, cam))
    pitch = math.radians(-(me.aim_pitch if cam.use_aim else 0.0))
    fx, fy = math.cos(yaw), math.sin(yaw)
    cx, cy, cz = me.x - cam.boom * fx, me.y - cam.boom * fy, me.z + cam.lift
    dx, dy, dz = target[0] - cx, target[1] - cy, target[2] - cz
    fwd = dx * fx + dy * fy
    right = -dx * fy + dy * fx                         # UE is left-handed (X forward, Y right): +yaw turns right
    up = dz
    fwd, up = fwd * math.cos(pitch) + up * math.sin(pitch), -fwd * math.sin(pitch) + up * math.cos(pitch)
    if fwd <= 1.0:
        return None
    th = math.tan(math.radians(cam.fov_h) / 2)
    tv = th / aspect
    u = 0.5 + 0.5 * (right / fwd) / th
    v = 0.5 - 0.5 * (up / fwd) / tv
    dist = math.dist((me.x, me.y, me.z), target)
    return {"u": u, "v": v, "dist": dist, "bearing": math.degrees(math.atan2(right, fwd)), "in_view": 0.0 <= u <= 1.0}
