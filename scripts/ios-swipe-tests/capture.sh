#!/bin/bash
# Run from repo root after npm run build and run.sh --build-only.
# Requires a booted, dedicated iOS Simulator. This application is a test host.
set -euo pipefail
project=${SWIPE_PROJECT:?set SWIPE_PROJECT to the built simulator project}
id=$(cat "$project/device-id")
dest=${1:-"$project/frames"}
mkdir -p "$dest"
app=local.sharky.SwipeCheck
xcrun simctl terminate "$id" "$app" 2>/dev/null || true
xcrun simctl install "$id" "$project/build/Build/Products/Debug-iphonesimulator/SwipeCheck.app"
dir=$(xcrun simctl get_app_container "$id" "$app" data)/Documents
mkdir -p "$dir/site"
cp -R dist/. "$dir/site/"
scenes=(home work group tasks relay contacts me appearance controls empty loading quota light system limits routes direct mention commands search dashboard warnings filtered quick account imported dedicated roster roster-edit)
for scene in "${scenes[@]}"; do
  # Match AlbumCapture.requestFrame before waiting for a file the host cannot serve.
  if [[ ! "$scene" =~ ^[a-z-]{1,32}$ ]]; then
    echo "Invalid simulator scene name: $scene" >&2
    exit 1
  fi
  node scripts/ios-swipe-tests/album.mjs "$scene" "$dir/fixture-$scene.js"
  printf '{}' > "$dir/frame-$scene.json"
  printf 'not requested' > "$dir/stage-$scene"
done
printf home > "$dir/next-frame"
xcrun simctl launch "$id" "$app" --album -AppleLanguages '(zh-Hans)' -AppleLocale zh_CN
failed=0
trap 'xcrun simctl terminate "$id" "$app" 2>/dev/null || true' EXIT
for scene in "${scenes[@]}"; do
  printf '%s' "$scene" > "$dir/frame-request"
  mv "$dir/frame-request" "$dir/next-frame"
  status="$dir/frame-$scene.json"
  for tick in $(seq 1 60); do
    if grep -q "\"name\":\"$scene\"" "$status"; then break; fi
    sleep 1
  done
  cat "$status"
  echo
  xcrun simctl io "$id" screenshot --type=png "$dest/album-$scene.png"
  cp "$status" "$dest/album-$scene.json"
  if ! grep -q '"ready":true' "$status"; then
    echo "::error::$scene did not pass, host stage $(cat "$dir/stage-$scene")"
    failed=1
  fi
done
exit "$failed"
