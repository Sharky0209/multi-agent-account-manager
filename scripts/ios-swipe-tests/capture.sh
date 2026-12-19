#!/bin/bash
# Run from repo root after npm run build and run.sh --build-only.
# Requires a booted, dedicated iOS Simulator. This application is a test host.
set -euo pipefail
project=${SWIPE_PROJECT:?set SWIPE_PROJECT to the built simulator project}
id=$(cat "$project/device-id")
dest=${1:-"$project/frames"}
mkdir -p "$dest"
app=local.sharky.SwipeCheck
xcrun simctl install "$id" "$project/build/Build/Products/Debug-iphonesimulator/SwipeCheck.app"
dir=$(xcrun simctl get_app_container "$id" "$app" data)/Documents
mkdir -p "$dir/site"
cp -R dist/. "$dir/site/"
for scene in home group contacts me appearance empty loading; do
  xcrun simctl terminate "$id" "$app" 2>/dev/null || true
  node scripts/ios-swipe-tests/album.mjs "$scene" "$dir/fixture.js"
  printf '{}' > "$dir/frame-status.json"
  xcrun simctl launch "$id" "$app" --album -AppleLanguages '(zh-Hans)' -AppleLocale zh_CN
  for tick in $(seq 1 40); do
    if grep -q '"name":' "$dir/frame-status.json"; then break; fi
    sleep 1
  done
  cat "$dir/frame-status.json"
  echo
  xcrun simctl io "$id" screenshot --type=png "$dest/album-$scene.png"
  cp "$dir/frame-status.json" "$dest/album-$scene.json"
  grep -q '"ready":true' "$dir/frame-status.json"
done
xcrun simctl terminate "$id" "$app"
