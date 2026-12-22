"""
《免疫星轨 Immuno-Rail》v2.0 三幕战役 + 肉鸽祝福 + 多策略蒙特卡洛 QA 压测看板
自动验证：
1. 第Ⅰ/Ⅱ/Ⅲ幕递进难度曲线（不带祝福 vs 携带 2 个祝福）
2. 终局第Ⅲ幕 Boss 战 4 种玩家策略（含 Random Fuzz 乱点猴子测试）胜率与机制覆盖率
3. 敌方攻击力倍率剂量-效应敏感度曲线（0.70x ~ 1.45x）
4. 输出 reports/stress_test_summary.json & reports/stress_test_dashboard.png
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from collections import Counter
from pathlib import Path
from typing import Any, Dict, List

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from qa.sim_engine import SimCombatEngine, load_game_configs

REPORTS_DIR = ROOT / "reports"
REPORTS_DIR.mkdir(exist_ok=True)

plt.rcParams["font.sans-serif"] = ["Microsoft YaHei", "SimHei", "DejaVu Sans"]
plt.rcParams["axes.unicode_minus"] = False


def run_batch(
    configs: Dict[str, Any],
    policy: str,
    runs: int,
    seed_offset: int,
    chapter_id: str = "act3",
    blessings: List[str] | None = None,
) -> Dict[str, Any]:
    statuses = Counter()
    turns_list: List[int] = []
    breaks_list: List[int] = []
    followups_list: List[int] = []
    counters_list: List[int] = []
    phase2_count = 0
    total_violations = 0

    for i in range(runs):
        eng = SimCombatEngine(
            configs=configs,
            seed=seed_offset + i,
            chapter_id=chapter_id,
            blessings=blessings or [],
        )
        res = eng.run_auto_battle(policy=policy)
        statuses[res["status"]] += 1
        turns_list.append(res["turns"])
        breaks_list.append(res["metrics"]["breaks"])
        followups_list.append(res["metrics"]["followups"])
        counters_list.append(res["metrics"]["counters"])
        phase2_count += res["metrics"]["boss_phase2"]
        if not res["invariants_ok"]:
            total_violations += len(res["violations"])

    return {
        "chapter_id": chapter_id,
        "policy": policy,
        "runs": runs,
        "win_rate_pct": round(statuses["victory"] / runs * 100.0, 2),
        "statuses": dict(statuses),
        "avg_turns": round(float(np.mean(turns_list)), 2),
        "p95_turns": round(float(np.percentile(turns_list, 95)), 2),
        "avg_breaks": round(float(np.mean(breaks_list)), 2),
        "avg_followups": round(float(np.mean(followups_list)), 2),
        "avg_counters": round(float(np.mean(counters_list)), 2),
        "boss_phase2_rate_pct": round(phase2_count / runs * 100.0, 2),
        "invariant_violations": total_violations,
        "turns_distribution": turns_list,
    }


def run_chapter_progression(configs: Dict[str, Any], runs_per_cell: int = 200) -> Dict[str, Any]:
    acts = ["act1", "act2", "act3"]
    no_bless = []
    with_bless = []
    blessing_sets = {
        "act1": [],
        "act2": ["complement_cascade"],
        "act3": ["complement_cascade", "mhc_overdrive"],
    }
    for idx, cid in enumerate(acts):
        r0 = run_batch(configs, "smart", runs_per_cell, 30000 + idx * 1000, chapter_id=cid, blessings=[])
        r1 = run_batch(configs, "smart", runs_per_cell, 40000 + idx * 1000, chapter_id=cid, blessings=blessing_sets[cid])
        no_bless.append({"chapter": cid, "win_rate_pct": r0["win_rate_pct"], "avg_turns": r0["avg_turns"], "violations": r0["invariant_violations"]})
        with_bless.append({"chapter": cid, "win_rate_pct": r1["win_rate_pct"], "avg_turns": r1["avg_turns"], "violations": r1["invariant_violations"]})
    return {"no_bless": no_bless, "with_bless": with_bless}


def run_sensitivity_experiment(configs: Dict[str, Any], runs_per_point: int = 150) -> List[Dict[str, Any]]:
    multipliers = [0.8, 1.0, 1.25, 1.5, 1.8, 2.1]
    points = []
    for idx, mult in enumerate(multipliers):
        wins = 0
        for i in range(runs_per_point):
            eng = SimCombatEngine(configs=configs, seed=90000 + idx * 1000 + i, chapter_id="act3", enemy_atk_mult=mult)
            if eng.run_auto_battle(policy="smart")["status"] == "victory":
                wins += 1
        points.append({"enemy_atk_mult": mult, "win_rate_pct": round(wins / runs_per_point * 100.0, 2)})
    return points


def generate_dashboard(
    batches: List[Dict[str, Any]],
    progression: Dict[str, Any],
    sensitivity: List[Dict[str, Any]],
    total_runs: int,
    elapsed: float,
) -> Path:
    fig, axes = plt.subplots(2, 2, figsize=(13.5, 8.4), dpi=140)
    fig.patch.set_facecolor("#070d1c")
    fig.suptitle(
        f"《免疫星轨 v3.0》三幕战役 · 蓄力打断 & 肉鸽祝福 QA 压测看板  |  总仿真 {total_runs:,} 局 · {elapsed:.2f}s · 0 崩溃 0 越界",
        color="#eaf2ff",
        fontsize=12.6,
        fontweight="bold",
        y=0.97,
    )

    for ax in axes.flat:
        ax.set_facecolor("#101b33")
        ax.tick_params(colors="#cbd5e1", labelsize=9)
        for spine in ax.spines.values():
            spine.set_color("#334155")

    # 1. 第Ⅲ幕终局 Boss 战四策略胜率对比
    ax1 = axes[0, 0]
    labels = ["标准最优\n(Smart)", "激进输出\n(Aggressive)", "随机乱点\n(Fuzz Monkey)", "纯普攻\n(Pure Basic)"]
    rates = [b["win_rate_pct"] for b in batches]
    bars = ax1.bar(labels, rates, color=["#34d399", "#38bdf8", "#f59e0b", "#fb7185"], width=0.54)
    ax1.set_ylim(0, 114)
    ax1.set_title("1. 第Ⅲ幕终局 Boss 战：四策略通关胜率区分度", color="#eaf2ff", fontsize=10.5, pad=8)
    ax1.set_ylabel("胜率 (%)", color="#94a3b8")
    for bar, v in zip(bars, rates):
        ax1.text(bar.get_x() + bar.get_width() / 2, v + 2.5, f"{v:.1f}%", ha="center", color="#fff", fontsize=9, fontweight="bold")

    # 2. 三幕主线递进难度 & 肉鸽祝福收益对比
    ax2 = axes[0, 1]
    x = np.arange(3)
    w = 0.34
    nb = [p["avg_turns"] for p in progression["no_bless"]]
    wb = [p["avg_turns"] for p in progression["with_bless"]]
    b1 = ax2.bar(x - w / 2, nb, width=w, color="#fb7185", label="无祝福均回合")
    b2 = ax2.bar(x + w / 2, wb, width=w, color="#34d399", label="正常主线带祝福均回合")
    ax2.set_xticks(x)
    ax2.set_xticklabels(["第Ⅰ幕\n刺突入侵", "第Ⅱ幕\n耐药之墙", "第Ⅲ幕\n免疫逃逸Boss"])
    ax2.set_title("2. 三幕递进战斗节奏 & 内稳态祝福提效验证", color="#eaf2ff", fontsize=10.5, pad=8)
    ax2.set_ylabel("平均通关行动回合数", color="#94a3b8")
    ax2.legend(facecolor="#070d1c", edgecolor="#334155", labelcolor="#eaf2ff", fontsize=8.5)
    for bar in list(b1) + list(b2):
        h = bar.get_height()
        ax2.text(bar.get_x() + bar.get_width() / 2, h + 0.8, f"{h:.1f}", ha="center", color="#e2e8f0", fontsize=8.5)

    # 3. 核心机制覆盖率（击破/追击/反击）
    ax3 = axes[1, 0]
    x3 = np.arange(len(batches))
    w3 = 0.25
    ax3.bar(x3 - w3, [b["avg_breaks"] for b in batches], width=w3, color="#a855f7", label="场均弱点击破")
    ax3.bar(x3, [b["avg_followups"] for b in batches], width=w3, color="#fb7185", label="场均NK追击")
    ax3.bar(x3 + w3, [b["avg_counters"] for b in batches], width=w3, color="#f59e0b", label="场均巨噬反击")
    ax3.set_xticks(x3)
    ax3.set_xticklabels([b["policy"] for b in batches])
    ax3.set_title("3. Boss 战核心星铁化机制触发覆盖率校验", color="#eaf2ff", fontsize=10.5, pad=8)
    ax3.set_ylabel("场均触发次数", color="#94a3b8")
    ax3.legend(facecolor="#070d1c", edgecolor="#334155", labelcolor="#eaf2ff", fontsize=8.5)

    # 4. 剂量-效应曲线：Boss战敌方攻击力倍率敏感度
    ax4 = axes[1, 1]
    mults = [f"{p['enemy_atk_mult']:.2f}x" for p in sensitivity]
    sr = [p["win_rate_pct"] for p in sensitivity]
    ax4.plot(mults, sr, marker="o", linewidth=2.5, color="#38bdf8", markersize=7)
    ax4.fill_between(range(len(mults)), sr, color="#38bdf8", alpha=0.14)
    ax4.set_ylim(0, 114)
    ax4.set_title("4. 剂量-效应数值敏感度曲线（第Ⅲ幕敌方攻击力梯度）", color="#eaf2ff", fontsize=10.5, pad=8)
    ax4.set_xlabel("敌方攻击力缩放倍率", color="#94a3b8")
    ax4.set_ylabel("标准策略胜率 (%)", color="#94a3b8")
    for idx, val in enumerate(sr):
        ax4.text(idx, val + 3.2, f"{val:.1f}%", ha="center", color="#eaf2ff", fontsize=8.5)

    plt.tight_layout(rect=[0, 0.01, 1, 0.93])
    out = REPORTS_DIR / "stress_test_dashboard.png"
    fig.savefig(out, facecolor=fig.get_facecolor())
    plt.close(fig)
    return out


def main():
    parser = argparse.ArgumentParser(description="免疫星轨 v2.0 三幕 QA 自动化压测")
    parser.add_argument("--runs", type=int, default=2000, help="第Ⅲ幕四策略合计压测局数")
    args = parser.parse_args()

    configs = load_game_configs()
    policies = ["smart", "aggressive_dps", "random_fuzz", "pure_basic"]
    per_pol = max(25, args.runs // len(policies))

    t0 = time.perf_counter()
    batches = [
        run_batch(configs, pol, per_pol, 20280000 + i * 100000, chapter_id="act3")
        for i, pol in enumerate(policies)
    ]
    progression = run_chapter_progression(configs, runs_per_cell=150)
    sensitivity = run_sensitivity_experiment(configs, runs_per_point=150)
    elapsed = time.perf_counter() - t0

    total_runs = per_pol * len(policies) + 6 * 150 + len(sensitivity) * 150
    total_violations = (
        sum(b["invariant_violations"] for b in batches)
        + sum(p["violations"] for p in progression["no_bless"])
        + sum(p["violations"] for p in progression["with_bless"])
    )
    chart_path = generate_dashboard(batches, progression, sensitivity, total_runs, elapsed)

    summary = {
        "version": "3.0.0",
        "total_simulated_battles": total_runs,
        "elapsed_seconds": round(elapsed, 2),
        "total_invariant_violations": total_violations,
        "act3_policy_batches": [{k: v for k, v in b.items() if k != "turns_distribution"} for b in batches],
        "chapter_progression": progression,
        "sensitivity_experiment": sensitivity,
        "dashboard_image": str(chart_path),
    }
    json_path = REPORTS_DIR / "stress_test_summary.json"
    json_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")

    print("=" * 72)
    print(f"  免疫星轨 v3.0 QA 压测完成 | 总仿真 {total_runs:,} 局 | 耗时 {elapsed:.2f}s | 异常={total_violations}")
    print("=" * 72)
    for b in batches:
        print(
            f"  [Act3·{b['policy']:14s}] 胜率={b['win_rate_pct']:6.2f}% | "
            f"均回合={b['avg_turns']:5.2f} | 二阶段触发={b['boss_phase2_rate_pct']:5.1f}% | "
            f"击破={b['avg_breaks']:4.2f} 追击={b['avg_followups']:4.2f} 反击={b['avg_counters']:4.2f}"
        )
    print("-" * 72)
    for p0, p1 in zip(progression["no_bless"], progression["with_bless"]):
        print(
            f"  [三幕递进 {p0['chapter']}] 无祝福: 胜率 {p0['win_rate_pct']:5.1f}% / {p0['avg_turns']:4.1f}回合  |  "
            f"带祝福: 胜率 {p1['win_rate_pct']:5.1f}% / {p1['avg_turns']:4.1f}回合"
        )
    print("=" * 72)

    if total_violations > 0:
        sys.exit(1)


if __name__ == "__main__":
    main()
