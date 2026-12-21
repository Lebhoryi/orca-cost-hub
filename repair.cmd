@echo off
setlocal
cd /d "%~dp0"
node setup.mjs install
if errorlevel 1 goto failed
node setup.mjs check
if errorlevel 1 goto failed
echo Press Ctrl+Shift+R in Orca.
pause
exit /b 0
:failed
echo Check the error above. This Orca build may require an update to the patch.
pause
exit /b 1
