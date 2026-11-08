@echo off
rem Sao luu ban bot nay (thuong la J:\zalobot) sang o may tinh: mac dinh D:\zalobot.
rem Dung:  tools\sao-luu-sang-may.cmd            (chep sang D:\zalobot)
rem        tools\sao-luu-sang-may.cmd E:\zalobot  (chep sang thu muc khac)
rem Chep ca code, data (kho tin, kho file, khoa), logs, .env, config va user_data (phien Zalo) -> rut o J van chay
rem duoc tu ban sao. Khong chep node_modules (ban dich tu cai lan dau). Dung ban sao -> KHONG chay hai ban cung luc.
rem Truoc khi ghi de, du lieu cu cua ban dich (data, logs) duoc giu o <dich>_du_lieu_cu\<gio> (phong khi ban dich
rem da chay va co du lieu moi hon).
setlocal
cd /d "%~dp0.." || exit /b 1
set "NGUON=%CD%"
set "DICH=%~1"
if "%DICH%"=="" set "DICH=D:\zalobot"
if /i "%NGUON%"=="%DICH%" (
    echo [LOI] Thu muc nguon va dich trung nhau: %DICH%
    pause
    exit /b 1
)

rem Bot dang chay thi kho SQLite va user_data dang bi khoa -> tat bot truoc
set "ZB_PORT=3939"
for /f "tokens=1,* delims==" %%a in ('findstr /b /c:"UI_PORT=" .env 2^>nul') do set "ZB_PORT=%%b"
netstat -ano | findstr /r /c:":%ZB_PORT% .*LISTENING" >nul && (
    echo [LOI] Bot dang chay ^(cong %ZB_PORT%^). Tat bot bang Ctrl+C roi chay lai file nay.
    pause
    exit /b 1
)

echo Sao luu: %NGUON%  -^>  %DICH%
if exist "%DICH%\data" (
    for /f %%T in ('powershell -NoProfile -Command "Get-Date -Format yyyyMMdd-HHmmss"') do set "MOC=%%T"
    call :giu_du_lieu_cu
)
robocopy "%NGUON%" "%DICH%" /MIR /XD node_modules /R:1 /W:1 /NFL /NDL /NP
if %errorlevel% geq 8 (
    echo [LOI] robocopy bao loi %errorlevel% - xem thong bao ben tren.
    pause
    exit /b 1
)
echo.
echo Xong. Chay ban sao bang %DICH%\start-zalobot.bat ^(nho tat ban o J truoc^).
pause
exit /b 0

:giu_du_lieu_cu
echo Giu du lieu cu cua ban dich o %DICH%_du_lieu_cu\%MOC%
robocopy "%DICH%\data" "%DICH%_du_lieu_cu\%MOC%\data" /E /R:1 /W:1 /NFL /NDL /NJH /NJS /NP >nul
if exist "%DICH%\logs" robocopy "%DICH%\logs" "%DICH%_du_lieu_cu\%MOC%\logs" /E /R:1 /W:1 /NFL /NDL /NJH /NJS /NP >nul
exit /b 0
