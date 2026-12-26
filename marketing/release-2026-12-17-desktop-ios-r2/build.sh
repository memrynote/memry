#!/usr/bin/env bash
# Rebuild the film: palette + brand data -> cue export -> score -> picture (motion blur) -> mux at -14 LUFS.
# Usage: ./build.sh           full rebuild
#        ./build.sh --audio   keep the rendered picture, rebuild and remux only the audio
set -euo pipefail
cd "$(dirname "$0")"
TMP=$(mktemp -d "${TMPDIR:-/tmp}/memry-release-2026-12-17-public-beta.XXXXXX")
trap 'rm -rf -- "$TMP"' EXIT
OUT=memrynote-release-2026-12-17-desktop-ios-r2.mp4
if [[ -e "$OUT" && "${1:-}" != "--audio" ]]; then
  printf 'Preserving existing export: %s\n' "$OUT" >&2
  exit 1
fi
export TMPDIR="$TMP"

node themes.mjs
node brand.mjs
node render.mjs --events
# the committed copies went through the pre-commit oxfmt; match them so a build leaves no diff
pnpm exec oxfmt themes.js brand.js events.json
"${SCORE_PYTHON:-python3}" score.py "$TMP/score.wav"
if [[ "${1:-}" == "--audio" ]]; then
  ffmpeg -y -loglevel error -i "$OUT" -map 0:v -c copy "$TMP/video.mp4"
else
  node render.mjs --out "$TMP/video.mp4" --workers "${RENDER_WORKERS:-8}"
fi

loudness() {
  ffmpeg -hide_banner -nostats -i "$1" -af ebur128=framelog=quiet -f null - 2>&1 | awk '$1=="I:"{v=$2} END{print v}'
}
mux() {
  ffmpeg -y -loglevel error -i "$TMP/video.mp4" -i "$TMP/score.wav" -map 0:v -map 1:a -c:v copy \
    -af "volume=${1}dB" -c:a aac -b:a 320k -ar 48000 -movflags +faststart -shortest "$TMP/mux.mp4"
}
# Calibrate the encoded AAC, not just the source WAV. Never amplify the near-peak master.
i=$(loudness "$TMP/score.wav")
gain=$(python3 -c "print(min(0, round(-14 - float('$i'), 2)))")
mux "$gain"
encoded_i=$(loudness "$TMP/mux.mp4")
if [[ "$encoded_i" != '-14.0' ]]; then
  previous_gain=$gain
  gain=$(python3 -c "print(min(0, round(float('$gain') - 14 - float('$encoded_i'), 2)))")
  mux "$gain"
  corrected_i=$(loudness "$TMP/mux.mp4")
  if python3 -c "import sys; sys.exit(0 if (float('$encoded_i') + 14) * (float('$corrected_i') + 14) < 0 else 1)"; then
    gain=$(python3 -c "print(round((float('$previous_gain') + float('$gain')) / 2, 3))")
    mux "$gain"
  fi
fi
echo "$OUT: $(loudness "$TMP/mux.mp4") LUFS after $gain dB gain"
mv "$TMP/mux.mp4" "$OUT"
echo "wrote $OUT"
