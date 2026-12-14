@echo off
setlocal
echo AI Business System Activation
where node >nul 2>&1
if errorlevel 1 (
  echo Node.js was not found. Please install Node.js LTS first.
  pause >nul
  exit /b 1
)
pushd "%~dp0" >nul 2>&1
if errorlevel 1 (
  echo This folder could not be opened. Keep this window open and ask your AI assistant.
  pause >nul
  exit /b 1
)
node ".\ACTIVATE-LICENSE.mjs"
set "activation_exit=%errorlevel%"
popd
echo Press any key to close.
pause >nul
exit /b %activation_exit%
