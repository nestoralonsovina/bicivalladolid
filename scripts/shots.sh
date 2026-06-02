#!/usr/bin/env bash
# Capture README screenshots from the running dev server (npm run dev) with
# headless Chrome. Uses deep-link URL params so routes render without clicks.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p docs

CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
BASE="http://localhost:5173"
PROFILE="$(mktemp -d)"
SIZE="1180,860"

shot() { # name  query
  "$CHROME" --headless=new --hide-scrollbars \
    --use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader \
    --ignore-gpu-blocklist --enable-webgl \
    --force-device-scale-factor=2 --window-size="$SIZE" \
    --virtual-time-budget=20000 --user-data-dir="$PROFILE" \
    --screenshot="docs/$1.png" "$BASE/$2" >/dev/null 2>&1
  echo "  docs/$1.png  ($(du -h "docs/$1.png" | cut -f1))"
}

NS="from=-4.726,41.675&to=-4.735,41.620"
echo "Capturing screenshots…"
shot "hero"           "?from=-4.72834,41.65163&to=-4.73873,41.63957&w=60&fl=Plaza%20Mayor&tl=Paseo%20Zorrilla,%20100"
shot "route-shortest" "?$NS&w=0"
shot "route-maxlanes" "?$NS&w=100"
rm -rf "$PROFILE"
echo "Done."
