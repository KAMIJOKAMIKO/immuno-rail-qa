"""
《免疫星轨 Immuno-Rail》v3.0 自动化 QA 回归套件 (Pytest · 33 项核心用例)
覆盖：
- 配置表全量外键、静态资源文件、关卡目录、祝福/奇遇/光锥/秘技与阵营防呆校验
- Mulberry32 随机种子复现、round_half_up 舍入对齐与战报指令流前后端跨端回放一致性
- 独立手算 Golden 数值基准用例（专防引擎实现与测试断言同源共错）
- 行动条 AV 排序、动态变速重算、极限防除零、拉条归零
- 回合初 DoT 致死跳过、眩晕跳过、护盾吸收、过量治疗、弱点击破、追击/反击队列
- 三幕主线战役全流程、9 种肉鸽祝福效果、Boss 两阶段转场与免疫记忆觉醒
- QA Chaos 故障注入反证测试（证明不变量监控能 100% 捕获注入漏洞！）
- 高危蓄力破韧打断、全量秘技/光锥装配回归与开拓航线连通性校验
"""
from pathlib import Path
import pytest
from qa.sim_engine import SimCombatEngine, load_game_configs, round_half_up
from qa.verify_replay import verify_replay_file

ROOT = Path(__file__).resolve().parent.parent


@pytest.fixture
def engine():
    return SimCombatEngine(seed=20280101)


# ==================== 1. 配置表与叙事资源导表校验 ====================

def test_01_data_table_schema_integrity():
    """全量静态校验 data/*.json 外键引用、枚举与防回归规则"""
    cfg = load_game_configs()
    valid_elements = set(cfg["constants"]["elements"].keys())
    skills = cfg["skills"]
    buffs = cfg["buffs"]
    catalog = cfg["units"]["enemy_catalog"]

    for ally in cfg["units"]["allies"]:
        assert ally["max_hp"] > 0 and ally["spd"] > 0
        assert ally["element"] in valid_elements
        assert ally.get("lore") and ally.get("portrait")
        for s_key in ("basic", "skill", "ult"):
            assert ally["skills"][s_key] in skills

    for eid, enemy in catalog.items():
        assert enemy["max_hp"] > 0 and enemy["max_toughness"] > 0
        for w in enemy["weaknesses"]:
            assert w in valid_elements
        for s_id in enemy["pattern"]:
            assert s_id in skills, f"{eid} 行为树缺少技能 {s_id}"
        for s_id in enemy.get("phase2_pattern", []):
            assert s_id in skills, f"{eid} 二阶段缺少技能 {s_id}"

    valid_target_types = {"opponent_single", "opponent_blast", "opponent_all", "ally_single", "ally_all", "self"}
    for sid, sdef in skills.items():
        assert sdef["target_type"] in valid_target_types
        if sdef.get("kind") == "enemy_skill" and sdef.get("atk_ratio", 0) > 0:
            assert sdef["target_type"].startswith("opponent_"), f"防回归：敌方伤害技能 {sid} 目标必须为 opponent_*"
        if "apply_buff" in sdef:
            assert sdef["apply_buff"]["buff_id"] in buffs
        if "self_buff" in sdef:
            assert sdef["self_buff"]["buff_id"] in buffs


def test_02_campaign_and_blessings_schema_integrity():
    """校验三幕战役章节敌方配置、剧情对话与 9 个祝福完整性"""
    cfg = load_game_configs()
    catalog = cfg["units"]["enemy_catalog"]
    chapters = cfg["campaigns"]["chapters"]
    assert len(chapters) == 3
    for chap in chapters:
        assert len(chap["enemy_ids"]) >= 1
        for eid in chap["enemy_ids"]:
            assert eid in catalog, f"关卡 {chap['id']} 引用了不存在的敌人 {eid}"
        assert len(chap["intro_dialogue"]) >= 2
        assert len(chap["outro_dialogue"]) >= 2
        assert chap["bio_codex"]["title"] and chap["bio_codex"]["content"]

    blessings = cfg["blessings"]
    assert len(blessings) == 9
    assert len({b["id"] for b in blessings}) == 9


# ==================== 2. 确定性复现与战报回放 ====================

def test_03_same_seed_produces_identical_battle():
    """相同 Seed + 相同策略 100% 复现完全一致的回合、指标与事件日志"""
    e1 = SimCombatEngine(seed=20280888, chapter_id="act2")
    r1 = e1.run_auto_battle(policy="smart")

    e2 = SimCombatEngine(seed=20280888, chapter_id="act2")
    r2 = e2.run_auto_battle(policy="smart")

    assert r1 == r2
    assert e1.logs == e2.logs


def test_04_action_tape_deterministic_replay_consistency():
    """战报指令流回放测试：手工指令录制的 Tape 重演后与原对局终态 100% 一致"""
    e1 = SimCombatEngine(seed=20280101, chapter_id="act1", blessings=["memory_atp"])
    e1.advance_to_next_actor()
    tape = []
    for _ in range(8):
        if e1.status != "running" or e1.current_actor is None:
            break
        if e1.current_actor.team == "enemy":
            e1.execute_enemy_turn()
        else:
            kind = "skill" if e1.sp >= 1 else "basic"
            target = e1.get_alive("enemy")[0].id if e1.current_actor.id != "b_plasma" else "t_killer"
            tape.append({"turn": e1.turn_count, "type": kind, "actorId": e1.current_actor.id, "targetId": target})
            e1.execute_player_action(kind, target)

    e2 = SimCombatEngine(seed=20280101, chapter_id="act1", blessings=["memory_atp"])
    res = e2.replay_action_tape(tape)
    assert res["turns"] == e1.turn_count
    assert res["sp"] == e1.sp
    assert res["rng_calls"] == e1.rng.calls
    for u in e1.units:
        assert res["units"][u.id]["hp"] == u.hp


# ==================== 3. 资源与行动条核心算法 ====================

def test_05_sp_zero_blocks_skill_and_max_clamps(engine):
    engine.advance_to_next_actor()
    while engine.current_actor and engine.current_actor.team != "ally":
        engine.execute_enemy_turn()

    engine.sp = 0
    ok, reason = engine.execute_player_action("skill", "virus_spike")
    assert ok is False and reason == "insufficient_sp"

    engine.sp = 5
    ok, _ = engine.execute_player_action("basic", "virus_spike")
    assert ok is True and engine.sp == 5


def test_06_av_tiebreak_prefers_ally_then_slot(engine):
    for u in engine.units:
        u.av = 0.0
    order = engine.get_timeline_order()
    assert [u.id for u in order[:4]] == ["t_killer", "nk_cell", "macrophage", "b_plasma"]


def test_07_dynamic_speed_recalc_on_buff(engine):
    tk = engine.get_unit("t_killer")
    tk.av = 50.0
    old_spd = engine.get_eff_spd(tk)
    engine.apply_buff(tk, "spd_up", tk, duration=2, stacks=2)
    expected_av = (50.0 * old_spd) / engine.get_eff_spd(tk)
    assert tk.av == pytest.approx(expected_av, rel=1e-4)
    assert engine.metrics["av_recalcs"] >= 1


def test_08_extreme_slow_never_divides_by_zero(engine):
    virus = engine.get_unit("virus_spike")
    virus.base_spd = 0.5
    engine.apply_buff(virus, "spd_down", engine.get_unit("b_plasma"), duration=2, stacks=1)
    assert engine.get_eff_spd(virus) == 1.0
    assert 0 <= virus.av < float("inf")


def test_09_advance_action_clamps_at_zero(engine):
    tk = engine.get_unit("t_killer")
    tk.av = 20.0
    engine.advance_action(tk, 1.5)
    assert tk.av == 0.0


# ==================== 4. 回合初时序、护盾治疗与击破连锁 ====================

def test_10_dot_lethal_at_turn_start_skips_action(engine):
    virus = engine.get_unit("virus_spike")
    tk = engine.get_unit("t_killer")
    virus.hp = 50
    virus.av = 1.0
    for u in engine.units:
        if u.id != "virus_spike":
            u.av = 30.0
    engine.apply_buff(virus, "cytolysis_dot", tk, duration=2, stacks=3)

    next_actor = engine.advance_to_next_actor()
    assert virus.alive is False and virus.hp == 0
    assert engine.metrics["dot_kills"] == 1
    assert next_actor is not None and next_actor.id != "virus_spike"


def test_11_stun_skips_turn_and_expires(engine):
    virus = engine.get_unit("virus_spike")
    virus.av = 1.0
    for u in engine.units:
        if u.id != "virus_spike":
            u.av = 30.0
    engine.apply_buff(virus, "stun", engine.get_unit("macrophage"), duration=1, stacks=1)

    next_actor = engine.advance_to_next_actor()
    assert engine.metrics["stun_skips"] == 1
    assert not engine.has_buff(virus, "stun")
    assert next_actor is not None and next_actor.id != "virus_spike"


def test_12_shield_absorbs_and_overflows_to_hp(engine):
    tk = engine.get_unit("t_killer")
    start_hp = tk.hp
    engine.grant_shield(tk, 100, duration=2)
    engine._apply_damage_raw(engine.get_unit("virus_spike"), tk, 260)
    assert tk.shield == 0 and tk.hp == start_hp - 160


def test_13_overheal_clamped_and_dead_cannot_be_healed(engine):
    tk = engine.get_unit("t_killer")
    tk.hp = tk.max_hp - 50
    assert engine.heal_unit(tk, 500) == 50
    assert tk.hp == tk.max_hp

    engine._apply_damage_raw(None, tk, 99999)
    assert tk.alive is False
    assert engine.heal_unit(tk, 500) == 0 and tk.hp == 0


def test_14_weakness_break_and_non_weakness_protection(engine):
    virus = engine.get_unit("virus_spike")
    nk = engine.get_unit("nk_cell")
    tk = engine.get_unit("t_killer")

    nk.av = 0.0
    for u in engine.units:
        if u.id != "nk_cell":
            u.av = 90.0
    engine.advance_to_next_actor()
    orig_tough = virus.toughness
    engine.execute_player_action("basic", "virus_spike")
    assert virus.toughness == orig_tough

    virus.toughness = 20
    virus.hp = virus.max_hp
    tk.av = 0.0
    for u in engine.units:
        if u.id != "t_killer":
            u.av = 90.0
    engine.advance_to_next_actor()
    av_before = virus.av
    engine.execute_player_action("basic", "virus_spike")
    assert engine.metrics["breaks"] >= 1 and engine.metrics["followups"] >= 1
    if virus.alive:
        assert engine.has_buff(virus, "vulnerable_break") and virus.av > av_before


def test_15_macrophage_counter_and_blocked_when_stunned(engine):
    mac = engine.get_unit("macrophage")
    virus = engine.get_unit("virus_spike")
    engine.apply_buff(mac, "counter_stance", mac, duration=2, stacks=1)

    virus.av = 0.0
    for u in engine.units:
        if u.id != "virus_spike":
            u.av = 90.0
    engine.advance_to_next_actor()
    engine.execute_enemy_turn()
    assert engine.metrics["counters"] == 1

    engine.apply_buff(mac, "stun", virus, duration=2, stacks=1)
    virus.av = 0.0
    for u in engine.units:
        if u.id != "virus_spike":
            u.av = 90.0
    engine.advance_to_next_actor()
    engine.execute_enemy_turn()
    assert engine.metrics["counters"] == 1


def test_16_ultimate_interrupt_keeps_current_turn(engine):
    engine.advance_to_next_actor()
    while engine.current_actor and engine.current_actor.team != "ally":
        engine.execute_enemy_turn()
    current = engine.current_actor
    tk = engine.get_unit("t_killer")
    tk.energy = tk.max_energy
    sp_before = engine.sp
    assert engine.cast_ultimate("t_killer", "tumor_boss") is True
    assert engine.sp == sp_before and engine.current_actor == current and engine.awaiting_player_input is True


def test_17_cleanse_removes_slow_and_recalcs_av(engine):
    tk = engine.get_unit("t_killer")
    plasma = engine.get_unit("b_plasma")
    engine.apply_buff(tk, "spd_down", engine.get_unit("bacterium_toxin"), duration=2, stacks=1)
    recalcs_before = engine.metrics["av_recalcs"]
    plasma.energy = plasma.max_energy
    engine.cast_ultimate("b_plasma")
    assert not engine.has_buff(tk, "spd_down")
    assert engine.metrics["av_recalcs"] > recalcs_before


# ==================== 5. 三幕战役、Boss 两阶段转场与肉鸽祝福 ====================

def test_18_boss_phase2_transition_and_memory_awakening():
    """第Ⅲ幕 Boss 首次跌破 50% HP 必须清除自身负面、激活二阶段狂暴，并给我方挂【免疫记忆觉醒】+回能25"""
    eng = SimCombatEngine(seed=20280301, chapter_id="act3")
    boss = eng.get_unit("tumor_boss")
    tk = eng.get_unit("t_killer")
    boss.hp = int(boss.max_hp * 0.51)
    eng.apply_buff(boss, "def_down", tk, duration=2, stacks=1)

    tk.av = 0.0
    for u in eng.units:
        if u.id != "t_killer":
            u.av = 80.0
    eng.advance_to_next_actor()
    en_before = eng.get_unit("macrophage").energy
    eng.execute_player_action("skill", "tumor_boss")

    assert boss.enraged is True
    assert eng.metrics["boss_phase2"] == 1
    assert eng.has_buff(boss, "enrage_buff")
    assert not eng.has_buff(boss, "def_down")  # 转阶段净化自身负面
    assert eng.has_buff(eng.get_unit("macrophage"), "memory_awakening")
    assert eng.get_unit("macrophage").energy >= min(eng.get_unit("macrophage").max_energy, en_before + 25)


def test_19_blessing_memory_atp_and_chemotaxis_surge():
    """验证模拟内稳态祝福【记忆线粒体供能】大招回SP + 【趋化因子疾行】开局加速拉条"""
    base = SimCombatEngine(seed=20280101, chapter_id="act1")
    boosted = SimCombatEngine(seed=20280101, chapter_id="act1", blessings=["memory_atp", "chemotaxis_surge"])

    assert boosted.get_unit("t_killer").av < base.get_unit("t_killer").av
    boosted.sp = 2
    boosted.get_unit("t_killer").energy = 100
    boosted.advance_to_next_actor()
    boosted.cast_ultimate("t_killer")
    assert boosted.sp == 3


def test_20_blessing_bio_barrier_and_affinity_maturation():
    """验证【高密度胞膜屏障】提升35%盾量与20%盾防 + 【抗体亲和力成熟】治疗+30%且回能8"""
    e_base = SimCombatEngine(seed=100, chapter_id="act1")
    e_bl = SimCombatEngine(seed=100, chapter_id="act1", blessings=["bio_barrier_plus", "affinity_maturation"])

    e_base.grant_shield(e_base.get_unit("t_killer"), 200)
    e_bl.grant_shield(e_bl.get_unit("t_killer"), 200)
    assert e_bl.get_unit("t_killer").shield == 270
    assert e_bl.get_eff_def(e_bl.get_unit("t_killer")) > e_base.get_eff_def(e_base.get_unit("t_killer"))

    tk = e_bl.get_unit("t_killer")
    tk.hp = 500
    tk.energy = 10
    assert e_bl.heal_unit(tk, 200) == 260
    assert tk.energy == 18


def test_21_all_three_campaign_acts_completable_zero_violations():
    """完整三幕战役串联通关回归：模拟玩家第1→2→3幕累积祝福连战，0不变量违背"""
    blessing_progression = [[], ["complement_cascade"], ["complement_cascade", "mhc_overdrive"]]
    for idx, cid in enumerate(["act1", "act2", "act3"]):
        eng = SimCombatEngine(seed=20280101 + idx * 100, chapter_id=cid, blessings=blessing_progression[idx])
        res = eng.run_auto_battle(policy="smart")
        assert res["invariants_ok"] is True, f"{cid} 违背不变量: {res['violations']}"
        assert res["status"] == "victory", f"{cid} 标准策略未能通关"


# ==================== 6. QA Chaos 故障注入反证测试（断言有效性自检！） ====================

def test_22_chaos_negative_shield_caught_by_invariants():
    """反证测试：开启护盾负溢出漏洞后，verify_invariants 必须 100% 捕获并报警"""
    eng = SimCombatEngine(seed=20280101, chaos_flags={"negativeShieldOverflow": True})
    tk = eng.get_unit("t_killer")
    eng.grant_shield(tk, 50)
    eng._apply_damage_raw(eng.get_unit("virus_spike"), tk, 200)
    assert tk.shield == -150
    assert eng.verify_invariants() is False
    assert any("护盾非法" in v for v in eng.invariant_violations)


def test_23_chaos_sp_underflow_caught_by_invariants():
    """反证测试：关闭 SP 拦截漏洞后强放战技致负 SP，verify_invariants 必须捕获报警"""
    eng = SimCombatEngine(seed=20280101, chaos_flags={"disableSpClamp": True})
    eng.advance_to_next_actor()
    while eng.current_actor and eng.current_actor.team != "ally":
        eng.execute_enemy_turn()
    eng.sp = 0
    eng.execute_player_action("skill", "virus_spike")
    assert any("SP越界" in v for v in eng.invariant_violations)


def test_24_fuzz_60_random_battles_across_all_acts_and_blessings():
    """跨三幕 + 随机祝福组合 Fuzz 压测：60 局随机乱点 0 崩溃 0 不变量违背"""
    cfg = load_game_configs()
    all_bids = [b["id"] for b in cfg["blessings"]]
    acts = ["act1", "act2", "act3"]
    for i in range(60):
        cid = acts[i % 3]
        bl = [all_bids[i % len(all_bids)], all_bids[(i * 3 + 1) % len(all_bids)]]
        eng = SimCombatEngine(configs=cfg, seed=5000 + i, chapter_id=cid, blessings=bl)
        res = eng.run_auto_battle(policy="random_fuzz")
        assert res["invariants_ok"] is True, f"Seed {5000+i} ({cid}) 越界: {res['violations']}"


# ==================== 7. v3.0 星铁化战术深度：蓄力破韧打断、秘技与开拓航线 ====================

def test_25_telegraphed_charge_and_break_interrupt_rewards_sp():
    """高危蓄力与破韧打断测试：Boss 进入蓄力后，被弱点击破必须清除蓄力、奖励 +1 战技点并叠加重创推条"""
    eng = SimCombatEngine(seed=20280501, chapter_id="act3")
    boss = eng.get_unit("tumor_boss")
    tk = eng.get_unit("t_killer")

    # 让 Boss 进入蓄力态
    boss.charging_skill = "boss_cataclysm"
    boss.toughness = 20
    eng.sp = 2

    tk.av = 0.0
    for u in eng.units:
        if u.id != "t_killer":
            u.av = 90.0
    eng.advance_to_next_actor()

    # T细胞普攻(+1 SP) 击破蓄力中的 Boss(+1 打断奖励 SP) -> SP 应由 2 升至 4！
    ok, _ = eng.execute_player_action("basic", "tumor_boss")
    assert ok is True
    assert boss.charging_skill is None
    assert eng.metrics["charge_interrupts"] == 1
    assert eng.sp == 4


def test_26_pre_battle_techniques_and_light_cones_apply_cleanly():
    """战前秘技与受体光锥装配校验：靶向潜行开局削韧 + 体液预激开局满 5 战技点 + 光锥面板提升"""
    base = SimCombatEngine(seed=2028, chapter_id="act1")
    boosted = SimCombatEngine(
        seed=2028,
        chapter_id="act1",
        techniques=["tech_cd8", "tech_igg"],
        light_cones={"t_killer": "lc_perforin_edge", "b_plasma": "lc_harmonic_helix"},
    )
    assert boosted.sp == 5
    assert boosted.get_unit("t_killer").base_atk > base.get_unit("t_killer").base_atk
    assert boosted.get_unit("b_plasma").base_spd > base.get_unit("b_plasma").base_spd
    assert boosted.enemies[0].toughness < base.enemies[0].toughness
    assert boosted.has_buff(boosted.enemies[0], "cytolysis_dot")


def test_27_expedition_constellation_graph_reachability():
    """微循环星轨分支地图连通性校验：从起点 node_1 沿任意分支均能无死胡同抵达终局 Boss node_5"""
    cfg = load_game_configs()
    exp = cfg["expedition"]
    nodes = {n["id"]: n for n in exp["nodes"]}
    assert "node_1" in nodes and "node_5" in nodes

    # DFS 验证所有分支终点均为 node_5
    def check_paths(nid):
        node = nodes[nid]
        if not node["next"]:
            assert nid == "node_5" and node["type"] == "boss"
            return
        for nxt in node["next"]:
            assert nxt in nodes, f"断链节点: {nxt}"
            check_paths(nxt)

    check_paths("node_1")


# ==================== 8. 资源文件、奇遇奖励、全量秘技/光锥与跨端战报 CI 校验 ====================

def test_28_asset_and_sprite_file_integrity():
    """静态资源完整性校验：所有角色/敌人配置的 portrait 与 sprite 图片均实际存在且非空"""
    cfg = load_game_configs()
    asset_paths = {"./assets/images/bg_arena.png"}
    for ally in cfg["units"]["allies"]:
        asset_paths.add(ally["portrait"])
        asset_paths.add(ally["sprite"])
    for enemy in cfg["units"]["enemies"]:
        asset_paths.add(enemy["portrait"])
        asset_paths.add(enemy["sprite"])
    for enemy in cfg["units"]["enemy_catalog"].values():
        asset_paths.add(enemy["portrait"])
        asset_paths.add(enemy["sprite"])

    for rel in sorted(asset_paths):
        full_path = (ROOT / rel).resolve()
        assert full_path.exists() and full_path.stat().st_size > 0, f"缺失或空资源文件: {rel}"


def test_29_expedition_events_light_cones_and_techniques_integrity():
    """开拓航线外键防呆校验：奇遇奖励祝福、休息点祝福、秘技绑定角色与光锥推荐角色均合法"""
    cfg = load_game_configs()
    ally_ids = {a["id"] for a in cfg["units"]["allies"]}
    blessing_ids = {b["id"] for b in cfg["blessings"]}
    chapter_ids = {c["id"] for c in cfg["campaigns"]["chapters"]}
    exp = cfg["expedition"]

    assert len(exp["techniques"]) == len(ally_ids)
    for tech in exp["techniques"]:
        assert tech["ally_id"] in ally_ids, f"秘技 {tech['id']} 绑定了不存在的角色 {tech['ally_id']}"
        assert tech["cost"] >= 1

    assert len(exp["light_cones"]) == len(ally_ids)
    for lc in exp["light_cones"]:
        assert lc["recommended_for"] in ally_ids, f"光锥 {lc['id']} 指向不存在的角色"
        stat_keys = ("atk_bonus_pct", "def_bonus_pct", "hp_bonus_pct", "crit_rate_bonus", "crit_dmg_bonus", "spd_bonus_flat")
        assert any(lc.get(k, 0) > 0 for k in stat_keys), f"光锥 {lc['id']} 缺少正向属性加成"

    for node in exp["nodes"]:
        if "chapter_id" in node:
            assert node["chapter_id"] in chapter_ids, f"节点 {node['id']} 引用了不存在的章节"
        if "event" in node:
            for choice in node["event"]["choices"]:
                for bid in choice.get("grant_blessings", []):
                    assert bid in blessing_ids, f"奇遇选项 {choice['id']} 引用了不存在的祝福 {bid}"
        if "rest" in node and node["rest"].get("grant_blessing"):
            assert node["rest"]["grant_blessing"] in blessing_ids


def test_30_cross_engine_sample_replay_verification():
    """跨端战报确定性 CI 回归：样例战报 reports/sample_replay.json 在 Python 端重演必须 100% 一致"""
    replay_file = ROOT / "reports" / "sample_replay.json"
    assert replay_file.exists(), "缺少样例战报 reports/sample_replay.json"
    assert verify_replay_file(replay_file) is True


def test_31_all_techniques_individually_safe_and_invariant_preserving():
    """全量战前秘技逐一回归：4 项秘技单独激活均能 0 不变量违背完成完整对局"""
    cfg = load_game_configs()
    for tech in cfg["expedition"]["techniques"]:
        eng = SimCombatEngine(configs=cfg, seed=20280901, chapter_id="act2", techniques=[tech["id"]])
        res = eng.run_auto_battle(policy="smart")
        assert res["invariants_ok"] is True, f"秘技 {tech['id']} 触发不变量异常: {res['violations']}"
        assert res["status"] == "victory", f"秘技 {tech['id']} 异常导致标准策略失败"


def test_32_all_light_cones_modify_stats_and_complete_battle():
    """全量受体光锥逐一回归：装配后对应角色面板严格提升，且终局 Boss 战 0 越界通关"""
    cfg = load_game_configs()
    base = SimCombatEngine(configs=cfg, seed=20280902, chapter_id="act3")
    for lc in cfg["expedition"]["light_cones"]:
        uid = lc["recommended_for"]
        boosted = SimCombatEngine(configs=cfg, seed=20280902, chapter_id="act3", light_cones={uid: lc["id"]})
        bu = base.get_unit(uid)
        lu = boosted.get_unit(uid)
        improved = (
            lu.base_atk > bu.base_atk
            or lu.base_def > bu.base_def
            or lu.max_hp > bu.max_hp
            or lu.base_spd > bu.base_spd
            or lu.crit_rate > bu.crit_rate
            or lu.crit_dmg > bu.crit_dmg
        )
        assert improved, f"光锥 {lc['id']} 未对推荐角色 {uid} 产生属性提升"
        res = boosted.run_auto_battle(policy="smart")
        assert res["invariants_ok"] is True, f"光锥 {lc['id']} 触发不变量异常: {res['violations']}"


def test_33_golden_hand_calculated_damage_and_round_half_up():
    """
    独立手算 Golden 数值基准 & round_half_up 舍入对齐校验（专防实现与断言同源共错）：
    1. 验证 round_half_up = floor(x + 0.5) 在 .5 边界与 JS Math.round() 一致（规避 Python 银行家舍入）：
       构造 ATK=249、DEF=200（防御乘区 200/400 = 0.5），理论伤害 = 124.5；
       Python 内置 round(124.5)==124，JS Math.round(124.5)==125，引擎必须输出 125。
    2. 按第Ⅰ幕真实配置表独立手算 凛刃(t_killer: ATK=268, 暴伤=1.65) 攻击 刺突包膜病毒(virus_spike: DEF=135, 防御常数=200)：
       防御乘区 = 200 / (200 + 135) = 200 / 335（268/335 恰好约分为 4/5）
       - 普攻(1.00x) 不暴击: 268 * 1.00 * 200 / 335 = 160.0 -> 160
       - 普攻(1.00x) 暴击:   160 * 1.65 = 264.0 -> 264
       - 战技(2.15x) 不暴击: 160 * 2.15 = 344.0 -> 344
       - 战技(2.15x) 暴击:   344 * 1.65 = 567.6 -> 568
    """
    # 1. 单元测试：规避 Python 银行家舍入（内置 round(2.5)==2，JS Math.round(2.5)==3）
    assert round_half_up(0.5) == 1
    assert round_half_up(2.5) == 3
    assert round_half_up(124.5) == 125
    assert round_half_up(567.6) == 568
    assert round_half_up(567.499) == 567

    # 2. 端到端 .5 银行家舍入边界校验：249 * 1.0 * (200 / (200 + 200)) = 124.5 -> 125
    eng_half = SimCombatEngine(seed=20280101, chapter_id="act1")
    tk_h = eng_half.get_unit("t_killer")
    vs_h = eng_half.get_unit("virus_spike")
    assert tk_h is not None and vs_h is not None
    for u in eng_half.units:
        u.av = 90.0
    tk_h.av = 0.0
    tk_h.base_atk = 249.0
    tk_h.crit_rate = 0.0
    vs_h.base_def = 200.0
    eng_half.advance_to_next_actor()
    hp_h0 = vs_h.hp
    ok_h, msg_h = eng_half.execute_player_action("basic", vs_h.id)
    assert ok_h, f".5 边界行动失败: {msg_h}"
    assert hp_h0 - vs_h.hp == 125, f"银行家舍入未规避：理论 124.5 应得 125，实际={hp_h0 - vs_h.hp}"

    # 3. 独立手算 Golden 期望伤害逐位比对（第Ⅰ幕真实面板，不依赖引擎内部公式反推）
    cases = [
        ("basic", 0.0, 160),
        ("basic", 1.0, 264),
        ("skill", 0.0, 344),
        ("skill", 1.0, 568),
    ]
    for action_kind, forced_crit_rate, golden_expected_dmg in cases:
        eng = SimCombatEngine(seed=20280101, chapter_id="act1")
        tk = eng.get_unit("t_killer")
        target = eng.get_unit("virus_spike")
        assert tk is not None and target is not None
        assert tk.base_atk == 268.0 and target.base_def == 135.0

        for u in eng.units:
            u.av = 90.0
        tk.av = 0.0
        tk.crit_rate = forced_crit_rate
        eng.sp = 5
        eng.advance_to_next_actor()
        assert eng.current_actor is tk

        hp_before = target.hp
        ok, msg = eng.execute_player_action(action_kind, target.id)
        assert ok, f"行动执行失败: {msg}"
        actual_dmg = hp_before - target.hp
        assert actual_dmg == golden_expected_dmg, (
            f"Golden 基准不一致({action_kind}, crit={forced_crit_rate}): "
            f"手算期望={golden_expected_dmg}, 实际={actual_dmg}"
        )
        assert eng.verify_invariants() is True



