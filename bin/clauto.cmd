@echo off
rem Clauto CLI wrapper for Windows: runs the TypeScript sources directly with Node's type stripping.
setlocal
rem the Node the installer downloaded, when the system had none new enough
if exist "%~dp0..\.runtime\node\node.exe" set "PATH=%~dp0..\.runtime\node;%PATH%"
node "%~dp0..\server\src\cli.ts" %*
