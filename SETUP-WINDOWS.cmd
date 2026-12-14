@echo off
setlocal
title AI Business System Setup
echo AI Business System Setup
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

node ".\SETUP.mjs"
set "setupExit=%errorlevel%"
popd
echo.
echo Press any key to close.
pause >nul
exit /b %setupExit%
