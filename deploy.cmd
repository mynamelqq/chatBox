@echo off
setlocal
cd /d "%~dp0"
python -B deploy.py --connect %*
set "result=%errorlevel%"
if not "%result%"=="0" echo Deployment command failed.
pause
exit /b %result%
