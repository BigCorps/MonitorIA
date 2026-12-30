#!/usr/bin/env bash
# Isolated test identity. Never use the pilot key or package as a production update.
set -euo pipefail
cd "$(dirname "$0")"
: "${ANDROID_HOME:?Specify Android SDK with platform 35 and build tools 35.0.0}"
tools="$ANDROID_HOME/build-tools/35.0.0"
lib="$ANDROID_HOME/platforms/android-35/android.jar"
umask 077
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work"/{classes,dex} out
java -m jdk.compiler/com.sun.tools.javac.Main -encoding UTF-8 -source 8 -target 8 -Xlint:-options \
  -bootclasspath "$lib:$tools/core-lambda-stubs.jar" -d "$work/classes" app/src/main/java/cam/monitoria/lite/*.java
"$tools/d8" --min-api 25 --lib "$lib" --output "$work/dex" "$work"/classes/cam/monitoria/lite/*.class
mkdir -p "$work/res/drawable"
cp ../public/apple-touch-icon.png "$work/res/drawable/launcher.png"
"$tools/aapt2" compile --dir "$work/res" -o "$work/res.zip"
"$tools/aapt2" link -I "$lib" --manifest app/src/main/AndroidManifest.xml -o "$work/pilot.apk" "$work/res.zip"
zip -q -j "$work/pilot.apk" "$work/dex/classes.dex"
"$tools/zipalign" -f 4 "$work/pilot.apk" "$work/aligned.apk"
export PILOT_PASS=$(openssl rand -hex 24)
keytool -genkeypair -noprompt -alias pilot -keystore "$work/key.p12" -storetype PKCS12 \
 -storepass:env PILOT_PASS -keyalg RSA -keysize 3072 -validity 90 -dname 'CN=MonitorIA Isolated QA'
target=out/MonitorIA-Lite-0.1.0-piloto.apk
"$tools/apksigner" sign --ks "$work/key.p12" --ks-pass env:PILOT_PASS --out "$target" "$work/aligned.apk"
"$tools/apksigner" verify --verbose "$target"
"$tools/aapt" dump badging "$target" | grep -E '^(package|sdkVersion|targetSdkVersion|uses-permission|launchable-activity):'
sha256sum "$target"
