"""
《免疫星轨 Immuno-Rail》v2.0 Python 无头战斗仿真引擎 (Headless Combat Simulator)
与网页端 web/engine.js 保持 100% 规则、配置表与 Mulberry32 随机序列对齐！
支持：
1. 三幕主线战役 (campaigns.json) 与 9 种模拟内稳态肉鸽祝福 (blessings.json)
2. Boss 两阶段转换 + 免疫记忆觉醒
3. 战报指令流确定性回放 (replay_action_tape) —— 实现客户端 JS vs 服务端 Python 跨端一致性验算
4. QA Chaos 故障注入开关 —— 验证自动化断言能否 100% 捕获注入缺陷
"""
from __future__ import annotations

import json
import math
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple


DATA_DIR = Path(__file__).resolve().parent.parent / "data"


def load_game_configs(data_dir: Path = DATA_DIR) -> Dict[str, Any]:
    return {
        "constants": json.loads((data_dir / "constants.json").read_text(encoding="utf-8")),
        "buffs": json.loads((data_dir / "buffs.json").read_text(encoding="utf-8")),
        "skills": json.loads((data_dir / "skills.json").read_text(encoding="utf-8")),
        "units": json.loads((data_dir / "units.json").read_text(encoding="utf-8")),
        "blessings": json.loads((data_dir / "blessings.json").read_text(encoding="utf-8")),
        "campaigns": json.loads((data_dir / "campaigns.json").read_text(encoding="utf-8")),
        "expedition": json.loads((data_dir / "expedition.json").read_text(encoding="utf-8")),
    }


def _imul32(a: int, b: int) -> int:
    res = (a * b) & 0xFFFFFFFF
    return res - 0x100000000 if res & 0x80000000 else res


def round_half_up(x: float) -> int:
    """与前端 JS Math.round() 对齐的常规四舍五入（floor(x + 0.5)），规避 Python 内置 round() 银行家舍入在 .5 边界差 1 点的问题"""
    return int(math.floor(x + 0.5))


class SeededRNG:
    def __init__(self, seed: int = 20280101):
        self.initial_seed = (int(seed) & 0xFFFFFFFF) or 20280101
        self.state = self.initial_seed
        self.calls = 0

    def next(self) -> float:
        self.calls += 1
        self.state = (self.state + 0x6D2B79F5) & 0xFFFFFFFF
        t = self.state
        t = _imul32(t ^ (t >> 15), t | 1) & 0xFFFFFFFF
        t = (t ^ ((t + (_imul32(t ^ (t >> 7), t | 61) & 0xFFFFFFFF)) & 0xFFFFFFFF)) & 0xFFFFFFFF
        return ((t ^ (t >> 14)) & 0xFFFFFFFF) / 4294967296.0

    def choice(self, items: List[Any]) -> Any:
        if not items:
            return None
        idx = int(self.next() * len(items))
        return items[min(idx, len(items) - 1)]


@dataclass
class BuffInstance:
    id: str
    name: str
    type: str
    category: str
    stacks: int
    duration: int
    source_atk: float
    source_team: str = "enemy"


@dataclass
class Unit:
    id: str
    name: str
    team: str
    slot: int
    element: str
    max_hp: int
    hp: int
    base_atk: float
    base_def: float
    base_spd: float
    crit_rate: float
    crit_dmg: float
    max_energy: int = 0
    energy: int = 0
    max_toughness: int = 0
    toughness: int = 0
    weaknesses: List[str] = field(default_factory=list)
    skills: Dict[str, str] = field(default_factory=dict)
    pattern: List[str] = field(default_factory=list)
    phase2_pattern: Optional[List[str]] = None
    pattern_index: int = 0
    charging_skill: Optional[str] = None
    enrage_hp_threshold: Optional[float] = None
    half_hp_triggered: bool = False
    enraged: bool = False
    shield: int = 0
    shield_duration: int = 0
    alive: bool = True
    buffs: List[BuffInstance] = field(default_factory=list)
    av: float = 0.0


class SimCombatEngine:
    def __init__(
        self,
        configs: Optional[Dict[str, Any]] = None,
        seed: int = 20280101,
        chapter_id: Optional[str] = None,
        blessings: Optional[List[str]] = None,
        techniques: Optional[List[str]] = None,
        light_cones: Optional[Dict[str, str]] = None,
        enemy_atk_mult: float = 1.0,
        enemy_hp_mult: float = 1.0,
        chaos_flags: Optional[Dict[str, bool]] = None,
    ):
        cfg = configs if configs is not None else load_game_configs()
        self.constants = cfg["constants"]
        self.buff_defs = cfg["buffs"]
        self.skill_defs = cfg["skills"]
        self.unit_templates = cfg["units"]
        self.blessings_catalog = cfg.get("blessings", [])
        self.campaigns = cfg.get("campaigns", {})
        self.expedition = cfg.get("expedition", {})
        self.enemy_atk_mult = enemy_atk_mult
        self.enemy_hp_mult = enemy_hp_mult
        self.chaos_flags = {
            "negativeShieldOverflow": False,
            "disableSpClamp": False,
            "zombieDotAction": False,
        }
        if chaos_flags:
            self.chaos_flags.update(chaos_flags)
        self.reset(
            seed=seed,
            chapter_id=chapter_id,
            blessings=blessings or [],
            techniques=techniques or [],
            light_cones=light_cones or {},
        )

    def has_blessing(self, bid: str) -> bool:
        return bid in self.active_blessings

    def reset(
        self,
        seed: int = 20280101,
        chapter_id: Optional[str] = None,
        blessings: Optional[List[str]] = None,
        techniques: Optional[List[str]] = None,
        light_cones: Optional[Dict[str, str]] = None,
    ) -> None:
        self.seed = int(seed) & 0xFFFFFFFF
        self.chapter_id = chapter_id
        self.active_blessings: List[str] = list(blessings) if blessings is not None else []
        self.active_techniques: List[str] = list(techniques) if techniques is not None else []
        self.equipped_light_cones: Dict[str, str] = dict(light_cones) if light_cones is not None else {}
        self.rng = SeededRNG(self.seed)
        self.turn_count = 0
        self.total_elapsed_av = 0.0
        self.sp = int(self.constants["initial_sp"])
        self.status = "running"
        self.current_actor: Optional[Unit] = None
        self.awaiting_player_input = False
        self.logs: List[Tuple[int, str, str]] = []
        self.invariant_violations: List[str] = []

        self.metrics: Dict[str, int] = {
            "total_damage_allies": 0,
            "total_damage_enemies": 0,
            "total_heals": 0,
            "total_shields": 0,
            "breaks": 0,
            "charge_interrupts": 0,
            "followups": 0,
            "counters": 0,
            "ults": 0,
            "dot_kills": 0,
            "stun_skips": 0,
            "av_recalcs": 0,
            "max_chain_depth": 0,
            "boss_phase2": 0,
        }

        self.allies = [
            self._build_unit(tpl, "ally", idx)
            for idx, tpl in enumerate(self.unit_templates["allies"])
        ]

        enemy_tpls = self.unit_templates["enemies"]
        if chapter_id and self.campaigns and "enemy_catalog" in self.unit_templates:
            chap = next((c for c in self.campaigns.get("chapters", []) if c["id"] == chapter_id), None)
            if chap:
                catalog = self.unit_templates["enemy_catalog"]
                enemy_tpls = [catalog[eid] for eid in chap["enemy_ids"] if eid in catalog]

        seen: Dict[str, int] = {}
        self.enemies: List[Unit] = []
        for idx, tpl in enumerate(enemy_tpls):
            copy = dict(tpl)
            seen[copy["id"]] = seen.get(copy["id"], 0) + 1
            if seen[copy["id"]] > 1:
                copy["id"] = f"{copy['id']}_{seen[copy['id']]}"
                copy["name"] = f"{copy['name']} {seen[copy['id']]}"
            self.enemies.append(self._build_unit(copy, "enemy", idx))

        self.units = self.allies + self.enemies

        # Apply Light Cones
        lcs = {x["id"]: x for x in self.expedition.get("light_cones", [])}
        for ally in self.allies:
            lc_id = self.equipped_light_cones.get(ally.id)
            if lc_id and lc_id in lcs:
                lc = lcs[lc_id]
                if lc.get("atk_bonus_pct"):
                    ally.base_atk = round_half_up(ally.base_atk * (1.0 + float(lc["atk_bonus_pct"])))
                if lc.get("def_bonus_pct"):
                    ally.base_def = round_half_up(ally.base_def * (1.0 + float(lc["def_bonus_pct"])))
                if lc.get("hp_bonus_pct"):
                    ally.max_hp = round_half_up(ally.max_hp * (1.0 + float(lc["hp_bonus_pct"])))
                    ally.hp = ally.max_hp
                if lc.get("spd_bonus_flat"):
                    ally.base_spd += float(lc["spd_bonus_flat"])
                if lc.get("crit_rate_bonus"):
                    ally.crit_rate += float(lc["crit_rate_bonus"])
                if lc.get("crit_dmg_bonus"):
                    ally.crit_dmg += float(lc["crit_dmg_bonus"])
                ally.av = self.constants["action_gauge_distance"] / self.get_eff_spd(ally)

        if self.has_blessing("chemotaxis_surge"):
            for a in self.allies:
                a.base_spd = round(a.base_spd * 1.14, 2)
                a.av = (self.constants["action_gauge_distance"] / self.get_eff_spd(a)) * 0.80

        self._apply_pre_battle_techniques()

    def _apply_pre_battle_techniques(self) -> None:
        for tid in self.active_techniques:
            if tid == "tech_cd8":
                tk = self.get_unit("t_killer")
                for e in self.get_alive("enemy"):
                    if e.max_toughness > 0:
                        e.toughness = max(5, e.toughness - 20)
                    self.apply_buff(e, "cytolysis_dot", tk, duration=2, stacks=1)
            elif tid == "tech_nk":
                nk = self.get_unit("nk_cell")
                for a in self.allies:
                    self.apply_buff(a, "spd_up", nk, duration=2, stacks=1)
                if nk:
                    self.add_energy(nk, 35)
            elif tid == "tech_m1":
                mac = self.get_unit("macrophage")
                for a in self.allies:
                    self.grant_shield(a, 260, 2)
                if mac:
                    self.apply_buff(mac, "counter_stance", mac, duration=2, stacks=1)
            elif tid == "tech_igg":
                self.sp = min(int(self.constants["max_sp"]), self.sp + 2)
                for a in self.allies:
                    self.advance_action(a, 0.18)

    def _build_unit(self, tpl: Dict[str, Any], team: str, slot: int) -> Unit:
        max_hp = round_half_up(tpl["max_hp"] * (self.enemy_hp_mult if team == "enemy" else 1.0))
        base_atk = float(tpl["atk"] * (self.enemy_atk_mult if team == "enemy" else 1.0))
        unit = Unit(
            id=tpl["id"],
            name=tpl["name"],
            team=team,
            slot=slot,
            element=tpl["element"],
            max_hp=max_hp,
            hp=max_hp,
            base_atk=base_atk,
            base_def=float(tpl["def"]),
            base_spd=float(tpl["spd"]),
            crit_rate=float(tpl.get("crit_rate", 0.1)),
            crit_dmg=float(tpl.get("crit_dmg", 1.5)),
            max_energy=int(tpl.get("max_energy", 0)),
            energy=int(tpl.get("init_energy", 0)),
            max_toughness=int(tpl.get("max_toughness", 0)),
            toughness=int(tpl.get("max_toughness", 0)),
            weaknesses=list(tpl.get("weaknesses", [])),
            skills=dict(tpl.get("skills", {})),
            pattern=list(tpl.get("pattern", [])),
            phase2_pattern=list(tpl["phase2_pattern"]) if tpl.get("phase2_pattern") else None,
            enrage_hp_threshold=tpl.get("enrage_hp_threshold"),
        )
        unit.av = self.constants["action_gauge_distance"] / self.get_eff_spd(unit)
        return unit

    def get_unit(self, unit_id: str) -> Optional[Unit]:
        return next((u for u in self.units if u.id == unit_id), None)

    def get_alive(self, team: str) -> List[Unit]:
        pool = self.allies if team == "ally" else self.enemies
        return [u for u in pool if u.alive]

    def get_eff_atk(self, u: Unit) -> float:
        pct = sum(self.buff_defs[b.id].get("stat_mods", {}).get("atk_pct", 0.0) * b.stacks for b in u.buffs)
        return u.base_atk * max(0.1, 1.0 + pct)

    def get_eff_def(self, u: Unit) -> float:
        pct = sum(self.buff_defs[b.id].get("stat_mods", {}).get("def_pct", 0.0) * b.stacks for b in u.buffs)
        if u.team == "ally" and u.shield > 0 and self.has_blessing("bio_barrier_plus"):
            pct += 0.20
        return u.base_def * max(0.1, 1.0 + pct)

    def get_eff_spd(self, u: Unit) -> float:
        pct = sum(self.buff_defs[b.id].get("stat_mods", {}).get("spd_pct", 0.0) * b.stacks for b in u.buffs)
        raw = u.base_spd * max(0.1, 1.0 + pct)
        return min(float(self.constants["max_speed"]), max(float(self.constants["min_speed"]), raw))

    def get_dmg_bonus(self, u: Unit, skill_kind: str = "basic") -> float:
        pct = sum(self.buff_defs[b.id].get("stat_mods", {}).get("dmg_pct", 0.0) * b.stacks for b in u.buffs)
        if u.team == "ally" and skill_kind in ("followup", "counter") and self.has_blessing("cytokine_resonance"):
            pct += 0.45
        return max(0.1, 1.0 + pct)

    def get_vuln_mult(self, u: Unit) -> float:
        pct = sum(self.buff_defs[b.id].get("stat_mods", {}).get("vuln_pct", 0.0) * b.stacks for b in u.buffs)
        return max(0.5, 1.0 + pct)

    def has_buff(self, u: Unit, buff_id: str) -> bool:
        return any(b.id == buff_id for b in u.buffs)

    def has_debuff(self, u: Unit) -> bool:
        return any(b.type == "debuff" for b in u.buffs)

    def _recalc_av_on_speed_change(self, u: Unit, old_spd: float) -> None:
        if not u.alive:
            return
        new_spd = self.get_eff_spd(u)
        if abs(new_spd - old_spd) > 1e-6:
            remaining_dist = u.av * old_spd
            u.av = max(0.0, remaining_dist / new_spd)
            self.metrics["av_recalcs"] += 1

    def advance_action(self, u: Unit, pct: float) -> None:
        if not u.alive or pct <= 0:
            return
        u.av = max(0.0, u.av - self.constants["action_gauge_distance"] * pct)

    def delay_action(self, u: Unit, pct: float) -> None:
        if not u.alive or pct <= 0:
            return
        u.av = u.av + self.constants["action_gauge_distance"] * pct

    def apply_buff(
        self,
        target: Unit,
        buff_id: str,
        source: Optional[Unit],
        duration: Optional[int] = None,
        stacks: int = 1,
    ) -> bool:
        if not target.alive or buff_id not in self.buff_defs:
            return False
        bdef = self.buff_defs[buff_id]
        old_spd = self.get_eff_spd(target)
        dur = duration if duration is not None else int(bdef["default_duration"])
        if bdef["category"] == "dot" and source and source.team == "ally" and self.has_blessing("lysis_amp"):
            dur += 1

        src_atk = self.get_eff_atk(source) if source else 200.0
        src_team = source.team if source else "enemy"
        existing = next((b for b in target.buffs if b.id == buff_id), None)
        if existing:
            existing.stacks = min(int(bdef["max_stacks"]), existing.stacks + stacks)
            existing.duration = max(existing.duration, dur)
            existing.source_atk = max(existing.source_atk, src_atk)
        else:
            target.buffs.append(
                BuffInstance(
                    id=bdef["id"],
                    name=bdef["name"],
                    type=bdef["type"],
                    category=bdef["category"],
                    stacks=min(int(bdef["max_stacks"]), stacks),
                    duration=dur,
                    source_atk=src_atk,
                    source_team=src_team,
                )
            )
        self._recalc_av_on_speed_change(target, old_spd)
        return True

    def cleanse_debuffs(self, target: Unit, count: int = 1) -> int:
        if not target.alive:
            return 0
        old_spd = self.get_eff_spd(target)
        removed = 0
        for i in range(len(target.buffs) - 1, -1, -1):
            if removed >= count:
                break
            if target.buffs[i].type == "debuff":
                target.buffs.pop(i)
                removed += 1
        self._recalc_av_on_speed_change(target, old_spd)
        return removed

    def grant_shield(self, target: Unit, amount: float, duration: int = 2) -> None:
        if not target.alive:
            return
        mult = 1.35 if (target.team == "ally" and self.has_blessing("bio_barrier_plus")) else 1.0
        val = max(0, round_half_up(amount * mult))
        target.shield = max(target.shield, val)
        target.shield_duration = max(target.shield_duration, duration)
        self.metrics["total_shields"] += val

    def heal_unit(self, target: Unit, amount: float) -> int:
        if not target.alive:
            return 0
        mult = 1.30 if (target.team == "ally" and self.has_blessing("affinity_maturation")) else 1.0
        raw = max(0, round_half_up(amount * mult))
        actual = min(target.max_hp - target.hp, raw)
        target.hp = min(target.max_hp, target.hp + raw)
        self.metrics["total_heals"] += actual
        if target.team == "ally" and self.has_blessing("affinity_maturation"):
            self.add_energy(target, 8)
        return actual

    def add_energy(self, u: Unit, amount: int) -> None:
        if not u.alive or u.max_energy <= 0:
            return
        u.energy = min(u.max_energy, max(0, round_half_up(u.energy + amount)))

    def get_timeline_order(self) -> List[Unit]:
        alive = [u for u in self.units if u.alive]
        return sorted(alive, key=lambda u: (round(u.av, 6), 0 if u.team == "ally" else 1, u.slot))

    def advance_to_next_actor(self) -> Optional[Unit]:
        if self._check_battle_end():
            self.awaiting_player_input = False
            self.current_actor = None
            return None

        while self.status == "running":
            if self.turn_count >= int(self.constants["max_turns_safety_limit"]):
                self.status = "draw_limit"
                self.awaiting_player_input = False
                self.current_actor = None
                return None

            ordered = self.get_timeline_order()
            if not ordered:
                self._check_battle_end()
                return None

            actor = ordered[0]
            min_av = max(0.0, actor.av)
            self.total_elapsed_av += min_av
            for u in ordered:
                u.av = max(0.0, u.av - min_av)

            self.turn_count += 1
            self.current_actor = actor

            if actor.team == "enemy" and actor.max_toughness > 0 and actor.toughness == 0:
                actor.toughness = actor.max_toughness
                actor.buffs = [b for b in actor.buffs if b.id != "vulnerable_break"]

            died_from_dot = self._resolve_turn_start_dots(actor)
            if died_from_dot and not self.chaos_flags["zombieDotAction"]:
                self.metrics["dot_kills"] += 1
                self.logs.append((self.turn_count, "dot_kill", actor.id))
                self.current_actor = None
                self.verify_invariants()
                if self._check_battle_end():
                    self.awaiting_player_input = False
                    return None
                continue

            if self.has_buff(actor, "stun"):
                self.metrics["stun_skips"] += 1
                self.logs.append((self.turn_count, "stun_skip", actor.id))
                self._end_turn(actor)
                self.verify_invariants()
                continue

            self.verify_invariants()
            self.awaiting_player_input = actor.team == "ally"
            return actor

        return None

    def _resolve_turn_start_dots(self, actor: Unit) -> bool:
        dots = [b for b in actor.buffs if b.category == "dot"]
        for dot in dots:
            if not actor.alive:
                break
            bdef = self.buff_defs[dot.id]
            def_mult = self.constants["def_formula_constant"] / (
                self.constants["def_formula_constant"] + self.get_eff_def(actor)
            )
            dot_mult = 1.60 if (dot.source_team == "ally" and self.has_blessing("lysis_amp")) else 1.0
            raw = dot.source_atk * bdef["dot_atk_ratio"] * dot.stacks * def_mult * self.get_vuln_mult(actor) * dot_mult
            dmg = max(1, round_half_up(raw))
            self._apply_damage_raw(None, actor, dmg)
        return not actor.alive

    def _end_turn(self, actor: Unit) -> None:
        if not actor.alive:
            return
        old_spd = self.get_eff_spd(actor)
        actor.buffs = [b for b in actor.buffs if self._tick_buff(b)]
        if actor.shield > 0:
            actor.shield_duration -= 1
            if actor.shield_duration <= 0:
                actor.shield = 0
                actor.shield_duration = 0
        self._recalc_av_on_speed_change(actor, old_spd)
        actor.av = self.constants["action_gauge_distance"] / self.get_eff_spd(actor)

    @staticmethod
    def _tick_buff(b: BuffInstance) -> bool:
        b.duration -= 1
        return b.duration > 0

    def can_cast_ult(self, ally_id: str) -> bool:
        if self.status != "running":
            return False
        u = self.get_unit(ally_id)
        if not u or u.team != "ally" or not u.alive:
            return False
        if self.has_buff(u, "stun"):
            return False
        return u.energy >= u.max_energy

    def cast_ultimate(self, ally_id: str, target_id: Optional[str] = None) -> bool:
        if not self.can_cast_ult(ally_id):
            return False
        caster = self.get_unit(ally_id)
        assert caster is not None
        skill = self.skill_defs[caster.skills["ult"]]
        caster.energy = 0
        self.metrics["ults"] += 1
        if self.has_blessing("memory_atp"):
            self.sp = min(int(self.constants["max_sp"]), self.sp + 1)
        self.logs.append((self.turn_count, "ult", f"{caster.id}->{skill['id']}"))

        queue: List[Dict[str, str]] = []
        ctx = {"nk_triggers": 0, "chain_depth": 0}
        self._execute_skill(caster, skill, target_id, queue, ctx)
        self._drain_reactions(queue, ctx)
        self.verify_invariants()
        if self._check_battle_end():
            self.awaiting_player_input = False
            self.current_actor = None
        return True

    def execute_player_action(self, action_kind: str, target_id: Optional[str] = None) -> Tuple[bool, str]:
        if self.status != "running" or not self.awaiting_player_input or self.current_actor is None:
            return False, "not_player_turn"
        actor = self.current_actor
        skill_id = actor.skills.get(action_kind)
        if not skill_id or skill_id not in self.skill_defs:
            return False, "invalid_skill"
        skill = self.skill_defs[skill_id]
        sp_delta = int(skill.get("sp_delta", 0))
        if not self.chaos_flags["disableSpClamp"] and sp_delta < 0 and self.sp < abs(sp_delta):
            return False, "insufficient_sp"

        self.awaiting_player_input = False
        if self.chaos_flags["disableSpClamp"]:
            self.sp = self.sp + sp_delta
        else:
            self.sp = min(int(self.constants["max_sp"]), max(int(self.constants["min_sp"]), self.sp + sp_delta))
        self.logs.append((self.turn_count, action_kind, f"{actor.id}->{skill_id}"))

        queue: List[Dict[str, str]] = []
        ctx = {"nk_triggers": 0, "chain_depth": 0}
        self._execute_skill(actor, skill, target_id, queue, ctx)
        self._drain_reactions(queue, ctx)

        self._end_turn(actor)
        self.current_actor = None
        self.verify_invariants()
        if not self._check_battle_end():
            self.advance_to_next_actor()
        return True, "ok"

    def execute_enemy_turn(self) -> bool:
        if self.status != "running" or self.current_actor is None or self.current_actor.team != "enemy":
            return False
        actor = self.current_actor
        if actor.charging_skill:
            skill_id = actor.charging_skill
            actor.charging_skill = None
        else:
            active_pat = actor.phase2_pattern if (actor.enraged and actor.phase2_pattern) else actor.pattern
            skill_id = active_pat[actor.pattern_index % len(active_pat)]
            actor.pattern_index += 1
        skill = self.skill_defs[skill_id]
        target = self.rng.choice(self.get_alive("ally"))
        self.logs.append((self.turn_count, "enemy_skill", f"{actor.id}->{skill_id}"))

        queue: List[Dict[str, str]] = []
        ctx = {"nk_triggers": 0, "chain_depth": 0}
        self._execute_skill(actor, skill, target.id if target else None, queue, ctx)
        self._drain_reactions(queue, ctx)

        self._end_turn(actor)
        self.current_actor = None
        self.verify_invariants()
        if not self._check_battle_end():
            self.advance_to_next_actor()
        return True

    def _resolve_targets(self, caster: Unit, skill: Dict[str, Any], preferred_id: Optional[str]) -> List[Unit]:
        opp_team = "enemy" if caster.team == "ally" else "ally"
        ttype = skill["target_type"]
        if ttype == "self":
            return [caster]
        if ttype == "opponent_all":
            return self.get_alive(opp_team)
        if ttype == "ally_all":
            return self.get_alive(caster.team)
        if ttype == "ally_single":
            alive_same = self.get_alive(caster.team)
            found = next((u for u in alive_same if u.id == preferred_id), None)
            return [found] if found else alive_same[:1]

        alive_opp = self.get_alive(opp_team)
        if not alive_opp:
            return []
        primary = next((u for u in alive_opp if u.id == preferred_id), alive_opp[0])
        if ttype == "opponent_blast":
            pool = self.enemies if opp_team == "enemy" else self.allies
            res = [primary]
            if primary.slot - 1 >= 0 and pool[primary.slot - 1].alive:
                res.append(pool[primary.slot - 1])
            if primary.slot + 1 < len(pool) and pool[primary.slot + 1].alive:
                res.append(pool[primary.slot + 1])
            return res
        return [primary]

    def _execute_skill(
        self,
        caster: Unit,
        skill: Dict[str, Any],
        target_id: Optional[str],
        queue: List[Dict[str, str]],
        ctx: Dict[str, int],
    ) -> None:
        if not caster.alive:
            return
        targets = self._resolve_targets(caster, skill, target_id)
        if skill.get("energy_gain"):
            self.add_energy(caster, int(skill["energy_gain"]))

        if skill.get("starts_charge") and caster.alive:
            caster.charging_skill = skill["starts_charge"]

        is_attack = bool(skill.get("atk_ratio") or skill.get("def_ratio"))
        enemy_hit_ally = False

        for idx, t in enumerate(targets):
            if not t.alive:
                continue
            is_splash = skill["target_type"] == "opponent_blast" and idx > 0

            if is_attack:
                atk_ratio = float(skill.get("splash_ratio", skill.get("atk_ratio", 0.0))) if is_splash else float(skill.get("atk_ratio", 0.0))
                def_ratio = float(skill.get("def_ratio", 0.0))
                base_raw = self.get_eff_atk(caster) * atk_ratio + self.get_eff_def(caster) * def_ratio
                def_mult = self.constants["def_formula_constant"] / (
                    self.constants["def_formula_constant"] + self.get_eff_def(t)
                )
                bonus_crit = 0.0
                bonus_crit_dmg = 0.0
                if caster.team == "ally" and self.has_blessing("mhc_overdrive"):
                    bonus_crit += 0.15
                    bonus_crit_dmg += 0.35
                if skill.get("bonus_crit_if_debuffed") and (self.has_debuff(t) or t.toughness == 0):
                    bonus_crit += float(skill["bonus_crit_if_debuffed"])
                crit_rate = min(1.0, max(0.0, caster.crit_rate + bonus_crit))
                is_crit = self.rng.next() < crit_rate
                crit_mult = (caster.crit_dmg + bonus_crit_dmg) if is_crit else 1.0
                final_dmg = max(
                    1,
                    round_half_up(base_raw * def_mult * self.get_dmg_bonus(caster, skill.get("kind", "basic")) * self.get_vuln_mult(t) * crit_mult),
                )

                prev_ratio = t.hp / t.max_hp
                self._apply_damage_raw(caster, t, final_dmg)

                if caster.team == "enemy" and t.team == "ally":
                    enemy_hit_ally = True
                    self.add_energy(t, int(self.constants["hit_energy_gain"]))

                # Toughness & Break
                t_dmg = int(skill.get("splash_toughness_dmg", 0) if is_splash else skill.get("toughness_dmg", 0))
                if caster.team == "ally" and self.has_blessing("checkpoint_breaker"):
                    t_dmg = round_half_up(t_dmg * 1.30)
                if (
                    t.alive
                    and t.team == "enemy"
                    and t.max_toughness > 0
                    and t.toughness > 0
                    and t_dmg > 0
                    and skill.get("element") in t.weaknesses
                ):
                    t.toughness = max(0, t.toughness - t_dmg)
                    if t.toughness == 0:
                        self.metrics["breaks"] += 1
                        was_charging = bool(t.charging_skill)
                        if was_charging:
                            t.charging_skill = None
                            self.metrics["charge_interrupts"] += 1
                            self.sp = min(int(self.constants["max_sp"]), self.sp + 1)
                        break_mult = (1.35 if self.has_blessing("complement_cascade") else 1.0) * (1.50 if was_charging else 1.0)
                        break_dmg = max(
                            1,
                            round_half_up(
                                self.get_eff_atk(caster)
                                * self.constants["break_damage_multiplier"]
                                * break_mult
                                * (
                                    self.constants["def_formula_constant"]
                                    / (self.constants["def_formula_constant"] + self.get_eff_def(t))
                                )
                            ),
                        )
                        self._apply_damage_raw(caster, t, break_dmg)
                        if self.has_blessing("complement_cascade"):
                            for a in self.get_alive("ally"):
                                self.add_energy(a, 12)
                        if t.alive:
                            delay_pct = (
                                float(self.constants["break_delay_pct"])
                                + (0.15 if self.has_blessing("checkpoint_breaker") else 0.0)
                                + (0.20 if was_charging else 0.0)
                            )
                            self.delay_action(t, delay_pct)
                            self.apply_buff(t, "vulnerable_break", caster, duration=(2 if was_charging else 1), stacks=1)
                            self._queue_nk_followup(t, queue, ctx)

                # Half-HP Trigger -> Boss Phase 2 + NK Follow-up
                if t.alive and t.team == "enemy" and not t.half_hp_triggered and prev_ratio > 0.5 and (t.hp / t.max_hp) <= 0.5:
                    t.half_hp_triggered = True
                    if t.enrage_hp_threshold and not t.enraged:
                        t.enraged = True
                        t.charging_skill = None
                        self.metrics["boss_phase2"] += 1
                        t.buffs = [b for b in t.buffs if b.type != "debuff"]
                        self.apply_buff(t, "enrage_buff", t, duration=99, stacks=1)
                        self.advance_action(t, 0.25)
                        for a in self.get_alive("ally"):
                            self.apply_buff(a, "memory_awakening", a, duration=3, stacks=1)
                            self.add_energy(a, 25)
                    self._queue_nk_followup(t, queue, ctx)

            if skill.get("heal_caster_max_hp_pct"):
                self.heal_unit(t, caster.max_hp * float(skill["heal_caster_max_hp_pct"]))
            if skill.get("cleanse_count"):
                self.cleanse_debuffs(t, int(skill["cleanse_count"]))
            if skill.get("shield_def_ratio") or skill.get("shield_flat"):
                amt = self.get_eff_def(caster) * float(skill.get("shield_def_ratio", 0.0)) + float(skill.get("shield_flat", 0.0))
                self.grant_shield(t, amt, int(skill.get("shield_duration", 2)))
            if skill.get("target_advance_pct") and t.alive:
                self.advance_action(t, float(skill["target_advance_pct"]))
            if skill.get("apply_buff") and t.alive:
                ab = skill["apply_buff"]
                if self.rng.next() < float(ab["chance"]):
                    self.apply_buff(t, ab["buff_id"], caster, duration=int(ab["duration"]), stacks=1)

        if skill.get("self_heal_max_hp_pct") and caster.alive:
            self.heal_unit(caster, caster.max_hp * float(skill["self_heal_max_hp_pct"]))
        if skill.get("ally_shield_def_ratio") or skill.get("ally_shield_flat"):
            amt = self.get_eff_def(caster) * float(skill.get("ally_shield_def_ratio", 0.0)) + float(skill.get("ally_shield_flat", 0.0))
            for ally in self.get_alive("ally"):
                self.grant_shield(ally, amt, int(skill.get("shield_duration", 2)))
        if skill.get("self_buff") and caster.alive:
            sb = skill["self_buff"]
            self.apply_buff(caster, sb["buff_id"], caster, duration=int(sb["duration"]), stacks=int(sb.get("stacks", 1)))
        if skill.get("self_advance_pct") and caster.alive:
            self.advance_action(caster, float(skill["self_advance_pct"]))

        if enemy_hit_ally and caster.alive and caster.team == "enemy":
            mac = self.get_unit("macrophage")
            if mac and mac.alive and self.has_buff(mac, "counter_stance") and not self.has_buff(mac, "stun"):
                queue.append({"type": "counter", "caster_id": mac.id, "skill_id": mac.skills["counter"], "target_id": caster.id})

    def _queue_nk_followup(self, enemy_target: Unit, queue: List[Dict[str, str]], ctx: Dict[str, int]) -> None:
        nk = self.get_unit("nk_cell")
        if not nk or not nk.alive or self.has_buff(nk, "stun"):
            return
        if ctx["nk_triggers"] >= 2:
            return
        ctx["nk_triggers"] += 1
        queue.append({"type": "followup", "caster_id": nk.id, "skill_id": nk.skills["followup"], "target_id": enemy_target.id})

    def _drain_reactions(self, queue: List[Dict[str, str]], ctx: Dict[str, int]) -> None:
        max_depth = int(self.constants["max_chain_depth"])
        while queue and self.status == "running":
            if ctx["chain_depth"] >= max_depth:
                break
            evt = queue.pop(0)
            caster = self.get_unit(evt["caster_id"])
            target = self.get_unit(evt["target_id"])
            if not caster or not caster.alive:
                continue
            if not target or not target.alive:
                alive_enemies = self.get_alive("enemy")
                if not alive_enemies:
                    break
                target = alive_enemies[0]
            ctx["chain_depth"] += 1
            self.metrics["max_chain_depth"] = max(self.metrics["max_chain_depth"], ctx["chain_depth"])
            if evt["type"] == "followup":
                self.metrics["followups"] += 1
            elif evt["type"] == "counter":
                self.metrics["counters"] += 1
            self.logs.append((self.turn_count, evt["type"], f"{caster.id}->{target.id}"))
            self._execute_skill(caster, self.skill_defs[evt["skill_id"]], target.id, queue, ctx)
            self._check_battle_end()

    def _apply_damage_raw(self, caster: Optional[Unit], target: Unit, dmg: int) -> None:
        if not target.alive:
            return
        absorbed = 0
        hp_dmg = dmg
        if target.shield > 0:
            if self.chaos_flags["negativeShieldOverflow"]:
                target.shield -= dmg
                absorbed = dmg
                hp_dmg = 0
            else:
                absorbed = min(target.shield, dmg)
                target.shield -= absorbed
                hp_dmg = dmg - absorbed
        target.hp = max(0, target.hp - hp_dmg)

        if caster and caster.team == "ally":
            self.metrics["total_damage_allies"] += dmg
        elif caster and caster.team == "enemy":
            self.metrics["total_damage_enemies"] += dmg

        if target.hp == 0:
            target.alive = False
            target.charging_skill = None
            target.buffs = []
            target.shield = 0
            if caster and caster.team == "ally":
                self.add_energy(caster, int(self.constants["kill_energy_gain"]))

    def _check_battle_end(self) -> bool:
        if len(self.get_alive("enemy")) == 0:
            self.status = "victory"
            return True
        if len(self.get_alive("ally")) == 0:
            self.status = "defeat"
            return True
        return False

    def verify_invariants(self) -> bool:
        ok = True
        for u in self.units:
            if not (0 <= u.hp <= u.max_hp) or math.isnan(u.hp):
                self.invariant_violations.append(f"T{self.turn_count}: {u.id} HP越界({u.hp}/{u.max_hp})")
                ok = False
            if u.shield < 0 or math.isnan(u.shield):
                self.invariant_violations.append(f"T{self.turn_count}: {u.id} 护盾非法({u.shield})")
                ok = False
            if u.av < 0 or not math.isfinite(u.av):
                self.invariant_violations.append(f"T{self.turn_count}: {u.id} AV非法({u.av})")
                ok = False
            if (u.alive and u.hp == 0) or (not u.alive and u.hp > 0):
                self.invariant_violations.append(f"T{self.turn_count}: {u.id} 存活态与HP矛盾")
                ok = False
        if self.current_actor and not self.current_actor.alive:
            self.invariant_violations.append(f"T{self.turn_count}: 僵尸单位 {self.current_actor.id} 滞留行动")
            ok = False
        if not (self.constants["min_sp"] <= self.sp <= self.constants["max_sp"]):
            self.invariant_violations.append(f"T{self.turn_count}: SP越界({self.sp})")
            ok = False
        for a in self.allies:
            if not (0 <= a.energy <= a.max_energy):
                self.invariant_violations.append(f"T{self.turn_count}: {a.id} 能量越界({a.energy})")
                ok = False
        return ok

    def replay_action_tape(self, action_tape: List[Dict[str, Any]]) -> Dict[str, Any]:
        """跨端战报验算核心：按前端导出的 action_tape 重演整场战斗"""
        queue = [dict(x) for x in action_tape]
        self.advance_to_next_actor()
        while self.status == "running":
            if queue and queue[0]["type"] == "ult" and int(queue[0]["turn"]) <= self.turn_count:
                cmd = queue.pop(0)
                self.cast_ultimate(cmd["actorId"], cmd.get("targetId"))
                continue
            if self.current_actor is None:
                break
            if self.current_actor.team == "enemy":
                self.execute_enemy_turn()
                continue
            if not queue:
                break
            cmd = queue.pop(0)
            self.execute_player_action(cmd["type"], cmd.get("targetId"))

        return {
            "status": self.status,
            "turns": self.turn_count,
            "sp": self.sp,
            "rng_calls": self.rng.calls,
            "metrics": dict(self.metrics),
            "units": {u.id: {"alive": u.alive, "hp": u.hp, "shield": u.shield, "energy": u.energy} for u in self.units},
            "invariants_ok": len(self.invariant_violations) == 0,
        }

    def run_auto_battle(self, policy: str = "smart") -> Dict[str, Any]:
        self.advance_to_next_actor()
        while self.status == "running":
            actor = self.current_actor
            if actor is None:
                break
            if actor.team == "enemy":
                self.execute_enemy_turn()
                continue

            if policy != "pure_basic":
                for ally in self.allies:
                    if self.can_cast_ult(ally.id):
                        if policy == "random_fuzz" and self.rng.next() < 0.35:
                            continue
                        alive_e = self.get_alive("enemy")
                        target = self.rng.choice(alive_e) if policy == "random_fuzz" else (min(alive_e, key=lambda x: x.hp) if alive_e else None)
                        self.cast_ultimate(ally.id, target.id if target else None)
                        if self.status != "running":
                            break
            if self.status != "running":
                break

            action_kind, target_id = self._pick_policy_action(actor, policy)
            ok, _ = self.execute_player_action(action_kind, target_id)
            if not ok:
                self.execute_player_action("basic", target_id)

        return {
            "seed": self.seed,
            "chapter_id": self.chapter_id,
            "policy": policy,
            "status": self.status,
            "turns": self.turn_count,
            "invariants_ok": len(self.invariant_violations) == 0,
            "violations": list(self.invariant_violations),
            "metrics": dict(self.metrics),
        }

    def _pick_policy_action(self, actor: Unit, policy: str) -> Tuple[str, Optional[str]]:
        enemies = self.get_alive("enemy")
        allies = self.get_alive("ally")
        if not enemies:
            return "basic", None

        if policy == "pure_basic":
            return "basic", enemies[0].id
        if policy == "random_fuzz":
            kind = "skill" if self.rng.next() < 0.6 else "basic"
            if kind == "skill" and self.skill_defs[actor.skills["skill"]]["target_type"] == "ally_single":
                t = self.rng.choice(allies)
            else:
                t = self.rng.choice(enemies)
            return kind, t.id if t else None
        if policy == "aggressive_dps":
            t = min(enemies, key=lambda e: e.hp)
            if self.sp >= 1:
                if actor.id == "b_plasma":
                    tk = self.get_unit("t_killer")
                    return "skill", tk.id if (tk and tk.alive) else allies[0].id
                return "skill", t.id
            return "basic", t.id

        charging_weak = next((e for e in enemies if e.charging_skill and actor.element in e.weaknesses), None)
        charging_any = next((e for e in enemies if e.charging_skill), None)
        weak_target = next((e for e in enemies if actor.element in e.weaknesses), None)
        best_enemy = charging_weak or charging_any or weak_target or min(enemies, key=lambda e: e.hp)
        if actor.id == "b_plasma":
            low_ally = min(allies, key=lambda a: a.hp / a.max_hp)
            tk = self.get_unit("t_killer")
            if self.sp >= 1:
                target_ally = low_ally if (low_ally.hp / low_ally.max_hp) < 0.72 else (tk if (tk and tk.alive) else low_ally)
                return "skill", target_ally.id
            return "basic", best_enemy.id
        if actor.id == "macrophage":
            need_shield = (not self.has_buff(actor, "counter_stance")) or any(a.shield == 0 for a in allies)
            if self.sp >= 1 and need_shield:
                return "skill", actor.id
            return "basic", best_enemy.id
        if self.sp >= 1:
            return "skill", best_enemy.id
        return "basic", best_enemy.id
