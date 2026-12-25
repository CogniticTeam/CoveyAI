#!/bin/sh
# Builds native/build/Covey Computer Use.app (universal arm64 + x86_64): the helper that holds
# the Screen Recording and Accessibility permissions for Covey's computer use.
# Release builds are re-signed by electron-builder with the Developer ID (see package.json build.mac).
# Here it gets an ad-hoc signature so `npm start` can launch it; macOS keys ad-hoc grants to the build,
# so a rebuilt helper has to be allowed again in System Settings.
#
# --dev builds "Covey Computer Use Dev" into native/build-dev with its own bundle id. macOS keeps one
# grant per bundle id, so without this the ad-hoc build and the installed release knock out each
# other's permission. Never package the --dev build.
set -eu
cd "$(dirname "$0")"
NAME="Covey Computer Use"
OUT=build
if [ "${1:-}" = "--dev" ]; then NAME="Covey Computer Use Dev"; OUT=build-dev; fi
APP="$OUT/$NAME.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
clang -fobjc-arc -O2 -Wall -Werror \
  -arch arm64 -arch x86_64 -mmacosx-version-min=13.0 \
  -framework AppKit -framework ApplicationServices -framework CoreGraphics -framework ImageIO -framework Security \
  -o "$APP/Contents/MacOS/$NAME" computer-use-helper/main.m
cp computer-use-helper/Info.plist "$APP/Contents/Info.plist"
if [ "$OUT" = "build-dev" ]; then
  plutil -replace CFBundleIdentifier -string com.cocode.desktop.computer-use.dev "$APP/Contents/Info.plist"
  for key in CFBundleName CFBundleDisplayName CFBundleExecutable; do plutil -replace "$key" -string "$NAME" "$APP/Contents/Info.plist"; done
fi
if [ -f ../assets/icon.icns ]; then cp ../assets/icon.icns "$APP/Contents/Resources/icon.icns"; fi
codesign --force --sign - --options runtime --timestamp=none "$APP" >/dev/null
echo "built native/$APP"
