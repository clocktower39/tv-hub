#!/usr/bin/env bash
# Checks that the Pi camera module works for TV Hub. Run on the Pi:
#
#   deploy/check-camera.sh
#
# It prints what it finds and a hint for anything that fails. Run it while
# TV Hub is running too, to check the server side.
set -uo pipefail

ok() { printf '  \e[32m✔\e[0m %s\n' "$*"; }
bad() { printf '  \e[31m✘\e[0m %s\n' "$*"; FAILED=1; }
hint() { printf '      %s\n' "$*"; }
FAILED=0

echo "System"
if [[ -r /proc/device-tree/model ]]; then
  ok "$(tr -d '\0' </proc/device-tree/model)"
fi
if [[ -r /etc/os-release ]]; then
  ok "$(. /etc/os-release; echo "$PRETTY_NAME")"
fi

echo "Camera tool"
TOOL=""
for candidate in rpicam-vid libcamera-vid; do
  if command -v "$candidate" >/dev/null; then TOOL=$candidate; break; fi
done
if [[ -n $TOOL ]]; then
  ok "$TOOL found"
else
  bad "rpicam-vid not found"
  hint "Install it: sudo apt install -y rpicam-apps"
fi

echo "Camera detected"
LIST_TOOL=${TOOL/-vid/-hello}
if [[ -n $TOOL ]] && command -v "$LIST_TOOL" >/dev/null; then
  LIST=$("$LIST_TOOL" --list-cameras 2>&1)
  if grep -q "^[0-9] :" <<<"$LIST"; then
    ok "$(grep "^[0-9] :" <<<"$LIST" | head -1)"
  else
    bad "no camera listed"
    hint "Check the ribbon cable (contacts facing the right way, both ends"
    hint "pushed in and latched), then reboot. Older Pi OS versions need"
    hint "camera_auto_detect=1 in /boot/firmware/config.txt."
    echo "$LIST" | tail -3 | sed 's/^/      /'
  fi
fi

echo "Recording MJPEG (what TV Hub uses)"
if [[ -n $TOOL ]]; then
  OUT=$(mktemp --suffix=.mjpeg)
  ERR=$(mktemp)
  if "$TOOL" --timeout 2000 --nopreview --codec mjpeg --width 1280 \
      --height 720 --framerate 30 --output "$OUT" 2>"$ERR"; then
    FRAMES=$(python3 - "$OUT" <<'PY'
import sys
print(open(sys.argv[1], "rb").read().count(b"\xff\xd8\xff"))
PY
)
    if (( FRAMES > 10 )); then
      ok "$FRAMES frames in 2 s"
    else
      bad "only $FRAMES frames in 2 s"
    fi
  else
    bad "$TOOL failed: $(tail -1 "$ERR")"
    if grep -qi "busy\|in use" "$ERR"; then
      hint "Another program has the camera. Close it (a browser tab using"
      hint "the camera, rpicam-hello, motion, …) or stop TV Hub first."
    fi
  fi
  rm -f "$OUT" "$ERR"
fi

echo "TV Hub server"
STATUS=""
for url in http://localhost:8000/api/picam/status \
           https://localhost:5173/api/picam/status \
           https://localhost:4173/api/picam/status; do
  STATUS=$(curl -sk --max-time 2 "$url") && [[ -n $STATUS ]] && break
  STATUS=""
done
if [[ -z $STATUS ]]; then
  bad "TV Hub isn't running (or is on another port)"
  hint "Start it, then run this again."
elif grep -q "Cannot GET" <<<"$STATUS"; then
  bad "TV Hub is running an older version without Pi camera support"
  hint "Pull the latest code and restart TV Hub."
elif grep -q '"available":true' <<<"$STATUS"; then
  ok "server sees the camera: $STATUS"
else
  bad "server doesn't see a camera tool: $STATUS"
  hint "Restart TV Hub after installing rpicam-apps."
fi

echo
if (( FAILED )); then
  echo "Some checks failed; see the hints above."
  exit 1
fi
echo "All good. On the TV, open Watch and pick Source → Pi camera."
