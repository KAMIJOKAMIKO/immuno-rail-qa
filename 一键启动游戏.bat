@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 正在启动《免疫星轨 Immuno-Rail》本地游戏服务...
".venv\Scripts\python.exe" run_game.py
pause
