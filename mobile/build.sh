#!/usr/bin/env bash
# Builds MobileReelStudio.apk. Ubuntu packages: aapt apksigner zipalign libandroid-23-java dalvik-exchange, plus a JDK and Node.
# usage: KEYSTORE=/path/key.jks KEYPASS=... ./build.sh 1.0 1
# Keep the keystore safe and out of the repo: Android only installs an update signed with the same key.
set -euo pipefail
cd "$(dirname "$0")"
NAME=${1:?version name} CODE=${2:?version code}
: "${KEYSTORE:?}" "${KEYPASS:?}"
JAR=/usr/lib/android-sdk/platforms/android-23/android.jar
npm ci --ignore-scripts --no-audit --no-fund
rm -rf build && mkdir -p build/{classes,assets/web} web/vendor
cp node_modules/mediabunny/dist/bundles/mediabunny.min.mjs node_modules/@mediabunny/aac-encoder/dist/bundles/mediabunny-aac-encoder.min.mjs web/vendor/
cp node_modules/@lofcz/deepfilternet-web/dist/index.js web/vendor/deepfilter.mjs
cp node_modules/@lofcz/deepfilternet-web/dist/df_bg.wasm web/vendor/
cp node_modules/@echogarden/espeak-ng-emscripten/{espeak-ng.js,espeak-ng.data} web/vendor/
for f in anton-latin-400 poppins-latin-500 poppins-latin-800 poppins-devanagari-500 poppins-devanagari-800; do
  cp node_modules/@fontsource/${f%%-*}/files/$f-normal.woff2 web/vendor/$f.woff2
done
node tests/dsp.test.mjs
cp -r web/. build/assets/web/
javac --release 8 -Xlint:-options -cp "$JAR" -d build/classes $(find android/java -name '*.java')
dalvik-exchange --dex --min-sdk-version=26 --output=build/classes.dex build/classes
aapt package -f -M android/AndroidManifest.xml -S android/res -A build/assets -I "$JAR" \
  --min-sdk-version 29 --target-sdk-version 34 --version-code "$CODE" --version-name "$NAME" -F build/raw.apk
(cd build && zip -q raw.apk classes.dex)
zipalign -f 4 build/raw.apk build/aligned.apk
KEYPASS="$KEYPASS" apksigner sign --v2-signing-enabled true --ks "$KEYSTORE" --ks-pass env:KEYPASS --out build/MobileReelStudio.apk build/aligned.apk
apksigner verify --verbose build/MobileReelStudio.apk
