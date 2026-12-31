@echo off
setlocal
cd /d "%~dp0"
REM Non-interactive runs (stdin redirected): set DEPLOY_NOPAUSE=1 to skip the final "press any key"

REM Usage: double-click, or run:  deploy.bat "commit message"
REM Order matters: backend (Render) must be live before Firebase Hosting goes out.
set "MSG=%~1"
if "%MSG%"=="" set /p "MSG=Commit message (Enter = auto): "
if "%MSG%"=="" for /f "delims=" %%d in ('powershell -NoProfile -Command "Get-Date -Format yyyy-MM-dd HH:mm"') do set "MSG=chore: deploy %%d"
REM Cheap endpoint to poll while Render restarts (the heavy ones can take minutes right after a restart)
set "CHECK_URL=https://fpl-mai-bias.onrender.com/api/health"

echo [1/5] Cache-bust versions, checking frontend + running tests...
python scripts\bump_versions.py
if errorlevel 1 goto fail
node tests\frontend_check.mjs
if errorlevel 1 goto fail
node tests\frontend_runtime.mjs
if errorlevel 1 goto fail
node tests\test_ui_e2e_contract.mjs
if errorlevel 1 goto fail
if not exist node_modules\playwright\package.json (
    call npm ci
    if errorlevel 1 goto fail
)
node tests\e2e_candidate.mjs
if errorlevel 1 goto fail
node tests\e2e_actions.mjs
if errorlevel 1 goto fail
python -m unittest discover -s tests -q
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
git fetch -q origin main
if errorlevel 1 goto fail
REM Never rebase and publish content different from the tested candidate.
git merge-base --is-ancestor origin/main HEAD
if errorlevel 1 (
    echo Remote main changed. Integrate it and retest before deploying.
    goto fail
)
REM Frontend-only push (static/, workflows, CDN script): Render does not restart, so skip the wait
set "BACKEND=0"
git diff --quiet origin/main HEAD -- . ":(exclude)static" ":(exclude).github" ":(exclude)scripts/publish_cdn_data.py" ":(exclude)*.md" ":(exclude)deploy.bat"
if errorlevel 1 set "BACKEND=1"
git push origin main
if errorlevel 1 goto fail
if "%BACKEND%"=="0" (
    echo     frontend-only change - no backend restart to wait for
    goto hosting
)

echo [4/5] Waiting for Render backend: %CHECK_URL%
REM Render needs ~1-3 min to build and swap; give it a head start so the OLD server's 200 is not taken as done
powershell -NoProfile -Command "Start-Sleep -Seconds 90"
set /a N=0
:wait
REM powershell sleep instead of "timeout": timeout fails instantly when input is redirected (non-interactive runs)
powershell -NoProfile -Command "Start-Sleep -Seconds 15"
set /a N+=1
set "CODE=000"
for /f %%c in ('curl -s -m 30 -o nul -w "%%{http_code}" "%CHECK_URL%"') do set "CODE=%%c"
echo     try %N%/30: HTTP %CODE%
if "%CODE%"=="200" goto hosting
if %N% GEQ 40 goto fail
goto wait

:hosting
echo [5/5] Deploying Firestore rules, then Firebase Hosting...
call npx -y firebase-tools@latest deploy --only firestore:rules --non-interactive
if errorlevel 1 goto fail
set "HOSTLOG=%TEMP%\fpl_hosting_deploy.log"
call npx -y firebase-tools@latest deploy --only hosting --non-interactive > "%HOSTLOG%" 2>&1
set "HOSTEC=%ERRORLEVEL%"
type "%HOSTLOG%"
if not "%HOSTEC%"=="0" (
    findstr /C:"is the current active version" "%HOSTLOG%" >nul
    if errorlevel 1 (
        del /q "%HOSTLOG%" >nul 2>&1
        goto fail
    )
    echo     hosting version is already active on live - continuing
)
del /q "%HOSTLOG%" >nul 2>&1

echo.
node scripts\verify_release.mjs
if errorlevel 1 goto fail
echo DONE - https://fplnba.web.app
if not defined DEPLOY_NOPAUSE pause
exit /b 0

:fail
echo.
echo FAILED - stopped at the step above. Nothing after it was deployed.
if not defined DEPLOY_NOPAUSE pause
exit /b 1
