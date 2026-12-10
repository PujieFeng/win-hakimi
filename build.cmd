@echo off
setlocal EnableExtensions
set "ROOT=%~dp0"
set "NODE_EXE=%WIN_HAKIMI_NODE%"
if defined NODE_EXE goto run
if exist "%ROOT%runtime\node.exe" set "NODE_EXE=%ROOT%runtime\node.exe"
if defined NODE_EXE goto run
if exist "C:\Program Files\nodejs\node.exe" set "NODE_EXE=C:\Program Files\nodejs\node.exe"
if defined NODE_EXE goto run
if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "NODE_EXE=%LOCALAPPDATA%\Programs\nodejs\node.exe"
if defined NODE_EXE goto run
if exist "D:\DSH\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" set "NODE_EXE=D:\DSH\resources\runtime\primary-runtime\dependencies\node\bin\node.exe"
if defined NODE_EXE goto run
for /f "delims=" %%I in ('where node.exe 2^>nul') do if not defined NODE_EXE set "NODE_EXE=%%I"
if defined NODE_EXE goto run
echo Node.js ^>= 22.4 is required.
echo Install Node 22 LTS: https://nodejs.org/en/download
echo Or set WIN_HAKIMI_NODE to node.exe, or place node.exe in runtime\node.exe.
exit /b 1

:run
"%NODE_EXE%" "%ROOT%src\win-builder.js" %*
exit /b %ERRORLEVEL%