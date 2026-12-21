@echo off
setlocal
set "ROOT=%~dp0.."
for %%I in ("%ROOT%") do set "ROOT=%%~fI"
schtasks /Create /TN "Cadence Music Bot" /TR "\"wscript.exe\" \"%ROOT%\scripts\host-local.vbs\"" /SC ONLOGON /RL LIMITED /F
if errorlevel 1 (
  echo Failed to create the Cadence start-up task.
  exit /b 1
)
schtasks /Run /TN "Cadence Music Bot"
echo Cadence is starting now and will start automatically every time you log in to Windows.
echo Logs: %ROOT%\data\logs\host.log
endlocal
