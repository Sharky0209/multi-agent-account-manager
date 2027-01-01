#!/usr/bin/env bash
set -euo pipefail

export IPHONEOS_DEPLOYMENT_TARGET="16.0"

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

node scripts/fetch-zpix.mjs --native
npm run build

# Cargo builds the Tauri entry point, the Swift plugins and the embedded network
# library. Unsigned packaging needs no device discovery, pairing or debug tools.
IOS_FEATURES="tauri/custom-protocol"
cargo build --manifest-path src-tauri/Cargo.toml --target aarch64-apple-ios --release --lib --features "$IOS_FEATURES"

APP_ID="$(node -p "require('./src-tauri/tauri.conf.json').identifier")"
APP_NAME="$(node -p "require('./src-tauri/tauri.conf.json').productName")"
VERSION="$(node -p "require('./src-tauri/tauri.conf.json').version")"
OUT_DIR="$ROOT_DIR/src-tauri/target/ios"
PROJECT_DIR="$OUT_DIR/Project"
LIB_SRC="$ROOT_DIR/src-tauri/target/aarch64-apple-ios/release/libmulti_agent_account_manager_lib.a"
LIB_DST_DIR="$PROJECT_DIR/Externals/arm64/release"
mkdir -p "$LIB_DST_DIR" "$PROJECT_DIR/Sources" "$PROJECT_DIR/assets"
mkdir -p "$PROJECT_DIR/Widget"
cp -f "$ROOT_DIR/src-tauri/ios-widget/SharkyLiveActivity.swift" "$PROJECT_DIR/Widget/SharkyLiveActivity.swift"
cp -f "$LIB_SRC" "$LIB_DST_DIR/libapp.a"
cp -f "$ROOT_DIR/scripts/ios-unsigned.yml" "$PROJECT_DIR/project.yml"
cat > "$PROJECT_DIR/Sources/main.mm" <<'MAIN'
extern "C" void start_app(void);
int main(int argc, char **argv) {
  start_app();
  return 0;
}
MAIN
(
  cd "$PROJECT_DIR"
  xcodegen generate --spec project.yml
)

BUILD_DIR="$OUT_DIR/Build"
SYM_DIR="$OUT_DIR/Sym"
OBJ_DIR="$OUT_DIR/Obj"
PAYLOAD_DIR="$OUT_DIR/Payload"
IPA_PATH="$OUT_DIR/account-manager-ios-unsigned.ipa"

rm -rf "$BUILD_DIR" "$PAYLOAD_DIR" "$IPA_PATH"
mkdir -p "$BUILD_DIR" "$SYM_DIR" "$OBJ_DIR"

unset IPHONEOS_DEPLOYMENT_TARGET
xcodebuild \
  -project "$PROJECT_DIR/Sharky.xcodeproj" \
  -target "Sharky_iOS" \
  -configuration release \
  -sdk iphoneos \
  SHARKY_APP_NAME="$APP_NAME" \
  SHARKY_APP_ID="$APP_ID" \
  MARKETING_VERSION="$VERSION" \
  CURRENT_PROJECT_VERSION="$VERSION" \
  CONFIGURATION_BUILD_DIR="$BUILD_DIR" \
  SYMROOT="$SYM_DIR" \
  OBJROOT="$OBJ_DIR" \
  ARCHS=arm64 \
  ONLY_ACTIVE_ARCH=YES \
  CODE_SIGNING_ALLOWED=NO \
  CODE_SIGNING_REQUIRED=NO \
  CODE_SIGN_IDENTITY="" \
  DEVELOPMENT_TEAM="" \
  build

APP_PATH="$(find "$BUILD_DIR" -maxdepth 1 -name '*.app' -print -quit)"
if [ -z "$APP_PATH" ] || [ ! -d "$APP_PATH" ]; then
  echo "未找到构建产物 .app" >&2
  exit 1
fi

# Keep the final payload explicitly unsigned even if a new linker starts
# inserting an ad hoc signature when targeting arm64.
EXECUTABLE="$APP_PATH/$(plutil -extract CFBundleExecutable raw "$APP_PATH/Info.plist")"
if codesign -d "$EXECUTABLE" >/dev/null 2>&1; then
  codesign --remove-signature "$EXECUTABLE"
fi
WIDGET="$APP_PATH/PlugIns/SharkyLiveActivity.appex"
test -s "$WIDGET/Info.plist"
test "$(plutil -extract CFBundleIdentifier raw "$WIDGET/Info.plist")" = "$APP_ID.widget"
test "$(plutil -extract MinimumOSVersion raw "$WIDGET/Info.plist")" = 16.2
test "$(plutil -extract MinimumOSVersion raw "$APP_PATH/Info.plist")" = 16.0
test "$(plutil -extract NSSupportsLiveActivities raw "$APP_PATH/Info.plist")" = true
WIDGET_EXE="$WIDGET/$(plutil -extract CFBundleExecutable raw "$WIDGET/Info.plist")"
lipo "$WIDGET_EXE" -verify_arch arm64
if codesign -d "$WIDGET_EXE" >/dev/null 2>&1; then
  codesign --remove-signature "$WIDGET_EXE"
fi
cp -f "$ROOT_DIR/src-tauri/fonts/zpix.ttf" "$APP_PATH/zpix.ttf"
ICON_SRC_DIR="$ROOT_DIR/src-tauri/icons/ios"
cp -f "$ICON_SRC_DIR/AppIcon-60x60@2x.png" "$APP_PATH/AppIcon60x60@2x.png"
cp -f "$ICON_SRC_DIR/AppIcon-60x60@3x.png" "$APP_PATH/AppIcon60x60@3x.png"
cp -f "$ICON_SRC_DIR/AppIcon-76x76@2x.png" "$APP_PATH/AppIcon76x76@2x~ipad.png"
cp -f "$ICON_SRC_DIR/AppIcon-83.5x83.5@2x.png" "$APP_PATH/AppIcon83.5x83.5@2x~ipad.png"

if ! plutil -p "$APP_PATH/Info.plist" | grep -q "CFBundleIcons"; then
  echo "构建产物 Info.plist 缺少 CFBundleIcons" >&2
  exit 1
fi

mkdir -p "$PAYLOAD_DIR"
cp -R "$APP_PATH" "$PAYLOAD_DIR/"
APP_BASENAME="$(basename "$APP_PATH")"
rm -rf "$PAYLOAD_DIR/$APP_BASENAME/_CodeSignature"

(
  cd "$OUT_DIR"
  zip -qry "account-manager-ios-unsigned.ipa" "Payload"
)
rm -rf "$PAYLOAD_DIR"

echo "Generated unsigned IPA: $IPA_PATH"
ls -lh "$IPA_PATH"
