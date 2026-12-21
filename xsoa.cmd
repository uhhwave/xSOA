@echo off
setlocal
set "ROOT=%~dp0"
swift run -c release --package-path "%ROOT%swift" xsoa -- %*
endlocal
