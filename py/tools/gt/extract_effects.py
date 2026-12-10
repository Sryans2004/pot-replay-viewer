"""Buff / debuff / effect ground truth from Path of Titans .replay files (answer key for the buffs-and-debuffs detector).

Read-only: every replay is copied to a temp folder first and only the copy is parsed (tools/gt/effects_capture.js, which
uses the vendored replay-reader unchanged). Never touches the game.

    python tools/gt/extract_effects.py --out OUT_DIR REPLAY [REPLAY ...]
    python tools/gt/extract_effects.py --out OUT_DIR --fights replay_fights.jsonl --demos "%LOCALAPPDATA%/PathOfTitans/Saved/Demos"
    options: --me NAME (recording player; default = "recordedBy" in Demos/Details/<replay>.json)
             --cache DIR (keep the raw captures as <stem>.json; reused when newer than the replay)

Writes OUT_DIR/effects_events.jsonl, OUT_DIR/loadout.jsonl, OUT_DIR/coverage.json. Field meanings and what is and is
not in the file: tools/gt/EFFECTS_GT.md. Build 0.0.0.53835 (UE 5.7) layout, checked 2026-12-10.

Where each thing comes from (all verified on the 2026.12.09 Amargasaurus / Tyrannosaurus / Allosaurus replays):
  - status meters, EVERY pawn in range: CoreAttributeSet CurrentValue handles 163 Fracture (leg damage), 175 Venom,
    183 Paralysis, 187 Toxin. Identified by which attacker species raises them (Anodontosaurus -> 163, Megalania -> 175,
    Metriacanthosaurus toxin bite -> 187, Miragaia -> 175/183/187) and by their decay (163 ~1/s = Core.LegHealRate,
    183/187 0.01/s = Paralysis/Toxin heal rate, 183 drops to 0 the instant GE_Paralysed lands).
  - bleed: NOT a replicated attribute. Only visible as Health drops between hits (inferred, like replay_decode's DoT).
  - the recorder's own gameplay effects: ability system component fast array ActiveGameplayEffects (owner-only, so only
    for the player who recorded): every buff, debuff, cooldown, subspecies and passive (hide/senses) effect with
    duration, stacks, level and the instigating pawn (EffectContext).
  - the recorder's tag set: ASC GameplayTagCountContainer (owner-only): Debuff.*, Buff.*, Immunity.*, Cooldown.*, InCombat.
  - persistent visual cues, EVERY pawn: ASC MinimalReplicationGameplayCues (GameplayCue.Debuff.Fracture, FracturedFull,
    Paralysis, ParalysisFull, Dazed, Buff.BrightCrest, Berserk, LuckyFeather, ...), add + remove.
  - instant cues, every pawn: RPC NetMulticast_InvokeGameplayCueExecuted_WithParams (Hit.Spit, Hit.Blocked, ...).
  - vocal calls, every pawn: dino property CurrentVocalCall (FName: Threaten, Help, Broadcast, Generic, Extra5..8, ED_*).
  - loadout: species (actor class), skin (SkinDataAsset), growth (CoreAttributeSet 103), max HP (5), gender (PlayerState);
    for the recorder also abilities (ActivatableAbilities GA_*), subspecies, diet and passive effects.
"""
from __future__ import annotations

import argparse
import bisect
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from pottracker.replay_decode import Bits  # noqa: E402

CAPTURE_JS = ROOT / "tools" / "gt" / "effects_capture.js"
ASC = "/Script/PathOfTitans.POTAbilitySystemComponent"
ATTR = "/Script/PathOfTitans.CoreAttributeSet"
PS = "/Game/Blueprints/BP_PlayerState.BP_PlayerState_C"
H_HEALTH, H_MAXHP, H_GROWTH = 3, 5, 103          # build 53835 defaults; other builds: attr_map()
STATUS_ATTR = {163: "Fracture", 175: "Venom", 179: "Mud (Sarcosuchus Muddy Scales)", 183: "Paralysis", 187: "Toxin"}
# replicated attribute name -> status label. Names come from GE ModifiedAttributes (the heal-rate GEs name the meter they
# drain); a handle is tied to a name when the GE's TotalMagnitude equals that handle's CurrentValue change (attr_evidence).
STATUS_NAMES = {"LegDamage": "Fracture", "VenomRate": "Venom", "ParalysisRate": "Paralysis", "ToxinRate": "Toxin"}
DEFAULT_MAP = {"Health": 3, "MaxHealth": 5, "Growth": 103, "LegDamage": 163, "VenomRate": 175, "Mud": 179,
               "ParalysisRate": 183, "ToxinRate": 187, "Wetness": 159, "CurrentBodyFoodAmount": 39}
BLEED_GE = "GE_Bleeding_Default_C"
EPS = 0.0005
HIT_SOURCE_WINDOW = (-1.0, 0.35)    # s around a meter rise in which a hit on the same pawn is taken as its source
DOT_MAX_S = 40.0                    # same rule as replay_decode: HP drops later than this after a hit are not DoT
DOT_HIT_EPS = 0.05
LOCO_CUES = ("GameplayCue.State.", "GameplayCue.AmbientSound.", "GameplayCue.Ability.Flying")
SYSTEM_GE = re.compile(r"^GE_(NewLoco|Growth|Global_|SurvivalDepletion|CarriedItem|DeadBody|TrampleV2|Flying_Active|Gliding_GiveAbility|"
                       r"\w+HealRate|\w+Heal_Default|StaminaRecovery|OxygenRecovery|HealthRecoveryMultiplier|Wetness|"
                       r"Bleeding_Default|Paralysis_Effect_Default|BoneBreak_Effect_Default|HotSpringHeal|ThirstHeal|GrowthInhibition)")
STATUS_GE = re.compile(r"Debuff|Paralysed|Exhaustion|Tenderized|Dazed|Bitten|Enervat|Stunned|Sliced|Puncture|Snarl|Wounded|Deaf", re.I)


def node_exe() -> str:
    n = shutil.which("node")
    if not n:
        raise SystemExit("Node.js not found (needed to decode replays)")
    return n


def capture(replay: Path, cache: Path | None) -> dict:
    if cache:
        c = cache / (replay.stem + ".json")
        if c.is_file() and c.stat().st_mtime >= replay.stat().st_mtime and c.stat().st_mtime >= CAPTURE_JS.stat().st_mtime:
            return json.loads(c.read_text(encoding="utf-8"))
    with tempfile.TemporaryDirectory(prefix="pot_gt_") as tmp:
        copy = Path(tmp) / "copy.replay"
        shutil.copyfile(replay, copy)
        out = Path(tmp) / "cap.json"
        p = subprocess.run([node_exe(), "--max-old-space-size=6000", str(CAPTURE_JS), str(copy), str(out)], capture_output=True,
                           text=True, timeout=1800, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        if p.returncode != 0 or not out.is_file():
            raise RuntimeError(f"capture failed for {replay.name}: {(p.stderr or p.stdout)[-400:]}")
        if cache:
            cache.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(out, cache / (replay.stem + ".json"))
        return json.loads(out.read_text(encoding="utf-8"))


def recorded_by(replay: Path) -> str | None:
    for d in (replay.parent / "Details",):
        p = d / (replay.stem + ".json")
        if p.is_file():
            try:
                return json.loads(p.read_text(encoding="utf-8-sig")).get("recordedBy") or None
            except (OSError, ValueError):
                return None
    return None


# ---------------------------------------------------------------- field decoders
def f32(bits: str) -> float:
    return Bits(bits).f32()


def i32(bits: str) -> int:
    return Bits(bits).i32()


def guid(bits: str) -> int:
    return Bits(bits).intpacked()


def fname(bits: str) -> str | None:
    """FName as replicated: 1 bit hardcoded; hardcoded -> intpacked EName index (0 = None), else FString + int32 number."""
    b = Bits(bits)
    if b.u(1):
        i = b.intpacked()
        return None if i == 0 else f"EName#{i}"
    s = b.fstring()
    if len(bits) - b.i >= 32:
        n = b.i32()
        if n > 0:
            s = f"{s}_{n - 1}"
    return s


def tag_index(bits: str) -> int:
    """FGameplayTag in this replay: 1 flag bit, then the net index intpacked (resolved by NetworkGameplayTagNodeIndex)."""
    b = Bits(bits)
    b.u(1)
    return b.intpacked()


def effect_context(bits: str) -> tuple[int | None, int | None]:
    """(instigator guid, effect causer guid) of an FGameplayEffectContextHandle. Layout seen on build 53835: valid bit,
    8 bits, 8 RepBits (bit0 instigator, bit1 causer), 24 bits, then the guids intpacked."""
    try:
        b = Bits(bits)
        if not b.u(1):
            return None, None
        b.u(8)
        rep = b.u(8)
        b.u(24)
        inst = b.intpacked() if rep & 1 else None
        caus = b.intpacked() if rep & 2 else None
        return inst, caus
    except (IndexError, ValueError):
        return None, None


def tag_count_container(bits: str, n: int) -> tuple[list[int], list[int]] | None:
    """PoT GameplayTagCountContainer delta (owner-only): 1 bit, intpacked count + that many tags REMOVED, intpacked count +
    that many (tag, 1 bit) ADDED. Returns (removed, added) tag indices, or None if it does not consume exactly n bits."""
    try:
        b = Bits(bits)
        b.u(1)
        removed = [tag_index_at(b) for _ in range(b.intpacked())]
        added = []
        for _ in range(b.intpacked()):
            added.append(tag_index_at(b))
            b.u(1)
        return (removed, added) if b.i == n else None
    except (IndexError, ValueError):
        return None


def rep_array(bits: str) -> list[dict[int, str]]:
    """Rep-layout dynamic array as sent in replays: intpacked ArrayNum, then (intpacked index+1, then (intpacked handle+1,
    intpacked bit count, bits)... 0)... 0. Returns one {handle: bits} per element sent."""
    b = Bits(bits)
    out = []
    try:
        b.intpacked()
    except IndexError:
        return out
    while len(bits) - b.i >= 8:
        idx = b.intpacked()
        if idx == 0:
            break
        props = {}
        while True:
            h = b.intpacked()
            if h == 0:
                break
            nb = b.intpacked()
            props[h - 1] = bits[b.i:b.i + nb]
            b.i += nb
        out.append(props)
    return out


def modified_attributes(bits: str, names: dict[int, str]) -> list[tuple[str, float]]:
    """FActiveGameplayEffect.Spec.ModifiedAttributes: [(AttributeName, TotalMagnitude)]."""
    inv = {v: k for k, v in names.items()}
    out = []
    for p in rep_array(bits):
        try:
            nm = Bits(p[inv["AttributeName"]]).fstring() if inv.get("AttributeName") in p else None
        except (IndexError, ValueError, UnicodeDecodeError):
            nm = None
        tot = f32(p[inv["TotalMagnitude"]]) if inv.get("TotalMagnitude") in p and len(p[inv["TotalMagnitude"]]) == 32 else None
        out.append((nm, tot))
    return out


def modifier_magnitudes(bits: str, names: dict[int, str]) -> list[float | None]:
    """FActiveGameplayEffect.Spec.Modifiers: EvaluatedMagnitude per modifier, in GE order."""
    h = {v: k for k, v in names.items()}.get("EvaluatedMagnitude")
    return [f32(p[h]) if h in p and len(p[h]) == 32 else None for p in rep_array(bits)]


def tag_index_at(b: Bits) -> int:
    b.u(1)
    return b.intpacked()


# ---------------------------------------------------------------- extraction
def build_key(cap: dict) -> str:
    h = cap.get("header") or {}
    return f'{h.get("EngineNetworkVersion", cap.get("engine_network_version"))}/{h.get("NetworkVersion", cap.get("network_version"))}/{h.get("NetworkChecksum", "53835?")}'


def attr_evidence(cap: dict) -> Counter:
    """Counter[(attribute name, CurrentValue handle)]: a GE on the recorder changed attribute <name> by TotalMagnitude and the
    same pawn's CoreAttributeSet handle changed by the same amount within 0.6 s."""
    G, GP = cap["groups"], cap["guid_paths"]
    N = {int(k): v for k, v in G.get(ASC, {}).items()}
    out = Counter()
    if not N:
        return out
    last, deltas = {}, defaultdict(list)
    for r in cap["rows"]:
        if r["path"] == ATTR and r["h"] % 2 == 1 and len(r["bits"]) == 32:
            v = f32(r["bits"]); k = (r["guid"], r["h"])
            if k in last and v != last[k]:
                deltas[r["guid"]].append((r["t"], r["h"], v - last[k]))
            last[k] = v
    cur, names = None, {}
    for r in cap["rows"]:
        if r.get("fa") != "ActiveGameplayEffects":
            continue
        if r["h"] == -3:
            cur = (r["guid"], r["ei"]); continue
        if r["h"] < 0:
            continue
        n = N.get(r["h"])
        if n == "ModifiedAttributes" and r["n"] > 16:
            for an, tot in modified_attributes(r["bits"], N):
                if not tot or not an or an in ("Stamina", "Oxygen"):
                    continue
                for t, h, d in deltas.get(cur[0], []):
                    if abs(t - r["t"]) < 0.6 and abs(d - tot) < max(2e-4, abs(tot) * 0.01):
                        out[(an, h)] += 1
    return out


def attr_map(evidence: Counter, handles: set[int]) -> tuple[dict, dict]:
    """Name -> handle for one build from pooled evidence. Paralysis/Toxin heal at the same rate, so they are told apart by
    their offset from VenomRate (+8 / +12 on build 53835, checked by GE_Paralysed and Metriacanthosaurus toxin there);
    Mud has no GE on the recorder and is VenomRate + 4 (Sarcosuchus +0.02 per 0.15 s to 1.0 on 53835)."""
    m, how = {"Health": 3, "MaxHealth": 5}, {"Health": "fixed", "MaxHealth": "fixed"}
    by = defaultdict(Counter)
    for (an, h), c in evidence.items():
        by[an][h] += c
    for an in ("Growth", "LegDamage", "VenomRate", "Wetness", "CurrentBodyFoodAmount"):
        top = by[an].most_common(2)
        if top and top[0][1] >= 3 and (len(top) == 1 or top[0][1] >= 2 * top[1][1]):
            m[an], how[an] = top[0][0], f"evidence {top[0][1]}"
    v = m.get("VenomRate")
    if v is None and m.get("LegDamage") is not None and m["LegDamage"] + 12 in handles:
        v = m["VenomRate"] = m["LegDamage"] + 12; how["VenomRate"] = "offset LegDamage+12"
    if v is not None:
        for an, off in (("Mud", 4), ("ParalysisRate", 8), ("ToxinRate", 12)):
            if v + off in handles:
                m[an], how[an] = v + off, f"offset VenomRate+{off} (paralysis/toxin evidence {dict(by[an])})" if an != "Mud" else "offset VenomRate+4"
    return m, how


def species_of(path: str) -> str:
    return path.split("/")[3]


def extract(cap: dict, replay_name: str, me: str | None, amap: dict | None = None) -> tuple[list[dict], list[dict], dict]:
    amap = amap or DEFAULT_MAP
    H_HEALTH, H_MAXHP, H_GROWTH = amap.get("Health", 3), amap.get("MaxHealth", 5), amap.get("Growth", -99)
    STATUS_ATTR = {amap[k]: (STATUS_NAMES.get(k) or "Mud (Sarcosuchus Muddy Scales)") for k in ("LegDamage", "VenomRate", "Mud", "ParalysisRate", "ToxinRate") if k in amap}
    G, T, GP = cap["groups"], {int(k): v for k, v in cap["tags"].items()}, cap["guid_paths"]
    _ITEM_FIELDS.clear()
    _BLEED.clear()
    asc_names = {int(k): v for k, v in G.get(ASC, {}).items()}
    rows = cap["rows"]

    actors: dict[int, dict] = {}
    ps_info: dict[int, dict] = defaultdict(dict)
    for r in rows:
        p, h, g = r["path"], r["h"], r["guid"]
        if p.startswith("/Game/Dinosaur/"):
            a = actors.setdefault(g, {"guid": g, "species": species_of(p), "first": r["t"], "last": r["t"]})
            a["last"] = r["t"]
            if h < 0:
                continue
            n = G[p].get(str(h))
            try:
                if n == "ReplayPlayerName":
                    a["player"] = Bits(r["bits"]).fstring()
                elif n == "CharacterName":
                    a["name"] = Bits(r["bits"]).fstring()
                elif n == "PrimaryAssetName":
                    v = fname(r["bits"])
                    if v and v.startswith("SA_"):
                        a["skin"] = v
                elif n == "PlayerState":
                    a["ps"] = guid(r["bits"])
            except (IndexError, ValueError):
                pass
        elif p == PS and h >= 0:
            n = G[p].get(str(h))
            try:
                if n == "PlayerNamePrivate":
                    ps_info[g]["player"] = Bits(r["bits"]).fstring()
                elif n == "bDinosaurGender":
                    ps_info[g]["female"] = r["bits"][:1] == "1"
            except (IndexError, ValueError):
                pass
    mine = {g for g, a in actors.items() if me and a.get("player") == me}

    def who(g):
        a = actors.get(g)
        if not a:
            return {"actor_guid": g, "role": None, "species": None, "player": None}
        return {"actor_guid": g, "role": "recorder" if g in mine else ("player" if a.get("player") else "npc"),
                "species": a["species"], "player": a.get("player")}

    def src(g):
        if g is None:
            return {"source_guid": None, "source_species": None, "source_player": None}
        a = actors.get(g) or {}
        return {"source_guid": g, "source_species": a.get("species"), "source_player": a.get("player")}

    # hits per victim (for source attribution) and health series
    hits: dict[int, list[tuple[float, int | None]]] = defaultdict(list)
    rec: dict[int, dict] = defaultdict(dict)
    health: dict[int, list[tuple[float, float]]] = defaultdict(list)
    attr_series: dict[tuple[int, int], list[tuple[float, float]]] = defaultdict(list)
    growth: dict[int, list[float]] = defaultdict(list)
    maxhp: dict[int, float] = {}
    for r in rows:
        p, h, g = r["path"], r["h"], r["guid"]
        if h < 0:
            continue
        if p.startswith("/Game/Dinosaur/"):
            n = G[p].get(str(h))
            if n == "PawnInstigator":
                rec[g]["inst"] = guid(r["bits"])
            elif n == "DamageCauser":
                rec[g]["caus"] = guid(r["bits"])
            elif n == "Timestamp" and h < 300:
                hits[g].append((r["t"], rec[g].get("inst") or rec[g].get("caus")))
        elif p == ATTR and h % 2 == 1:
            v = f32(r["bits"])
            if h == H_HEALTH:
                health[g].append((r["t"], v))
            elif h == H_MAXHP:
                maxhp[g] = v
            elif h == H_GROWTH:
                growth[g].append(v)
            elif h in STATUS_ATTR:
                attr_series[(g, h)].append((r["t"], v))

    def hit_source(g, t):
        lst = hits.get(g, [])
        ts = [x[0] for x in lst]
        i = bisect.bisect_right(ts, t + HIT_SOURCE_WINDOW[1]) - 1
        while i >= 0 and lst[i][0] >= t + HIT_SOURCE_WINDOW[0]:
            if lst[i][1] and lst[i][1] != g:
                return lst[i][1]
            i -= 1
        return None

    ev: list[dict] = []

    def emit(t, g, effect, kind, phase, channel, magnitude=None, value=None, source=None, **extra):
        row = {"replay": replay_name, "t_seconds": round(t, 3), **who(g), "effect": effect, "kind": kind, "phase": phase,
               "magnitude": None if magnitude is None else round(magnitude, 4), "value": None if value is None else round(value, 4),
               **src(source), "channel": channel}
        row.update(extra)
        ev.append(row)

    # 1. status meters (every pawn)
    for (g, h), ser in attr_series.items():
        name = STATUS_ATTR[h]
        prev = 0.0
        first_t = actors.get(g, {}).get("first")
        for t, v in ser:
            if v > prev + 0.005:
                phase = "applied" if prev <= EPS else "tick"
                at_entry = prev <= EPS and first_t is not None and t - first_t < 0.05
                emit(t, g, name, "status", phase, f"CoreAttributeSet.{_attr_label(amap, h)}", magnitude=v - prev, value=v,
                     source=None if at_entry else hit_source(g, t), in_range_start=at_entry)
            elif v <= EPS < prev:
                emit(t, g, name, "status", "removed", f"CoreAttributeSet.{_attr_label(amap, h)}", value=0.0)
            prev = v

    # 2. inferred bleed: HP drops between hits (replay_decode DoT rule)
    for g, ser in health.items():
        hl = hits.get(g, [])
        hts = [x[0] for x in hl]
        prev_v = None
        used_first = set()
        for t, v in ser:
            if prev_v is not None and v < prev_v - 0.01:
                i = bisect.bisect_right(hts, t + DOT_HIT_EPS) - 1
                if i >= 0 and abs(hts[i] - t) > DOT_HIT_EPS and t - hts[i] <= DOT_MAX_S:
                    if i in used_first:
                        emit(t, g, "Bleed (inferred from HP drop)", "status", "tick", "CoreAttributeSet.h3 drop between hits",
                             magnitude=prev_v - v, value=v, source=hl[i][1], inferred=True)
                    else:
                        used_first.add(i)          # first drop after a hit is the hit itself landing late
            prev_v = v

    # 3. recorder's ActiveGameplayEffects, 4. tag container, 5. cues, 6. RPC cues
    items: dict[tuple[int, int], dict] = {}
    cue_items: dict[tuple[int, int], str] = {}
    spawn_t: dict[int, list[float]] = defaultdict(list)
    abilities: dict[int, dict[int, str]] = defaultdict(dict)
    ge_counts = Counter()
    gtcc_bad = 0
    cur = None
    cur_rpc = None
    for r in rows:
        p, h, g, t = r["path"], r["h"], r["guid"], r["t"]
        fa = r.get("fa")
        if fa:
            if h == -3:
                cur = {"t": t, "g": g, "ei": r["ei"], "fa": fa, "f": {}}
                _flush_item = cur
                continue
            if h == -2:
                key = (g, r["ei"])
                _ITEM_FIELDS.pop(key, None)
                if fa == "ActiveGameplayEffects" and key in items:
                    it = items.pop(key)
                    _emit_ge(emit, it, t, "removed")
                elif fa == "MinimalReplicationGameplayCues" and key in cue_items:
                    tg = cue_items.pop(key)
                    if not tg.startswith(LOCO_CUES):
                        emit(t, g, tg, _cue_kind(tg), "removed", "ASC.MinimalReplicationGameplayCues")
                elif fa == "ActivatableAbilities":
                    abilities[g].pop(r["ei"], None)
                continue
            if cur is None:
                continue
            name = asc_names.get(h)
            cur["f"][name] = r
            if fa == "ActiveGameplayEffects" and name == "StartServerWorldTime":
                _ge_item(cur, items, GP, emit, spawn_t, ge_counts, actors, asc_names)
            elif fa == "MinimalReplicationGameplayCues" and name == "Parameters":
                tr = cur["f"].get("GameplayCueTag")
                if tr:
                    tg = T.get(tag_index(tr["bits"]), f"tag#{tag_index(tr['bits'])}")
                    key = (g, cur["ei"])
                    if cue_items.get(key) != tg:
                        cue_items[key] = tg
                        if not tg.startswith(LOCO_CUES):
                            emit(t, g, tg, _cue_kind(tg), "applied", "ASC.MinimalReplicationGameplayCues")
            elif fa == "ActivatableAbilities" and name == "Ability":
                v = GP.get(str(guid(r["bits"])))
                if v:
                    abilities[g][cur["ei"]] = v
            continue
        if p.endswith("#GameplayTagCountContainer"):
            dec = tag_count_container(r["bits"], r["n"])
            if dec is None:
                gtcc_bad += 1
                continue
            removed, added = dec
            for phase, lst in (("removed", removed), ("applied", added)):
                for ti in lst:
                    tg = T.get(ti, f"tag#{ti}")
                    k = _tag_kind(tg)
                    if k:
                        emit(t, g, tg, k, phase, "ASC.GameplayTagCountContainer")
            continue
        if r.get("rpc") == "NetMulticast_InvokeGameplayCueExecuted_WithParams" and h == 0:
            tg = T.get(tag_index(r["bits"]), "?")
            if not tg.startswith(LOCO_CUES):
                emit(t, g, tg, _cue_kind(tg), "tick", "RPC.InvokeGameplayCueExecuted")
            continue
        if p.startswith("/Game/Dinosaur/") and h >= 0 and G[p].get(str(h)) == "CurrentVocalCall":
            v = fname(r["bits"])
            k = "emote" if v and v.startswith("ED_") else "call"
            emit(t, g, v or "None", k, "applied" if v else "removed", "Pawn.CurrentVocalCall")

    # loadout
    load = []
    for g, a in sorted(actors.items()):
        if not a.get("player") and not growth.get(g) and g not in maxhp:
            continue
        gr = growth.get(g, [])
        psi = ps_info.get(a.get("ps"), {})
        row = {"replay": replay_name, "actor_guid": g, "role": "recorder" if g in mine else ("player" if a.get("player") else "npc"),
               "player": a.get("player"), "character_name": a.get("name"), "species": a["species"], "skin": a.get("skin"),
               "gender_flag": (psi.get("female", False) if a.get("ps") in ps_info else None), "growth_first": round(gr[0], 4) if gr else None,
               "growth_last": round(gr[-1], 4) if gr else None, "max_hp_last": round(maxhp[g], 1) if g in maxhp else None,
               "first_seen": round(a["first"], 3), "last_seen": round(a["last"], 3),
               "subspecies": None, "diet": None, "passives": None, "abilities": None, "hides_senses_note":
                   "not replicated for other players (owner-only ability system data)" if g not in mine else None}
        if g in mine:
            ges = sorted({e["effect"] for e in ev if e["actor_guid"] == g and e["kind"] == "loadout"})
            row["subspecies"] = [x for x in ges if "Subspecies" in x] or None
            row["diet"] = [x for x in ges if "Diet" in x] or None
            row["passives"] = [x for x in ges if "Subspecies" not in x and "Diet" not in x] or None
            row["abilities"] = sorted(set(abilities.get(_asc_owner(g), {}).values()) | set(abilities.get(g, {}).values())) or None
        load.append(row)

    if BLEED_GE in GP.values():      # the recorder's bleed is exact (GE_Bleeding_Default), drop its HP-drop guesses
        ev[:] = [e for e in ev if not (e.get("inferred") and e["actor_guid"] in mine)]
    ev.sort(key=lambda e: (e["t_seconds"], e["actor_guid"] or 0))
    cov = {"replay": replay_name, "recorder": me, "recorder_guids": sorted(mine), "errors": cap.get("errors"),
           "asc_field_errors": cap.get("stats", {}).get("ascFieldErrors"), "gtcc_undecoded": gtcc_bad,
           "events_by_kind": Counter(e["kind"] for e in ev), "events_by_channel": Counter(e["channel"] for e in ev),
           "effects": Counter(f'{e["kind"]}|{e["effect"]}|{e["role"]}' for e in ev if e["phase"] != "removed"),
           "recorder_ge_classes": ge_counts,
           "ge_source_resolved": [sum(1 for e in ev if e["channel"] == "ASC.ActiveGameplayEffects" and e["source_guid"] in actors),
                                  sum(1 for e in ev if e["channel"] == "ASC.ActiveGameplayEffects" and e["source_guid"] is not None)]}
    return ev, load, cov


def _attr_label(amap, h):
    for k, v in amap.items():
        if v == h:
            return k
    return f"h{h}"


def _asc_owner(g):
    return g


def _cue_kind(tg: str) -> str:
    if ".Debuff." in tg or ".Hit.Spit" in tg:
        return "status"
    if ".Buff." in tg:
        return "ability_buff"
    return "cue"


def _tag_kind(tg: str) -> str | None:
    if tg.startswith(("Debuff.", "Immunity.")):
        return "status"
    if tg.startswith("Buff."):
        return "ability_buff"
    if tg.startswith("Cooldown."):
        return "cooldown"
    if tg == "InCombat":
        return "combat_state"
    if tg.startswith("Ability."):
        return "ability_buff"
    return None


def _ge_kind(name: str, t: float, spawns: list[float], duration: float | None) -> str:
    if SYSTEM_GE.match(name):
        return "system"
    if "Cooldown" in name or name.endswith("_CD_C"):
        return "cooldown"
    if name == "GE_InCombat_C":
        return "combat_state"
    if STATUS_GE.search(name):
        return "status"
    if ("Subspecies" in name or "Diet" in name) or (duration is not None and duration < 0 and any(abs(t - s) < 1.0 for s in spawns)
                                                   and not re.search(r"Available|Grant|GiveAbility|Clamp|Wait|Ready|_CD|BuffUI", name)):
        return "loadout"
    return "ability_buff"


_ITEM_FIELDS: dict = {}
_BLEED: dict = {}


def _bleed_exact(emit, g, t, rate, inst):
    """Recorder only: GE_Bleeding_Default's modifier is -BleedingRate x Period on Health, so the live bleed rate (HP/s) is
    exact. Emitted: applied (0 -> >0), tick on each increase (a new bleed landing; magnitude = added HP/s), removed (-> 0)."""
    prev = _BLEED.get(g, 0.0)
    rate = max(0.0, rate)
    if rate > 1e-6 and prev <= 1e-6:
        emit(t, g, "Bleed", "status", "applied", "ASC.GE_Bleeding_Default", magnitude=rate, value=rate, source=inst if inst != g else None)
    elif rate > prev + 1e-4:
        emit(t, g, "Bleed", "status", "tick", "ASC.GE_Bleeding_Default", magnitude=rate - prev, value=rate, source=inst if inst != g else None)
    elif rate <= 1e-6 < prev:
        emit(t, g, "Bleed", "status", "removed", "ASC.GE_Bleeding_Default", value=0.0)
    _BLEED[g] = rate


def _ge_item(cur, items, GP, emit, spawn_t, ge_counts, actors, names=None):
    key0 = (cur["g"], cur["ei"])
    f = dict(_ITEM_FIELDS.get(key0, {}))     # an update only carries the changed properties
    if "Def" in cur["f"] and "Def" in f and cur["f"]["Def"]["bits"] != f["Def"]["bits"]:
        f = {}
    f.update(cur["f"])
    _ITEM_FIELDS[key0] = f
    if "Def" not in f:
        return
    mods, attrs = None, None
    try:
        if names and "Modifiers" in f:
            mods = [round(x, 6) if x is not None else None for x in modifier_magnitudes(f["Modifiers"]["bits"], names)] or None
        if names and "ModifiedAttributes" in f:
            attrs = [[n, round(v, 6) if v is not None else None] for n, v in modified_attributes(f["ModifiedAttributes"]["bits"], names)] or None
    except (IndexError, ValueError, KeyError, UnicodeDecodeError):
        pass
    period = f32(f["Period"]["bits"]) if "Period" in f else None
    if names and "Def" in f and GP.get(str(guid(f["Def"]["bits"]))) == BLEED_GE and mods and mods[0] is not None and period:
        _bleed_exact(emit, cur["g"], cur["t"], -mods[0] / period, effect_context(f["EffectContext"]["bits"])[0] if "EffectContext" in f else None)
    name = GP.get(str(guid(f["Def"]["bits"]))) or f"guid#{guid(f['Def']['bits'])}"
    g, key, t = cur["g"], (cur["g"], cur["ei"]), cur["t"]
    dur = f32(f["Duration"]["bits"]) if "Duration" in f else None
    stack = i32(f["StackCount"]["bits"]) if "StackCount" in f else None
    level = f32(f["Level"]["bits"]) if "Level" in f else None
    inst, caus = effect_context(f["EffectContext"]["bits"]) if "EffectContext" in f else (None, None)
    if name == "GE_Growth_Default_C" and key not in items:
        spawn_t[g].append(t)
    old = items.get(key)
    it = {"g": g, "name": name, "dur": dur, "stack": stack, "level": level, "inst": inst, "caus": caus,
          "kind": _ge_kind(name, t, spawn_t[g], dur), "t0": t, "mods": mods, "attrs": attrs, "period": period}
    if old and old["name"] == name:
        if (stack != old["stack"] or mods != old.get("mods")) and it["kind"] != "system":
            emit(t, g, name, it["kind"], "update", "ASC.ActiveGameplayEffects", magnitude=stack, value=level,
                 source=inst if inst != g else None, duration=dur, stacks=stack, level=level, modifiers=mods,
                 modified_attributes=attrs, period=period)
        it["kind"], it["t0"] = old["kind"], old["t0"]
        items[key] = it
        return
    if old:
        _emit_ge(emit, old, t, "removed")
    items[key] = it
    ge_counts[it["kind"]] += 1
    _emit_ge(emit, it, t, "applied")


def _emit_ge(emit, it, t, phase):
    if it["kind"] == "system":
        return
    emit(t, it["g"], it["name"], it["kind"], phase, "ASC.ActiveGameplayEffects", magnitude=it["stack"], value=it["level"],
         source=it["inst"] if it["inst"] != it["g"] else None, duration=it["dur"], stacks=it["stack"], level=it["level"],
         **({"modifiers": it.get("mods"), "modified_attributes": it.get("attrs"), "period": it.get("period")} if phase != "removed" else {}))


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("replays", nargs="*", type=Path)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--fights", type=Path, help="replay_fights.jsonl: add every replay it names (found under --demos)")
    ap.add_argument("--demos", type=Path)
    ap.add_argument("--me")
    ap.add_argument("--cache", type=Path)
    ap.add_argument("--captures", type=Path, help="folder of <stem>.json(.gz) captures: resumable bulk mode (see bulk())")
    ap.add_argument("--suffix", default="_all")
    a = ap.parse_args(argv)
    if a.captures:
        return bulk(a.captures, a.out, a.me or "", a.suffix)
    reps = list(a.replays)
    if a.fights:
        names = sorted({json.loads(l)["replay"] for l in a.fights.read_text(encoding="utf-8").splitlines() if l.strip()})
        for n in names:
            p = (a.demos or Path(".")) / n
            if p.is_file() and p not in reps:
                reps.append(p)
            elif not p.is_file():
                print(f"missing: {p}", file=sys.stderr)
    a.out.mkdir(parents=True, exist_ok=True)
    all_ev, all_load, covs = [], [], []
    for rp in reps:
        me = a.me or recorded_by(rp)
        cap = capture(rp, a.cache)
        ev, load, cov = extract(cap, rp.name, me)
        all_ev += ev
        all_load += load
        covs.append(cov)
        print(f"{rp.name}: {len(ev)} events, {len(load)} pawns, recorder={me}", file=sys.stderr)
    with open(a.out / "effects_events.jsonl", "w", encoding="utf-8") as f:
        for e in all_ev:
            f.write(json.dumps(e) + "\n")
    with open(a.out / "loadout.jsonl", "w", encoding="utf-8") as f:
        for e in all_load:
            f.write(json.dumps(e) + "\n")
    (a.out / "coverage.json").write_text(json.dumps(covs, indent=1), encoding="utf-8")


def _load(p: Path) -> dict:
    import gzip
    with (gzip.open(p, "rt", encoding="utf-8") if p.suffix == ".gz" else open(p, encoding="utf-8")) as f:
        return json.load(f)


def bulk(capdir: Path, out: Path, me: str, suffix: str = "_all"):
    """Resumable: pass 1 writes OUT/attr_evidence.jsonl (one line per capture); attribute maps are pooled per build
    (EngineNetworkVersion/NetworkVersion/NetworkChecksum) into OUT/attr_maps.json; pass 2 appends each replay's rows to
    effects_events<suffix>.jsonl, loadout<suffix>.jsonl, coverage<suffix>.jsonl and its name to progress<suffix>.txt.
    Re-running skips what is listed. Delete progress<suffix>.txt and the three files to redo pass 2 from scratch."""
    out.mkdir(parents=True, exist_ok=True)
    caps = sorted(p for p in capdir.iterdir() if p.name.endswith((".json", ".json.gz")))
    evf = out / "attr_evidence.jsonl"
    seen = {json.loads(l)["stem"] for l in evf.read_text().splitlines()} if evf.exists() else set()
    with open(evf, "a") as f:
        for p in caps:
            stem = p.name.split(".json")[0]
            if stem in seen:
                continue
            cap = _load(p)
            hs = sorted(int(k) for k, v in cap["groups"].get(ATTR, {}).items() if v == "CurrentValue")
            f.write(json.dumps({"stem": stem, "build": build_key(cap), "handles": hs,
                                "ev": [[a, h, c] for (a, h), c in attr_evidence(cap).items()]}) + "\n"); f.flush()
            print(f"evidence {stem}", file=sys.stderr)
    pooled, handles, reps = defaultdict(Counter), defaultdict(set), Counter()
    stem_build = {}
    for l in evf.read_text().splitlines():
        d = json.loads(l); stem_build[d["stem"]] = d["build"]; reps[d["build"]] += 1
        handles[d["build"]] |= set(d["handles"])
        for a, h, c in d["ev"]:
            pooled[d["build"]][(a, h)] += c
    maps = {}
    for b in pooled.keys() | handles.keys():
        m, how = attr_map(pooled[b], handles[b])
        maps[b] = {"replays": reps[b], "map": m, "how": how, "handles": sorted(handles[b])}
    (out / "attr_maps.json").write_text(json.dumps(maps, indent=1))
    prog = out / f"progress{suffix}.txt"
    done = set(prog.read_text().splitlines()) if prog.exists() else set()
    for p in caps:
        stem = p.name.split(".json")[0]
        if stem in done:
            continue
        cap = _load(p)
        name = stem + ".replay"
        try:
            ev, load, cov = extract(cap, name, me, maps.get(stem_build.get(stem), {}).get("map"))
        except Exception as e:      # keep going; the failure is listed in coverage
            ev, load, cov = [], [], {"replay": name, "extract_error": repr(e)[:300]}
        cov["build"] = stem_build.get(stem)
        with open(out / f"effects_events{suffix}.jsonl", "a") as f:
            f.writelines(json.dumps(e) + "\n" for e in ev)
        with open(out / f"loadout{suffix}.jsonl", "a") as f:
            f.writelines(json.dumps(e) + "\n" for e in load)
        with open(out / f"coverage{suffix}.jsonl", "a") as f:
            f.write(json.dumps(cov) + "\n")
        with open(prog, "a") as f:
            f.write(stem + "\n")
        print(f"{name}: {len(ev)} events", file=sys.stderr)


if __name__ == "__main__":
    main()
