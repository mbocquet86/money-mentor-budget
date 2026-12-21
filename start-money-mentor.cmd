@echo off
title Money Mentor Budget
cd /d "%~dp0"
start "" /b cmd /c "ping -n 6 127.0.0.1 >nul & start "" http://localhost:5173"
npm run dev
