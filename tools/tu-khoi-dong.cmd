@echo off
rem Chay tu loi tat trong thu muc Startup (Cai dat -> "Tu chay bot khi dang nhap Windows").
rem O chua bot khong cam (vd o J rut ra) thi Windows khong tim thay file nay, cmd tu thoat.
rem Bot da chay roi (cong giao dien dang mo) thi khong mo them cua so thu hai.
cd /d "%~dp0.." || exit /b 0
set "ZB_PORT=3939"
for /f "tokens=1,* delims==" %%a in ('findstr /b /c:"UI_PORT=" .env 2^>nul') do set "ZB_PORT=%%b"
netstat -ano | findstr /r /c:":%ZB_PORT% .*LISTENING" >nul && exit /b 0
start "Zalo Emergency Monitor" /min "%~dp0..\start-zalobot.bat"
