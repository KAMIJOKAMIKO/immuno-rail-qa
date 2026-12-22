@echo off
chcp 65001 >nul
cd /d "%~dp0"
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
  echo [错误] 未检测到可用的 Python 3，请先安装 Python 3.9+ 后重试。
  pause
  exit /b 1
)
echo 正在启动本地服务并打开「QA 作品集总主页」...
start "" "http://127.0.0.1:8000/portfolio.html"
%PY% -m http.server 8000 --bind 127.0.0.1
pause
