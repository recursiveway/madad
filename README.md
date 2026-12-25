# Madad

A help button for grandparents. They press it, say what they need in Hindi, and a voice guides them one small step at a time. The idea and the safety limits are in [hack.md](hack.md).

- `server/`: the Bun server. It holds the API keys and talks to Sarvam.
- `android/`: the Kotlin app with the floating button.

## Run the server

```sh
cd server
bun install
cp .env.example .env    # then put your key in SARVAM_API_KEY
bun run dev
```

It prints the address to type into the phone. There is no login, so run it only on a Wi-Fi you trust.

## Try the APIs without a phone

These call the same functions the app uses.

```sh
# Is it running, and with which models?
curl localhost:3000/health

# Speak (Bulbul v4 Flash)
curl localhost:3000/api/tts -o voice.wav \
  -H 'Content-Type: application/json' \
  -d '{"text":"आशु को वीडियो कॉल करना है"}'

# Hear (Saaras v4), using the file you just made
curl 'localhost:3000/api/stt?names=Ashu,Priya' --data-binary @voice.wav

# Next step (Sarvam 105B on Token Factory)
curl localhost:3000/api/step -H 'Content-Type: application/json' -d '{
  "request": "Ashu ko video call karna hai",
  "names": ["Ashu"],
  "screen": {
    "appName": "WhatsApp",
    "title": "Ashu",
    "labels": [
      {"text":"Back","role":"button","where":"top left","tappable":true},
      {"text":"Ashu","role":"text","where":"top centre","tappable":true},
      {"text":"Video call","role":"button","where":"top right","tappable":true},
      {"text":"Voice call","role":"button","where":"top right","tappable":true},
      {"text":"Message","role":"input","where":"bottom centre","tappable":true}
    ]
  }
}'

# Bank SMS (Mayura, then Sarvam 105B)
curl localhost:3000/api/explain-sms -H 'Content-Type: application/json' \
  -d '{"text":"Dear Customer, Rs 2,500.00 debited from A/c XX1234 on 24-Dec for electricity bill. Not you? Call your bank."}'
```

To try the screenshot model, add `"screenshot": "<base64 JPEG>"` inside `screen`.

## Put the app on a phone

Turn on USB debugging, connect the phone, then:

```sh
cd android
./gradlew installDebug
adb reverse tcp:3000 tcp:3000    # lets the phone reach the server over USB
```

With `adb reverse`, the app's default address (`http://localhost:3000`) works. Without the cable, use the Wi-Fi address that the server prints.

To test away from the cable and the Wi-Fi, use a Cloudflare tunnel:

```sh
cloudflared tunnel --url http://localhost:3000    # prints an https://….trycloudflare.com link
```

Put the link in `android/local.properties` as `madad.serverUrl=https://….trycloudflare.com` and build again, or paste it into step 1 of the app. The link changes each time the tunnel restarts. Anyone who has it can use your Sarvam credit, so stop the tunnel when you finish.

If an emulator is running too, `installDebug` installs on both. For one device, use `adb -s <serial> install -r app/build/outputs/apk/debug/app-debug.apk`.

Open Madad on the phone and do the four steps on its screen. If you installed the APK by opening the file instead, Android may block the accessibility switch. Fix it in Settings > Apps > Madad > three dots > Allow restricted settings.

To watch what happens: `adb logcat -s Madad`. A recording with `peak 0` means the phone gave the app silence instead of the microphone.
