@echo off
setlocal
title AI Business System
echo AI Business System
echo.

where node >nul 2>&1
if errorlevel 1 (
  echo Node.js was not found.
  echo.
  echo Please install Node.js LTS first,
  echo then run SETUP-WINDOWS again.
  echo.
  pause
  exit /b 1
)

pushd "%~dp0" >nul 2>&1
if errorlevel 1 (
  echo Unable to open the AI Business System folder.
  echo Please make sure the folder is available, then try again.
  echo.
  pause
  exit /b 1
)

node ".\START.mjs"
set "startExit=%errorlevel%"
popd
echo.
if not "%startExit%"=="0" (
  echo START FAILED
  echo.
  echo Please keep this window open and ask your AI assistant
  echo to help check the startup error shown above.
  echo.
)
if "%startExit%"=="0" echo AI Business System has stopped.
echo Press any key to close.
pause >nul
exit /b %startExit%
