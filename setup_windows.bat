@echo off
cd /d "%~dp0"
py -3 -m venv .venv || goto fail
.venv\Scripts\python.exe -m pip install -r requirements.txt || goto fail
.venv\Scripts\python.exe -m playwright install chromium || goto fail
echo Setup complete. Run run_windows.bat.
pause
exit /b 0
:fail
echo Setup failed. Check Python installation and network connectivity.
pause
exit /b 1
