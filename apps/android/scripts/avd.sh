#!/usr/bin/env bash
# Create the agent AVDs (memry-agent and memry-agent-min) on macOS.
#
#   bash apps/android/scripts/avd.sh [memry-agent|memry-agent-min ...]
set -euo pipefail

if [[ $# -eq 0 ]]; then
  names=(memry-agent memry-agent-min)
else
  names=("$@")
fi

for name in "${names[@]}"; do
  case "$name" in
    memry-agent|memry-agent-min) ;;
    *)
      echo "avd.sh manages memry-agent and memry-agent-min only" >&2
      exit 2
      ;;
  esac
done

sdk="$(android info sdk)"
avdmanager="$sdk/cmdline-tools/23.0/bin/avdmanager"
if [[ ! -x "$avdmanager" ]]; then
  android sdk install cmdline-tools/23.0
fi

java_home="$(/usr/libexec/java_home -v 21)"
avd_home="${ANDROID_AVD_HOME:-$HOME/.android/avd}"
existing="$(JAVA_HOME="$java_home" "$avdmanager" list avd -c 2>/dev/null || true)"

for name in "${names[@]}"; do
  if printf '%s\n' "$existing" | grep -Fxq "$name"; then
    echo "$name: exists"
    continue
  fi

  case "$name" in
    memry-agent)
      sdk_pkg="system-images/android-37.0/google_apis_playstore_ps16k/arm64-v8a"
      image="system-images;android-37.0;google_apis_playstore_ps16k;arm64-v8a"
      ;;
    memry-agent-min)
      sdk_pkg="system-images/android-31/google_apis_playstore/arm64-v8a"
      image="system-images;android-31;google_apis_playstore;arm64-v8a"
      ;;
  esac

  if [[ ! -d "$sdk/$sdk_pkg" ]]; then
    android sdk install "$sdk_pkg"
  fi

  mkdir -p "$avd_home"
  echo no | JAVA_HOME="$java_home" "$avdmanager" create avd -n "$name" -k "$image" -d medium_phone

  config_ini="$avd_home/$name.avd/config.ini"
  if [[ -f "$config_ini" ]] && grep -q '^hw\.keyboard=' "$config_ini"; then
    perl -0777 -i -pe 's/^hw\.keyboard=.*$/hw.keyboard=no/m' "$config_ini"
  else
    printf '\nhw.keyboard=no\n' >> "$config_ini"
  fi
  echo "$name: created"
done
