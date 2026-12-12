@echo off
where node.exe >nul 2>&1
if errorlevel 1 (
  echo Can cai Node.js 22.2 tro len.
  pause
  exit /b 1
)
node "%~dp0server.mjs" --open
pause
