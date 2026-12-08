@echo off
cd /d "%~dp0"
"runtime\python.exe" "captions.py" --check
pause
