@echo off
rem Sao luu ma nguon + du lieu ZaloBot (ZALOBOT_HOME) sang thu muc khac / may tinh khac.
rem Dung:  tools\sao-luu-sang-may.cmd                         (code -> D:\zalobot, du lieu -> D:\zalobot_du_lieu)
rem        tools\sao-luu-sang-may.cmd E:\zalobot              (code -> E:\zalobot, du lieu -> E:\zalobot_du_lieu)
rem        tools\sao-luu-sang-may.cmd E:\zalobot E:\zb-data   (chi dinh rieng noi luu du lieu)
rem Du lieu gom: data (kho tin, kho file, khoa), logs, .env, config.json va user_data (phien Zalo).
rem Khong chep node_modules (ban dich tu cai lan dau). Truoc khi ghi de du lieu cu, giữ ban cu o <dich_du_lieu>_cu\<gio>.
setlocal
cd /d "%~dp0.." || exit /b 1
set "NGUON=%CD%"
set "DICH=%~1"
if "%DICH%"=="" set "DICH=D:\zalobot"
if /i "%NGUON%"=="%DICH%" (
    echo [LOI] Thu muc ma nguon va dich trung nhau: %DICH%
    pause
    exit /b 1
)

set "ZB_HOME=%ZALOBOT_HOME%"
if "%ZB_HOME%"=="" set "ZB_HOME=%LOCALAPPDATA%\ZaloBot"
set "DICH_DATA=%~2"
if "%DICH_DATA%"=="" set "DICH_DATA=%DICH%_du_lieu"

rem Bot dang chay thi kho SQLite va user_data dang bi khoa -> tat bot truoc
set "ZB_ENV=%ZB_HOME%\.env"
if not "%ZALOBOT_ENV_FILE%"=="" set "ZB_ENV=%ZALOBOT_ENV_FILE%"
set "ZB_PORT=3939"
if exist ".env" for /f "tokens=1,* delims==" %%a in ('findstr /b /c:"UI_PORT=" ".env" 2^>nul') do set "ZB_PORT=%%b"
if exist "%ZB_ENV%" for /f "tokens=1,* delims==" %%a in ('findstr /b /c:"UI_PORT=" "%ZB_ENV%" 2^>nul') do set "ZB_PORT=%%b"
netstat -ano | findstr /r /c:":%ZB_PORT% .*LISTENING" >nul && (
    echo [LOI] Bot dang chay ^(cong %ZB_PORT%^). Tat bot bang Ctrl+C roi chay lai file nay.
    pause
    exit /b 1
)

echo Sao luu ma nguon : %NGUON%  -^>  %DICH%
robocopy "%NGUON%" "%DICH%" /MIR /XD node_modules data logs user_data sao_luu /R:1 /W:1 /NFL /NDL /NP
if %errorlevel% geq 8 (
    echo [LOI] robocopy ma nguon bao loi %errorlevel% - xem thong bao ben tren.
    pause
    exit /b 1
)

if exist "%ZB_HOME%" (
    if /i "%ZB_HOME%"=="%DICH_DATA%" (
        echo [BO QUA] Thu muc du lieu nguon va dich trung nhau: %DICH_DATA%
    ) else (
        echo Sao luu du lieu  : %ZB_HOME%  -^>  %DICH_DATA%
        if exist "%DICH_DATA%" (
            for /f %%T in ('powershell -NoProfile -Command "Get-Date -Format yyyyMMdd-HHmmss"') do set "MOC=%%T"
            call :giu_du_lieu_cu
        )
        robocopy "%ZB_HOME%" "%DICH_DATA%" /MIR /R:1 /W:1 /NFL /NDL /NP
        if %errorlevel% geq 8 (
            echo [LOI] robocopy du lieu bao loi %errorlevel% - xem thong bao ben tren.
            pause
            exit /b 1
        )
    )
) else (
    echo [CANH BAO] Chua thay thu muc du lieu tai: %ZB_HOME%
    echo            Neu du lieu van nam trong repo, chay "npm run migrate-data" truoc khi sao luu.
)

echo.
echo Xong. Neu chay ban sao tren may moi hoac o khac:
echo   1. Dat bien moi truong: set ZALOBOT_HOME=%DICH_DATA%
echo      (hoac chep noi dung %DICH_DATA% vao %%LOCALAPPDATA%%\ZaloBot)
echo   2. Chay %DICH%\start-zalobot.bat
pause
exit /b 0

:giu_du_lieu_cu
echo Giu ban du lieu cu o %DICH_DATA%_cu\%MOC%
robocopy "%DICH_DATA%" "%DICH_DATA%_cu\%MOC%" /E /R:1 /W:1 /NFL /NDL /NJH /NJS /NP >nul
exit /b 0

