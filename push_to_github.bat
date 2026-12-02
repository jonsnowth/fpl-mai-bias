@echo off
cd /d "%~dp0"
echo Pushing FPL MAI BIAS to https://github.com/jonsnowth/fpl-mai-bias ...
git push -u origin main
echo.
echo Done! If successful, open https://dashboard.render.com/blueprints
pause
