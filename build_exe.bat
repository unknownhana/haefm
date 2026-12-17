@echo off
title Build haeFM-Windows.exe (Native WebView2 Desktop App)
echo Installing pywebview and pyinstaller...
python -m pip install --upgrade pywebview pyinstaller
echo.
echo Building standalone haeFM-Windows.exe with Sakura icon...
python -m PyInstaller --noconfirm --onefile --windowed --name "haeFM-Windows" --icon "assets/haefm.ico" --add-data "public;public" --collect-all "webview" haeFM_App.py
echo.
if exist "dist\haeFM-Windows.exe" (
    echo SUCCESS! Your native Windows app is ready at: dist\haeFM-Windows.exe
) else (
    echo Build failed. Check output above.
)
pause
