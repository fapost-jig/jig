@echo off
setlocal
rem LF-only on purpose: `jig upgrade` hashes a framework source file as raw
rem bytes while it hashes the installed copy through the project's
rem .gitattributes, so a CRLF source here would read as changed forever;
rem cmd.exe only misparses LF-only batch files around labels/goto, and this
rem file has neither.
rem PowerShell (native Codex on Windows) cannot execute ".ai/scripts/jig"
rem itself -- a shebang script with no extension -- but it does find this
rem sibling jig.cmd for "jig status" / "jig.cmd version" (CI probe,
rem 2026-09-14) and passes the exit code through.
rem The TypeScript port where it can start, as scripts/jig decides it: a Node
rem (the machine-wide install's runtime\ first: of the root this file is a
rem version directory of, else of the root whose jig.cmd is on PATH, else of
rem the default root under %USERPROFILE%; then node.exe on PATH; only the
rem Node is taken from the install, never its code), and jig.mjs beside
rem this file or a framework checkout with its dependencies installed. Node then checks its
rem own version and hands an old one to bash itself. cmd.exe sees %~dp0 as
rem written: through a link-mode project's .ai\scripts junction there is no
rem ..\next beside it, so that project's jig.cmd takes bash (link mode on
rem Windows is unsupported, ADR-0037); scripts/jig from Git Bash resolves the
rem junction and takes the port.
set "JIG_NODE="
for %%I in ("%~dp0..\..") do if /i "%%~nxI"=="versions" if exist "%~dp0..\..\..\runtime\node.exe" set "JIG_NODE=%~dp0..\..\..\runtime\node.exe"
if not defined JIG_NODE for %%J in (jig.cmd) do if not "%%~$PATH:J"=="" for %%I in ("%%~dp$PATH:J..\..") do if /i "%%~nxI"=="versions" if exist "%%~dpIruntime\node.exe" set "JIG_NODE=%%~dpIruntime\node.exe"
if not defined JIG_NODE if defined USERPROFILE if exist "%USERPROFILE%\.local\share\jig\runtime\node.exe" set "JIG_NODE=%USERPROFILE%\.local\share\jig\runtime\node.exe"
if not defined JIG_NODE for %%N in (node.exe) do if not "%%~$PATH:N"=="" set "JIG_NODE=%%~$PATH:N"
set "JIG_PORT="
if defined JIG_NODE if exist "%~dp0jig.mjs" set "JIG_PORT=1"
if defined JIG_NODE if exist "%~dp0..\next\ts\src\cli\main.ts" if exist "%~dp0..\next\ts\node_modules\zod\package.json" if exist "%~dp0..\next\ts\node_modules\yaml\package.json" set "JIG_PORT=1"
if defined JIG_PORT "%JIG_NODE%" "%~dp0jig" %*
if defined JIG_PORT exit /b %ERRORLEVEL%
rem Why the run goes to bash, for `jig doctor` to report (as scripts/jig).
set "JIG_ENGINE=no scripts/jig.mjs beside the launcher and no installed next/ts dependencies"
if not defined JIG_NODE set "JIG_ENGINE=no Node on PATH or in the install root's runtime"
rem Without the bash Jig a run that cannot start the port still answers
rem "jig version" from VERSION beside this file, as exactly one line
rem "jig X.Y.Z" (as scripts/jig): 0.51.2's self-update asks so of the release
rem it has just checked out, and goes back to the old one on any other answer.
if not exist "%~dp0jig-bash" if "%~1"=="version" if "%~2"=="" if exist "%~dp0VERSION" for /f "usebackq delims=" %%V in ("%~dp0VERSION") do echo jig %%V
if not exist "%~dp0jig-bash" if "%~1"=="version" if "%~2"=="" if exist "%~dp0VERSION" exit /b 0
rem Elsewhere the bash Jig, scripts/jig-bash. PATH's "bash" can resolve to
rem C:\Windows\system32\bash.exe, the WSL launcher, not a usable bash for this
rem repo. Git for Windows carries its own Bash relative to its own exec path,
rem so ask git rather than PATH.
for /f "delims=" %%G in ('git --exec-path') do set "JIG_GIT_EXEC=%%G"
set "JIG_BASH=%JIG_GIT_EXEC%\..\..\..\bin\bash.exe"
if not exist "%JIG_BASH%" (echo jig: Git Bash not found next to git 1>&2 & exit /b 127)
rem Bash wants forward slashes; the dispatcher lives next to this file.
set "JIG_SELF=%~dp0jig-bash"
set "JIG_SELF=%JIG_SELF:\=/%"
rem Known limitation (CI probe): cmd.exe's quoting drops inner double
rem quotes from these arguments; spaces, &, |, and % survive intact.
"%JIG_BASH%" "%JIG_SELF%" %*
exit /b %ERRORLEVEL%
