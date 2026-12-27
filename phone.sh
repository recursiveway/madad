#!/bin/bash
# Starts the server and a new tunnel (or uses direct USB reverse proxy with --usb for lowest latency),
# then builds the app with that link and installs it on the phone connected by USB.
# Leave it running while you test. Ctrl+C stops the server and the tunnel.
set -euo pipefail
cd "$(dirname "$0")"

fail() { echo "$1" >&2; exit 1; }

usb_only=false
if [ "${1:-}" = "--usb" ]; then usb_only=true; fi

phone=$(adb devices -l | awk '$2 == "device" && $1 !~ /^emulator-/ { print $1; exit }')
[ -n "$phone" ] || fail "No phone found. Connect it by USB and allow USB debugging."
if lsof -nP -iTCP:3000 -sTCP:LISTEN >/dev/null; then fail "Port 3000 is in use. Stop the other server first."; fi

log=$(mktemp -t madad-tunnel)
trap 'kill $(jobs -p) 2>/dev/null || true; rm -f "$log"' EXIT
trap 'exit 0' INT TERM

# The link is open to the internet, so the server only answers this app. The password is new each time.
MADAD_PASSWORD=$(openssl rand -hex 16)
export MADAD_PASSWORD

(cd server && exec bun --watch src/index.ts) &

if $usb_only; then
  # Direct USB tunnel skips Cloudflare's WAN double-hop for fastest local testing.
  adb -s "$phone" reverse tcp:3000 tcp:3000
  link="http://127.0.0.1:3000"
  for _ in $(seq 1 30); do
    if curl -fsS --max-time 2 -o /dev/null "$link/health"; then break; fi
    sleep 0.5
  done
  curl -fsS --max-time 2 -o /dev/null "$link/health" || fail "The local server did not start on port 3000."
else
  # http2, because some networks drop the default (QUIC, over UDP) after a minute or two.
  cloudflared tunnel --protocol http2 --url http://localhost:3000 >"$log" 2>&1 &

  echo "Waiting for the tunnel..."
  link=""
  for _ in $(seq 1 30); do
    link=$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' "$log" | head -1 || true)
    if [ -n "$link" ] && grep -q "Registered tunnel connection" "$log"; then break; fi
    sleep 1
  done
  [ -n "$link" ] || { cat "$log" >&2; fail "The tunnel did not start."; }

  # A new link takes a few seconds to work everywhere. Asking the normal DNS too early makes it remember
  # "no such name" for a minute, for the phone too, so this check asks Cloudflare's DNS instead.
  sleep 5
  curl -fsS --doh-url https://1.1.1.1/dns-query --retry 30 --retry-delay 3 --retry-all-errors --max-time 10 \
    -o /dev/null "$link/health" \
    || fail "The tunnel does not reach the server: $link"
fi

# The app starts with this address and password (see app/build.gradle.kts).
settings=android/local.properties
touch "$settings"
{
  grep -vE '^madad\.(serverUrl|serverPassword)=' "$settings" || true
  echo "madad.serverUrl=$link"
  echo "madad.serverPassword=$MADAD_PASSWORD"
} >"$settings.new"
mv "$settings.new" "$settings"

(cd android && ./gradlew -q assembleDebug)
adb -s "$phone" install -r android/app/build/outputs/apk/debug/app-debug.apk

echo
echo "Ready. The app on the phone uses $link"
echo "Leave this running while you test. Ctrl+C stops it."
wait
