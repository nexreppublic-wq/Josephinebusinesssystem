@echo off
setlocal
title Student V7 to V8 Upgrade Assistant
where node >nul 2>&1
if errorlevel 1 (
  echo Node.js is required. No files were changed.
  pause
  exit /b 1
)
rem This candidate only inspects. It never launches START, SETUP or activation.
if "%~1"=="" (
  node "%~dp0upgrade-assistant.mjs"
) else (
  node "%~dp0upgrade-assistant.mjs" "%~1"
)
set "upgradeExit=%errorlevel%"
echo.
echo Keep this window for review. No installation was changed.
pause
exit /b %upgradeExit%
