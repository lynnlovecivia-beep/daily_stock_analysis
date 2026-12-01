@echo off
setlocal EnableExtensions
cd /d "%~dp0"

echo.
echo === US Equity Terminal (Windows) ===
echo.

where node >nul 2>&1
if errorlevel 1 (
  echo [ERROR] 未找到 Node.js。请安装 Node 18+： https://nodejs.org
  echo         安装后重新打开「命令提示符」或 PowerShell。
  pause
  exit /b 1
)

for /f "tokens=1 delims=v" %%i in ('node -v') do set NODEVER=%%i
echo Node: 
node -v

if not exist "package.json" (
  echo [ERROR] 当前目录没有 us-terminal\package.json
  echo         请先检出含 us-terminal 的 PR 分支，再进入该目录：
  echo           git fetch origin cursor/us-equity-terminal-v1-269d
  echo           git checkout cursor/us-equity-terminal-v1-269d
  echo           cd us-terminal
  pause
  exit /b 1
)

if not exist "node_modules\express" (
  echo Installing dependencies with npm.cmd ...
  call npm.cmd install
  if errorlevel 1 (
    echo [ERROR] npm install 失败
    pause
    exit /b 1
  )
)

set HOST=127.0.0.1,::1
if "%PORT%"=="" set PORT=3847

echo.
echo 启动后请在浏览器打开:  http://127.0.0.1:%PORT%
echo （Windows 建议用 127.0.0.1，不要只靠 localhost）
echo 保持本窗口开启；关闭窗口即停止服务。
echo 若页面一直空白/连不上：先看本窗口是否有 Port already in use / 行情报错。
echo 国内推荐：复制 .env.local.example 为 .env.local 并填写 FINNHUB_API_KEY（勿提交、勿贴聊天）。
echo.

call npm.cmd start
set EXITCODE=%ERRORLEVEL%
echo.
echo 进程已结束 code=%EXITCODE%
pause
exit /b %EXITCODE%
