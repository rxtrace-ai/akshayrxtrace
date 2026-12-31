@echo off
setlocal EnableExtensions
set "RXTRACE_SETUP_ROOT=%~dp0"
if not defined RXTRACE_INSTALL_ROOT set "RXTRACE_INSTALL_ROOT=%LOCALAPPDATA%\Programs\RxTrace\LineAgent"
if not defined RXTRACE_INSTALL_ORIGIN if exist "%RXTRACE_INSTALL_ROOT%\rxtrace-origin.txt" set /p "RXTRACE_INSTALL_ORIGIN="<"%RXTRACE_INSTALL_ROOT%\rxtrace-origin.txt"
if not defined RXTRACE_INSTALL_ORIGIN (
  echo RxTrace Local Line Agent setup
  echo Enter the exact RxTrace dashboard origin used on this workstation.
  echo Example: https://rxtrace.example.com
  echo Production origins must use HTTPS. HTTP is accepted only for localhost development.
  set /p "RXTRACE_INSTALL_ORIGIN=Dashboard origin: "
)
if not defined RXTRACE_INSTALL_ORIGIN (
  echo Setup canceled: a dashboard origin is required.
  exit /b 1
)
"%~dp0node.exe" "%~dp0installer-helper.mjs" install
if errorlevel 1 (
  echo.
  echo Setup could not finish. Existing pairing and queued events were kept.
  exit /b 1
)
echo.
echo RxTrace Local Line Agent is installed and running.
echo Next, select a plant and production line in Hardware Integration and pair this workstation.
exit /b 0
