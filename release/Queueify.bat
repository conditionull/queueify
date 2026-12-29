@echo off
rem Starts queueify. Double-click this file.
title queueify
cd /d "%~dp0"
"%~dp0runtime\node.exe" "%~dp0runtime\launcher.js"
if errorlevel 1 (
  echo.
  echo queueify stopped. Press any key to close this window.
  pause >nul
)
