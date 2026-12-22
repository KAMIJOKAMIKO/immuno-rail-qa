/**
 * Immuno-Rail v3.0 Star-Rail Spatial Stage Director & Expedition Controller
 * 核心游戏感升级：
 * 1. 全屏 2.5D 纵深舞台 + 动态摄像机运镜 (过肩瞄准推镜 / 近战冲刺聚焦 / 拔刀时间静止特写)
 * 2. 两段式星铁操控手感：选招预览（实时准星 + 敌人头顶白色韧性条闪烁削韧预览）→ 确认挥出多段连击
 * 3. 异步动作编排器 (ActionChoreographer)：冲刺近身 → 多段刀光斩击 + Hit-Stop 顿帧 + TOTAL DMG 连击跳字 → 蓄力破韧打断 → 绯咲/磐盾插队追击横幅
 * 4. 微循环星轨分支星座地图 + 战前秘技点选切入 + 下丘脑生理奇遇 + 受体光锥装备
 * 5. 纯净无干扰 HUD，按下 F2 优雅滑出内部 QA 开发者调试台
 */
(function () {
  "use strict";

  const SAVE_KEY = "immuno_rail_save_v3";

  // 2.5D Spatial Coordinates (% of stage-world)
  const ALLY_SLOTS = [
    { left: 13, top: 68, size: 196, z: 26 },
    { left: 22, top: 57, size: 182, z: 22 },
    { left: 31, top: 66, size: 192, z: 25 },
    { left: 38, top: 54, size: 172, z: 19 }
  ];

  const ENEMY_SLOTS = [
    { left: 65, top: 44, size: 178, z: 18 },
    { left: 77, top: 52, size: 238, z: 23 }, // Center Boss / Elite towering presence
    { left: 88, top: 41, size: 174, z: 17 }
  ];

  let configs = null;
  let engine = null;

  // Expedition State
  let currentNodeId = "node_1";
  let clearedNodes = [];
  let techniquePoints = 3;
  let selectedTechniques = [];
  let campaignBlessings = [];
  let equippedLightCones = {};
  let pendingLightConeDraft = false;

  // Combat Aim & Choreography State
  let aimedKind = "skill"; // "basic" | "skill"
  let ultStandbyAllyId = null; // non-null when frozen in Star-Rail Ultimate Standby!
  let selectedEnemyId = null;
  let selectedAllyId = "t_killer";
  let isAnimating = false;
  let autoBattle = false;
  let speedMult = 1;
  let stepTimer = null;
  let comboTotalTimer = null;

  // Replay & Story VN
  let isReplaying = false;
  let replayQueue = [];
  let vnQueue = [];
  let vnIndex = 0;
  let vnCallback = null;
  let activeCodexTab = "heroes";

  const $ = (id) => document.getElementById(id);
  const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(16, ms / speedMult)));

  async function boot() {
    const [constants, buffs, skills, units, blessings, campaigns, expedition] = await Promise.all([
      fetch("./data/constants.json").then((r) => r.json()),
      fetch("./data/buffs.json").then((r) => r.json()),
      fetch("./data/skills.json").then((r) => r.json()),
      fetch("./data/units.json").then((r) => r.json()),
      fetch("./data/blessings.json").then((r) => r.json()),
      fetch("./data/campaigns.json").then((r) => r.json()),
      fetch("./data/expedition.json").then((r) => r.json())
    ]);

    configs = { constants, buffs, skills, units, blessings, campaigns, expedition };
    engine = new window.ImmunoCombatEngine(configs);
    engine.onStoryEvent = handleMidBattleStory;

    window.ImmunoVfx.init("vfx-canvas");
    renderTitleHeroes();
    loadSave();
    bindEvents();
    startPerfMonitorLoop();
  }

  function renderTitleHeroes() {
    $("title-heroes-stand").innerHTML = configs.units.allies
      .map((a) => `<img src="${a.sprite || a.portrait}" alt="${a.name}" />`)
      .join("");
  }

  function loadSave() {
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      if (!raw) return;
      const s = JSON.parse(raw);
      if (s && s.currentNodeId) {
        currentNodeId = s.currentNodeId;
        clearedNodes = Array.isArray(s.clearedNodes) ? s.clearedNodes : [];
        techniquePoints = typeof s.techniquePoints === "number" ? s.techniquePoints : 3;
        campaignBlessings = Array.isArray(s.campaignBlessings) ? s.campaignBlessings : [];
        equippedLightCones = s.equippedLightCones || {};
        if (clearedNodes.length > 0) {
          $("btn-continue-expedition").classList.remove("hidden");
          $("continue-label").textContent = `继续开拓（已净 ${clearedNodes.length}/5 星区）`;
        }
      }
    } catch (_) {
      localStorage.removeItem(SAVE_KEY);
    }
  }

  function persistSave() {
    try {
      localStorage.setItem(
        SAVE_KEY,
        JSON.stringify({
          currentNodeId,
          clearedNodes,
          techniquePoints,
          campaignBlessings,
          equippedLightCones
        })
      );
    } catch (_) {}
  }

  /* ==================== SCREEN NAVIGATION & CONSTELLATION MAP ==================== */
  function openMapScreen() {
    clearTimeout(stepTimer);
    isAnimating = false;
    ultStandbyAllyId = null;
    $("title-screen").classList.add("hidden");
    $("battle-screen").classList.add("hidden");
    $("map-screen").classList.remove("hidden");
    renderConstellationMap();
  }

  function getAvailableNodeIds() {
    if (clearedNodes.length === 0) return ["node_1"];
    const nextSet = new Set();
    for (const cid of clearedNodes) {
      const node = configs.expedition.nodes.find((n) => n.id === cid);
      if (node && node.next) {
        node.next.forEach((nid) => {
          if (!clearedNodes.includes(nid)) nextSet.add(nid);
        });
      }
    }
    // If branch sibling was picked at step 4, lock the other step-4 sibling once step 4 is cleared
    const clearedStep4 = clearedNodes.some((id) => id.startsWith("node_4"));
    if (clearedStep4) {
      nextSet.delete("node_4a");
      nextSet.delete("node_4b");
    }
    return Array.from(nextSet);
  }

  function renderConstellationMap() {
    const nodes = configs.expedition.nodes;
    const available = getAvailableNodeIds();
    if (!available.includes(currentNodeId) && available.length > 0) {
      currentNodeId = available[0];
    }

    $("map-tp-display").textContent = `⚡ 秘技点: ${techniquePoints} / 3`;
    $("map-blessing-count").textContent = `✦ 祝福: ${campaignBlessings.length}`;
    $("map-lc-count").textContent = `🗡️ 光锥: ${Object.keys(equippedLightCones).length}`;

    // Draw SVG constellation lines
    const linesHtml = [];
    nodes.forEach((n) => {
      (n.next || []).forEach((nid) => {
        const target = nodes.find((x) => x.id === nid);
        if (!target) return;
        const activeEdge = clearedNodes.includes(n.id);
        linesHtml.push(
          `<line x1="${n.x * 10}" y1="${n.y * 5}" x2="${target.x * 10}" y2="${target.y * 5}"
                 stroke="${activeEdge ? "#fde047" : "rgba(125,211,252,0.26)"}"
                 stroke-width="${activeEdge ? "3" : "2"}"
                 stroke-dasharray="${activeEdge ? "none" : "7 6"}" />`
        );
      });
    });
    $("constellation-lines").innerHTML = linesHtml.join("");

    // Render nodes
    $("constellation-nodes").innerHTML = nodes
      .map((n) => {
        const isCleared = clearedNodes.includes(n.id);
        const isAvail = available.includes(n.id);
        const isSel = currentNodeId === n.id;
        const stateCls = isCleared ? "cleared" : isAvail ? "available" : "locked";
        return `
          <div class="star-node ${stateCls} ${isSel ? "selected" : ""}"
               style="left:${n.x}%;top:${n.y}%" data-nid="${n.id}">
            <div class="star-node-core">${isCleared ? "✓" : n.icon}</div>
            <div class="star-node-label">${n.title}</div>
          </div>
        `;
      })
      .join("");

    document.querySelectorAll(".star-node").forEach((el) => {
      el.addEventListener("click", () => {
        const nid = el.dataset.nid;
        if (!available.includes(nid)) return;
        window.ImmunoSound.playClick();
        currentNodeId = nid;
        renderConstellationMap();
      });
    });

    renderMapDock();
  }

  function renderMapDock() {
    const node = configs.expedition.nodes.find((n) => n.id === currentNodeId);
    if (!node) return;

    $("brief-step-tag").textContent = `SECTOR 0${node.step} // ${node.type.toUpperCase()}`;
    $("brief-title").textContent = `${node.title} · ${node.subtitle}`;
    $("brief-desc").textContent = node.reward_text || "做出抉择以强化免疫开拓小队。";

    const isCombat = node.type === "combat" || node.type === "boss";
    $("technique-prep").style.visibility = isCombat ? "visible" : "hidden";
    $("btn-engage-node").innerHTML = isCombat ? "✦ 秘技切入 · 开战" : "✦ 进入星区事件";

    // Trim selectedTechniques if over TP
    while (selectedTechniques.length > techniquePoints) {
      selectedTechniques.pop();
    }
    $("tech-cost-hint").textContent = `已激活 ${selectedTechniques.length} 项 (消耗 ${selectedTechniques.length}/${techniquePoints} 秘技点)`;

    $("tech-list").innerHTML = configs.expedition.techniques
      .map((t) => {
        const active = selectedTechniques.includes(t.id);
        return `
          <div class="tech-pill ${active ? "active" : ""}" data-tid="${t.id}" title="${t.description}">
            <div class="tech-pill-name">${t.icon} ${t.name}</div>
            <div class="tech-pill-sub">${t.description}</div>
          </div>
        `;
      })
      .join("");

    document.querySelectorAll(".tech-pill").forEach((el) => {
      el.addEventListener("click", () => {
        const tid = el.dataset.tid;
        if (selectedTechniques.includes(tid)) {
          selectedTechniques = selectedTechniques.filter((x) => x !== tid);
          window.ImmunoSound.playClick();
        } else if (selectedTechniques.length < techniquePoints) {
          selectedTechniques.push(tid);
          window.ImmunoSound.playAimLock();
        }
        renderMapDock();
      });
    });
  }

  function engageCurrentNode() {
    const node = configs.expedition.nodes.find((n) => n.id === currentNodeId);
    if (!node) return;
    window.ImmunoSound.playClick();

    if (node.type === "combat" || node.type === "boss") {
      const usedTechs = [...selectedTechniques];
      techniquePoints = Math.max(0, techniquePoints - usedTechs.length);
      selectedTechniques = [];
      pendingLightConeDraft = Boolean(node.grant_light_cone);
      persistSave();
      launchChapterBattle(node.chapter_id, usedTechs, true);
    } else if (node.type === "event") {
      openEventModal(node);
    } else if (node.type === "rest") {
      openRestModal(node);
    }
  }

  function openEventModal(node) {
    const ev = node.event;
    $("event-badge").textContent = node.title;
    $("event-headline").textContent = ev.headline;
    $("event-story").textContent = ev.story;
    $("event-choices").innerHTML = ev.choices
      .map(
        (c, i) => `
          <div class="event-choice-btn" data-cidx="${i}">
            <div class="event-choice-title">${c.title}</div>
            <div class="event-choice-desc">${c.effect_desc}</div>
          </div>
        `
      )
      .join("");

    document.querySelectorAll(".event-choice-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const choice = ev.choices[Number(btn.dataset.cidx)];
        window.ImmunoSound.playHeal();
        (choice.grant_blessings || []).forEach((bid) => {
          if (!campaignBlessings.includes(bid)) campaignBlessings.push(bid);
        });
        techniquePoints = Math.min(3, Math.max(0, techniquePoints + (choice.tp_delta || 0)));
        if (!clearedNodes.includes(node.id)) clearedNodes.push(node.id);
        persistSave();
        $("event-modal").classList.add("hidden");
        renderConstellationMap();
      });
    });

    $("event-modal").classList.remove("hidden");
  }

  function openRestModal(node) {
    const r = node.rest;
    $("event-badge").textContent = "生发中心整备";
    $("event-headline").textContent = r.headline;
    $("event-story").textContent = r.story;
    $("event-choices").innerHTML = `
      <div class="event-choice-btn" id="btn-rest-confirm">
        <div class="event-choice-title">💠 完成受体亲和力校准与 ATP 补给</div>
        <div class="event-choice-desc">${r.effect_desc}</div>
      </div>
    `;
    $("btn-rest-confirm").addEventListener("click", () => {
      window.ImmunoSound.playHeal();
      techniquePoints = Math.min(3, techniquePoints + (r.tp_gain || 2));
      if (r.grant_blessing && !campaignBlessings.includes(r.grant_blessing)) {
        campaignBlessings.push(r.grant_blessing);
      }
      if (!clearedNodes.includes(node.id)) clearedNodes.push(node.id);
      persistSave();
      $("event-modal").classList.add("hidden");
      renderConstellationMap();
    });
    $("event-modal").classList.remove("hidden");
  }

  /* ==================== 2.5D SPATIAL BATTLE LAUNCH & CAMERA DIRECTOR ==================== */
  function launchChapterBattle(chapterId, techniques = [], playStoryVn = true) {
    $("title-screen").classList.add("hidden");
    $("map-screen").classList.add("hidden");
    $("battle-screen").classList.remove("hidden");
    $("gm-chapter-select").value = chapterId;

    const chap = configs.campaigns.chapters.find((c) => c.id === chapterId) || configs.campaigns.chapters[0];
    const seed = 20280101 + (chap.index - 1) * 100;

    startBattleInstance({
      preset: "standard",
      chapterId: chap.id,
      seed,
      blessings: campaignBlessings,
      techniques,
      lightCones: equippedLightCones,
      pauseLoop: playStoryVn
    });

    if (playStoryVn && chap.intro_dialogue?.length) {
      showVn(chap.title, chap.intro_dialogue, async () => {
        await playOpeningBeatsIfAny();
        scheduleNextTurnIfNeeded();
      });
    } else {
      playOpeningBeatsIfAny().then(() => scheduleNextTurnIfNeeded());
    }
  }

  function startBattleInstance(opts) {
    clearTimeout(stepTimer);
    isAnimating = false;
    isReplaying = false;
    replayQueue = [];
    ultStandbyAllyId = null;
    $("ult-standby-dim").classList.add("hidden");
    $("normal-orbs-wrap").classList.remove("hidden");
    $("ult-orbs-wrap").classList.add("hidden");
    $("result-modal").classList.add("hidden");
    $("draft-modal").classList.add("hidden");

    engine.reset({
      preset: opts.preset || "standard",
      chapterId: opts.chapterId || engine.currentChapterId,
      seed: opts.seed !== undefined ? opts.seed : engine.seed,
      blessings: opts.blessings !== undefined ? opts.blessings : campaignBlessings,
      techniques: opts.techniques || [],
      lightCones: opts.lightCones || equippedLightCones
    });

    aimedKind = engine.sp >= 1 ? "skill" : "basic";
    populateGmUnitSelect();
    ensureValidTargets();
    mountSpatialStageActors();
    syncStageAndHud();
    focusCameraForTurn();
  }

  async function playOpeningBeatsIfAny() {
    const beats = engine.consumeVisualQueue();
    if (beats.length > 0) {
      await playChoreography(beats);
      syncStageAndHud();
    }
  }

  function setCamera(xPx, yPx, scale = 1.0) {
    const rig = document.documentElement.style;
    rig.setProperty("--cam-x", `${xPx}px`);
    rig.setProperty("--cam-y", `${yPx}px`);
    rig.setProperty("--cam-scale", String(scale));
  }

  function focusCameraForTurn() {
    if (ultStandbyAllyId) {
      setCamera(36, -14, 1.11);
      return;
    }
    const actor = engine.currentActor;
    if (!actor || engine.status !== "running") {
      setCamera(0, 0, 1.0);
      return;
    }
    if (actor.team === "ally") {
      // Subtle Star-Rail over-the-shoulder focus toward active ally
      const slotOffset = (1.5 - actor.slot) * 14;
      setCamera(24 + slotOffset, -10, 1.055);
    } else {
      // Wide dramatic angle when enemies act
      setCamera(-22, 6, 1.02);
    }
  }

  /* ==================== MOUNT & SYNC 2.5D SPATIAL ACTORS ==================== */
  function mountSpatialStageActors() {
    const elems = engine.constants.elements;

    $("allies-formation").innerHTML = engine.allies
      .map((u, idx) => {
        const pos = ALLY_SLOTS[idx] || ALLY_SLOTS[0];
        const color = elems[u.element]?.color || "#38bdf8";
        return `
          <div class="stage-actor ally" id="actor-${u.id}" data-uid="${u.id}"
               style="left:${pos.left}%;top:${pos.top}%;z-index:${pos.z};--actor-size:${pos.size}px;--ring-color:${color};--ring-glow:${color}66">
            <div class="ground-ring"></div>
            <div class="actor-figure">
              <img class="actor-sprite" src="${u.sprite}" alt="${u.name}" />
            </div>
            <div class="target-reticle ally-reticle hidden" id="reticle-${u.id}"></div>
          </div>
        `;
      })
      .join("");

    $("enemies-formation").innerHTML = engine.enemies
      .map((u, idx) => {
        const pos = ENEMY_SLOTS[idx] || ENEMY_SLOTS[0];
        const isBoss = u.id.includes("boss") || u.max_hp >= 5000;
        const size = isBoss ? 248 : pos.size;
        return `
          <div class="stage-actor enemy" id="actor-${u.id}" data-uid="${u.id}"
               style="left:${pos.left}%;top:${pos.top}%;z-index:${pos.z};--actor-size:${size}px;--ring-color:#fb7185;--ring-glow:rgba(251,113,133,0.42)">
            <div class="enemy-overhead" id="overhead-${u.id}"></div>
            <div class="ground-ring"></div>
            <div class="actor-figure">
              <img class="actor-sprite" src="${u.sprite}" alt="${u.name}" />
            </div>
            <div class="target-reticle hidden" id="reticle-${u.id}"></div>
          </div>
        `;
      })
      .join("");

    document.querySelectorAll(".stage-actor").forEach((el) => {
      el.addEventListener("click", () => handleActorStageClick(el.dataset.uid));
      el.addEventListener("dblclick", () => {
        const u = engine.getUnit(el.dataset.uid);
        if (u && u.alive && u.team === "enemy") {
          selectedEnemyId = u.id;
          triggerConfirmedAction();
        }
      });
    });
  }

  function handleActorStageClick(uid) {
    if (isAnimating || isReplaying) return;
    const u = engine.getUnit(uid);
    if (!u || !u.alive) return;
    window.ImmunoSound.playAimLock();
    if (u.team === "enemy") {
      selectedEnemyId = u.id;
    } else {
      selectedAllyId = u.id;
    }
    syncStageAndHud();
  }

  function getActivePreview() {
    if (!engine || engine.status !== "running") return null;
    if (ultStandbyAllyId) {
      const caster = engine.getUnit(ultStandbyAllyId);
      if (!caster) return null;
      const ultSkill = engine.skillDefs[caster.skills.ult];
      const pref = ultSkill.target_type.startsWith("ally") ? selectedAllyId : selectedEnemyId;
      return engine.previewSkillImpact(caster, ultSkill.id, pref);
    }
    if (engine.awaitingPlayerInput && engine.currentActor?.team === "ally") {
      const caster = engine.currentActor;
      const skillId = caster.skills[aimedKind];
      const skill = engine.skillDefs[skillId];
      const pref = skill?.target_type === "ally_single" ? selectedAllyId : selectedEnemyId;
      return engine.previewSkillImpact(caster, skillId, pref);
    }
    return null;
  }

  function syncStageAndHud() {
    ensureValidTargets();
    const preview = getActivePreview();
    const elems = engine.constants.elements;

    // 1. Update 2.5D Actors, Overheads, Toughness Preview & Target Reticles
    engine.units.forEach((u) => {
      const el = $(`actor-${u.id}`);
      if (!el) return;
      const isActing = engine.currentActor && engine.currentActor.id === u.id;
      el.classList.toggle("dead", !u.alive);
      el.classList.toggle("acting", Boolean(u.alive && isActing));
      el.classList.toggle("charging", Boolean(u.alive && u.charging_skill));

      // Reticle visibility
      const ret = $(`reticle-${u.id}`);
      if (ret) {
        const isTargeted = preview && preview.targetIds.includes(u.id) && u.alive;
        ret.classList.toggle("hidden", !isTargeted);
        if (isTargeted) {
          ret.classList.toggle("splash", preview.primaryId !== u.id && u.team === "enemy");
        }
      }

      // Enemy overhead plate
      if (u.team === "enemy") {
        const ov = $(`overhead-${u.id}`);
        if (!ov) return;
        const intent = engine.getEnemyIntent(u);
        const hpPct = Math.max(0, (u.hp / u.max_hp) * 100);
        const shieldPct = Math.min(100, (Math.max(0, u.shield) / u.max_hp) * 100);
        const toughPct = u.max_toughness > 0 ? (u.toughness / u.max_toughness) * 100 : 0;
        const previewToughDmg = preview?.toughnessMap?.[u.id] || 0;
        const previewPct = u.max_toughness > 0 ? (previewToughDmg / u.max_toughness) * 100 : 0;
        const willBreak = previewToughDmg > 0 && previewToughDmg >= u.toughness;

        const weakHtml = u.weaknesses
          .map((w) => {
            const eInfo = elems[w];
            const matched = preview && preview.skill?.element === w && preview.targetIds.includes(u.id);
            return `<span class="weak-icon ${matched ? "matched" : ""}" style="color:${eInfo.color}">${eInfo.icon}</span>`;
          })
          .join("");

        const buffsHtml = u.buffs
          .map((b) => `<span class="mini-buff ${b.type}">${b.name}${b.stacks > 1 ? `×${b.stacks}` : ""}(${b.duration})</span>`)
          .join("");

        ov.innerHTML = `
          ${intent ? `<div class="enemy-intent-tag ${intent.isCharging ? "danger" : ""}">${intent.tag} · ${intent.skillName}</div>` : ""}
          <div class="overhead-top">
            <span class="overhead-name">${u.enraged ? "🔥 " : ""}${u.name}</span>
            <div class="overhead-weaknesses">${weakHtml}</div>
          </div>
          <div class="sr-tough-track">
            ${willBreak ? `<span class="break-ready-tag">⚡ BREAK!</span>` : ""}
            <div class="sr-tough-fill" style="width:${Math.max(0, toughPct - previewPct)}%"></div>
            ${previewPct > 0 ? `<div class="sr-tough-preview" style="left:${Math.max(0, toughPct - previewPct)}%;width:${previewPct}%"></div>` : ""}
          </div>
          <div class="sr-hp-track">
            <div class="sr-hp-fill" style="width:${hpPct}%"></div>
            ${u.shield > 0 ? `<div class="sr-shield-trim" style="width:${shieldPct}%"></div>` : ""}
          </div>
          <div class="overhead-buffs">${buffsHtml}</div>
        `;
      }
    });

    // 2. Top-Left Action Order Ribbon
    $("hud-turn-num").textContent = `T${engine.turnCount}`;
    const ordered = engine.getTimelinePreview();
    $("timeline-list").innerHTML = ordered
      .slice(0, 7)
      .map((u, idx) => {
        const isCurrent = engine.currentActor && engine.currentActor.id === u.id && idx === 0;
        return `
          <div class="sr-av-item ${u.team} ${isCurrent ? "active" : ""}">
            <img src="${u.portrait}" alt="${u.name}" />
            <span class="sr-av-name">${u.name.split("·")[0].trim()}</span>
            <span class="sr-av-val">${Math.round(u.av)}</span>
          </div>
        `;
      })
      .join("");

    // 3. Bottom-Left Squad HUD Plates + 360° SVG Energy Rings
    const circumference = 2 * Math.PI * 20;
    $("sr-squad-hud").innerHTML = engine.allies
      .map((u, idx) => {
        const isActing = engine.currentActor && engine.currentActor.id === u.id;
        const isAimed = preview && preview.targetIds.includes(u.id) && preview.skill?.target_type?.startsWith("ally");
        const hpPct = Math.max(0, (u.hp / u.max_hp) * 100);
        const shieldPct = Math.min(100, (Math.max(0, u.shield) / u.max_hp) * 100);
        const enRatio = Math.min(1, u.energy / u.max_energy);
        const dashOffset = circumference * (1 - enRatio);
        const canUlt = engine.canCastUltimate(u.id);
        const ringColor = canUlt ? "#fde047" : elems[u.element]?.color || "#38bdf8";

        return `
          <div class="squad-plate ${!u.alive ? "dead" : ""} ${isActing ? "acting" : ""} ${isAimed ? "ally-aimed" : ""}"
               data-ally-plate="${u.id}">
            <button class="ult-ring-btn ${canUlt ? "ready" : ""}" data-ult-btn="${u.id}"
                    title="${canUlt ? `点击或按 ${idx + 1} 释放终结技！` : `能量 ${u.energy}/${u.max_energy}`}">
              <svg class="ult-ring-svg" viewBox="0 0 48 48">
                <circle cx="24" cy="24" r="20" fill="none" stroke="rgba(255,255,255,0.14)" stroke-width="3.5" />
                <circle cx="24" cy="24" r="20" fill="none" stroke="${ringColor}" stroke-width="3.8"
                        stroke-dasharray="${circumference.toFixed(1)}" stroke-dashoffset="${dashOffset.toFixed(1)}"
                        stroke-linecap="round" />
              </svg>
              <img src="${u.portrait}" alt="${u.name}" />
              <span class="ult-hotkey-badge">${idx + 1}</span>
            </button>
            <div class="plate-info">
              <div class="plate-name">${u.name}</div>
              <div class="plate-hp-num">${u.hp}${u.shield > 0 ? `<span style="color:#38bdf8">+${u.shield}</span>` : ""}</div>
              <div class="plate-hp-bar">
                <div class="plate-hp-fill" style="width:${hpPct}%"></div>
                ${u.shield > 0 ? `<div class="plate-shield-fill" style="width:${shieldPct}%"></div>` : ""}
              </div>
              <div class="plate-buffs">
                ${u.buffs.map((b) => `<span class="plate-dot ${b.type}" title="${b.name}(${b.duration})"></span>`).join("")}
              </div>
            </div>
          </div>
        `;
      })
      .join("");

    document.querySelectorAll("[data-ally-plate]").forEach((el) => {
      el.addEventListener("click", (e) => {
        if (e.target.closest("[data-ult-btn]")) return;
        handleActorStageClick(el.dataset.allyPlate);
      });
    });

    document.querySelectorAll("[data-ult-btn]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        enterUltimateStandby(btn.dataset.ultBtn);
      });
    });

    // 4. Bottom-Right Dual-Orb Skill Wheel & 5-Star Skill Points
    $("sp-text").textContent = `${engine.sp}/${engine.constants.max_sp}`;
    $("sp-orbs").innerHTML = Array.from({ length: engine.constants.max_sp })
      .map((_, i) => `<span class="sp-star ${i < engine.sp ? "filled" : ""}">✦</span>`)
      .join("");

    renderCommandWheel(preview);
    renderQaDrawerInfo();
  }

  function renderCommandWheel(preview) {
    if (ultStandbyAllyId) {
      $("normal-orbs-wrap").classList.add("hidden");
      $("ult-orbs-wrap").classList.remove("hidden");
      const caster = engine.getUnit(ultStandbyAllyId);
      const ultSkill = engine.skillDefs[caster.skills.ult];
      $("ult-orb-skillname").textContent = ultSkill.name;
      $("aimed-skill-name").textContent = `★ ${ultSkill.name}`;
      $("aimed-skill-tag").textContent = ultSkill.tag || "终结技";
      $("aimed-skill-desc").textContent = ultSkill.description;
      return;
    }

    $("normal-orbs-wrap").classList.remove("hidden");
    $("ult-orbs-wrap").classList.add("hidden");

    const ready = engine.awaitingPlayerInput && engine.currentActor?.team === "ally" && !isAnimating && !isReplaying;
    $("btn-orb-basic").disabled = !ready;
    const canSkill = ready && (engine.chaosFlags.disableSpClamp || engine.sp >= 1);
    $("btn-orb-skill").disabled = !canSkill;

    if (ready && aimedKind === "skill" && !canSkill) {
      aimedKind = "basic";
    }

    $("btn-orb-basic").classList.toggle("selected", ready && aimedKind === "basic");
    $("btn-orb-skill").classList.toggle("selected", ready && aimedKind === "skill");

    if (ready && preview?.skill) {
      $("aimed-skill-name").textContent = preview.skill.name;
      $("aimed-skill-tag").textContent = preview.skill.tag || (aimedKind === "skill" ? "战技" : "普攻");
      $("aimed-skill-desc").textContent = `${preview.skill.description}（再点一次或按 Space 出招）`;
    } else {
      $("aimed-skill-name").textContent = isAnimating ? "动作演出中..." : "敌方回合";
      $("aimed-skill-tag").textContent = "STANDBY";
      $("aimed-skill-desc").textContent = "随时可按 1~4 插入满能量角色终结技";
    }
  }

  /* ==================== ASYNC ACTION CHOREOGRAPHER (THE HEART OF STAR-RAIL GAME FEEL!) ==================== */
  async function playChoreography(beats) {
    if (!beats || beats.length === 0) return;
    isAnimating = true;
    const elems = engine.constants.elements;
    let actionTotalDmg = 0;
    let actionTotalHits = 0;

    for (const beat of beats) {
      if (beat.type === "technique_entry") {
        showCastNameplate(beat.title, beat.subtitle);
        window.ImmunoSound.playUltStandby();
        window.ImmunoVfx.spawnScreenWave("#38bdf8");
        await sleep(520);
        hideCastNameplate();
      } else if (beat.type === "reaction_banner") {
        showReactionRibbon(beat);
        window.ImmunoSound.playAimLock();
        await sleep(340);
      } else if (beat.type === "skill_cast") {
        showCastNameplate(beat.casterName, beat.skillName);
        const casterEl = $(`actor-${beat.casterId}`);
        const primaryEl = beat.primaryTargetId ? $(`actor-${beat.primaryTargetId}`) : null;
        const color = elems[beat.element]?.color || "#38bdf8";

        if ((beat.animStyle === "melee_flurry" || beat.animStyle === "melee_heavy") && casterEl && primaryEl && beat.casterId !== beat.primaryTargetId) {
          // Camera impact focus + Physical Dash right up to the target!
          setCamera(beat.casterTeam === "ally" ? -38 : 38, -16, 1.12);
          window.ImmunoSound.playDash();
          dashActorNearTarget(casterEl, primaryEl, beat.casterTeam);
          await sleep(175);
        } else if (beat.animStyle === "ranged_beam" || beat.animStyle === "harmonic_wave" || beat.animStyle === "aoe_storm") {
          setCamera(0, -10, 1.07);
          window.ImmunoSound.playBeam();
          (beat.targetIds || []).forEach((tid) => {
            const tEl = $(`actor-${tid}`);
            if (casterEl && tEl && beat.casterId !== tid) {
              window.ImmunoVfx.spawnBeamBetween(casterEl, tEl, color);
            } else if (tEl) {
              window.ImmunoVfx.spawnBurstAtElement(tEl, color, 20, true);
            }
          });
          await sleep(230);
        } else if (beat.animStyle === "shield_dome") {
          window.ImmunoSound.playShield();
          (beat.targetIds || []).forEach((tid) => {
            const tEl = $(`actor-${tid}`);
            if (tEl) window.ImmunoVfx.spawnBurstAtElement(tEl, "#38bdf8", 18, true);
          });
          await sleep(220);
        }
      } else if (beat.type === "damage_hits") {
        const targetEl = $(`actor-${beat.targetId}`);
        const color = elems[beat.element]?.color || "#fb7185";
        const angles = [-32, 36, -14, 52];

        for (let i = 0; i < beat.hits.length; i++) {
          const hDmg = beat.hits[i];
          const isFinalHit = i === beat.hits.length - 1;
          actionTotalHits += 1;
          actionTotalDmg += hDmg;

          if (targetEl) {
            window.ImmunoVfx.spawnSlashAtElement(
              targetEl,
              beat.isCrit ? "#fde047" : color,
              angles[i % angles.length],
              beat.isCrit && isFinalHit ? 1.28 : 0.96
            );
            pulseHitFlash(targetEl);
            spawnKineticNumber(
              targetEl,
              `${beat.isCrit && isFinalHit ? "✦ " : ""}-${hDmg}`,
              beat.isCrit ? "crit" : "dmg",
              (i - (beat.hits.length - 1) / 2) * 24,
              -i * 12
            );
          }

          window.ImmunoSound.playSlashHit(beat.isCrit && isFinalHit, i);
          updateTotalDamageCounter(actionTotalHits, actionTotalDmg);

          if ((beat.isCrit && isFinalHit) || beat.hits.length >= 3) {
            if (isFinalHit) triggerBattleShake();
          }

          // Authentic Hit-Stop cadence between multi-hit strikes!
          await sleep(beat.isDot ? 110 : (isFinalHit ? 145 : 95));
        }
      } else if (beat.type === "weakness_break") {
        const targetEl = $(`actor-${beat.targetId}`);
        window.ImmunoSound.playBreak(beat.interrupted);
        if (targetEl) {
          window.ImmunoVfx.spawnBreakShatter(targetEl, beat.interrupted ? "#fde047" : "#e879f9", true);
          spawnKineticNumber(targetEl, `击破 -${beat.breakDmg}`, "break", 0, -24);
        }
        triggerBattleShake();
        showBreakSplash(
          beat.interrupted ? "✦ CHARGE INTERRUPTED · +1 战技点 ✦" : "WEAKNESS BREAK",
          beat.interrupted ? "蓄力击破打断！" : "弱点击破"
        );
        actionTotalDmg += beat.breakDmg;
        updateTotalDamageCounter(Math.max(1, actionTotalHits), actionTotalDmg);
        await sleep(380);
      } else if (beat.type === "charge_telegraph") {
        const uEl = $(`actor-${beat.unitId}`);
        if (uEl) {
          window.ImmunoVfx.spawnBurstAtElement(uEl, "#ef4444", 26, true);
          spawnKineticNumber(uEl, `⚠️ 蓄力: ${beat.skillName}`, "status", 0, -18);
        }
        await sleep(240);
      } else if (beat.type === "heal_pop") {
        const uEl = $(`actor-${beat.unitId}`);
        window.ImmunoSound.playHeal();
        if (uEl) {
          window.ImmunoVfx.spawnBurstAtElement(uEl, "#34d399", 16, true);
          spawnKineticNumber(uEl, `+${beat.amount}`, "heal", 0, -10);
        }
        await sleep(110);
      } else if (beat.type === "shield_pop") {
        const uEl = $(`actor-${beat.unitId}`);
        if (uEl) spawnKineticNumber(uEl, `🛡️+${beat.amount}`, "shield", 0, -8);
      } else if (beat.type === "status_pop" || beat.type === "av_shift") {
        const uEl = $(`actor-${beat.unitId}`);
        if (uEl) spawnKineticNumber(uEl, beat.text, "status", 0, -26);
      } else if (beat.type === "boss_phase2") {
        window.ImmunoSound.playPhase2();
        window.ImmunoVfx.spawnScreenWave("#ef4444");
        triggerBattleShake();
        $("phase2-overlay").classList.remove("hidden");
        await sleep(1450);
        $("phase2-overlay").classList.add("hidden");
      } else if (beat.type === "unit_defeated") {
        const uEl = $(`actor-${beat.unitId}`);
        if (uEl) {
          window.ImmunoVfx.spawnBreakShatter(uEl, "#fb7185", false);
          uEl.classList.add("dead");
        }
        await sleep(180);
      }
    }

    // Return any dashed actors smoothly back to home formation
    resetAllActorPositions();
    hideCastNameplate();
    hideReactionRibbon();
    isAnimating = false;
    focusCameraForTurn();
  }

  function dashActorNearTarget(casterEl, targetEl, casterTeam) {
    resetAllActorPositions();
    const tLeft = parseFloat(targetEl.style.left);
    const tTop = parseFloat(targetEl.style.top);
    const offsetLeft = casterTeam === "ally" ? -11.5 : 11.5;
    casterEl.dataset.origLeft = casterEl.style.left;
    casterEl.dataset.origTop = casterEl.style.top;
    casterEl.classList.add("dashing");
    casterEl.style.left = `${tLeft + offsetLeft}%`;
    casterEl.style.top = `${tTop + 4}%`;
  }

  function resetAllActorPositions() {
    document.querySelectorAll(".stage-actor.dashing").forEach((el) => {
      if (el.dataset.origLeft) el.style.left = el.dataset.origLeft;
      if (el.dataset.origTop) el.style.top = el.dataset.origTop;
      el.classList.remove("dashing");
    });
  }

  function pulseHitFlash(targetEl) {
    targetEl.classList.add("hit-flash", "hit-recoil");
    setTimeout(() => targetEl.classList.remove("hit-flash", "hit-recoil"), 150);
  }

  function triggerBattleShake() {
    const scr = $("battle-screen");
    scr.classList.remove("screen-shake");
    void scr.offsetWidth;
    scr.classList.add("screen-shake");
  }

  function spawnKineticNumber(actorEl, text, cls, offsetX = 0, offsetY = 0) {
    const pop = document.createElement("div");
    pop.className = `kinetic-pop ${cls}`;
    pop.style.left = `calc(50% + ${offsetX}px)`;
    pop.style.top = `calc(28% + ${offsetY}px)`;
    pop.textContent = text;
    actorEl.appendChild(pop);
    setTimeout(() => pop.remove(), 900);
  }

  function updateTotalDamageCounter(hits, dmg) {
    clearTimeout(comboTotalTimer);
    const box = $("total-dmg-box");
    $("total-dmg-hits").textContent = `${hits} ${hits > 1 ? "HITS" : "HIT"}`;
    $("total-dmg-num").textContent = dmg.toLocaleString();
    box.classList.remove("hidden");
    comboTotalTimer = setTimeout(() => box.classList.add("hidden"), 1800);
  }

  function showCastNameplate(actorName, skillName) {
    $("cast-actor").textContent = actorName;
    $("cast-skill").textContent = skillName;
    $("cast-nameplate").classList.remove("hidden");
  }
  function hideCastNameplate() { $("cast-nameplate").classList.add("hidden"); }

  function showReactionRibbon(beat) {
    $("reaction-ribbon-img").src = beat.portrait;
    $("reaction-ribbon-tag").textContent = beat.reactionType === "counter" ? "🛡️ 抗原呈递反击" : "⚡ 穿孔素追加攻击";
    $("reaction-ribbon-name").textContent = `${beat.casterName} · ${beat.skillName}`;
    $("reaction-ribbon").classList.remove("hidden");
  }
  function hideReactionRibbon() { $("reaction-ribbon").classList.add("hidden"); }

  function showBreakSplash(sub, main) {
    const sp = $("break-splash");
    $("break-splash-sub").textContent = sub;
    $("break-splash-main").textContent = main;
    sp.classList.remove("hidden");
    setTimeout(() => sp.classList.add("hidden"), 720);
  }

  /* ==================== PLAYER CONTROLS & ULTIMATE STANDBY TIME-FREEZE ==================== */
  function selectOrFireOrb(kind) {
    if (isAnimating || isReplaying || ultStandbyAllyId) return;
    if (!engine || !engine.awaitingPlayerInput) return;
    if (kind === "skill" && !engine.chaosFlags.disableSpClamp && engine.sp < 1) {
      window.ImmunoSound.playClick();
      return;
    }
    if (aimedKind !== kind) {
      aimedKind = kind;
      window.ImmunoSound.playAimLock();
      syncStageAndHud();
    } else {
      triggerConfirmedAction();
    }
  }

  async function triggerConfirmedAction() {
    if (isAnimating || isReplaying) return;
    if (ultStandbyAllyId) {
      await unleashStandbyUltimate();
      return;
    }
    if (!engine || !engine.awaitingPlayerInput) return;
    ensureValidTargets();
    const actor = engine.currentActor;
    const skill = engine.skillDefs[actor.skills[aimedKind]];
    const targetId = skill.target_type === "ally_single" ? selectedAllyId : selectedEnemyId;

    const res = engine.executePlayerAction(aimedKind, targetId, true);
    if (!res.ok) return;

    await playChoreography(engine.consumeVisualQueue());
    aimedKind = engine.sp >= 1 ? "skill" : "basic";
    syncStageAndHud();
    scheduleNextTurnIfNeeded();
  }

  function enterUltimateStandby(allyId) {
    if (isAnimating || isReplaying || !engine || !engine.canCastUltimate(allyId)) return;
    clearTimeout(stepTimer);
    ultStandbyAllyId = allyId;
    window.ImmunoSound.playUltStandby();
    const caster = engine.getUnit(allyId);
    const ultSkill = engine.skillDefs[caster.skills.ult];
    $("ult-standby-banner").textContent = `★ ${caster.name} · 【${ultSkill.name}】拔刀就绪 — 选择目标后释放`;
    $("ult-standby-dim").classList.remove("hidden");
    focusCameraForTurn();
    syncStageAndHud();
  }

  function cancelUltimateStandby() {
    if (!ultStandbyAllyId) return;
    ultStandbyAllyId = null;
    window.ImmunoSound.playClick();
    $("ult-standby-dim").classList.add("hidden");
    focusCameraForTurn();
    syncStageAndHud();
    scheduleNextTurnIfNeeded();
  }

  async function unleashStandbyUltimate(directAllyId = null, skipCutin = false) {
    const allyId = directAllyId || ultStandbyAllyId;
    if (!allyId || !engine.canCastUltimate(allyId)) return;
    ultStandbyAllyId = null;
    $("ult-standby-dim").classList.add("hidden");

    ensureValidTargets();
    const caster = engine.getUnit(allyId);
    const ultSkill = engine.skillDefs[caster.skills.ult];
    const elemColor = engine.constants.elements[caster.element]?.color || "#38bdf8";

    if (!skipCutin) {
      isAnimating = true;
      window.ImmunoSound.playUlt();
      $("cutin-portrait").src = caster.sprite || caster.portrait;
      $("cutin-slash").style.background = `linear-gradient(90deg, transparent, ${elemColor}ee, rgba(99,102,241,0.92), transparent)`;
      $("cutin-tag").textContent = `${caster.name} // ULTIMATE`;
      $("cutin-skill").textContent = ultSkill.name;
      $("cutin-quote").textContent = ultSkill.ult_quote || ultSkill.description;
      $("ult-cutin").classList.remove("hidden");
      await sleep(920);
      $("ult-cutin").classList.add("hidden");
    } else {
      window.ImmunoSound.playUlt();
    }

    const targetId = ultSkill.target_type.startsWith("ally") ? selectedAllyId : selectedEnemyId;
    engine.castUltimate(allyId, targetId, !isReplaying);
    window.ImmunoVfx.spawnScreenWave(elemColor);

    await playChoreography(engine.consumeVisualQueue());
    syncStageAndHud();
    scheduleNextTurnIfNeeded();
  }

  function scheduleNextTurnIfNeeded() {
    clearTimeout(stepTimer);
    if (isAnimating || ultStandbyAllyId || !$("vn-overlay").classList.contains("hidden")) return;

    if (!engine || engine.status !== "running") {
      isReplaying = false;
      onBattleFinished();
      return;
    }

    focusCameraForTurn();

    if (isReplaying) {
      runReplayStep();
      return;
    }

    if (engine.currentActor && engine.currentActor.team === "enemy") {
      stepTimer = setTimeout(async () => {
        if (ultStandbyAllyId || isAnimating) return;
        engine.executeEnemyTurn();
        await playChoreography(engine.consumeVisualQueue());
        aimedKind = engine.sp >= 1 ? "skill" : "basic";
        syncStageAndHud();
        scheduleNextTurnIfNeeded();
      }, speedMult === 2 ? 240 : 450);
    } else if (autoBattle && engine.awaitingPlayerInput) {
      stepTimer = setTimeout(async () => {
        if (ultStandbyAllyId || isAnimating) return;
        const plan = engine.chooseAutoAction();
        if (!plan) return;
        if (plan.kind === "ult") {
          if (plan.targetId) selectedEnemyId = plan.targetId;
          await unleashStandbyUltimate(plan.allyId, true);
        } else {
          if (plan.targetId) {
            const t = engine.getUnit(plan.targetId);
            if (t?.team === "enemy") selectedEnemyId = t.id;
            if (t?.team === "ally") selectedAllyId = t.id;
          }
          aimedKind = plan.kind;
          await triggerConfirmedAction();
        }
      }, speedMult === 2 ? 220 : 420);
    }
  }

  /* ==================== POST-BATTLE REWARDS (LIGHT CONES / BLESSINGS / FINALE) ==================== */
  function onBattleFinished() {
    const isWin = engine.status === "victory";
    if (isWin) window.ImmunoSound.playVictory();
    const chap = configs.campaigns.chapters.find((c) => c.id === engine.currentChapterId);
    const activeNode = configs.expedition.nodes.find((n) => n.id === currentNodeId);

    const proceedToPostRewards = () => {
      if (isWin && activeNode && activeNode.chapter_id === engine.currentChapterId) {
        if (!clearedNodes.includes(activeNode.id)) clearedNodes.push(activeNode.id);
        persistSave();

        if (activeNode.type === "boss") {
          showBattleResultModal(true);
          return;
        }
        if (pendingLightConeDraft) {
          pendingLightConeDraft = false;
          openLightConeDraft(() => openBlessingDraft());
          return;
        }
        openBlessingDraft();
        return;
      }
      showBattleResultModal(false);
    };

    if (isWin && chap?.outro_dialogue?.length && engine.preset === "standard") {
      showVn(`${chap.title} · 战后通讯`, chap.outro_dialogue, proceedToPostRewards);
    } else {
      proceedToPostRewards();
    }
  }

  function openLightConeDraft(onPicked) {
    const pool = configs.expedition.light_cones.filter(
      (lc) => !Object.values(equippedLightCones).includes(lc.id)
    );
    const choices = pool.slice(0, 3);
    if (!choices.length) {
      onPicked();
      return;
    }

    $("draft-badge").textContent = "精英战利品 · 受体光锥武装";
    $("draft-title").textContent = "选择 1 枚【受体光锥】自动装配给对应开拓者";
    $("draft-subtitle").textContent = "永久提升本轮星轨征程角色基础面板属性";
    $("draft-choices").innerHTML = choices
      .map((lc) => {
        const owner = configs.units.allies.find((a) => a.id === lc.recommended_for);
        return `
          <div class="blessing-card gold" data-lcid="${lc.id}" data-owner="${lc.recommended_for}">
            <div class="blessing-card-head">
              <span class="blessing-icon">${lc.icon}</span>
              <span class="blessing-path">${lc.path} · 适配 ${owner ? owner.name : ""}</span>
            </div>
            <div class="blessing-name">${lc.name}</div>
            <div class="blessing-desc">${lc.description}</div>
            <div class="blessing-bio">✦ ${lc.lore}</div>
          </div>
        `;
      })
      .join("");

    document.querySelectorAll("[data-lcid]").forEach((el) => {
      el.addEventListener("click", () => {
        window.ImmunoSound.playShield();
        equippedLightCones[el.dataset.owner] = el.dataset.lcid;
        persistSave();
        $("draft-modal").classList.add("hidden");
        onPicked();
      });
    });

    $("draft-modal").classList.remove("hidden");
  }

  function openBlessingDraft() {
    const pool = configs.blessings.filter((b) => !campaignBlessings.includes(b.id));
    const choices = [];
    const copy = [...pool];
    while (choices.length < 3 && copy.length > 0) {
      const idx = Math.floor(engine.rng.next() * copy.length);
      choices.push(copy.splice(idx, 1)[0]);
    }
    if (!choices.length) {
      openMapScreen();
      return;
    }

    $("draft-badge").textContent = "内稳态共鸣 · 祝福三选一";
    $("draft-title").textContent = "选择 1 项【内稳态祝福】继续星轨航线";
    $("draft-subtitle").textContent = "祝福将在后续所有星区战斗中持续生效";
    $("draft-choices").innerHTML = choices
      .map(
        (b) => `
          <div class="blessing-card ${b.rarity}" data-bid="${b.id}">
            <div class="blessing-card-head">
              <span class="blessing-icon">${b.icon}</span>
              <span class="blessing-path">${b.path}</span>
            </div>
            <div class="blessing-name">${b.name}</div>
            <div class="blessing-desc">${b.description}</div>
            <div class="blessing-bio">🧬 ${b.bio_note}</div>
          </div>
        `
      )
      .join("");

    document.querySelectorAll("[data-bid]").forEach((el) => {
      el.addEventListener("click", () => {
        window.ImmunoSound.playHeal();
        campaignBlessings.push(el.dataset.bid);
        persistSave();
        $("draft-modal").classList.add("hidden");
        openMapScreen();
      });
    });

    $("draft-modal").classList.remove("hidden");
  }

  function showBattleResultModal(isFinale) {
    const isWin = engine.status === "victory";
    const chap = configs.campaigns.chapters.find((c) => c.id === engine.currentChapterId);
    $("result-badge").textContent = isFinale ? "✦ HOMEOSTASIS RESTORED ✦" : (isWin ? "VICTORY" : "DEFEAT");
    $("result-badge").className = `modal-badge ${isWin ? "" : "defeat"}`;
    $("result-title").textContent = isFinale
      ? "赫利俄斯号『星尘-07』生命体征恢复平稳！"
      : isWin
      ? "星区病原体已肃清"
      : "免疫防线失守";
    $("result-summary").textContent = `总计 ${engine.turnCount} 回合 · 弱点击破 ${engine.metrics.breaksTriggered} 次 · 蓄力打断 ${engine.metrics.chargeInterrupts} 次`;

    const vitalEl = $("result-vital");
    if (isWin && chap?.vital_after) {
      vitalEl.textContent = chap.vital_after;
      vitalEl.classList.remove("hidden");
    } else {
      vitalEl.classList.add("hidden");
    }

    $("result-stats").innerHTML = `
      <div class="stat-box"><span>总造成伤害</span><strong>${engine.metrics.totalDamageByAllies.toLocaleString()}</strong></div>
      <div class="stat-box"><span>击破 / 打断</span><strong>${engine.metrics.breaksTriggered} / ${engine.metrics.chargeInterrupts}</strong></div>
      <div class="stat-box"><span>追击 / 反击</span><strong>${engine.metrics.followupsTriggered} / ${engine.metrics.countersTriggered}</strong></div>
    `;

    $("result-actions").innerHTML = `
      <button class="cta-star-btn primary" id="res-map">${isFinale ? "✦ 返回星海主界面" : "🗺️ 返回星轨航线"}</button>
      <button class="cta-star-btn subtle" id="res-retry">🔄 再次挑战本关</button>
    `;
    $("res-map").addEventListener("click", () => {
      $("result-modal").classList.add("hidden");
      if (isFinale) {
        localStorage.removeItem(SAVE_KEY);
        $("battle-screen").classList.add("hidden");
        $("title-screen").classList.remove("hidden");
      } else {
        openMapScreen();
      }
    });
    $("res-retry").addEventListener("click", () => {
      startBattleInstance({ preset: engine.preset, chapterId: engine.currentChapterId, seed: engine.seed });
      scheduleNextTurnIfNeeded();
    });

    $("result-modal").classList.remove("hidden");
  }

  /* ==================== STORY VN & CODEX ==================== */
  function showVn(title, lines, onDone) {
    clearTimeout(stepTimer);
    vnQueue = lines;
    vnIndex = 0;
    vnCallback = onDone;
    $("vn-chapter-pill").textContent = title;
    $("vn-overlay").classList.remove("hidden");
    renderVnLine();
  }

  function renderVnLine() {
    const line = vnQueue[vnIndex];
    if (!line) { finishVn(); return; }
    const unit =
      configs.units.allies.find((a) => a.id === line.speaker_id) ||
      configs.units.enemy_catalog?.[line.speaker_id];
    $("vn-portrait").src = unit?.sprite || unit?.portrait || "./assets/sprites/t_killer.png";
    $("vn-speaker").textContent = line.speaker;
    $("vn-mood").textContent = line.mood || "星轨通讯";
    $("vn-progress").textContent = `${vnIndex + 1} / ${vnQueue.length}`;
    $("vn-text").textContent = line.text;
    window.ImmunoSound.playClick();
  }

  function advanceVnLine() {
    vnIndex += 1;
    if (vnIndex >= vnQueue.length) finishVn();
    else renderVnLine();
  }

  function finishVn() {
    $("vn-overlay").classList.add("hidden");
    const cb = vnCallback;
    vnCallback = null;
    if (typeof cb === "function") cb();
  }

  function handleMidBattleStory(triggerName) {
    if (isReplaying || engine.preset !== "standard") return;
    const chap = configs.campaigns.chapters.find((c) => c.id === engine.currentChapterId);
    if (chap?.mid_battle_event?.trigger === triggerName && triggerName !== "boss_phase2") {
      // Queue gentle story beat after current choreography finishes
      setTimeout(() => {
        if (engine.status === "running" && !isAnimating) {
          showVn(chap.title, chap.mid_battle_event.dialogue, () => scheduleNextTurnIfNeeded());
        }
      }, 600);
    }
  }

  function openCodex() {
    renderCodexBody();
    $("codex-modal").classList.remove("hidden");
  }

  function renderCodexBody() {
    const body = $("codex-body");
    if (activeCodexTab === "heroes") {
      body.innerHTML = `<div class="codex-grid">${configs.units.allies
        .map((h) => {
          const lcId = equippedLightCones[h.id];
          const lc = configs.expedition.light_cones.find((x) => x.id === lcId);
          return `
            <div class="codex-hero-item">
              <img src="${h.sprite || h.portrait}" alt="${h.name}" />
              <div>
                <h4 style="color:#fde047;font-size:15px">${h.name} <span style="font-size:11px;color:#93accf">(${h.bio_title})</span></h4>
                <div style="font-size:11px;color:#38bdf8;margin:3px 0">${h.role} · SPD ${h.spd} · HP ${h.max_hp}</div>
                <div style="font-size:11px;color:#6ee7b7;margin-bottom:4px">装备光锥：${lc ? `${lc.icon} ${lc.name}` : "未装备（精英星区获取）"}</div>
                <p style="font-size:12px;color:#cbd5e1;line-height:1.5">${h.lore}</p>
              </div>
            </div>
          `;
        })
        .join("")}</div>`;
    } else if (activeCodexTab === "blessings") {
      if (!campaignBlessings.length) {
        body.innerHTML = `<div class="codex-note-item"><h4>尚未获得内稳态祝福</h4><p>推进微循环星轨战役或奇遇节点即可收集强力免疫祝福。</p></div>`;
        return;
      }
      body.innerHTML = campaignBlessings
        .map((bid) => {
          const b = configs.blessings.find((x) => x.id === bid);
          return b ? `<div class="codex-note-item"><h4>${b.icon} ${b.name} (${b.path})</h4><p>${b.description}<br/><span style="color:#34d399">🧬 ${b.bio_note}</span></p></div>` : "";
        })
        .join("");
    } else {
      body.innerHTML = configs.campaigns.chapters
        .map((c) => `<div class="codex-note-item"><h4>${c.bio_codex.title}</h4><p>${c.bio_codex.content}</p></div>`)
        .join("");
    }
  }

  /* ==================== DETERMINISTIC REPLAY & HIDDEN F2 QA DEVTOOLS ==================== */
  function startDeterministicReplay() {
    if (!engine || engine.actionTape.length === 0 || isAnimating) return;
    const tape = engine.actionTape.map((x) => ({ ...x }));
    startBattleInstance({
      preset: engine.preset,
      chapterId: engine.currentChapterId,
      seed: engine.seed,
      blessings: [...engine.activeBlessings],
      techniques: [...engine.activeTechniques],
      lightCones: { ...engine.equippedLightCones },
      pauseLoop: true
    });
    isReplaying = true;
    replayQueue = tape;
    playOpeningBeatsIfAny().then(() => scheduleNextTurnIfNeeded());
  }

  async function runReplayStep() {
    if (replayQueue.length > 0 && replayQueue[0].type === "ult" && replayQueue[0].turn <= engine.turnCount) {
      const cmd = replayQueue.shift();
      selectedEnemyId = cmd.targetId || selectedEnemyId;
      await unleashStandbyUltimate(cmd.actorId, true);
      return;
    }
    if (engine.currentActor?.team === "enemy") {
      engine.executeEnemyTurn();
      await playChoreography(engine.consumeVisualQueue());
      syncStageAndHud();
      scheduleNextTurnIfNeeded();
      return;
    }
    if (engine.awaitingPlayerInput && replayQueue.length > 0) {
      const cmd = replayQueue.shift();
      engine.executePlayerAction(cmd.type, cmd.targetId, false);
      await playChoreography(engine.consumeVisualQueue());
      syncStageAndHud();
      scheduleNextTurnIfNeeded();
      return;
    }
    isReplaying = false;
  }

  function populateGmUnitSelect() {
    $("gm-unit-select").innerHTML = engine.units
      .map((u) => `<option value="${u.id}">[${u.team === "ally" ? "我方" : "敌方"}] ${u.name}</option>`)
      .join("");
  }

  function ensureValidTargets() {
    const aliveEnemies = engine.getAlive("enemy");
    if (!aliveEnemies.some((e) => e.id === selectedEnemyId) && aliveEnemies.length > 0) {
      selectedEnemyId = aliveEnemies[0].id;
    }
    const aliveAllies = engine.getAlive("ally");
    if (!aliveAllies.some((a) => a.id === selectedAllyId) && aliveAllies.length > 0) {
      selectedAllyId = aliveAllies[0].id;
    }
  }

  function renderQaDrawerInfo() {
    $("input-seed").value = engine.seed;
    $("replay-status").innerHTML = `已录制玩家指令：<strong>${engine.actionTape.length} 步</strong>`;

    const invs = engine.lastInvariants || engine.checkInvariants();
    const passCount = invs.filter((c) => c.pass).length;
    const allPass = passCount === invs.length;
    const pill = $("invariant-pill");
    pill.className = `metric-pill ${allPass ? "invariant-ok" : "invariant-fail"}`;
    pill.textContent = `${allPass ? "PASS" : "FAIL"} ${passCount}/${invs.length}`;

    $("invariant-list").innerHTML = invs
      .map((c) => `<li class="invariant-item"><span>${c.label}</span><span class="${c.pass ? "status-pass" : "status-fail"}">${c.pass ? "PASS" : "FAIL"}</span></li>`)
      .join("");

    const m = engine.metrics;
    $("battle-stats-grid").innerHTML = `
      <div class="stat-box"><span>我方总伤</span><strong>${m.totalDamageByAllies}</strong></div>
      <div class="stat-box"><span>击破 / 打断</span><strong>${m.breaksTriggered} / ${m.chargeInterrupts}</strong></div>
      <div class="stat-box"><span>追击 / 反击</span><strong>${m.followupsTriggered} / ${m.countersTriggered}</strong></div>
      <div class="stat-box"><span>大招 / AV重算</span><strong>${m.ultsCast} / ${m.avRecalculations}</strong></div>
    `;

    const filter = $("log-filter").value;
    $("combat-log-list").innerHTML = engine.logs
      .filter((l) => filter === "all" || l.category === filter)
      .slice(-90)
      .reverse()
      .map((l) => `<div class="log-entry ${l.category}"><div class="log-head">#${l.seq} · T${l.turn}</div><div>${l.message}</div></div>`)
      .join("");
  }

  function startPerfMonitorLoop() {
    setInterval(() => {
      const t = window.ImmunoVfx.getTelemetry();
      const perfGrid = $("perf-stats-grid");
      if (perfGrid) {
        perfGrid.innerHTML = `
          <div class="stat-box"><span>实时帧率</span><strong>${t.fps} FPS</strong></div>
          <div class="stat-box"><span>帧耗时</span><strong>${t.frameMs} ms</strong></div>
          <div class="stat-box"><span>DOM 节点</span><strong>${t.domNodes}</strong></div>
          <div class="stat-box"><span>内存 / 粒子</span><strong>${t.heapMb !== null ? `${t.heapMb}M` : "-"} / ${t.particles}</strong></div>
        `;
      }
      const canvas = $("fps-chart");
      if (!canvas) return;
      const ctx = canvas.getContext("2d");
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const hist = t.fpsHistory;
      if (hist.length < 2) return;
      ctx.strokeStyle = "#34d399";
      ctx.lineWidth = 2;
      ctx.beginPath();
      hist.forEach((val, idx) => {
        const x = (idx / (hist.length - 1)) * canvas.width;
        const y = canvas.height - (Math.min(75, val) / 75) * (canvas.height - 10) - 5;
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }, 550);
  }

  function bindEvents() {
    // Title
    $("btn-new-expedition").addEventListener("click", () => {
      window.ImmunoSound.playUltStandby();
      currentNodeId = "node_1";
      clearedNodes = [];
      techniquePoints = 3;
      selectedTechniques = [];
      campaignBlessings = [];
      equippedLightCones = {};
      persistSave();
      openMapScreen();
    });
    $("btn-continue-expedition").addEventListener("click", () => {
      window.ImmunoSound.playClick();
      openMapScreen();
    });
    $("btn-title-codex").addEventListener("click", openCodex);

    // Map
    $("btn-map-home").addEventListener("click", () => {
      $("map-screen").classList.add("hidden");
      $("title-screen").classList.remove("hidden");
      loadSave();
    });
    $("btn-map-codex").addEventListener("click", openCodex);
    $("btn-map-bgm").addEventListener("click", () => {
      const on = window.ImmunoSound.toggleBgm();
      $("btn-map-bgm").classList.toggle("active", on);
      $("btn-bgm").classList.toggle("active", on);
    });
    $("btn-engage-node").addEventListener("click", engageCurrentNode);

    // Battle Top-Right Controls
    $("btn-back-map").addEventListener("click", openMapScreen);
    $("btn-bgm").addEventListener("click", () => {
      const on = window.ImmunoSound.toggleBgm();
      $("btn-bgm").classList.toggle("active", on);
      $("btn-map-bgm").classList.toggle("active", on);
    });
    $("btn-mute").addEventListener("click", () => {
      const next = !window.ImmunoSound.muted;
      window.ImmunoSound.setMuted(next);
      $("btn-mute").textContent = next ? "🔇" : "🔊";
    });
    $("btn-speed").addEventListener("click", () => {
      speedMult = speedMult === 1 ? 2 : 1;
      $("btn-speed").textContent = `${speedMult}x`;
      $("btn-speed").classList.toggle("active", speedMult === 2);
    });
    $("btn-auto").addEventListener("click", () => {
      autoBattle = !autoBattle;
      $("btn-auto").classList.toggle("active", autoBattle);
      scheduleNextTurnIfNeeded();
    });
    $("btn-codex").addEventListener("click", openCodex);
    $("btn-close-codex").addEventListener("click", () => $("codex-modal").classList.add("hidden"));

    document.querySelectorAll("[data-ctab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll("[data-ctab]").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        activeCodexTab = btn.dataset.ctab;
        renderCodexBody();
      });
    });

    // Dual-Orb Command Wheel
    $("btn-orb-basic").addEventListener("click", () => selectOrFireOrb("basic"));
    $("btn-orb-skill").addEventListener("click", () => selectOrFireOrb("skill"));
    $("btn-ult-confirm").addEventListener("click", () => unleashStandbyUltimate());
    $("btn-ult-cancel").addEventListener("click", cancelUltimateStandby);

    // Hotkeys (Q, E, Space, 1~4 Ultimates, Esc, F2 DevTools!)
    document.addEventListener("keydown", (e) => {
      if (e.key === "F2") {
        e.preventDefault();
        if ($("battle-screen").classList.contains("hidden")) {
          launchChapterBattle("act3", [], false);
        }
        $("qa-drawer").classList.toggle("hidden");
        return;
      }
      if (e.target.tagName === "INPUT" || e.target.tagName === "SELECT") return;

      if (!$("vn-overlay").classList.contains("hidden")) {
        if (e.code === "Space" || e.code === "Enter") {
          e.preventDefault();
          advanceVnLine();
        }
        return;
      }

      if ($("battle-screen").classList.contains("hidden")) return;

      if (e.key === "Escape" && ultStandbyAllyId) {
        cancelUltimateStandby();
        return;
      }
      if (["1", "2", "3", "4"].includes(e.key)) {
        const ally = engine.allies[Number(e.key) - 1];
        if (ally && engine.canCastUltimate(ally.id)) {
          if (ultStandbyAllyId === ally.id) unleashStandbyUltimate();
          else enterUltimateStandby(ally.id);
        }
        return;
      }
      if (e.code === "Space") {
        e.preventDefault();
        triggerConfirmedAction();
        return;
      }
      if (e.key.toLowerCase() === "q") selectOrFireOrb("basic");
      if (e.key.toLowerCase() === "e") selectOrFireOrb("skill");
    });

    // VN & Cut-in
    $("vn-dialog-box").addEventListener("click", advanceVnLine);
    $("btn-vn-skip").addEventListener("click", (e) => { e.stopPropagation(); finishVn(); });
    $("ult-cutin").addEventListener("click", () => $("ult-cutin").classList.add("hidden"));

    // Hidden F2 QA Drawer Controls
    $("btn-toggle-qa").addEventListener("click", () => $("qa-drawer").classList.toggle("hidden"));
    $("btn-close-qa").addEventListener("click", () => $("qa-drawer").classList.add("hidden"));

    document.querySelectorAll(".qa-tab[data-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".qa-tab[data-tab]").forEach((b) => b.classList.remove("active"));
        document.querySelectorAll(".qa-tab-content").forEach((c) => c.classList.remove("active"));
        btn.classList.add("active");
        $(`tab-${btn.dataset.tab}`).classList.add("active");
      });
    });

    $("btn-jump-chapter").addEventListener("click", () => {
      launchChapterBattle($("gm-chapter-select").value, [], false);
    });
    $("btn-apply-seed").addEventListener("click", () => {
      const seedVal = parseInt($("input-seed").value, 10) || 20280101;
      startBattleInstance({ preset: "standard", chapterId: engine.currentChapterId, seed: seedVal });
      scheduleNextTurnIfNeeded();
    });
    document.querySelectorAll("[data-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const preset = btn.dataset.preset;
        const targetChap = preset === "boss_phase2_hell" ? "act3" : engine.currentChapterId;
        startBattleInstance({ preset, chapterId: targetChap, seed: parseInt($("input-seed").value, 10) || engine.seed });
        scheduleNextTurnIfNeeded();
      });
    });

    $("gm-full-energy").addEventListener("click", () => { engine.gmFullEnergy(); syncStageAndHud(); });
    $("gm-full-sp").addEventListener("click", () => { engine.gmSetSp(5); syncStageAndHud(); });
    $("gm-zero-sp").addEventListener("click", () => { engine.gmSetSp(0); syncStageAndHud(); });
    $("gm-grant-all-bless").addEventListener("click", () => {
      campaignBlessings = configs.blessings.slice(0, 4).map((b) => b.id);
      startBattleInstance({ preset: engine.preset, chapterId: engine.currentChapterId, seed: engine.seed, blessings: campaignBlessings });
      scheduleNextTurnIfNeeded();
    });
    $("gm-low-hp").addEventListener("click", () => { engine.gmMutateUnit($("gm-unit-select").value, "low_hp"); syncStageAndHud(); });
    $("gm-low-tough").addEventListener("click", () => { engine.gmMutateUnit($("gm-unit-select").value, "low_tough"); syncStageAndHud(); });
    $("gm-heal-full").addEventListener("click", () => { engine.gmMutateUnit($("gm-unit-select").value, "heal_full"); syncStageAndHud(); });
    $("gm-advance-50").addEventListener("click", () => { engine.gmMutateUnit($("gm-unit-select").value, "advance_50"); syncStageAndHud(); });
    $("gm-apply-buff").addEventListener("click", () => {
      engine.gmMutateUnit($("gm-unit-select").value, "apply_buff", $("gm-buff-select").value);
      syncStageAndHud();
    });

    $("btn-replay-battle").addEventListener("click", startDeterministicReplay);
    $("gm-export-log").addEventListener("click", downloadQaLog);
    $("btn-export-log-2").addEventListener("click", downloadQaLog);

    const syncChaos = () => {
      engine.chaosFlags.negativeShieldOverflow = $("chaos-shield").checked;
      engine.chaosFlags.disableSpClamp = $("chaos-sp").checked;
      engine.chaosFlags.zombieDotAction = $("chaos-dot").checked;
      syncStageAndHud();
    };
    $("chaos-shield").addEventListener("change", syncChaos);
    $("chaos-sp").addEventListener("change", syncChaos);
    $("chaos-dot").addEventListener("change", syncChaos);
    $("btn-reset-chaos").addEventListener("click", () => {
      $("chaos-shield").checked = false;
      $("chaos-sp").checked = false;
      $("chaos-dot").checked = false;
      syncChaos();
    });
    $("log-filter").addEventListener("change", renderQaDrawerInfo);
  }

  function downloadQaLog() {
    const report = engine.exportQaReport();
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `immuno_rail_v3_replay_${engine.currentChapterId}_seed_${engine.seed}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  boot().catch((err) => {
    console.error("Boot failed:", err);
    alert("加载失败，请双击【一键启动游戏.bat】启动本地服务！");
  });
})();
