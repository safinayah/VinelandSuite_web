@echo off
title Push Vineland Web to GitHub
cd /d "%~dp0"
echo Working folder: %CD%
echo.
where git >nul 2>nul || ( echo [!] Git not installed. Get it from https://git-scm.com/download/win & pause & exit /b )
git config user.email >nul 2>nul || git config user.email "ayah.safeen@gmail.com"
git config user.name  >nul 2>nul || git config user.name  "safinayah"
if not exist .git ( git init & git branch -M main )
git remote get-url origin >nul 2>nul || git remote add origin https://github.com/safinayah/VinelandSuite_web.git
git remote set-url origin https://github.com/safinayah/VinelandSuite_web.git
git add -A
git commit -m "Add real Vineland web app code"
git branch -M main
echo.
echo ===== Files being pushed to GitHub =====
git ls-files
echo ========================================
echo.
git push -u origin main --force
echo.
echo Done. Open https://github.com/safinayah/VinelandSuite_web to verify the files appear.
pause
