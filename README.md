# Reel Studio AI

A Windows app for editing Kokni and Hindi Reels: remove pauses, remove repeats, add subtitles and a title. Everything runs on your own computer; your videos are never uploaded.

## What you need
- Windows 10 or 11
- Python 3.11 (64-bit) from https://www.python.org/downloads/ (tick **Add Python to PATH** during setup)
- An NVIDIA graphics card is recommended; without one, transcription is much slower

## Install
1. On this page, click the green **Code** button, then **Download ZIP**.
2. Unzip it to a simple folder, for example `C:\ReelStudioAI`.
3. Double-click `run_windows.bat`. If Windows shows "Windows protected your PC", click **More info**, then **Run anyway**.
4. The first start installs everything and can take 10 to 20 minutes. The app then opens in your browser.

## Old style and new style
The app opens in the new style. At the top you can choose the old one when you need it. **Old style** is the step-by-step app with all templates. **New style** has the video, a timeline and tools on one screen, with one look for subtitles and punch words. It needs Chrome or Edge, and downloads its editor (43 MB) the first time. Finished videos go to `Videos\Reel Studio AI`, or to `MobileReelStudio on laptop\Final` if that folder is next to the app's folder. A video started in one style can't be continued in the other.

In the new style: Space plays and stops, the arrow keys or the mouse wheel move along the timeline, Ctrl + wheel stretches it, and Ctrl+Z undoes.

## Updates
Every time you start the app with `run_windows.bat`, it downloads the latest version automatically. Your projects and videos are never touched.

## English subtitles with Claude
This option needs your own Anthropic API key, entered in the app.
