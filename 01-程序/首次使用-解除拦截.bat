@echo off
chcp 65001 >nul
echo ============================================
echo   喜鹊酒馆 - 首次使用（解除 Windows 拦截）
echo ============================================
echo.
echo [1/2] 解除这个文件夹里所有文件的"来自网络"标记...
powershell -NoProfile -Command "Get-ChildItem -Path '%~dp0' -Recurse -File -ErrorAction SilentlyContinue | Unblock-File"
echo     完成
echo.
echo [2/2] 安装 Ravens-SK 证书（会弹出一个安全提示，点"是"）...
certutil -user -addstore -f Root "%~dp0Ravens-SK.cer"
echo     完成
echo.
echo 现在可以双击「喜鹊酒馆.exe」了，不会再提示"Windows 已保护你的电脑"。
pause
