@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo.
echo   正在启动 喜鹊酒馆 ...
echo.
node server.js
if errorlevel 1 (
  echo.
  echo   [启动失败] 没找到 node，或者端口被占用。
  echo   1) 先安装 Node.js 18+ ： https://nodejs.org
  echo   2) 或者改端口：set PORT=8899 ^&^& node server.js
  echo.
  pause
)
