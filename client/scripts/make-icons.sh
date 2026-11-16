#!/usr/bin/env bash
# Makes the PNG app icons in client/public/icons from the two SVGs there.
# Run it again after changing an SVG:   client/scripts/make-icons.sh
# Needs rsvg-convert (sudo apt install -y librsvg2-bin).
set -euo pipefail
cd "$(dirname "$0")/../public/icons"

png() { rsvg-convert --width "$2" --height "$2" "$1" --output "$3"; }

png icon.svg 192 icon-192.png
png icon.svg 512 icon-512.png
png icon-maskable.svg 192 maskable-192.png
png icon-maskable.svg 512 maskable-512.png
# iOS wants a square with no transparency and rounds the corners itself.
png icon-maskable.svg 180 apple-touch-icon.png
ls -l ./*.png
