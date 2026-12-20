#!/bin/bash
# Run against the isolated SwipeCheck app on the already booted simulator.
# The fixture selects an offline session through WKContentWorld, first after
# normal injection and again after recovering from missing injection.
set -euo pipefail
cd "${SWIPE_PROJECT:?set SWIPE_PROJECT to the built simulator project}"
id=$(cat device-id)
bundle=local.sharky.SwipeCheck
app="$PWD/build/Build/Products/Debug-iphonesimulator/SwipeCheck.app"
xcrun simctl install "$id" "$app"
dir=$(xcrun simctl get_app_container "$id" "$bundle" data)/Documents
for mode in initial recovery; do
  args=(--smoke)
  if [[ "$mode" == recovery ]]; then args+=(--skip-injection); fi
  probe="$dir/probe-$mode.txt"
  # A stale success from an earlier local invocation cannot satisfy this run.
  printf 'waiting for %s\n' "$mode" > "$probe"
  xcrun simctl launch --terminate-running-process "$id" "$bundle" "${args[@]}"
  for ((tick=0; tick<45; tick++)); do
    if grep -qsx 'PASS WKWebView' "$probe"; then break; fi
    sleep 1
  done
  if ! grep -x 'PASS WKWebView' "$probe"; then
    echo "WKWebView check failed ($mode)" >&2
    cat "$probe" >&2
    exit 1
  fi
done
