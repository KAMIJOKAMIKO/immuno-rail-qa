@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 正在启动《免疫星轨 Immuno-Rail》本地游戏服务...

rem Prefer bundled .venv; fall back to system Python when missing.
set "PY="
if exist ".venv\Scripts\python.exe" set "PY=.venv\Scripts\python.exe"
if not defined PY (
  python -c "import sys" >nul 2>nul && set "PY=python"
)
if not defined PY (
  py -3 -c "import sys" >nul 2>nul && set "PY=py -3"
)
if not defined PY (
  echo [错误] 未检测到可用的 Python 3，请先安装 Python 3.9+ 并勾选 "Add python.exe to PATH"。
  echo 也可以直接打开在线版试玩: https://kamijokamiko.github.io/immuno-rail-qa/
  pause
  exit /b 1
)

%PY% run_game.py
if errorlevel 1 (
  echo.
  echo [提示] 启动失败，请确认 Python 可用，或端口 8000 未被其他程序占用。
  pause
)
