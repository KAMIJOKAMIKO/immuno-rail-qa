@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ============================================================
echo   《免疫星轨 Immuno-Rail》v3.0 一键推送至 GitHub Pages
echo ============================================================
echo.
echo 前置准备（只需 1 分钟）：
echo   1. 登录 https://github.com 点击右上角 + -> New repository
echo   2. 仓库名填: immuno-rail-qa （选 Public 公开，不要勾选 README）
echo   3. 点击 Create repository 后，复制页面上的 HTTPS 仓库地址
echo      （形如: https://github.com/你的用户名/immuno-rail-qa.git）
echo.
set /p REPO_URL=请粘贴你的 GitHub 仓库 HTTPS 地址并回车: 
if "%REPO_URL%"=="" (
  echo 未输入地址，已取消。
  pause
  exit /b 1
)

echo.
echo [1/3] 正在检查并提交最新文件到本地 Git...
git add -A
git diff --cached --quiet
if %errorlevel% neq 0 (
  git commit -m "chore: update Immuno-Rail v3.0 portfolio and QA kit"
)

echo [2/3] 正在绑定远程仓库 origin...
git remote remove origin 2>nul
git remote add origin "%REPO_URL%"

echo [3/3] 正在推送到 GitHub main 分支（若弹出浏览器登录窗口请点授权）...
git push -u origin main
if %errorlevel% neq 0 (
  echo.
  echo 推送失败，请检查网络连接或 GitHub 登录授权后重试。
  pause
  exit /b 1
)

echo.
echo ============================================================
echo   推送成功！最后一步开启在线访问（30秒）：
echo   1. 打开你的 GitHub 仓库 -> Settings -> Pages
echo   2. Branch 选择 main 和 / (root) -> 点击 Save
echo   3. 等待 1 分钟，即可获得简历可用的两大在线网址：
echo      - 游戏在线试玩: https://你的用户名.github.io/immuno-rail-qa/
echo      - QA 作品集主页: https://你的用户名.github.io/immuno-rail-qa/portfolio.html
echo ============================================================
pause
