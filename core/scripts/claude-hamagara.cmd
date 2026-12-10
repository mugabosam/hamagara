@echo off
rem Start Claude Code with the Hamagara channel: tasks you give by phone arrive in this session.
rem Use it instead of "claude" in any project folder. Arguments are passed on to claude.
setlocal
set HAMAGARA_CHANNEL=1
set "CLAUDE=claude"
where claude >nul 2>nul || set "CLAUDE=%USERPROFILE%\.local\bin\claude.exe"
"%CLAUDE%" --dangerously-load-development-channels server:hamagara %*
