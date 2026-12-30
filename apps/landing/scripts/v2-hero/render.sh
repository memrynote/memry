#!/usr/bin/env bash
# Usage: scripts/v2-hero/render.sh [portrait|pocket] [look]
# Renders the desk framing unless told otherwise. `look` writes one contact sheet to $HERO_WORK
# instead of the web images, and HERO_DRAFT=1 renders at half size.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
blender="${BLENDER:-/Applications/Blender.app/Contents/MacOS/Blender}"
"$blender" -b --factory-startup --python-exit-code 1 -P "$here/daylight.py" -- "$@" 2>&1 |
  grep -E 'PUBLISHED|NOTE|Error|error|Traceback|File |line '
(cd "$here/../../../.." && npx oxfmt apps/landing/src/v2/hero/geometry >/dev/null)
