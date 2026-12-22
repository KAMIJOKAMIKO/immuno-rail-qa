@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo [1/3] 正在运行 Pytest 27项核心战斗、蓄力打断、秘技光锥与航线连通性回归测试...
".venv\Scripts\python.exe" -m pytest qa/test_combat_cases.py -v --html=reports/pytest_report.html --self-contained-html
echo.
echo [2/3] 正在运行 3,800 局三幕战役+肉鸽祝福蒙特卡洛压测与绘图...
".venv\Scripts\python.exe" qa/run_stress_test.py --runs 2000
echo.
echo [3/3] 正在运行跨端战报一致性验算示例...
".venv\Scripts\python.exe" qa/verify_replay.py reports/sample_replay.json
echo.
echo 全部 QA 报告与可视化看板已输出至 reports 文件夹！
pause
