@echo off
setlocal
cd /d %~dp0

echo Installing locked dependencies...
npm ci
if errorlevel 1 goto fail

echo Starting frontend and backend...
npm run dev
goto end

:fail
echo.
echo Dependency installation failed. Check your internet connection and Node.js installation.
pause
:end
endlocal
