@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0crack.ps1" %*
exit /b %ERRORLEVEL%
