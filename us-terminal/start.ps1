# US Equity Terminal — PowerShell launcher (Windows)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Set-Location -Path $PSScriptRoot

Write-Host ''
Write-Host '=== US Equity Terminal (Windows / PowerShell) ===' -ForegroundColor Cyan
Write-Host ''

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
  Write-Host '[ERROR] 未找到 Node.js。请安装 Node 18+: https://nodejs.org' -ForegroundColor Red
  exit 1
}
Write-Host "Node: $(node -v)"

if (-not (Test-Path -LiteralPath '.\package.json')) {
  Write-Host '[ERROR] 当前目录没有 us-terminal\package.json' -ForegroundColor Red
  Write-Host '请先检出 PR 分支再 cd us-terminal:'
  Write-Host '  git fetch origin cursor/us-equity-terminal-v1-269d'
  Write-Host '  git checkout cursor/us-equity-terminal-v1-269d'
  Write-Host '  cd us-terminal'
  exit 1
}

if (-not (Test-Path -LiteralPath '.\node_modules\express')) {
  Write-Host 'Installing dependencies...'
  npm.cmd install
}

if (-not $env:HOST) { $env:HOST = '127.0.0.1,::1' }
if (-not $env:PORT) { $env:PORT = '3847' }

Write-Host ''
Write-Host "启动后请打开:  http://127.0.0.1:$($env:PORT)" -ForegroundColor Green
Write-Host '（Windows 建议用 127.0.0.1；保持本窗口开启）'
if (-not $env:FINNHUB_API_KEY) {
  Write-Host '国内推荐: 复制 .env.local.example 为 .env.local 并设置 FINNHUB_API_KEY（勿提交、勿贴聊天）' -ForegroundColor Yellow
}
Write-Host ''

npm.cmd start
exit $LASTEXITCODE
