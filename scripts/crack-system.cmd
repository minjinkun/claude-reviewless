@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0crack-system.ps1" %*
exit /b %ERRORLEVEL%
