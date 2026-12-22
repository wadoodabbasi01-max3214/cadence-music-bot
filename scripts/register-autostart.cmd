@echo off
setlocal
set "ROOT=%~dp0.."
for %%I in ("%ROOT%") do set "ROOT=%%~fI"
if not exist "%ROOT%\data\logs" mkdir "%ROOT%\data\logs"
set "LOG=%ROOT%\data\logs\autostart-install.log"
set "STARTUP=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
> "%STARTUP%\Sada-e-Dil.vbs" echo CreateObject("WScript.Shell").Run "wscript.exe ""%ROOT%\scripts\host-local.vbs""", 0, False
echo exit=%errorlevel% > "%LOG%"
dir "%STARTUP%\Sada-e-Dil.vbs" >> "%LOG%" 2>&1
