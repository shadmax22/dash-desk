#!/bin/bash
set -e

APP_DIR="/Users/mdali/Documents/video-call/LiteMeet P2P.app"
CONTENTS_DIR="$APP_DIR/Contents"
MACOS_DIR="$CONTENTS_DIR/MacOS"
RESOURCES_DIR="$CONTENTS_DIR/Resources"

mkdir -p "$MACOS_DIR" "$RESOURCES_DIR"
cp /Users/mdali/Documents/video-call/src-macos/Info.plist "$CONTENTS_DIR/Info.plist"

echo "Compiling ultra-lightweight native macOS binary (WKWebView + Transparent NSWindow Overlay)..."
/usr/bin/swiftc \
  -O \
  -target arm64-apple-macosx13.0 \
  -framework Cocoa \
  -framework WebKit \
  /Users/mdali/Documents/video-call/src-macos/LiteMeetApp.swift \
  -o "$MACOS_DIR/LiteMeetP2P"

chmod +x "$MACOS_DIR/LiteMeetP2P"
echo "✅ Built native macOS application at: $APP_DIR"
du -sh "$APP_DIR"
