@echo off
rem Starts Queueify. Double-click this file.
title Queueify
cd /d "%~dp0"
"%~dp0runtime\node.exe" "%~dp0runtime\launcher.js"
if errorlevel 1 (
  echo.
  echo Queueify stopped. Press any key to close this window.
  pause >nul
)
