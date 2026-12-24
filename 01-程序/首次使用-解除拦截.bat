@echo off
chcp 65001 >nul
echo ============================================
echo   喜鹊酒馆 - 首次使用（一劳永逸）
echo ============================================
echo.
echo [1/3] 解除这个文件夹里所有文件的"来自网络"标记...
powershell -NoProfile -Command "Get-ChildItem -Path '%~dp0' -Recurse -File -ErrorAction SilentlyContinue | Unblock-File"
echo     完成
echo.
echo [2/3] 安装 Ravens-SK 证书（弹出的安全提示点「是」）...
certutil -user -addstore -f Root "%~dp0Ravens-SK.cer"
echo     完成
echo.
echo [3/3] 启动喜鹊酒馆...
start "" "%~dp0喜鹊酒馆.exe"
echo     已启动，这个黑窗口可以关掉了。
timeout /t 2 >nul
exit /b 0
