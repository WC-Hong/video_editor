@echo off
rem 以開發模式啟動影片剪輯器（yarn tauri dev）
chcp 65001 >nul
setlocal
cd /d "%~dp0"

if not exist "third-party\ffmpeg-n9.1-latest-win64-lgpl-shared-9.1\bin\avcodec-63.dll" (
    echo [錯誤] 找不到 FFmpeg DLL，請依 README 下載 FFmpeg 並解壓縮到 third-party\
    pause
    exit /b 1
)

if not exist "node_modules" (
    echo 第一次執行，安裝前端套件...
    call yarn install || (
        echo [錯誤] yarn install 失敗
        pause
        exit /b 1
    )
)

call yarn tauri dev
if errorlevel 1 pause
