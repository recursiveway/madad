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

# Next step, from labels alone (Sarvam 105B on Token Factory).
# "box" is left, top, right, bottom, from 0 to 1000 across and down the screen.
curl localhost:3000/api/step -H 'Content-Type: application/json' -d '{
  "request": "Ashu ko video call karna hai",
  "names": ["Ashu"],
  "screen": {
    "appName": "WhatsApp",
    "title": "Ashu",
    "labels": [
      {"text":"Back","role":"button","box":[0,40,115,90],"tappable":true},
      {"text":"Ashu","role":"text","box":[150,40,500,90],"tappable":true},
      {"text":"Video call","role":"button","box":[610,40,725,90],"tappable":true},
      {"text":"Voice call","role":"button","box":[740,40,855,90],"tappable":true},
      {"text":"Message","role":"input","box":[150,920,560,975],"tappable":true}
    ]
  }
}'

# Bank SMS (Mayura, then Sarvam 105B)
curl localhost:3000/api/explain-sms -H 'Content-Type: application/json' \
  -d '{"text":"Dear Customer, Rs 2,500.00 debited from A/c XX1234 on 24-Dec for electricity bill. Not you? Call your bank."}'
```

In the reply, `target` is the number of the label to press, counting from 1. The phone draws the ring around it.

With a `"screenshot": "<base64 JPEG>"` inside `screen`, Gemma 4 decides instead, which is what the app does at every step. The app draws a box and a number on each tappable label in that picture first (see `numbered` in `ScreenReader.kt`).

## Put the app on a phone

Turn on USB debugging, connect the phone, then:

```sh
./phone.sh
```

It starts the server and a new Cloudflare tunnel, builds the app with the tunnel's link, and installs it. There is no address to type, and after that the phone works on any network without the cable. Needs `brew install cloudflared`.

Leave it running while you test, and stop it with Ctrl+C when you finish, because anyone who has the link can use your Sarvam credit. The link changes each time, so run the script again with the phone connected. An address typed into step 1 of the app wins over the one from the script.

Open Madad on the phone and do the four steps on its screen. If you installed the APK by opening the file instead, Android may block the accessibility switch. Fix it in Settings > Apps > Madad > three dots > Allow restricted settings.

To watch what happens: `adb logcat -s Madad`. A recording with `peak 0` means the phone gave the app silence instead of the microphone.
