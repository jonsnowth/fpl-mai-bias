@echo off
setlocal
cd /d "%~dp0"

REM Usage: double-click, or run:  deploy.bat "commit message"
REM Order matters: backend (Render) must be live before Firebase Hosting goes out.
set "MSG=%~1"
if "%MSG%"=="" set /p "MSG=Commit message (Enter = auto): "
if "%MSG%"=="" for /f "delims=" %%d in ('powershell -NoProfile -Command "Get-Date -Format yyyy-MM-dd HH:mm"') do set "MSG=chore: deploy %%d"
REM URL that only returns HTTP 200 once the NEW backend is live on Render
set "CHECK_URL=https://fpl-mai-bias.onrender.com/api/chip-plan/100"

echo [1/5] Cache-bust versions, checking frontend + running tests...
python scripts\bump_versions.py
if errorlevel 1 goto fail
node tests\frontend_check.mjs
if errorlevel 1 goto fail
python -m unittest discover -s tests
if errorlevel 1 goto fail

echo [2/5] Committing...
git add -A
git diff --cached --quiet
if errorlevel 1 (
    git commit -m "%MSG%"
    if errorlevel 1 goto fail
) else (
    echo     nothing new to commit - pushing what is already committed
)

echo [3/5] Pushing to GitHub (Render deploys automatically)...
git pull --rebase -q origin main
git push origin main
if errorlevel 1 goto fail

echo [4/5] Waiting for Render backend: %CHECK_URL%
set /a N=0
:wait
timeout /t 20 /nobreak >nul
set /a N+=1
set "CODE=000"
for /f %%c in ('curl -s -m 120 -o nul -w "%%{http_code}" "%CHECK_URL%"') do set "CODE=%%c"
echo     try %N%/30: HTTP %CODE%
if "%CODE%"=="200" goto hosting
if %N% GEQ 30 goto fail
goto wait

:hosting
echo [5/5] Deploying Firestore rules, then Firebase Hosting...
call npx -y firebase-tools@latest deploy --only firestore:rules --non-interactive
if errorlevel 1 goto fail
call npx -y firebase-tools@latest deploy --only hosting --non-interactive
if errorlevel 1 goto fail

echo.
echo DONE - https://fplnba.web.app
pause
exit /b 0

:fail
echo.
echo FAILED - stopped at the step above. Nothing after it was deployed.
pause
exit /b 1
