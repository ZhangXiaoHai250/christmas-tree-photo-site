@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion
cd /d "%~dp0"
title Christmas Tree - Local Preview

rem ===============================================================
rem  Double-click to open the site.
rem
rem  KEEP THIS FILE PURE ASCII + CRLF.
rem    - cmd.exe parses .bat with the OEM codepage, so Chinese
rem      here gets split into garbage and run as bad commands
rem    - cmd.exe also needs CRLF line endings for labels / goto
rem
rem  Node is often NOT on the machine PATH (e.g. shipped inside
rem  another app), so search a list of common locations first and
rem  only then fall back to "where node".
rem ===============================================================

set "NODE="

for %%P in (
  "%ProgramFiles%\nodejs\node.exe"
  "%ProgramFiles(x86)%\nodejs\node.exe"
  "%LOCALAPPDATA%\Programs\nodejs\node.exe"
  "%APPDATA%\npm\node.exe"
) do (
  if not defined NODE if exist %%P set "NODE=%%~P"
)

if not defined NODE (
  for /d %%D in ("%USERPROFILE%\.workbuddy\binaries\node\versions\*") do (
    if not defined NODE if exist "%%~D\node.exe" set "NODE=%%~D\node.exe"
  )
)

if not defined NODE (
  for /f "delims=" %%N in ('where node 2^>nul') do (
    if not defined NODE set "NODE=%%N"
  )
)

if not defined NODE goto nonode

echo.
echo   Using Node: !NODE!
echo.
"!NODE!" "%~dp0tools\serve.mjs" 5173 --open
if errorlevel 1 goto failed
goto end

:nonode
echo.
echo   Node.js not found on this machine.
echo.
echo   The page needs a tiny local server, because browsers block
echo   ES modules when an HTML file is opened straight from disk.
echo.
echo   Fix: install the LTS build from  https://nodejs.org
echo   Then close this window and double-click start.bat again.
echo.
pause
goto end

:failed
echo.
echo   Server failed to start. See the message above.
echo.
pause

:end
