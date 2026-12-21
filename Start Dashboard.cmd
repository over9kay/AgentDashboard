@echo off
cd /d "%~dp0"
powershell.exe -NoProfile -Command "if (!(Get-NetTCPConnection -LocalPort 4782 -State Listen -ErrorAction SilentlyContinue)) { Start-Process node.exe -ArgumentList 'server.mjs' -WindowStyle Hidden; Start-Sleep -Seconds 1 }"
start "" "http://127.0.0.1:4782/"
