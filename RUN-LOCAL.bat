@echo off
title Vineland Web - Local Server
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 ( echo [!] Node.js is not installed. Get it from https://nodejs.org then run this again. & pause & exit /b )
if not exist node_modules ( echo Installing dependencies ^(first run only, ~1 min^)... & call npm install )
set DB_KEY=local-dev-key-please-change-123456
set JWT_SECRET=local-dev-secret-please-change-987654
set DATA_DIR=%~dp0data
echo.
echo Starting server... your browser will open at http://localhost:3000
echo Keep this window open. Press Ctrl+C to stop.
start "" http://localhost:3000
call npm start
pause
