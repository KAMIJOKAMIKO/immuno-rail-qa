/**
 * Immuno-Rail v3.0 Star-Rail-Grade Combat Engine
 * 架构升级：
 * 1. 逻辑与表现彻底解耦：同步确定性计算 + 结构化演出事件队列 (visualQueue) 驱动多段打击/冲刺/镜头/顿帧
 * 2. 新增高危蓄力预告与「弱点击破打断」(Telegraphed Charge & Break Interrupt -> 额外重创 + 返还1点战技点！)
 * 3. 新增战前秘技切入 (Pre-Battle Techniques) 与受体光锥装备属性加成 (Light Cones)
 * 4. 保持与 Python 后端 100% 确定性对齐（Seeded Mulberry32 + Action Replay + 6大不变量 + Chaos演练）
 */
(function (global) {
  "use strict";

  class SeededRNG {
    constructor(seed) {
      this.initialSeed = (Number(seed) >>> 0) || 20280101;
      this.state = this.initialSeed;
      this.calls = 0;
    }

    next() {
      this.calls += 1;
      let t = (this.state = (this.state + 0x6d2b79f5) >>> 0);
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }

    choice(arr) {
      if (!arr || arr.length === 0) return null;
      return arr[Math.floor(this.next() * arr.length)];
    }
  }

  class CombatEngine {
    constructor(configs, seed = null) {
      this.constants = configs.constants;
      this.buffDefs = configs.buffs;
      this.skillDefs = configs.skills;
      this.unitTemplates = configs.units;
      this.blessingsCatalog = configs.blessings || [];
      this.campaigns = configs.campaigns || null;
      this.expedition = configs.expedition || null;

      this.seed = seed !== null ? Number(seed) : this.constants.default_seed;
      this.rng = new SeededRNG(this.seed);

      this.onStoryEvent = null;

      this.chaosFlags = {
        negativeShieldOverflow: false,
        disableSpClamp: false,
        zombieDotAction: false
      };

      this.activeBlessings = [];
      this.activeTechniques = [];
      this.equippedLightCones = {}; // { allyId: lightConeId }
      this.currentChapterId = "act1";
      this.actionTape = [];
      this.visualQueue = []; // Rich choreography beats consumed by 2.5D StageDirector!

      this.reset({ preset: "standard", chapterId: "act1", seed: this.seed, blessings: [] });
    }

    hasBlessing(id) {
      return this.activeBlessings.includes(id);
    }

    consumeVisualQueue() {
      const q = this.visualQueue;
      this.visualQueue = [];
      return q;
    }

    _pushBeat(beat) {
      this.visualQueue.push(beat);
    }

    reset(options = {}) {
      const preset = typeof options === "string" ? options : options.preset || "standard";
      const seedArg = typeof options === "string" ? arguments[1] : options.seed;
      const chapterId = typeof options === "object" && options.chapterId ? options.chapterId : this.currentChapterId;
      const blessings = typeof options === "object" && Array.isArray(options.blessings)
        ? [...options.blessings]
        : [...this.activeBlessings];
      const techniques = typeof options === "object" && Array.isArray(options.techniques)
        ? [...options.techniques]
        : [];
      const lightCones = typeof options === "object" && options.lightCones
        ? { ...options.lightCones }
        : { ...this.equippedLightCones };

      if (seedArg !== null && seedArg !== undefined && !Number.isNaN(Number(seedArg))) {
        this.seed = Number(seedArg) >>> 0;
      }
      this.preset = preset;
      this.currentChapterId = chapterId;
      this.activeBlessings = blessings;
      this.activeTechniques = techniques;
      this.equippedLightCones = lightCones;
      this.rng = new SeededRNG(this.seed);

      this.turnCount = 0;
      this.totalElapsedAV = 0;
      this.sp = this.constants.initial_sp;
      this.status = "running";
      this.currentActor = null;
      this.awaitingPlayerInput = false;
      this.logs = [];
      this.actionTape = [];
      this.visualQueue = [];
      this.triggeredStoryFlags = new Set();

      this.metrics = {
        totalDamageByAllies: 0,
        totalDamageByEnemies: 0,
        totalHeals: 0,
        totalShields: 0,
        breaksTriggered: 0,
        chargeInterrupts: 0,
        followupsTriggered: 0,
        countersTriggered: 0,
        ultsCast: 0,
        dotKills: 0,
        stunSkips: 0,
        avRecalculations: 0,
        maxChainDepthSeen: 0,
        bossPhase2Triggered: 0
      };

      this.allies = this.unitTemplates.allies.map((tpl, idx) =>
        this._createUnit(tpl, "ally", idx)
      );

      let enemyTpls = this.unitTemplates.enemies;
      if (preset === "standard" && this.campaigns && this.unitTemplates.enemy_catalog) {
        const chap = this.campaigns.chapters.find((c) => c.id === chapterId);
        if (chap && Array.isArray(chap.enemy_ids)) {
          enemyTpls = chap.enemy_ids
            .map((eid) => this.unitTemplates.enemy_catalog[eid])
            .filter(Boolean);
        }
      }

      const seenIds = {};
      this.enemies = enemyTpls.map((tpl, idx) => {
        const copy = { ...tpl };
        seenIds[copy.id] = (seenIds[copy.id] || 0) + 1;
        if (seenIds[copy.id] > 1) {
          copy.id = `${copy.id}_${seenIds[copy.id]}`;
          copy.name = `${copy.name} ${seenIds[copy.id]}`;
        }
        return this._createUnit(copy, "enemy", idx);
      });

      this.units = [...this.allies, ...this.enemies];

      // Apply Equipped Receptor Light Cones
      if (this.expedition && Array.isArray(this.expedition.light_cones)) {
        for (const ally of this.allies) {
          const lcId = this.equippedLightCones[ally.id];
          if (!lcId) continue;
          const lc = this.expedition.light_cones.find((x) => x.id === lcId);
          if (!lc) continue;
          ally.equipped_lc = lc;
          if (lc.atk_bonus_pct) ally.base_atk = Math.round(ally.base_atk * (1 + lc.atk_bonus_pct));
          if (lc.def_bonus_pct) ally.base_def = Math.round(ally.base_def * (1 + lc.def_bonus_pct));
          if (lc.hp_bonus_pct) {
            ally.max_hp = Math.round(ally.max_hp * (1 + lc.hp_bonus_pct));
            ally.hp = ally.max_hp;
          }
          if (lc.spd_bonus_flat) ally.base_spd += lc.spd_bonus_flat;
          if (lc.crit_rate_bonus) ally.crit_rate += lc.crit_rate_bonus;
          if (lc.crit_dmg_bonus) ally.crit_dmg += lc.crit_dmg_bonus;
          ally.av = this.constants.action_gauge_distance / this.getEffectiveSpd(ally);
          this._log("buff", `[光锥武装] ${ally.name} 装备${lc.name}生效`);
        }
      }

      // Apply Start-of-Battle Blessings
      if (this.hasBlessing("chemotaxis_surge")) {
        for (const a of this.allies) {
          a.base_spd = Number((a.base_spd * 1.14).toFixed(2));
          a.av = (this.constants.action_gauge_distance / this.getEffectiveSpd(a)) * 0.80;
        }
        this._log("buff", "[祝福·趋化因子疾行] 全队基础速度+14%，开局行动提前20%");
      }

      // Apply Pre-Battle Techniques (秘技切入演出！)
      this._applyPreBattleTechniques();

      this._log(
        "gm",
        `对局初始化 | 关卡=${this.currentChapterId} | 场景=${preset} | Seed=${this.seed} | 祝福=${this.activeBlessings.length} | 秘技=${this.activeTechniques.length}`
      );

      if (preset !== "standard") {
        this._applyPreset(preset);
      }

      this.lastInvariants = this.checkInvariants();
      this.advanceToNextActor();
    }

    _applyPreBattleTechniques() {
      if (!this.activeTechniques || this.activeTechniques.length === 0) return;
      for (const tid of this.activeTechniques) {
        if (tid === "tech_cd8") {
          const tk = this.getUnit("t_killer");
          for (const e of this.getAlive("enemy")) {
            if (e.max_toughness > 0) {
              e.toughness = Math.max(5, e.toughness - 20);
            }
            this.applyBuff(e, "cytolysis_dot", tk, 2, 1);
          }
          this._pushBeat({ type: "technique_entry", allyId: "t_killer", title: "秘技 · 靶向潜行", subtitle: "全体敌人削韧 -20 & 细胞裂解" });
          this._log("chain", "✦ [战前秘技] 凛刃·CD8 发动【靶向潜行】！敌方全体削韧-20并挂裂解！");
        } else if (tid === "tech_nk") {
          const nk = this.getUnit("nk_cell");
          for (const a of this.allies) {
            this.applyBuff(a, "spd_up", nk, 2, 1);
          }
          if (nk) this.addEnergy(nk, 35);
          this._pushBeat({ type: "technique_entry", allyId: "nk_cell", title: "秘技 · 先天猎杀嗅觉", subtitle: "全队亢奋加速 & 绯咲回能+35" });
          this._log("chain", "✦ [战前秘技] 绯咲·NK-09 发动【先天猎杀嗅觉】！全队提速15%！");
        } else if (tid === "tech_m1") {
          const mac = this.getUnit("macrophage");
          for (const a of this.allies) {
            this.grantShield(a, 260, 2);
          }
          if (mac) this.applyBuff(mac, "counter_stance", mac, 2, 1);
          this._pushBeat({ type: "technique_entry", allyId: "macrophage", title: "秘技 · 预先吞噬壁垒", subtitle: "全队展开护盾 & 反击警戒" });
          this._log("chain", "✦ [战前秘技] 磐盾·M1 发动【预先吞噬壁垒】！全队获260护盾并开启反击！");
        } else if (tid === "tech_igg") {
          this.sp = Math.min(this.constants.max_sp, this.sp + 2);
          for (const a of this.allies) {
            this.advanceAction(a, 0.18, "秘技预激");
          }
          this._pushBeat({ type: "technique_entry", allyId: "b_plasma", title: "秘技 · 体液免疫预激", subtitle: "战技点 +2 & 全队行动提前18%" });
          this._log("chain", "✦ [战前秘技] 律音·IgG-IV 发动【体液免疫预激】！战技点+2，全队拉条18%！");
        }
      }
    }

    _createUnit(tpl, team, slot) {
      const unit = {
        id: tpl.id,
        name: tpl.name,
        bio_title: tpl.bio_title || tpl.name,
        codename: tpl.codename || tpl.id,
        role: tpl.role || "",
        portrait: tpl.portrait || "",
        sprite: tpl.sprite || tpl.portrait || "",
        lore: tpl.lore || "",
        team,
        slot,
        element: tpl.element,
        weaknesses: tpl.weaknesses ? [...tpl.weaknesses] : [],
        max_hp: tpl.max_hp,
        hp: tpl.max_hp,
        base_atk: tpl.atk,
        base_def: tpl.def,
        base_spd: tpl.spd,
        crit_rate: tpl.crit_rate || 0.1,
        crit_dmg: tpl.crit_dmg || 1.5,
        max_energy: tpl.max_energy || 0,
        energy: tpl.init_energy || 0,
        max_toughness: tpl.max_toughness || 0,
        toughness: tpl.max_toughness || 0,
        shield: 0,
        shield_duration: 0,
        skills: tpl.skills || {},
        pattern: tpl.pattern ? [...tpl.pattern] : [],
        phase2_pattern: tpl.phase2_pattern ? [...tpl.phase2_pattern] : null,
        patternIndex: 0,
        charging_skill: null, // Non-null when telegraphing a heavy charge move!
        enrage_hp_threshold: tpl.enrage_hp_threshold || null,
        half_hp_triggered: false,
        enraged: false,
        equipped_lc: null,
        alive: true,
        buffs: [],
        av: 0
      };
      unit.av = this.constants.action_gauge_distance / this.getEffectiveSpd(unit);
      return unit;
    }

    _applyPreset(preset) {
      if (preset === "dot_lethal") {
        const virus = this.enemies[0];
        const tk = this.getUnit("t_killer");
        virus.hp = 160;
        virus.av = 5;
        this.applyBuff(virus, "cytolysis_dot", tk, 2, 3);
        this.enemies.forEach((e, idx) => { if (idx !== 0) e.av = 85; });
        this.allies.forEach((a) => (a.av = a.id === "t_killer" ? 0 : 60));
        this._log("gm", "[QA预设2] 刺突病毒残血160 + 3层裂解DoT(AV=5)，用凛刃攻击后即可观测回合初DoT致死跳过回合！");
      } else if (preset === "break_chain") {
        this.allies.forEach((a) => (a.energy = a.max_energy));
        this.sp = 5;
        this.enemies.forEach((e) => {
          e.toughness = Math.min(e.max_toughness, 20);
          e.hp = Math.round(e.max_hp * 0.55);
          if (e.id.includes("boss") || e.id.includes("bacterium")) {
            e.charging_skill = e.id.includes("boss") ? "boss_cataclysm" : "bact_overload";
          }
        });
        const mac = this.getUnit("macrophage");
        this.applyBuff(mac, "counter_stance", mac, 2, 1);
        this._log("gm", "[QA预设3] 全员满能+敌人高危蓄力残韧20，一键体验【大招插队→弱点击破打断蓄力→绯咲瞬身追击】！");
      } else if (preset === "speed_extreme") {
        const plasma = this.getUnit("b_plasma");
        const e0 = this.enemies[0];
        const oldPSpd = this.getEffectiveSpd(plasma);
        plasma.base_spd = 420;
        this._recalcAvOnSpeedChange(plasma, oldPSpd);
        const oldESpd = this.getEffectiveSpd(e0);
        e0.base_spd = 2;
        this._recalcAvOnSpeedChange(e0, oldESpd);
        this.applyBuff(e0, "spd_down", plasma, 3, 1);
        this.sp = 5;
        this._log("gm", "[QA预设4] 律音超高速420 SPD + 敌方极限低速(防除零min_speed=1)，检验变速动态AV重算！");
      } else if (preset === "boss_phase2_hell") {
        this.allies.forEach((a) => (a.energy = a.max_energy));
        this.sp = 5;
        const boss = this.getUnit("tumor_boss") || this.enemies[this.enemies.length - 1];
        boss.hp = Math.round(boss.max_hp * 0.52);
        boss.toughness = 20;
        boss.charging_skill = "boss_cataclysm";
        const tk = this.getUnit("t_killer");
        this.applyBuff(boss, "cytolysis_dot", tk, 2, 2);
        this.allies.forEach((a) => (a.av = a.id === "t_killer" ? 0 : 40));
        this._log("gm", "[QA预设5] Boss 52%血量临界 + 高危蓄力 + 残韧性20！一击同时触发【蓄力破韧打断+绯咲追击+Boss二阶段觉醒】！");
      }
    }

    getUnit(id) {
      return this.units.find((u) => u.id === id) || null;
    }

    getAlive(team) {
      return (team === "ally" ? this.allies : this.enemies).filter((u) => u.alive);
    }

    // Preview exact targets & toughness reduction BEFORE confirming skill (for Star-Rail UI aim reticle!)
    previewSkillImpact(caster, skillId, preferredTargetId) {
      const skill = this.skillDefs[skillId];
      if (!caster || !skill) return { targetIds: [], primaryId: null, toughnessMap: {} };
      const targets = this._resolveTargets(caster, skill, preferredTargetId);
      const toughnessMap = {};
      targets.forEach((t, idx) => {
        const isSplash = skill.target_type === "opponent_blast" && idx > 0;
        let tDmg = isSplash ? skill.splash_toughness_dmg || 0 : skill.toughness_dmg || 0;
        if (caster.team === "ally" && this.hasBlessing("checkpoint_breaker")) {
          tDmg = Math.round(tDmg * 1.30);
        }
        if (t.team === "enemy" && t.weaknesses.includes(skill.element) && t.toughness > 0) {
          toughnessMap[t.id] = Math.min(t.toughness, tDmg);
        } else {
          toughnessMap[t.id] = 0;
        }
      });
      return {
        skill,
        primaryId: targets[0]?.id || null,
        targetIds: targets.map((t) => t.id),
        toughnessMap
      };
    }

    // Preview next enemy intent (so players can strategize around Boss charging & AoE!)
    getEnemyIntent(enemy) {
      if (!enemy || !enemy.alive || enemy.team !== "enemy") return null;
      if (enemy.charging_skill) {
        const cSkill = this.skillDefs[enemy.charging_skill];
        return {
          isCharging: true,
          skillName: cSkill ? cSkill.name : "高危爆发",
          tag: "⚠️ 高危蓄力 · 破韧可打断"
        };
      }
      const pat = enemy.enraged && enemy.phase2_pattern ? enemy.phase2_pattern : enemy.pattern;
      if (!pat || !pat.length) return null;
      const nextSkill = this.skillDefs[pat[enemy.patternIndex % pat.length]];
      if (!nextSkill) return null;
      if (nextSkill.starts_charge) {
        return { isCharging: false, willCharge: true, skillName: nextSkill.name, tag: "即将蓄力" };
      }
      const scope = nextSkill.target_type === "opponent_all" ? "群攻" : (nextSkill.target_type.startsWith("ally") || nextSkill.target_type === "self" ? "增益" : "单攻");
      return { isCharging: false, skillName: nextSkill.name, tag: `意图: ${scope}` };
    }

    getEffectiveAtk(u) {
      let pct = 0;
      for (const b of u.buffs) {
        const def = this.buffDefs[b.id];
        if (def?.stat_mods?.atk_pct) pct += def.stat_mods.atk_pct * b.stacks;
      }
      return u.base_atk * Math.max(0.1, 1 + pct);
    }

    getEffectiveDef(u) {
      let pct = 0;
      for (const b of u.buffs) {
        const def = this.buffDefs[b.id];
        if (def?.stat_mods?.def_pct) pct += def.stat_mods.def_pct * b.stacks;
      }
      if (u.team === "ally" && u.shield > 0 && this.hasBlessing("bio_barrier_plus")) pct += 0.20;
      return u.base_def * Math.max(0.1, 1 + pct);
    }

    getEffectiveSpd(u) {
      let pct = 0;
      for (const b of u.buffs) {
        const def = this.buffDefs[b.id];
        if (def?.stat_mods?.spd_pct) pct += def.stat_mods.spd_pct * b.stacks;
      }
      const raw = u.base_spd * Math.max(0.1, 1 + pct);
      return Math.min(this.constants.max_speed, Math.max(this.constants.min_speed, raw));
    }

    getDmgBonus(u, skillKind = "basic") {
      let pct = 0;
      for (const b of u.buffs) {
        const def = this.buffDefs[b.id];
        if (def?.stat_mods?.dmg_pct) pct += def.stat_mods.dmg_pct * b.stacks;
      }
      if (u.team === "ally" && (skillKind === "followup" || skillKind === "counter") && this.hasBlessing("cytokine_resonance")) {
        pct += 0.45;
      }
      return Math.max(0.1, 1 + pct);
    }

    getVulnMult(u) {
      let pct = 0;
      for (const b of u.buffs) {
        const def = this.buffDefs[b.id];
        if (def?.stat_mods?.vuln_pct) pct += def.stat_mods.vuln_pct * b.stacks;
      }
      return Math.max(0.5, 1 + pct);
    }

    hasBuff(u, buffId) {
      return u.buffs.some((b) => b.id === buffId);
    }

    hasDebuff(u) {
      return u.buffs.some((b) => b.type === "debuff");
    }

    _recalcAvOnSpeedChange(u, oldSpd) {
      if (!u.alive) return;
      const newSpd = this.getEffectiveSpd(u);
      if (Math.abs(newSpd - oldSpd) > 1e-6) {
        const oldAv = u.av;
        u.av = Math.max(0, (oldAv * oldSpd) / newSpd);
        this.metrics.avRecalculations += 1;
        this._log("av", `[AV动态重算] ${u.name} 速度 ${oldSpd.toFixed(1)}→${newSpd.toFixed(1)} | AV ${oldAv.toFixed(1)}→${u.av.toFixed(1)}`);
      }
    }

    advanceAction(u, pct, reason = "拉条") {
      if (!u.alive || pct <= 0) return;
      const oldAv = u.av;
      u.av = Math.max(0, u.av - this.constants.action_gauge_distance * pct);
      this._pushBeat({ type: "av_shift", unitId: u.id, text: `▲ 行动提前 ${Math.round(pct * 100)}%` });
      this._log("av", `[${reason}] ${u.name} 行动提前 ${Math.round(pct * 100)}% | AV ${oldAv.toFixed(1)}→${u.av.toFixed(1)}`);
    }

    delayAction(u, pct, reason = "推条") {
      if (!u.alive || pct <= 0) return;
      const oldAv = u.av;
      u.av = u.av + this.constants.action_gauge_distance * pct;
      this._pushBeat({ type: "av_shift", unitId: u.id, text: `▼ 行动延后 ${Math.round(pct * 100)}%` });
      this._log("av", `[${reason}] ${u.name} 行动延后 ${Math.round(pct * 100)}% | AV ${oldAv.toFixed(1)}→${u.av.toFixed(1)}`);
    }

    applyBuff(target, buffId, source, durationOverride = null, stacksToAdd = 1) {
      if (!target.alive) return false;
      const def = this.buffDefs[buffId];
      if (!def) return false;

      const oldSpd = this.getEffectiveSpd(target);
      let duration = durationOverride || def.default_duration;
      if (def.category === "dot" && source && source.team === "ally" && this.hasBlessing("lysis_amp")) {
        duration += 1;
      }

      const existing = target.buffs.find((b) => b.id === buffId);
      const sourceAtk = source ? this.getEffectiveAtk(source) : 200;
      const sourceTeam = source ? source.team : "enemy";

      if (existing) {
        existing.stacks = Math.min(def.max_stacks, existing.stacks + stacksToAdd);
        existing.duration = Math.max(existing.duration, duration);
        existing.source_atk = Math.max(existing.source_atk, sourceAtk);
      } else {
        target.buffs.push({
          id: def.id,
          name: def.name,
          type: def.type,
          category: def.category,
          stacks: Math.min(def.max_stacks, stacksToAdd),
          duration,
          source_atk: sourceAtk,
          source_team: sourceTeam
        });
      }

      this._pushBeat({ type: "status_pop", unitId: target.id, text: def.name, isDebuff: def.type === "debuff" });
      this._log("buff", `[状态施加] ${target.name} 获得【${def.name}】(${duration}回合)`);
      this._recalcAvOnSpeedChange(target, oldSpd);
      return true;
    }

    cleanseDebuffs(target, count = 1) {
      if (!target.alive) return 0;
      const oldSpd = this.getEffectiveSpd(target);
      let removed = 0;
      for (let i = target.buffs.length - 1; i >= 0 && removed < count; i--) {
        if (target.buffs[i].type === "debuff") {
          const name = target.buffs[i].name;
          target.buffs.splice(i, 1);
          removed += 1;
          this._pushBeat({ type: "status_pop", unitId: target.id, text: `净化·${name}`, isDebuff: false });
          this._log("buff", `[净化] ${target.name} 移除了负面状态【${name}】`);
        }
      }
      this._recalcAvOnSpeedChange(target, oldSpd);
      return removed;
    }

    grantShield(target, amount, duration = 2) {
      if (!target.alive) return;
      const mult = target.team === "ally" && this.hasBlessing("bio_barrier_plus") ? 1.35 : 1.0;
      const val = Math.max(0, Math.round(amount * mult));
      target.shield = Math.max(target.shield, val);
      target.shield_duration = Math.max(target.shield_duration, duration);
      this.metrics.totalShields += val;
      this._pushBeat({ type: "shield_pop", unitId: target.id, amount: val });
      this._log("buff", `[护盾] ${target.name} 护盾更新为 ${target.shield}（${target.shield_duration}回合）`);
    }

    healUnit(target, amount) {
      if (!target.alive) return 0;
      const mult = target.team === "ally" && this.hasBlessing("affinity_maturation") ? 1.30 : 1.0;
      const raw = Math.max(0, Math.round(amount * mult));
      const actual = Math.min(target.max_hp - target.hp, raw);
      target.hp = Math.min(target.max_hp, target.hp + raw);
      this.metrics.totalHeals += actual;
      if (target.team === "ally" && this.hasBlessing("affinity_maturation")) {
        this.addEnergy(target, 8);
      }
      this._pushBeat({ type: "heal_pop", unitId: target.id, amount: actual || raw });
      this._log("buff", `[治疗] ${target.name} 回复 ${actual} HP（当前 ${target.hp}/${target.max_hp}）`);
      return actual;
    }

    addEnergy(u, amount) {
      if (!u.alive || u.max_energy <= 0) return;
      u.energy = Math.min(u.max_energy, Math.max(0, Math.round(u.energy + amount)));
    }

    getTimelinePreview() {
      return this.units
        .filter((u) => u.alive)
        .slice()
        .sort((a, b) => {
          if (Math.abs(a.av - b.av) > 1e-6) return a.av - b.av;
          if (a.team !== b.team) return a.team === "ally" ? -1 : 1;
          return a.slot - b.slot;
        });
    }

    advanceToNextActor() {
      if (this._checkBattleEnd()) {
        this.awaitingPlayerInput = false;
        this.currentActor = null;
        return;
      }

      while (this.status === "running") {
        if (this.turnCount >= this.constants.max_turns_safety_limit) {
          this.status = "draw_limit";
          this.awaitingPlayerInput = false;
          this.currentActor = null;
          this._log("av", `[安全上限] 达到最大回合数 ${this.constants.max_turns_safety_limit}，自动终止`);
          return;
        }

        const ordered = this.getTimelinePreview();
        if (ordered.length === 0) {
          this._checkBattleEnd();
          return;
        }

        const actor = ordered[0];
        const minAv = Math.max(0, actor.av);
        this.totalElapsedAV += minAv;
        for (const u of ordered) {
          u.av = Math.max(0, u.av - minAv);
        }

        this.turnCount += 1;
        this.currentActor = actor;
        this._log("av", `=== 第 ${this.turnCount} 回合 | ${actor.name} 行动（推进AV ${minAv.toFixed(1)}）===`);

        if (this.turnCount === 4) {
          this._emitStory("turn_4");
        }

        if (actor.team === "enemy" && actor.max_toughness > 0 && actor.toughness === 0) {
          actor.toughness = actor.max_toughness;
          actor.buffs = actor.buffs.filter((b) => b.id !== "vulnerable_break");
          this._pushBeat({ type: "status_pop", unitId: actor.id, text: "抗原膜恢复", isDebuff: false });
          this._log("buff", `[韧性恢复] ${actor.name} 恢复满抗原膜 (${actor.max_toughness})`);
        }

        const diedFromDot = this._resolveTurnStartDots(actor);
        if (diedFromDot && !this.chaosFlags.zombieDotAction) {
          this.metrics.dotKills += 1;
          this._log("dmg", `[DoT致死跳过回合] ${actor.name} 于回合初持续伤害阵亡，跳过行动！`);
          this.currentActor = null;
          this.lastInvariants = this.checkInvariants();
          if (this._checkBattleEnd()) {
            this.awaitingPlayerInput = false;
            return;
          }
          continue;
        }

        if (this.hasBuff(actor, "stun")) {
          this.metrics.stunSkips += 1;
          this._pushBeat({ type: "status_pop", unitId: actor.id, text: "免疫抑制 · 跳过回合", isDebuff: true });
          this._log("buff", `[控制跳过] ${actor.name} 处于【免疫抑制】眩晕状态，跳过本回合！`);
          this._endTurnForActor(actor);
          this.lastInvariants = this.checkInvariants();
          continue;
        }

        this.lastInvariants = this.checkInvariants();
        this.awaitingPlayerInput = actor.team === "ally";
        return;
      }
    }

    _resolveTurnStartDots(actor) {
      const dots = actor.buffs.filter((b) => b.category === "dot");
      for (const dot of dots) {
        if (!actor.alive) break;
        const def = this.buffDefs[dot.id];
        if (!def) continue;
        const defMult =
          this.constants.def_formula_constant /
          (this.constants.def_formula_constant + this.getEffectiveDef(actor));
        const dotMult = dot.source_team === "ally" && this.hasBlessing("lysis_amp") ? 1.60 : 1.0;
        const raw = dot.source_atk * def.dot_atk_ratio * dot.stacks * defMult * this.getVulnMult(actor) * dotMult;
        const dmg = Math.max(1, Math.round(raw));
        this._applyDamageRaw(null, actor, dmg, {
          label: `DoT·${dot.name}`,
          isCrit: false,
          isDot: true,
          element: "toxin",
          hitSplit: [1.0]
        });
      }
      return !actor.alive;
    }

    _endTurnForActor(actor) {
      if (actor.alive) {
        const oldSpd = this.getEffectiveSpd(actor);
        for (let i = actor.buffs.length - 1; i >= 0; i--) {
          actor.buffs[i].duration -= 1;
          if (actor.buffs[i].duration <= 0) {
            const expired = actor.buffs.splice(i, 1)[0];
            this._log("buff", `[状态结束] ${actor.name} 的【${expired.name}】已过期`);
          }
        }
        if (actor.shield > 0) {
          actor.shield_duration -= 1;
          if (actor.shield_duration <= 0) {
            actor.shield = 0;
            actor.shield_duration = 0;
          }
        }
        this._recalcAvOnSpeedChange(actor, oldSpd);
        actor.av = this.constants.action_gauge_distance / this.getEffectiveSpd(actor);
      }
    }

    canCastUltimate(allyId) {
      if (this.status !== "running") return false;
      const u = this.getUnit(allyId);
      if (!u || u.team !== "ally" || !u.alive) return false;
      if (this.hasBuff(u, "stun")) return false;
      return u.energy >= u.max_energy;
    }

    executePlayerAction(actionKind, targetId, recordTape = true) {
      if (this.status !== "running" || !this.awaitingPlayerInput || !this.currentActor) {
        return { ok: false, reason: "当前非我方行动时机" };
      }
      const actor = this.currentActor;
      const skillId = actor.skills[actionKind];
      const skill = this.skillDefs[skillId];
      if (!skill) return { ok: false, reason: "技能不存在" };

      if (!this.chaosFlags.disableSpClamp && skill.sp_delta < 0 && this.sp < Math.abs(skill.sp_delta)) {
        this._log("gm", `[边界拦截] ${actor.name} 尝试释放战技但 ATP=0，已拦截！`);
        return { ok: false, reason: "战技点不足！" };
      }

      if (recordTape) {
        this.actionTape.push({ turn: this.turnCount, type: actionKind, actorId: actor.id, targetId });
      }

      this.awaitingPlayerInput = false;
      this.sp = this.chaosFlags.disableSpClamp
        ? this.sp + skill.sp_delta
        : Math.min(this.constants.max_sp, Math.max(this.constants.min_sp, this.sp + skill.sp_delta));

      const reactionQueue = [];
      const cycleCtx = { nkTriggers: 0, chainDepth: 0 };

      this._executeSkill(actor, skill, targetId, reactionQueue, cycleCtx);
      this._drainReactionQueue(reactionQueue, cycleCtx);

      this._endTurnForActor(actor);
      this.currentActor = null;
      this.lastInvariants = this.checkInvariants();

      if (!this._checkBattleEnd()) {
        this.advanceToNextActor();
      }
      return { ok: true };
    }

    castUltimate(allyId, targetId = null, recordTape = true) {
      if (!this.canCastUltimate(allyId)) {
        return { ok: false, reason: "能量不足或角色无法释放终结技" };
      }
      const caster = this.getUnit(allyId);
      const skill = this.skillDefs[caster.skills.ult];
      if (recordTape) {
        this.actionTape.push({ turn: this.turnCount, type: "ult", actorId: allyId, targetId });
      }
      caster.energy = 0;
      this.metrics.ultsCast += 1;

      if (this.hasBlessing("memory_atp")) {
        this.sp = Math.min(this.constants.max_sp, this.sp + 1);
        this._log("buff", "[祝福·记忆线粒体供能] 释放终结技回复 1 点战技点");
      }

      this._log("chain", `★ [终结技插队] ${caster.name} 释放【${skill.name}】！`);
      const reactionQueue = [];
      const cycleCtx = { nkTriggers: 0, chainDepth: 0 };
      this._executeSkill(caster, skill, targetId, reactionQueue, cycleCtx);
      this._drainReactionQueue(reactionQueue, cycleCtx);

      this.lastInvariants = this.checkInvariants();
      if (this._checkBattleEnd()) {
        this.awaitingPlayerInput = false;
        this.currentActor = null;
      }
      return { ok: true };
    }

    executeEnemyTurn() {
      if (this.status !== "running" || !this.currentActor || this.currentActor.team !== "enemy") {
        return { ok: false };
      }
      const actor = this.currentActor;
      let skillId = null;

      // Check if enemy finished charging a telegraphed heavy skill!
      if (actor.charging_skill) {
        skillId = actor.charging_skill;
        actor.charging_skill = null;
      } else {
        const activePattern = actor.enraged && actor.phase2_pattern ? actor.phase2_pattern : actor.pattern;
        skillId = activePattern[actor.patternIndex % activePattern.length];
        actor.patternIndex += 1;
      }

      const skill = this.skillDefs[skillId];
      const aliveAllies = this.getAlive("ally");
      const target = this.rng.choice(aliveAllies);
      const reactionQueue = [];
      const cycleCtx = { nkTriggers: 0, chainDepth: 0 };

      this._executeSkill(actor, skill, target ? target.id : null, reactionQueue, cycleCtx);
      this._drainReactionQueue(reactionQueue, cycleCtx);

      this._endTurnForActor(actor);
      this.currentActor = null;
      this.lastInvariants = this.checkInvariants();

      if (!this._checkBattleEnd()) {
        this.advanceToNextActor();
      }
      return { ok: true };
    }

    _resolveTargets(caster, skill, preferredTargetId) {
      const oppTeam = caster.team === "ally" ? "enemy" : "ally";
      const sameTeam = caster.team;

      if (skill.target_type === "self") return [caster];
      if (skill.target_type === "opponent_all") return this.getAlive(oppTeam);
      if (skill.target_type === "ally_all") return this.getAlive(sameTeam);

      if (skill.target_type === "ally_single") {
        const aliveSame = this.getAlive(sameTeam);
        const found = aliveSame.find((u) => u.id === preferredTargetId);
        return [found || aliveSame[0]].filter(Boolean);
      }

      const aliveOpp = this.getAlive(oppTeam);
      if (aliveOpp.length === 0) return [];
      const primary = aliveOpp.find((u) => u.id === preferredTargetId) || aliveOpp[0];

      if (skill.target_type === "opponent_blast") {
        const pool = oppTeam === "enemy" ? this.enemies : this.allies;
        const result = [primary];
        const left = pool[primary.slot - 1];
        const right = pool[primary.slot + 1];
        if (left && left.alive) result.push(left);
        if (right && right.alive) result.push(right);
        return result;
      }

      return [primary];
    }

    _executeSkill(caster, skill, targetId, reactionQueue, cycleCtx) {
      if (!caster.alive) return;
      const targets = this._resolveTargets(caster, skill, targetId);
      if (skill.energy_gain) {
        this.addEnergy(caster, skill.energy_gain);
      }

      const isAttack = Boolean(skill.atk_ratio || skill.def_ratio);
      this._pushBeat({
        type: "skill_cast",
        casterId: caster.id,
        casterName: caster.name,
        casterTeam: caster.team,
        skillId: skill.id,
        skillName: skill.name,
        skillKind: skill.kind,
        animStyle: skill.anim_style || (isAttack ? "melee_flurry" : "harmonic_wave"),
        element: skill.element || caster.element,
        primaryTargetId: targets[0]?.id || null,
        targetIds: targets.map((t) => t.id)
      });

      this._log(
        skill.kind === "followup" || skill.kind === "counter" || skill.kind === "ult" ? "chain" : "dmg",
        `${caster.name} 施放【${skill.name}】`
      );

      if (skill.starts_charge && caster.alive) {
        caster.charging_skill = skill.starts_charge;
        const cName = this.skillDefs[skill.starts_charge]?.name || "高危爆发";
        this._pushBeat({ type: "charge_telegraph", unitId: caster.id, skillName: cName });
        this._log("chain", `⚠️ [高危蓄力预告] ${caster.name} 正在蓄力【${cName}】——击破其弱点可强行打断！`);
      }

      let enemyHitAnyAlly = false;

      targets.forEach((t, idx) => {
        if (!t.alive) return;
        const isSplash = skill.target_type === "opponent_blast" && idx > 0;

        if (isAttack) {
          const atkRatio = isSplash ? skill.splash_ratio || skill.atk_ratio : skill.atk_ratio || 0;
          const defRatio = skill.def_ratio || 0;
          const baseRaw = this.getEffectiveAtk(caster) * atkRatio + this.getEffectiveDef(caster) * defRatio;
          const defMult =
            this.constants.def_formula_constant /
            (this.constants.def_formula_constant + this.getEffectiveDef(t));

          let bonusCrit = 0;
          let bonusCritDmg = 0;
          if (caster.team === "ally" && this.hasBlessing("mhc_overdrive")) {
            bonusCrit += 0.15;
            bonusCritDmg += 0.35;
          }
          if (skill.bonus_crit_if_debuffed && (this.hasDebuff(t) || t.toughness === 0)) {
            bonusCrit += skill.bonus_crit_if_debuffed;
          }
          const critRate = Math.min(1, Math.max(0, caster.crit_rate + bonusCrit));
          const isCrit = this.rng.next() < critRate;
          const critMult = isCrit ? caster.crit_dmg + bonusCritDmg : 1.0;

          const rawDmg = baseRaw * defMult * this.getDmgBonus(caster, skill.kind) * this.getVulnMult(t) * critMult;
          const finalDmg = Math.max(1, Math.round(rawDmg));

          const prevHpRatio = t.hp / t.max_hp;
          this._applyDamageRaw(caster, t, finalDmg, {
            label: skill.name,
            isCrit,
            isDot: false,
            element: skill.element || caster.element,
            hitSplit: skill.hit_split || [1.0]
          });

          if (caster.team === "enemy" && t.team === "ally") {
            enemyHitAnyAlly = true;
            this.addEnergy(t, this.constants.hit_energy_gain);
          }

          // Toughness & Weakness Break (+ Charge Interrupt!)
          let tDmg = isSplash ? skill.splash_toughness_dmg || 0 : skill.toughness_dmg || 0;
          if (caster.team === "ally" && this.hasBlessing("checkpoint_breaker")) {
            tDmg = Math.round(tDmg * 1.30);
          }
          if (
            t.alive &&
            t.team === "enemy" &&
            t.max_toughness > 0 &&
            t.toughness > 0 &&
            tDmg > 0 &&
            t.weaknesses.includes(skill.element)
          ) {
            t.toughness = Math.max(0, t.toughness - tDmg);
            if (t.toughness === 0) {
              this.metrics.breaksTriggered += 1;
              const wasCharging = Boolean(t.charging_skill);
              if (wasCharging) {
                t.charging_skill = null;
                this.metrics.chargeInterrupts += 1;
                this.sp = Math.min(this.constants.max_sp, this.sp + 1);
                this._log("chain", `✦ [蓄力击破打断!] ${t.name} 的高危蓄力被强行击碎！重创易伤并奖励 +1 战技点！`);
              }

              const breakBonusMult = (this.hasBlessing("complement_cascade") ? 1.35 : 1.0) * (wasCharging ? 1.50 : 1.0);
              const breakDmg = Math.max(
                1,
                Math.round(
                  this.getEffectiveAtk(caster) *
                    this.constants.break_damage_multiplier *
                    breakBonusMult *
                    (this.constants.def_formula_constant /
                      (this.constants.def_formula_constant + this.getEffectiveDef(t)))
                )
              );

              this._pushBeat({
                type: "weakness_break",
                casterId: caster.id,
                targetId: t.id,
                targetName: t.name,
                breakDmg,
                element: skill.element,
                interrupted: wasCharging
              });

              this._applyDamageRaw(caster, t, breakDmg, {
                label: wasCharging ? "蓄力打断·超击破" : "弱点击破",
                isCrit: false,
                isBreak: true,
                element: skill.element,
                hitSplit: [1.0]
              });

              if (this.hasBlessing("complement_cascade")) {
                this.getAlive("ally").forEach((a) => this.addEnergy(a, 12));
              }
              this._emitStory("first_break");
              if (t.alive) {
                const delayPct =
                  this.constants.break_delay_pct +
                  (this.hasBlessing("checkpoint_breaker") ? 0.15 : 0) +
                  (wasCharging ? 0.20 : 0);
                this.delayAction(t, delayPct, wasCharging ? "打断重创推条" : "击破推条");
                this.applyBuff(t, "vulnerable_break", caster, wasCharging ? 2 : 1, 1);
                this._queueNkFollowup(t, wasCharging ? "击破打断追击" : "弱点击破追击", reactionQueue, cycleCtx);
              }
            }
          }

          // Half-HP Trigger -> Boss Phase 2 Transition + NK Follow-up
          if (
            t.alive &&
            t.team === "enemy" &&
            !t.half_hp_triggered &&
            prevHpRatio > 0.5 &&
            t.hp / t.max_hp <= 0.5
          ) {
            t.half_hp_triggered = true;
            if (t.enrage_hp_threshold && !t.enraged) {
              t.enraged = true;
              t.charging_skill = null;
              this.metrics.bossPhase2Triggered += 1;
              t.buffs = t.buffs.filter((b) => b.type !== "debuff");
              this.applyBuff(t, "enrage_buff", t, 99, 1);
              this.advanceAction(t, 0.25, "二阶段觉醒自拉条");
              this.getAlive("ally").forEach((a) => {
                this.applyBuff(a, "memory_awakening", a, 3, 1);
                this.addEnergy(a, 25);
              });
              this._pushBeat({ type: "boss_phase2", bossId: t.id, bossName: t.name });
              this._log("chain", `⚠️ [Boss二阶段转场] ${t.name} 撕裂 PD-L1 伪装进入狂暴态！我方触发【免疫记忆觉醒】全员回能+25！`);
              this._emitStory("boss_phase2");
            }
            this._queueNkFollowup(t, "半血破绽追击", reactionQueue, cycleCtx);
          }
        }

        if (skill.heal_caster_max_hp_pct) {
          this.healUnit(t, caster.max_hp * skill.heal_caster_max_hp_pct);
        }
        if (skill.cleanse_count) {
          this.cleanseDebuffs(t, skill.cleanse_count);
        }
        if (skill.shield_def_ratio || skill.shield_flat) {
          const shieldAmt =
            this.getEffectiveDef(caster) * (skill.shield_def_ratio || 0) + (skill.shield_flat || 0);
          this.grantShield(t, shieldAmt, skill.shield_duration || 2);
        }
        if (skill.target_advance_pct && t.alive) {
          this.advanceAction(t, skill.target_advance_pct, `${skill.name}拉条`);
        }
        if (skill.apply_buff && t.alive) {
          if (this.rng.next() < skill.apply_buff.chance) {
            this.applyBuff(t, skill.apply_buff.buff_id, caster, skill.apply_buff.duration, 1);
          } else {
            this._pushBeat({ type: "status_pop", unitId: t.id, text: "抵抗", isDebuff: false });
            this._log("buff", `[效果抵抗] ${t.name} 抵抗了【${this.buffDefs[skill.apply_buff.buff_id].name}】`);
          }
        }
      });

      if (skill.self_heal_max_hp_pct && caster.alive) {
        this.healUnit(caster, caster.max_hp * skill.self_heal_max_hp_pct);
      }
      if (skill.ally_shield_def_ratio || skill.ally_shield_flat) {
        const amt =
          this.getEffectiveDef(caster) * (skill.ally_shield_def_ratio || 0) + (skill.ally_shield_flat || 0);
        for (const ally of this.getAlive("ally")) {
          this.grantShield(ally, amt, skill.shield_duration || 2);
        }
      }
      if (skill.self_buff && caster.alive) {
        this.applyBuff(caster, skill.self_buff.buff_id, caster, skill.self_buff.duration, skill.self_buff.stacks || 1);
      }
      if (skill.self_advance_pct && caster.alive) {
        this.advanceAction(caster, skill.self_advance_pct, `${skill.name}自拉条`);
      }

      if (enemyHitAnyAlly && caster.alive && caster.team === "enemy") {
        const mac = this.getUnit("macrophage");
        if (mac && mac.alive && this.hasBuff(mac, "counter_stance") && !this.hasBuff(mac, "stun")) {
          reactionQueue.push({
            type: "counter",
            casterId: mac.id,
            skillId: mac.skills.counter,
            targetId: caster.id,
            reason: "抗原呈递反击"
          });
        }
      }
    }

    _queueNkFollowup(enemyTarget, reason, reactionQueue, cycleCtx) {
      const nk = this.getUnit("nk_cell");
      if (!nk || !nk.alive || this.hasBuff(nk, "stun")) return;
      if (cycleCtx.nkTriggers >= 2) return;
      cycleCtx.nkTriggers += 1;
      reactionQueue.push({
        type: "followup",
        casterId: nk.id,
        skillId: nk.skills.followup,
        targetId: enemyTarget.id,
        reason
      });
    }

    _drainReactionQueue(reactionQueue, cycleCtx) {
      while (reactionQueue.length > 0 && this.status === "running") {
        if (cycleCtx.chainDepth >= this.constants.max_chain_depth) break;
        const evt = reactionQueue.shift();
        const caster = this.getUnit(evt.casterId);
        let target = this.getUnit(evt.targetId);
        if (!caster || !caster.alive) continue;
        if (!target || !target.alive) {
          const fallback = this.getAlive("enemy")[0];
          if (!fallback) break;
          target = fallback;
        }
        cycleCtx.chainDepth += 1;
        this.metrics.maxChainDepthSeen = Math.max(this.metrics.maxChainDepthSeen, cycleCtx.chainDepth);
        if (evt.type === "followup") this.metrics.followupsTriggered += 1;
        if (evt.type === "counter") this.metrics.countersTriggered += 1;

        const rSkill = this.skillDefs[evt.skillId];
        this._pushBeat({
          type: "reaction_banner",
          reactionType: evt.type,
          casterId: caster.id,
          casterName: caster.name,
          portrait: caster.portrait,
          skillName: rSkill.name,
          reason: evt.reason
        });

        this._log("chain", `⚡ [插队连锁#${cycleCtx.chainDepth}] ${caster.name} (${evt.reason}) → ${target.name}`);
        this._executeSkill(caster, rSkill, target.id, reactionQueue, cycleCtx);
        this._checkBattleEnd();
      }
    }

    _applyDamageRaw(caster, target, dmg, meta) {
      if (!target.alive) return;
      let absorbed = 0;
      let hpDmg = dmg;
      if (target.shield > 0) {
        if (this.chaosFlags.negativeShieldOverflow) {
          target.shield -= dmg;
          absorbed = dmg;
          hpDmg = 0;
        } else {
          absorbed = Math.min(target.shield, dmg);
          target.shield -= absorbed;
          hpDmg = dmg - absorbed;
        }
      }
      target.hp = Math.max(0, target.hp - hpDmg);

      if (caster && caster.team === "ally") {
        this.metrics.totalDamageByAllies += dmg;
      } else if (caster && caster.team === "enemy") {
        this.metrics.totalDamageByEnemies += dmg;
      }

      // Split total damage into multi-hit numbers summing exactly to `dmg`
      const splits = meta.hitSplit && meta.hitSplit.length ? meta.hitSplit : [1.0];
      const hitNums = [];
      let acc = 0;
      splits.forEach((ratio, i) => {
        if (i === splits.length - 1) {
          hitNums.push(Math.max(1, dmg - acc));
        } else {
          const part = Math.max(1, Math.round(dmg * ratio));
          hitNums.push(part);
          acc += part;
        }
      });

      if (!meta.isBreak) {
        this._pushBeat({
          type: "damage_hits",
          casterId: caster ? caster.id : null,
          targetId: target.id,
          totalDmg: dmg,
          hits: hitNums,
          isCrit: Boolean(meta.isCrit),
          isDot: Boolean(meta.isDot),
          absorbed,
          element: meta.element || "toxin"
        });
      }

      this._log(
        "dmg",
        `[伤害] ${target.name} 受到 ${dmg} (${meta.label}${meta.isCrit ? "/暴击" : ""}${absorbed > 0 ? `/盾吸${absorbed}` : ""}) → HP ${target.hp}/${target.max_hp}`
      );

      if (target.hp === 0) {
        target.alive = false;
        target.charging_skill = null;
        target.buffs = [];
        target.shield = 0;
        if (caster && caster.team === "ally") {
          this.addEnergy(caster, this.constants.kill_energy_gain);
        }
        this._pushBeat({ type: "unit_defeated", unitId: target.id, unitName: target.name });
        this._log("dmg", `☠️ [击杀] ${target.name} 已被清除！`);
      }
    }

    _checkBattleEnd() {
      const aliveAllies = this.getAlive("ally").length;
      const aliveEnemies = this.getAlive("enemy").length;
      if (aliveEnemies === 0) {
        this.status = "victory";
        this._log("av", `🏆 战斗胜利！共历时 ${this.turnCount} 回合`);
        return true;
      }
      if (aliveAllies === 0) {
        this.status = "defeat";
        this._log("av", `💀 免疫防线失守！共历时 ${this.turnCount} 回合`);
        return true;
      }
      return false;
    }

    checkInvariants() {
      return [
        {
          id: "hp_bounds",
          label: "所有单位 HP ∈ [0, MaxHP]",
          pass: this.units.every((u) => Number.isFinite(u.hp) && u.hp >= 0 && u.hp <= u.max_hp)
        },
        {
          id: "shield_non_neg",
          label: "护盾值 ≥ 0 且无 NaN",
          pass: this.units.every((u) => Number.isFinite(u.shield) && u.shield >= 0)
        },
        {
          id: "sp_bounds",
          label: `战技点 ∈ [${this.constants.min_sp}, ${this.constants.max_sp}]`,
          pass: Number.isInteger(this.sp) && this.sp >= this.constants.min_sp && this.sp <= this.constants.max_sp
        },
        {
          id: "av_valid",
          label: "行动值 AV ≥ 0 且无除零/Inf",
          pass: this.units.every((u) => Number.isFinite(u.av) && u.av >= 0)
        },
        {
          id: "energy_bounds",
          label: "我方能量 ∈ [0, MaxEnergy]",
          pass: this.allies.every((u) => Number.isFinite(u.energy) && u.energy >= 0 && u.energy <= u.max_energy)
        },
        {
          id: "dead_clean",
          label: "阵亡单位不滞留且无僵尸行动",
          pass:
            this.units.every((u) => (u.alive ? u.hp > 0 : u.hp === 0)) &&
            (!this.currentActor || this.currentActor.alive)
        }
      ];
    }

    chooseAutoAction() {
      const actor = this.currentActor;
      if (!actor || actor.team !== "ally") return null;

      const enemies = this.getAlive("enemy");
      // Prioritize breaking charging enemies!
      const chargingEnemy = enemies.find((e) => e.charging_skill && e.weaknesses.includes(actor.element));

      for (const a of this.allies) {
        if (this.canCastUltimate(a.id)) {
          const prio = enemies.find((e) => e.charging_skill) || enemies.slice().sort((x, y) => x.hp - y.hp)[0];
          return { kind: "ult", allyId: a.id, targetId: prio ? prio.id : null };
        }
      }

      const targetEnemy =
        chargingEnemy ||
        enemies.find((e) => e.charging_skill) ||
        enemies.find((e) => e.weaknesses.includes(actor.element)) ||
        enemies.slice().sort((x, y) => x.hp - y.hp)[0];

      if (actor.id === "b_plasma") {
        const injured = this.getAlive("ally").sort((x, y) => x.hp / x.max_hp - y.hp / y.max_hp)[0];
        const dps = this.getUnit("t_killer");
        const bestAlly = injured && injured.hp / injured.max_hp < 0.72 ? injured : (dps && dps.alive ? dps : injured);
        if (this.sp >= 1 && bestAlly) return { kind: "skill", targetId: bestAlly.id };
        return { kind: "basic", targetId: targetEnemy ? targetEnemy.id : null };
      }

      if (actor.id === "macrophage") {
        const needShield = !this.hasBuff(actor, "counter_stance") || this.getAlive("ally").some((a) => a.shield === 0);
        if (this.sp >= 1 && needShield) return { kind: "skill", targetId: actor.id };
        return { kind: "basic", targetId: targetEnemy ? targetEnemy.id : null };
      }

      if (this.sp >= 1) return { kind: "skill", targetId: targetEnemy ? targetEnemy.id : null };
      return { kind: "basic", targetId: targetEnemy ? targetEnemy.id : null };
    }

    gmFullEnergy() {
      this.allies.forEach((a) => { if (a.alive) a.energy = a.max_energy; });
      this._log("gm", "[GM指令] 我方全员能量已补满");
      this.lastInvariants = this.checkInvariants();
    }

    gmSetSp(val) {
      this.sp = this.chaosFlags.disableSpClamp
        ? val
        : Math.min(this.constants.max_sp, Math.max(this.constants.min_sp, val));
      this._log("gm", `[GM指令] 战技点强制设为 ${this.sp}`);
      this.lastInvariants = this.checkInvariants();
    }

    gmMutateUnit(unitId, mode, buffId = null) {
      const u = this.getUnit(unitId);
      if (!u || !u.alive) return;
      if (mode === "low_hp") {
        u.hp = Math.min(u.max_hp, 120);
      } else if (mode === "low_tough" && u.max_toughness > 0) {
        u.toughness = Math.min(u.max_toughness, 10);
      } else if (mode === "heal_full") {
        u.hp = u.max_hp;
      } else if (mode === "advance_50") {
        this.advanceAction(u, 0.5, "GM拉条");
      } else if (mode === "apply_buff" && buffId) {
        this.applyBuff(u, buffId, this.getUnit("t_killer"), 2, 1);
      }
      this.visualQueue = [];
      this.lastInvariants = this.checkInvariants();
    }

    exportQaReport() {
      return {
        meta: {
          game: this.constants.game_name,
          version: "3.0.0",
          exported_at: new Date().toISOString(),
          chapter_id: this.currentChapterId,
          preset: this.preset,
          seed: this.seed,
          blessings: [...this.activeBlessings],
          techniques: [...this.activeTechniques],
          light_cones: { ...this.equippedLightCones },
          chaos_flags: { ...this.chaosFlags },
          status: this.status,
          turn_count: this.turnCount,
          rng_calls: this.rng.calls
        },
        action_tape: [...this.actionTape],
        invariants: this.checkInvariants(),
        metrics: { ...this.metrics },
        final_state: {
          sp: this.sp,
          units: this.units.map((u) => ({
            id: u.id,
            name: u.name,
            team: u.team,
            alive: u.alive,
            hp: u.hp,
            max_hp: u.max_hp,
            shield: u.shield,
            toughness: u.toughness,
            energy: u.energy,
            av: Number(u.av.toFixed(2)),
            eff_spd: Number(this.getEffectiveSpd(u).toFixed(2)),
            buffs: u.buffs
          }))
        },
        combat_log: this.logs
      };
    }

    _emitStory(triggerName) {
      if (this.triggeredStoryFlags.has(triggerName)) return;
      this.triggeredStoryFlags.add(triggerName);
      if (typeof this.onStoryEvent === "function") {
        this.onStoryEvent(triggerName);
      }
    }

    _log(category, message) {
      this.logs.push({
        seq: this.logs.length + 1,
        turn: this.turnCount,
        av: Number(this.totalElapsedAV.toFixed(1)),
        category,
        message
      });
    }
  }

  global.ImmunoCombatEngine = CombatEngine;
})(window);
