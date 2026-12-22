@echo off
chcp 65001 >nul
cd /d "%~dp0"
rem Prefer bundled .venv; fall back to system Python (requires requirements.txt deps).
set "PY="
if exist ".venv\Scripts\python.exe" set "PY=.venv\Scripts\python.exe"
if not defined PY (
  python -c "import sys" >nul 2>nul && set "PY=python"
)
if not defined PY (
  py -3 -c "import sys" >nul 2>nul && set "PY=py -3"
)
if not defined PY (
  echo [错误] 未检测到可用的 Python 3，请先安装 Python 3.9+ 后重试。
  pause
  exit /b 1
)
echo [1/3] 正在运行 Pytest 27项核心战斗、蓄力打断、秘技光锥与航线连通性回归测试...
%PY% -m pytest qa/test_combat_cases.py -v --html=reports/pytest_report.html --self-contained-html
echo.
echo [2/3] 正在运行 3,800 局三幕战役+肉鸽祝福蒙特卡洛压测与绘图...
%PY% qa/run_stress_test.py --runs 2000
echo.
echo [3/3] 正在运行跨端战报一致性验算示例...
%PY% qa/verify_replay.py reports/sample_replay.json
echo.
echo 全部 QA 报告与可视化看板已输出至 reports 文件夹！
pause
