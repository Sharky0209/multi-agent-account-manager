#!/bin/bash
# macOS + Xcode + XcodeGen. Never opens a real Muse page.
set -euo pipefail
cd "$(dirname "$0")/../.."
src="$PWD/scripts/ios-swipe-tests"
plugin="$PWD/src-tauri/plugins/account-session"
project=${SWIPE_PROJECT:-$(mktemp -d)}
mkdir -p "$project/App" "$project/Fixtures" "$project/Tests"
cp "$src/project.yml" "$project/"
cp "$src/AlbumCapture.swift" "$src/Fixture.swift" "$src/NativeSmoke.swift" "$plugin/ios/Sources/"{SharkyRightSwipe,SharkyDrawer,SharkyMenuIcon,SharkyTide,SharkyShellPalette}.swift "$project/App/"
cp "$src/Swipes.swift" "$project/Tests/"
cp "$src/fixture.html" "$src/portal.html" "$plugin/src/drawer.html" src-tauri/src/session_manager/muse_sidebar.js "$project/Fixtures/"
cd "$project"
xcodegen generate
export SIM_SDK=$(xcrun --sdk iphonesimulator --show-sdk-version)
id=$(xcrun simctl list -j devices available | python3 -c '
import json, os, sys
sdk = tuple(map(int,os.environ["SIM_SDK"].split(".")[:2]))
phones = []
for runtime, devices in json.load(sys.stdin)["devices"].items():
    if ".iOS-" not in runtime: continue
    version = tuple(map(int,runtime.split(".iOS-")[-1].split("-")[:2]))
    for d in devices:
        name = d["name"]
        if name.startswith("iPhone") and "SE" not in name and version <= sdk:
            phones.append((d["state"]=="Booted",version,name in ("iPhone 16","iPhone 15"),d["udid"]))
if not phones: sys.exit("No supported iPhone simulator for the selected SDK")
print(max(phones)[-1])')
printf '%s\n' "$id" > device-id
build=(-scheme SwipeCheck -destination "platform=iOS Simulator,id=$id" -parallel-testing-enabled NO -derivedDataPath "$project/build")
xcodebuild build-for-testing "${build[@]}" -quiet
if [[ "${1:-}" == "--build-only" ]]; then
  echo "Simulator tests built in $project"
  exit 0
fi
xcrun simctl bootstatus "$id" -b
SWIPE_PROJECT="$PWD" bash "$src/world-smoke.sh"
xcodebuild test-without-building "${build[@]}" -test-timeouts-enabled YES -default-test-execution-time-allowance 180
