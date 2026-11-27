#!/bin/bash
set -e

APP_NAME="LiteMeet P2P"
SOURCE_APP="/Users/mdali/Documents/video-call/$APP_NAME.app"
DMG_TEMP_DIR="/Users/mdali/Documents/video-call/dmg_staging"
OUTPUT_DMG="/Users/mdali/Documents/video-call/$APP_NAME-macOS.dmg"

echo "1. Rebuilding native macOS app..."
/Users/mdali/Documents/video-call/build-mac-app.sh

echo "2. Preparing DMG staging folder..."
rm -rf "$DMG_TEMP_DIR" "$OUTPUT_DMG"
mkdir -p "$DMG_TEMP_DIR"

# Copy .app and create symlink to /Applications for standard drag-and-drop
cp -R "$SOURCE_APP" "$DMG_TEMP_DIR/"
ln -s /Applications "$DMG_TEMP_DIR/Applications"

echo "3. Creating compressed .dmg installer..."
hdiutil create -volname "$APP_NAME" \
  -srcfolder "$DMG_TEMP_DIR" \
  -ov -format UDZO \
  "$OUTPUT_DMG"

rm -rf "$DMG_TEMP_DIR"
echo "✅ Finished! Installable macOS DMG created at:"
echo "   $OUTPUT_DMG"
du -sh "$OUTPUT_DMG"
