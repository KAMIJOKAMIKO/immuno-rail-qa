@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 正在启动本地服务并打开「QA 作品集总主页」...
start "" "http://127.0.0.1:8000/portfolio.html"
".venv\Scripts\python.exe" -m http.server 8000 --bind 127.0.0.1
pause
