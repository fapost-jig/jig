@echo off
setlocal
set "JIG_NODE=node"
for %%I in ("%~dp0..\..") do if /i "%%~nxI"=="versions" if exist "%~dp0..\..\..\runtime\node.exe" set "JIG_NODE=%~dp0..\..\..\runtime\node.exe"
"%JIG_NODE%" "%~dp0jig-next-ts" %*
exit /b %ERRORLEVEL%
