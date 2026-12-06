@echo off
REM run-update.cmd
REM
REM Double-click this file, or run it from PowerShell. It finds update.ps1
REM (it may be in this folder or in the sermon-gate subfolder) and runs it.
REM
REM It also works if update.ps1 is missing entirely - in that case it tells
REM you exactly where to put the new package.

setlocal

set "HERE=%~dp0"
set "HERE=%HERE:~0,-1%"

echo.
echo   Updating the sermon-gate folder
echo   -------------------------------
echo.

REM --- find update.ps1 -----------------------------------------------------
set "SCRIPT="

if exist "%HERE%\update.ps1" set "SCRIPT=%HERE%\update.ps1"

if not defined SCRIPT if exist "%HERE%\sermon-gate\update.ps1" set "SCRIPT=%HERE%\sermon-gate\update.ps1"

if not defined SCRIPT if exist "%HERE%\sermon-gate-update\update.ps1" set "SCRIPT=%HERE%\sermon-gate-update\update.ps1"

if not defined SCRIPT for /d %%D in ("%HERE%\*") do (
    if exist "%%~fD\update.ps1" set "SCRIPT=%%~fD\update.ps1"
)

if not defined SCRIPT (
    echo   Could not find update.ps1
    echo.
    echo   Looked in:
    echo     %HERE%
    echo     %HERE%\sermon-gate
    echo     %HERE%\sermon-gate-update
    echo     and every subfolder of %HERE%
    echo.
    echo   Unzip the new package so that "sermon-gate\update.ps1" exists,
    echo   then run this file again.
    echo.
    pause
    exit /b 1
)

echo   Found: %SCRIPT%
echo.

powershell -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT%"
set "CODE=%ERRORLEVEL%"

echo.
if "%CODE%"=="0" (
    echo   Finished.
) else (
    echo   Finished with errors - see the messages above.
)
echo.
pause
