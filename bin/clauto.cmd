@echo off
rem Clauto CLI wrapper for Windows: runs the TypeScript sources directly with Node's type stripping.
node "%~dp0..\server\src\cli.ts" %*
