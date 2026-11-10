#!/usr/bin/env bash
# Turns the Pi's built-in Wi-Fi into its own access point, so phones connect
# straight to the Pi instead of going through a weak venue network.
#
#   sudo deploy/hotspot.sh                 # create (or update) and start it
#   sudo deploy/hotspot.sh off             # go back to normal Wi-Fi
#
# Settings (environment variables):
#   HOTSPOT_SSID      network name            (default: TV Hub)
#   HOTSPOT_PASSWORD  8+ characters           (default: generated, printed)
#   HOTSPOT_BAND      a = 5 GHz, bg = 2.4 GHz (default: a)
#   HOTSPOT_CHANNEL   Wi-Fi channel           (default: 36 for 5 GHz, 6 for 2.4)
#   HOTSPOT_IFACE     Wi-Fi interface         (default: wlan0)
#
# Needs Raspberry Pi OS Bookworm or later (NetworkManager). The Pi gets the
# address 10.42.0.1 on the hotspot and hands out addresses to phones itself.
set -euo pipefail

CON=tvhub-hotspot
IFACE=${HOTSPOT_IFACE:-wlan0}

if [[ $EUID -ne 0 ]]; then
  echo "Run with sudo." >&2
  exit 1
fi
if ! command -v nmcli >/dev/null; then
  echo "nmcli not found. This needs NetworkManager (Raspberry Pi OS Bookworm+)." >&2
  exit 1
fi

if [[ ${1:-} == "off" ]]; then
  nmcli connection down "$CON" 2>/dev/null || true
  nmcli connection modify "$CON" connection.autoconnect no 2>/dev/null || true
  echo "Hotspot off. The Pi will rejoin its saved Wi-Fi networks."
  exit 0
fi

SSID=${HOTSPOT_SSID:-TV Hub}
BAND=${HOTSPOT_BAND:-a}
if [[ $BAND == "a" ]]; then
  CHANNEL=${HOTSPOT_CHANNEL:-36}
else
  CHANNEL=${HOTSPOT_CHANNEL:-6}
fi
PASSWORD=${HOTSPOT_PASSWORD:-}
if [[ -z $PASSWORD ]]; then
  # Keep the password from an earlier run so phones don't need it again.
  PASSWORD=$(nmcli -s -g 802-11-wireless-security.psk connection show "$CON" 2>/dev/null || true)
fi
if [[ -z $PASSWORD ]]; then
  # head closes the pipe once it has enough, so tr exits on SIGPIPE; with
  # pipefail that would stop the script, hence the "|| true".
  PASSWORD=$(LC_ALL=C tr -dc 'a-km-z2-9' </dev/urandom | head -c 10 || true)
fi
if (( ${#PASSWORD} < 8 )); then
  echo "HOTSPOT_PASSWORD must be at least 8 characters." >&2
  exit 1
fi

# 5 GHz access points only start once the Wi-Fi country is set.
if [[ $BAND == "a" ]] && command -v raspi-config >/dev/null; then
  if [[ -z $(raspi-config nonint get_wifi_country 2>/dev/null) ]]; then
    echo "Set the Wi-Fi country first: sudo raspi-config nonint do_wifi_country US" >&2
    echo "(use your two-letter country code), or run with HOTSPOT_BAND=bg." >&2
    exit 1
  fi
fi

if ! nmcli connection show "$CON" >/dev/null 2>&1; then
  nmcli connection add type wifi ifname "$IFACE" con-name "$CON" ssid "$SSID"
fi

nmcli connection modify "$CON" \
  802-11-wireless.ssid "$SSID" \
  802-11-wireless.mode ap \
  802-11-wireless.band "$BAND" \
  802-11-wireless.channel "$CHANNEL" \
  802-11-wireless.powersave 2 \
  wifi-sec.key-mgmt wpa-psk \
  wifi-sec.proto rsn \
  wifi-sec.pairwise ccmp \
  wifi-sec.group ccmp \
  wifi-sec.psk "$PASSWORD" \
  ipv4.method shared \
  ipv4.addresses 10.42.0.1/24 \
  ipv6.method disabled \
  connection.autoconnect yes \
  connection.autoconnect-priority 100

nmcli connection up "$CON"

cat <<EOF

Hotspot is up.
  Network:  $SSID
  Password: $PASSWORD
  Open:     https://10.42.0.1:5173  (or https://pi.local:5173)

It starts again by itself after a reboot. Turn it off with:
  sudo deploy/hotspot.sh off
EOF
