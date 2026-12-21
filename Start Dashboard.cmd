@echo off
cd /d "%~dp0"
if not exist "node_modules\ws\package.json" (
  echo Run npm ci in this directory before starting ORBIT.
  pause
  exit /b 1
)
if not exist "dist\index.html" (
  call npm.cmd run build -- --logLevel error
  if errorlevel 1 exit /b 1
)
powershell.exe -NoProfile -Command "if (!(Get-NetTCPConnection -LocalPort 4782 -State Listen -ErrorAction SilentlyContinue)) { Start-Process node.exe -ArgumentList 'server.mjs' -WindowStyle Hidden -RedirectStandardError '.state-server.log' }; for ($i=0; $i -lt 12; $i++) { try { if ((Invoke-RestMethod -Uri 'http://127.0.0.1:4782/health' -TimeoutSec 2).version -eq 3) {exit 0} } catch {}; Start-Sleep -Milliseconds 500 }; exit 1"
if errorlevel 1 (
  echo ORBIT did not start. Check port 4782 and .state-server.log.
  pause
  exit /b 1
)
if /i "%~1"=="--no-browser" exit /b 0
start "" "http://127.0.0.1:4782/"
