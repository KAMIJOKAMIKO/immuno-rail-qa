<div align="center">

# 🧬 免疫星轨：最后的微光 · Immuno-Rail v3.0

**星铁风 2.5D 回合制网页游戏垂直切片 × 工业级游戏 QA 自动化工程作品集**

[![Immuno-Rail QA CI](https://github.com/KAMIJOKAMIKO/immuno-rail-qa/actions/workflows/qa-ci.yml/badge.svg)](https://github.com/KAMIJOKAMIKO/immuno-rail-qa/actions/workflows/qa-ci.yml)
[![Play Online](https://img.shields.io/badge/🎮_在线试玩-GitHub_Pages-f59e0b?style=flat-square)](https://kamijokamiko.github.io/immuno-rail-qa/)
[![QA Portfolio](https://img.shields.io/badge/🧪_QA_作品集主页-Portfolio-38bdf8?style=flat-square)](https://kamijokamiko.github.io/immuno-rail-qa/portfolio.html)
[![Pytest](https://img.shields.io/badge/Pytest-33_Cases_Passing-10b981?style=flat-square&logo=pytest&logoColor=white)](./qa/test_combat_cases.py)
[![Monte Carlo](https://img.shields.io/badge/Monte_Carlo-3%2C800_Battles_0_Violations-8b5cf6?style=flat-square)](./reports/stress_test_summary.json)

> **「先做好一款真正让人上瘾的星铁风回合制好游戏，再将工业级 QA 体系优雅深藏于 `F2` 开发者控制台之下。」**

</div>

---

## 🔗 在线直达入口（免安装 · 浏览器即开）

| 入口 | 说明 | 链接 |
| :--- | :--- | :--- |
| 🎮 **在线试玩游戏** | 完整三幕战役 + 微循环星轨地图 + `F2` 隐藏 QA 工作台 | [https://kamijokamiko.github.io/immuno-rail-qa/](https://kamijokamiko.github.io/immuno-rail-qa/) |
| 🧪 **QA 工程作品集主页** | 系统架构、压测看板、真实 Bug 闭环与星铁测试方案总览 | [https://kamijokamiko.github.io/immuno-rail-qa/portfolio.html](https://kamijokamiko.github.io/immuno-rail-qa/portfolio.html) |
| ✅ **Pytest 自动化报告** | 33 项自动化回归、导表校验与手算 Golden 基准（HTML 报告） | [reports/pytest_report.html](https://kamijokamiko.github.io/immuno-rail-qa/reports/pytest_report.html) |
| 📑 **60 条测试用例表** | 覆盖正交实验、边界值、状态迁移与弱网异常的 CSV 测试用例 | [docs/ImmunoRail_TestCases_60.csv](./docs/ImmunoRail_TestCases_60.csv) |
| 🐛 **真实缺陷闭环复盘** | 开发与自动化测试期间真实捕获并修复的 4 个经典 Bug 案例 | [docs/BugReports_RealFindings.md](./docs/BugReports_RealFindings.md) |
| 📘 **星铁产线测试方案** | 对标《崩坏：星穹铁道》战斗行动条与模拟宇宙的专项测试设计 | [docs/miHoYo_System_TestDesign_HSR.md](./docs/miHoYo_System_TestDesign_HSR.md) |

---

## 🏗️ 数据驱动双端架构与 QA 闭环

前后端共享同一份 `data/*.json` 配置表与相同的 Mulberry32 确定性 PRNG，实现「客户端可视化试玩 + 服务端 Python 无头仿真 + 跨端战报验算 + GitHub Actions CI 回归」闭环：

```mermaid
flowchart LR
    DATA["data/*.json<br/>技能 / 单位 / 祝福 / 航线配表"]
    WEB["前端 2.5D 战斗引擎<br/>web/engine.js + ui.js + vfx.js"]
    F2["F2 内部 QA 悬浮台<br/>5套预设 / 录制回放 / Chaos注入 / Profiler"]
    PY["Python 无头仿真引擎<br/>qa/sim_engine.py"]
    CI["GitHub Actions CI<br/>33 项 Pytest + 跨端验算"]
    MC["3,800 局蒙特卡洛压测<br/>多策略胜率 + 剂量-效应曲线"]

    DATA --> WEB
    DATA --> PY
    WEB <--> F2
    F2 -- "导出 Action Tape JSON" --> PY
    PY --> CI
    PY --> MC
```

---

## 🌟 一、核心游戏体验（2.5D 空间演出 & 星铁化战斗博弈）

1. **全屏无边框 2.5D 纵深舞台 + 动态摄像机导演 (`CameraDirector`)**：
   - 7 名透明背景高清角色与病原体立绘精灵 (`assets/sprites/*.png`) 伫立于微循环星海跑道之上，带 3D 透视旋转元素光环与自然呼吸浮动。
   - 我方回合自动切入**过肩微推视角**；近战出招触发**镜头极速推进 + 残影冲刺贴脸**；敌方回合拉远纵览全局。
2. **两段式星铁操控手感 & 多段打击动作编排 (`ActionChoreographer`)**：
   - **选招瞄准预览**：点击右下角双圆盘（`Q 普攻` / `E 战技`）切换招式时，目标浮现 **3D 旋转锁定准星**，韧性条实时闪烁即将削减区间（可破韧时弹出 `⚡ BREAK!`），再次点击或按 `Space` 挥招。
   - **多段连斩 + Hit-Stop 顿帧 + 连击总伤牌**：弧形刀光、贝塞尔追踪流光琴弦、受击闪白后仰、震屏与金色 `HITS // TOTAL DAMAGE` 累加跳字。
   - **拔刀时间静止（Ultimate Standby Time-Freeze）**：随时按 `1~4` 或点击满能量光环触发暗化静止与全屏斜切大招 Cut-in。
3. **高危蓄力预告 &「弱点击破打断」机制**：
   - 耐药菌与终局 Boss `Neo-00` 进入高危蓄力态后，算准行动条 AV 抢先破韧即可触发 **`✦ 蓄力击破打断 // INTERRUPTED! ✦`**，瓦解杀招、大幅推条并奖励 `+1` 战技点。
4. **「微循环星轨」分支星座航线图 + 战前秘技 + 生理奇遇 + 受体光锥**：
   - 星座航线图支持自由择路、战前秘技突袭、《下丘脑体温调定点》生理二选一奇遇、生发中心整备、【受体光锥】武装与 9 种【内稳态祝福】。

---

## 🧪 二、深藏不露的 `F2` 内部 QA 开发者工作台与压测体系

正常游玩界面 **0% 测试工具痕迹**；随时按下 **`F2`**（或点击右上角 `🧪` 图标），滑出半透明毛玻璃 **Internal QA Overlay**：

- **5 套边界场景一键预设**（含 Boss 蓄力打断 + 二阶段转场 + 追击并发）与 **Seed 100% 确定性复现**；
- **战报录制与跨端验算**：一键导出 JSON Action Tape，交给 `qa/verify_replay.py` 在 Python 端重演比对 HP / 护盾 / 回合 / PRNG 调用次数（100% 数值一致）；
- **Chaos 故障注入演练（默认全关）** + **6 项运行时不变量实时守护** + **客户端 FPS / 帧耗时 / 内存 Profiler 折线图**；
- **33 项 Pytest 自动化回归套件**（导表外键 & 资源完整性、AV 变速防除零、DoT/反击/追击边界、Chaos 反证、全量秘技/光锥、跨端战报校验，以及独立手算 Golden 数值基准与 `round_half_up = floor(x + 0.5)` 舍入对齐校验）；
- **3,800 局蒙特卡洛多策略 & 剂量-效应曲线压测看板**：

![3,800 局蒙特卡洛多策略与剂量-效应曲线压测看板](./reports/stress_test_dashboard.png)

---

## 📁 项目结构

```text
immuno-rail-qa/
├── .github/workflows/qa-ci.yml   # GitHub Actions CI（每次 Push 自动跑 33 项 Pytest + 跨端验算）
├── index.html                    # 游戏主入口（GitHub Pages 直接部署）
├── portfolio.html                # QA 工程作品集展示主页
├── web/                          # 2.5D 战斗核心引擎、UI、VFX 与 WebAudio 音效
├── data/                         # 数据驱动配置表（单位/技能/Buff/战役/祝福/航线）
├── assets/                       # 角色与病原体透明立绘精灵与战场背景
├── qa/
│   ├── sim_engine.py             # Python 无头战斗仿真引擎（与 JS 端同源）
│   ├── test_combat_cases.py      # 33 项 Pytest 自动化回归、导表校验与手算 Golden 数值基准套件
│   ├── verify_replay.py          # JS vs Python 跨端战报确定性验算工具
│   └── run_stress_test.py        # 3,800 局蒙特卡洛多策略与敏感度压测脚本
├── docs/                         # 60 条测试用例 CSV、真实 Bug 报告、星铁系统测试方案
└── reports/                      # Pytest 报告、样例战报 JSON、压测摘要与看板图
```

---

## 🚀 本地运行与 QA 验证

```bash
# 1. 安装 QA 测试依赖
pip install -r requirements.txt

# 2. 运行 33 项 Pytest 自动化回归
pytest qa/test_combat_cases.py -v

# 3. 执行前端 JS vs 后端 Python 跨端战报确定性验算
python qa/verify_replay.py reports/sample_replay.json

# 4. 启动本地游戏服务器（或直接双击 一键启动游戏.bat）
python run_game.py
```

- **Windows 一键脚本**：双击 `一键启动游戏.bat` 启动游玩，双击 `一键运行QA自动化测试.bat` 跑完回归与 3,800 局压测。
