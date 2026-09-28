@echo off
rem One-step install for Windows (double-click it, or run it from a terminal). See install.ps1.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" %*
if errorlevel 1 pause
