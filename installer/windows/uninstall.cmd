@echo off
setlocal EnableExtensions
set "RXTRACE_INSTALL_ROOT=%~dp0"
"%~dp0node.exe" "%~dp0installer-helper.mjs" uninstall
exit /b %ERRORLEVEL%
