@echo off
rem Tim node.exe: PATH -> thu muc cai Node mac dinh -> Node di kem Visual Studio.
rem Tim thay thi them vao PATH cua cua so dang chay (exit 0), khong thay thi exit 1.
where node >nul 2>nul && exit /b 0
for %%D in ("%ProgramFiles%\nodejs" "%LOCALAPPDATA%\Programs\nodejs") do if exist "%%~D\node.exe" (set "PATH=%%~D;%PATH%" & exit /b 0)
for /d %%V in ("%ProgramFiles%\Microsoft Visual Studio\*") do for /d %%E in ("%%~V\*") do if exist "%%~E\MSBuild\Microsoft\VisualStudio\NodeJs\node.exe" (set "PATH=%%~E\MSBuild\Microsoft\VisualStudio\NodeJs;%PATH%" & exit /b 0)
exit /b 1
