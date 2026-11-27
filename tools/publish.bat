@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion
cd /d "%~dp0.."
title Publish photos to UOS CDN

rem ============================================================
rem  Sync photos/ and photos.json to the UOS CDN bucket.
rem  The real work is done by tools\publish.mjs (same code the
rem  admin page calls), credentials live in tools\uos.config.json.
rem
rem  Keep this file pure ASCII + CRLF: cmd.exe parses .bat with the
rem  OEM code page, Chinese characters break it into garbage commands.
rem ============================================================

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

"!NODE!" "%~dp0publish.mjs" %*
if errorlevel 1 goto failed

echo   Done. Open the site to see the change.
echo.
pause
exit /b 0

:nonode
echo.
echo   Node.js was not found.
echo   Either install Node.js, or use the admin page instead:
echo   double click start.bat, then open http://127.0.0.1:5173/admin.html
echo.
pause
exit /b 1

:failed
echo.
echo   Publish failed. Check the log above, your network, and
echo   tools\uos.config.json (bucket / appId / appServiceSecret).
echo.
pause
exit /b 1
