@echo off
cd /d "%~dp0"
echo Starting TapeEar Backend + G2 Companion Studio + Even Hub Simulator...
start "TapeEar Companion Studio" http://localhost:5173
node "%~dp0scripts\sim.mjs"
pause
