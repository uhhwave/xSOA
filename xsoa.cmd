@echo off
setlocal
set "ROOT=%~dp0"
if exist "%ROOT%bin\xsoa.exe" (
  set "PATH=%ROOT%bin;%PATH%"
  "%ROOT%bin\xsoa.exe" %*
) else (
  swift run -c release --package-path "%ROOT%swift" xsoa -- %*
)
endlocal
