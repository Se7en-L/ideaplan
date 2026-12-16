@echo off
rem Launch the workbench: start the local data service and open the browser.
rem Requires Python 3.6 or later. Closing this window stops the service.
rem NOTE: keep this file ASCII-only. cmd.exe mis-reads batch lines that contain
rem multi-byte characters (with UTF-8, even after "chcp 65001"), so all Chinese
rem messages are printed by server.py after it starts, not from here.
cd /d "%~dp0"

set "PY="
py -3 --version >nul 2>&1 && set "PY=py -3"
if not defined PY python --version >nul 2>&1 && set "PY=python"
if not defined PY (
  echo.
  echo Python 3 was not found. Either:
  echo   1. install Python 3.6 or later, tick "Add Python to PATH", then run this again;
  echo   2. or double-click the .exe inside the folder next to this file.
  echo.
  pause
  exit /b 1
)

echo.
echo Starting the workbench. Keep this window open; close the browser tab when done.
echo.
%PY% server\server.py %*
if errorlevel 1 pause
