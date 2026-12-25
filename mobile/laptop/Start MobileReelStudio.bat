@echo off
setlocal
title MobileReelStudio on laptop
cd /d "%~dp0"
if not exist "app\phone.py" (
  echo Please unpack the whole zip file first: right-click it and choose "Extract all".
  pause
  exit /b 1
)
where py >nul 2>nul
if errorlevel 1 (
  echo Python was not found. Install Python 3.11 from https://www.python.org/downloads/ and start this again.
  pause
  exit /b 1
)
set PYTHON=py -3.11
%PYTHON% -c "" >nul 2>nul || set PYTHON=py -3
if not exist "python\ready.txt" (
  echo Setting up, only the first time. This takes a minute...
  %PYTHON% -m venv python || goto failed
  python\Scripts\python.exe -m pip install --quiet --disable-pip-version-check numpy sherpa-onnx==2.0.4 || goto failed
  echo ok> python\ready.txt
)
echo Looking for a newer version...
python\Scripts\python.exe app\update.py
echo.
echo MobileReelStudio is open in its own window. Keep this window open while you use it.
python\Scripts\python.exe app\phone.py || goto failed
exit /b
:failed
echo.
echo Something went wrong. Send a picture of this window in the project chat.
pause
