@echo off
title Build haeFM Beta (.exe)
echo Installing PyInstaller (only needed once)...
python -m pip install --upgrade pyinstaller
echo.
echo Building standalone haeFM-Beta.exe...
python -m PyInstaller --noconfirm --onefile --windowed --name "haeFM-Beta" --add-data "public;public" haeFM_Desktop.py
echo.
if exist "dist\haeFM-Beta.exe" (
    echo SUCCESS! Your Windows app is ready at: dist\haeFM-Beta.exe
) else (
    echo Build failed. Check output above.
)
pause
