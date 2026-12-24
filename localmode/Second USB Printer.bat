@echo off
rem Janu's Smart Serve - Second USB Printer (Windows): a small window that prints on another USB printer of this laptop.
rem Local Server running on this laptop: the laptop's app. Otherwise: the cloud.
cd /d "%~dp0"
title Second USB Printer

where node >nul 2>nul
if errorlevel 1 goto nonode
node ss-local.mjs printers %*
if errorlevel 1 goto done
echo This window can be closed (it closes itself in 30 seconds).
timeout /t 30 >nul
exit /b 0

:nonode
echo.
echo Node.js is not installed on this computer.
echo Install the LTS version from https://nodejs.org, then double-click this file again.

:done
echo.
pause
