@echo off
cd /d "%~dp0"
if not exist "node_modules\ws\package.json" (
  echo Run npm ci in this directory before starting Nexus.
  pause
  exit /b 1
)
if not exist "dist\index.html" (
  call npm.cmd run build -- --logLevel error
  if errorlevel 1 exit /b 1
)
"%SystemRoot%\System32\wscript.exe" //B //NoLogo "%~dp0Start Engine.vbs"
powershell.exe -NoProfile -Command "for ($i=0; $i -lt 24; $i++) { try { if ((Invoke-RestMethod -Uri 'http://127.0.0.1:4782/health' -TimeoutSec 2).version -eq 3) {exit 0} } catch {}; Start-Sleep -Milliseconds 500 }; exit 1"
if errorlevel 1 (
  echo Nexus did not start. Check port 4782 and .state-server.log.
  pause
  exit /b 1
)
if /i "%~1"=="--no-browser" exit /b 0
if /i "%~1"=="--local" (
  start "" "http://127.0.0.1:4782/"
) else (
  start "" "https://stats.liquidbrain.games/nexus"
)
