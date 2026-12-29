#!/usr/bin/env bash
# Builds MobileReelStudio.apk. Ubuntu packages: aapt apksigner zipalign libandroid-23-java dalvik-exchange
# libcommons-compress-java, plus a JDK and Node.
# usage: KEYSTORE=/path/key.jks KEYPASS=... ./build.sh 1.0 1
# Keep the keystore safe and out of the repo: Android only installs an update signed with the same key.
set -euo pipefail
cd "$(dirname "$0")"
NAME=${1:?version name} CODE=${2:?version code}
: "${KEYSTORE:?}" "${KEYPASS:?}"
JAR=/usr/lib/android-sdk/platforms/android-23/android.jar
# The speech engine (sherpa-onnx, Apache 2.0). Its 1 GB of Whisper files are not in the app; see Speech.java.
mkdir -p libs
fetch() { [ -f "libs/$1" ] || curl -sfL -o "libs/$1" "$2"; echo "$3  libs/$1" | sha256sum -c --quiet; }
fetch sherpa-onnx.aar https://github.com/k2-fsa/sherpa-onnx/releases/download/v2.0.4/sherpa-onnx-2.0.4.aar 1a0408dd0b315e20c2f7a340476c56e5581e923f44e0dc38e9f7750640905efc
fetch kotlin-stdlib.jar https://repo1.maven.org/maven2/org/jetbrains/kotlin/kotlin-stdlib/1.7.10/kotlin-stdlib-1.7.10.jar e771fe74250a943e8f6346713201ff1d8cb95c3a5d1a91a22b65a9e04f6a8901
# Cuts the person out for the opening words (Robust Video Matting, GPL-3.0)
fetch person.onnx https://github.com/PeterL1n/RobustVideoMatting/releases/download/v1.0.0/rvm_mobilenetv3_fp32.onnx 88d4531297118f595bf2fd60f6f566aec2e559393802d1f436c380f0cbbd2828
npm ci --ignore-scripts --no-audit --no-fund
rm -rf build && mkdir -p build/{classes,stubs,assets/web,lib/arm64-v8a} web/vendor
cp node_modules/mediabunny/dist/bundles/mediabunny.min.mjs node_modules/@mediabunny/aac-encoder/dist/bundles/mediabunny-aac-encoder.min.mjs node_modules/@mediabunny/mp3-encoder/dist/bundles/mediabunny-mp3-encoder.min.mjs web/vendor/
cp node_modules/@lofcz/deepfilternet-web/dist/index.js web/vendor/deepfilter.mjs
cp node_modules/@lofcz/deepfilternet-web/dist/df_bg.wasm web/vendor/
cp node_modules/@echogarden/espeak-ng-emscripten/{espeak-ng.js,espeak-ng.data} web/vendor/
cp node_modules/onnxruntime-web/dist/{ort.wasm.min.mjs,ort-wasm-simd-threaded.mjs,ort-wasm-simd-threaded.wasm} libs/person.onnx web/vendor/
for f in caveat permanent-marker reenie-beanie homemade-apple dancing-script rock-salt covered-by-your-grace nothing-you-could-do; do
  cp node_modules/@fontsource/$f/files/$f-latin-400-normal.woff2 web/vendor/$f.woff2
done
for f in figtree-latin-400 figtree-latin-500 figtree-latin-600 figtree-latin-700 anton-latin-400 poppins-latin-500 poppins-latin-800 poppins-devanagari-500 poppins-devanagari-800; do
  cp node_modules/@fontsource/${f%%-*}/files/$f-normal.woff2 web/vendor/$f.woff2
done
node tests/dsp.test.mjs
node tests/vlog.test.mjs
node tests/audio.test.mjs
node tests/frame.test.mjs
cp -r web/. build/assets/web/
# The speech engine and what it needs from other libraries
unzip -qo libs/sherpa-onnx.aar classes.jar 'jni/arm64-v8a/*' -d build/aar
mv build/aar/jni/arm64-v8a/{libonnxruntime,libsherpa-onnx-jni}.so build/lib/arm64-v8a/
unzip -qo build/aar/classes.jar 'com/k2fsa/*' -d build/classes
unzip -qo libs/kotlin-stdlib.jar 'kotlin/*.class' -x 'kotlin/*/jdk*/*' -d build/classes
unzip -qo /usr/share/java/commons-compress.jar 'org/apache/commons/compress/compressors/*' 'org/apache/commons/compress/utils/*' -d build/libs
cd build/libs && cp --parents org/apache/commons/compress/compressors/CompressorInputStream.class org/apache/commons/compress/compressors/bzip2/{BZip2CompressorInputStream*,BZip2Constants,CRC,Rand}.class org/apache/commons/compress/utils/{BitInputStream,InputStreamStatistics,ByteUtils*,CloseShieldFilterInputStream,CountingInputStream}.class ../classes/ && cd ../..
javac --release 8 -Xlint:-options -cp "$JAR" -d build/stubs $(find android/stubs -name '*.java')
javac --release 8 -Xlint:-options -cp "$JAR:build/classes:build/stubs" -d build/classes $(find android/java -name '*.java')
dalvik-exchange --dex --min-sdk-version=26 --output=build/classes.dex build/classes
aapt package -f -M android/AndroidManifest.xml -S android/res -A build/assets -I "$JAR" \
  --min-sdk-version 29 --target-sdk-version 34 --version-code "$CODE" --version-name "$NAME" -F build/raw.apk
(cd build && zip -q raw.apk classes.dex lib/arm64-v8a/*.so)
zipalign -f 4 build/raw.apk build/aligned.apk
KEYPASS="$KEYPASS" apksigner sign --v2-signing-enabled true --ks "$KEYSTORE" --ks-pass env:KEYPASS --out build/MobileReelStudio.apk build/aligned.apk
apksigner verify --verbose build/MobileReelStudio.apk
