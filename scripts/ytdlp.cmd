@echo off
rem Sada-e-Dil's yt-dlp launcher.
rem Prefers the pure-Python zipapp in .tools (starts instantly, no PyInstaller
rem temp unpacking, so it works in locked-down or sandboxed environments), then
rem the standalone exe in .tools\bin, then any yt-dlp on PATH.
setlocal
set "ROOT=%~dp0.."
set "PY="
if exist "%LOCALAPPDATA%\Programs\Python\Python312\python.exe" set "PY=%LOCALAPPDATA%\Programs\Python\Python312\python.exe"
if not defined PY for /f "delims=" %%P in ('where python 2^>nul') do if not defined PY set "PY=%%P"
if defined PY if exist "%ROOT%\.tools\yt-dlp-py" (
  "%PY%" "%ROOT%\.tools\yt-dlp-py" %*
  exit /b %errorlevel%
)
if exist "%ROOT%\.tools\bin\yt-dlp.exe" (
  "%ROOT%\.tools\bin\yt-dlp.exe" %*
  exit /b %errorlevel%
)
yt-dlp %*
exit /b %errorlevel%
