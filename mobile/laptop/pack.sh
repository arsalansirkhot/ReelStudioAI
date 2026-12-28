#!/usr/bin/env bash
# Packs the laptop version. Run it after build.sh, which collects everything the page needs.
# usage: laptop/pack.sh 2.3   makes build/MobileReelStudio-laptop.zip
set -euo pipefail
cd "$(dirname "$0")/.."
NAME=${1:?version name} TOP="build/laptop/MobileReelStudio on laptop"
rm -rf build/laptop build/MobileReelStudio-laptop.zip && mkdir -p "$TOP/app"
cp "laptop/Start MobileReelStudio.bat" "$TOP/"
cp laptop/phone.py laptop/soundpage.py laptop/phone.js laptop/update.py "$TOP/app/"
cp -r web "$TOP/app/web"
echo "$NAME" > "$TOP/app/version.txt"
(cd build/laptop && zip -qr ../MobileReelStudio-laptop.zip .)
ls -l build/MobileReelStudio-laptop.zip
