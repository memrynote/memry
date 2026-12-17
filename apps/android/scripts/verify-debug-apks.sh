#!/usr/bin/env bash
# Run from the repo root on hosted Linux. This checks the *packaged* libraries, including JNA.
set -euo pipefail
export LC_ALL=C
tools="${ANDROID_HOME:?}/build-tools/36.0.0"
apk=apps/android/app/build/outputs/apk
out=apps/android/build/verified
mkdir -p "$out"
cp "$apk/debug/app-debug.apk" "$out/"
cp "$apk/androidTest/debug/app-debug-androidTest.apk" "$out/"
# This is AGP's public debug identity, never an upload or release key.
cert=$(keytool -exportcert -keystore apps/android/debug.keystore -alias androiddebugkey \
  -storepass android | sha256sum | cut -d' ' -f1)
verify() {
  local file=$1 id=$2
  "$tools/apksigner" verify --verbose --print-certs "$out/$file" > "$out/$file.signer.txt"
  local actual
  actual=$(awk '/^Signer #[0-9]+ certificate SHA-256 digest:/ {print $NF}' "$out/$file.signer.txt")
  [[ "$actual" == "$cert" ]] || { echo "Wrong signer for $file" >&2; return 1; }
  "$tools/zipalign" -c -P 16 -v 4 "$out/$file" > "$out/$file.alignment.txt"
  tail -1 "$out/$file.alignment.txt"
  "$tools/aapt2" dump badging "$out/$file" > "$out/$file.manifest.txt"
  grep -Fq "package: name='$id'" "$out/$file.manifest.txt"
}
verify app-debug.apk com.memrynote.app.debug
verify app-debug-androidTest.apk com.memrynote.app.debug.test
grep -q "^sdkVersion:'31'" "$out/app-debug.apk.manifest.txt"
grep -q "^targetSdkVersion:'37'" "$out/app-debug.apk.manifest.txt"
grep -Fq "launchable-activity: name='com.memrynote.app.MainActivity'" "$out/app-debug.apk.manifest.txt"
python3 apps/android/scripts/debug-proof.py native "$out/app-debug.apk" | tee "$out/native.txt"
(cd "$out" && sha256sum app-debug*.apk | tee SHA256SUMS)
