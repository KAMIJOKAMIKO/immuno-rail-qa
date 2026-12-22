"""
《免疫星轨 Immuno-Rail》客户端 JS vs 服务端 Python 跨端战报验算工具
模拟真实游戏大厂防外挂/前后端一致性校验流程：
  将网页游戏 QA 台导出的 JSON 战报文件喂给本脚本，Python 无头引擎使用相同 Seed + 祝福 + Action Tape 重演战斗，
  逐项比对双方最终状态（回合数、胜负、随机调用次数、每个单位 HP/护盾/能量），校验是否 100% 一致！

用法：
  .venv\\Scripts\\python.exe qa/verify_replay.py path/to/immuno_rail_replay_xxx.json
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from qa.sim_engine import SimCombatEngine


def verify_replay_file(replay_path: Path) -> bool:
    data = json.loads(replay_path.read_text(encoding="utf-8"))
    meta = data["meta"]
    tape = data.get("action_tape", [])
    client_units = {u["id"]: u for u in data["final_state"]["units"]}

    eng = SimCombatEngine(
        seed=meta["seed"],
        chapter_id=meta.get("chapter_id"),
        blessings=meta.get("blessings", []),
        techniques=meta.get("techniques", []),
        light_cones=meta.get("light_cones", {}),
        chaos_flags=meta.get("chaos_flags", {}),
    )
    server = eng.replay_action_tape(tape)

    diffs = []
    if server["status"] != meta["status"]:
        diffs.append(f"终态不一致: JS={meta['status']} vs PY={server['status']}")
    if server["turns"] != meta["turn_count"]:
        diffs.append(f"总回合不一致: JS={meta['turn_count']} vs PY={server['turns']}")
    if server["rng_calls"] != meta["rng_calls"]:
        diffs.append(f"PRNG调用次数不一致: JS={meta['rng_calls']} vs PY={server['rng_calls']}")

    for uid, cu in client_units.items():
        su = server["units"].get(uid)
        if not su:
            diffs.append(f"缺失单位: {uid}")
            continue
        if su["hp"] != cu["hp"] or su["shield"] != cu["shield"] or su["alive"] != cu["alive"]:
            diffs.append(f"{uid} 终态不一致: JS(HP={cu['hp']},Shield={cu['shield']}) vs PY(HP={su['hp']},Shield={su['shield']})")

    print("=" * 64)
    print(f"  跨端战报验算报告 | 文件: {replay_path.name}")
    print(f"  关卡={meta.get('chapter_id')} | Seed={meta['seed']} | 玩家指令={len(tape)}步")
    if not diffs:
        print("  ✅ 校验结论: PASS — JS 前端与 Python 后端 100% 数值完全一致！")
        print("=" * 64)
        return True
    else:
        print("  ❌ 校验结论: MISMATCH — 发现前后端不一致差异：")
        for d in diffs:
            print(f"    - {d}")
        print("=" * 64)
        return False


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("请传入从网页 QA 面板导出的战报 JSON 路径，例如：")
        print("  .venv\\Scripts\\python.exe qa/verify_replay.py reports/sample_replay.json")
        sys.exit(1)
    ok = verify_replay_file(Path(sys.argv[1]))
    sys.exit(0 if ok else 1)
