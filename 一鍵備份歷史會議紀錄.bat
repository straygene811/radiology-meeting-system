@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ============================================================
echo   新樓基督教醫院・影像醫學科會議整合系統
echo   一鍵備份雲端歷史會議紀錄至本機「歷史會議紀錄備份」資料夾
echo ============================================================
echo.
node scripts/backup-meetings-local.mjs
echo.
pause
