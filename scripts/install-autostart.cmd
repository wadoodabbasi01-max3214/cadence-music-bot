@echo off
setlocal
set "ROOT=%~dp0.."
for %%I in ("%ROOT%") do set "ROOT=%%~fI"
schtasks /Create /TN "Sada-e-Dil Music Bot" /TR "\"wscript.exe\" \"%ROOT%\scripts\host-local.vbs\"" /SC ONLOGON /RL LIMITED /F
if errorlevel 1 (
  echo Failed to create the Sada-e-Dil start-up task.
  exit /b 1
)
schtasks /Run /TN "Sada-e-Dil Music Bot"
echo Sada-e-Dil is starting now and will start automatically every time you log in to Windows.
echo Logs: %ROOT%\data\logs\host.log
endlocal
