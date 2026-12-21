@echo off
setlocal
cd /d "%~dp0"
node setup.mjs restore
if errorlevel 1 goto failed
"%LOCALAPPDATA%\Programs\orca\resources\bin\orca.exe" plugin uninstall local.usage-suite --json
if errorlevel 1 goto failed
echo Restored. Press Ctrl+Shift+R in Orca.
pause
exit /b 0
:failed
echo Could not finish. Check the error above.
pause
exit /b 1
