# Madad

**A Hindi voice help button for grandparents on Android — so calling family and using a smartphone feels safe, not scary.**

Built for the Sarvam Year-End Hackathon (**Call Family More**). Full design notes and detailed safety design are in [hack.md](hack.md).

## The problem

Many grandparents call their family less because the smartphone gets in the way, not because they forget. Small English buttons, confusing menus, flipped cameras, scary bank SMS messages, and scam links make them hesitate to touch the phone at all.

## Who it is for

- **Grandparents and older parents** who speak Hindi (or Hinglish) and find everyday Android apps hard to navigate.
- **A family member** who sets Madad up once (adding family names, nicknames like "पोता" or "छोटू", and WhatsApp/phone numbers). After setup, only the round **मदद** button is needed.

## What Madad does

- **Calls family without wrong dials:** Press **मदद** and say *"पोते को वीडियो कॉल करना है"* or *"आशु को कॉल लगाओ"*. Madad finds the right saved family member or phone contact (even by nickname or spelling variation), opens their chat or dialer, blocks group chats or wrong people in plain code, and pauses with a pulsing orange ring to ask before starting the call.
- **Explains bank SMS and catches scams:** Ask *"यह मैसेज क्या कह रहा है?"* or *"क्या यह सच है?"*. Sarvam Prism checks for fraud first. Likely scams get a clear, fixed Hindi warning (never repeating the scammer's claims) and a one-tap button to call family. Other bank messages are explained in simple spoken Hindi, always ending with *"ओटीपी किसी को मत बताइए।"*
- **Reads physical bills and letters:** Ask *"यह कागज़ क्या कह रहा है?"*. Madad opens a one-button camera, reads the photo twice with Sarvam Document AI to catch blur or cut-off edges, runs the fraud check, blocks medicine prescriptions in plain code, explains what matters in Hindi, and verifies the explanation with a second model.
- **Helps with everyday phone trouble:** Handles *"अक्षर बड़े करो"*, *"फ़ोन की घंटी नहीं बजती"* (including diagnosing Do Not Disturb), alarms, on-screen text/articles, and copying or writing addresses into apps — with one-tap fallback to phone a family member whenever Madad cannot help or the internet is off.

## Two modes

Madad supports two modes, switchable anytime in Setup:

- **Autonomous Mode (default):** Starts safe navigation and search steps right away (showing a screen-edge glow and a **रोकें** stop button), then pauses with an orange ring around the exact button and asks before any action that matters or cannot be undone — calling, sending a message, booking, paying, posting, or deleting.
- **Guide-Only Mode:** Turn off *"Operate apps automatically"* in Setup. Madad never presses anything itself — it speaks one small Hindi step at a time and draws a pulsing touch-through orange ring around what to tap.

## Safety limits

Hard limits enforced in plain code on the phone ([AppGuard.kt](android/app/src/main/java/com/madad/app/AppGuard.kt), [ScreenReader.kt](android/app/src/main/java/com/madad/app/ScreenReader.kt)) and on the server ([steps.ts](server/src/steps.ts), [gate.ts](server/src/gate.ts), [paper.ts](server/src/paper.ts)):

- **No banking or UPI apps:** Never reads, screenshots, or acts inside 28+ Indian banking/UPI apps, UPI PIN screens, sensitive settings (screen lock, passwords, biometrics, factory reset), or on the lock screen. Never toggles Madad itself in Accessibility settings.
- **No secrets or links:** Never enters passwords, OTPs, PINs, CVVs, card numbers, or amounts, and never taps links inside messages.
- **Bound confirmation on risky actions:** Calling, sending, booking, paying, posting, and deleting require explicit confirmation bound to the exact app, button text, role, and screen position under the orange ring. If the screen changes before you confirm, the phone refuses to tap.
- **Wrong-person call protection:** Plain code checks the open chat title and group headers so a family group or wrong person is never called.
- **No medicine guesses:** Prescriptions and medicine labels are blocked in plain code so one wrong digit can never cause harm.
- **Privacy by design:** Screen reading runs only during an active task. The mic listens only after a button press or Madad's own question. Camera photos stay in memory and are never saved on the phone. Saved family phone numbers stay on the phone (only contact names can go to the server/Sarvam for speech recognition).

## Sarvam products used

All 6 Sarvam products (plus vision on Sarvam Token Factory) are wired in [server/src/sarvam.ts](server/src/sarvam.ts) and [server/src/config.ts](server/src/config.ts):

| Sarvam product | Model / API | Role in Madad |
|---|---|---|
| **Saaras v4** | `saaras:v4` (`/speech-to-text`, `codemix`, `hi-IN`) | Hears Hindi/Hinglish requests with family and contact keyterms, second-pass contact re-transcription (`transcribeForNames`), and keyterm-echo filtering. |
| **Bulbul v4 Flash** | `bulbul:v4-flash` (`/text-to-speech`, `shubh_enhi_companion`) | Speaks every step, warning, and explanation in warm Hindi, with an in-memory LRU cache and pre-downloaded offline phrases on the phone. |
| **Sarvam 105B** | `sarvam-105b` (Token Factory `/v2/chat/completions`) | Understands requests ([request.ts](server/src/request.ts)), chooses label-only steps ([steps.ts](server/src/steps.ts)), plans errands ([errand.ts](server/src/errand.ts)), and explains SMS, screen text, and papers in simple Hindi ([sms.ts](server/src/sms.ts), [paper.ts](server/src/paper.ts)). |
| **Sarvam Prism** | `sarvam-prism` (Token Factory `/v2/systemone`) | Calibrated probability classifier used for three jobs: (1) scam detection & trick type ([scam.ts](server/src/scam.ts)), (2) linking follow-up requests to earlier ones ([earlier.ts](server/src/earlier.ts)), and (3) gating irreversible actions ([gate.ts](server/src/gate.ts)). |
| **Sarvam Document AI** | `/doc-ai/v1/job/parse` (`hi-IN`) | Reads photos of bills and letters twice (`printed` + `mixed`) and compares words/numbers to detect blur or cut-off text ([paper.ts](server/src/paper.ts)). |
| **Mayura v1** | `mayura:v1` (`/translate`) | Translates Hindi messages and papers into English before Prism's fraud check ([scam.ts](server/src/scam.ts)). |
| **Token Factory Vision** | `deepseekv4.1-flash-1214` (Token Factory `/v2/chat/completions`) | Reads numbered screenshots of the phone screen ([steps.ts](server/src/steps.ts)), cross-checks paper explanations against OCR text ([paper.ts](server/src/paper.ts)), and reads image-only pages ([sms.ts](server/src/sms.ts)). |

## Known limits today

- **Hindi on Android only:** Currently supports Hindi/Hinglish (`hi-IN`) on Android 8+ (`minSdk 26`). Screenshots require Android 11+ (`API 30`); older phones fall back to accessibility labels with Sarvam 105B.
- **In-call microphone block:** Many Android phones reserve the microphone during an active call, so Madad may not hear voice requests mid-call until the call ends.
- **OEM settings paths:** Most brand-specific paths in [server/playbooks/base.json](server/playbooks/base.json) come from support docs and were not tested on every real phone (use `bun run crawl-settings` below to capture a specific phone's menu).
- **Self-hosted server:** No public hosted server is attached yet; run the Bun server locally or deploy [server/Dockerfile](server/Dockerfile).

## Repo layout

- `server/`: Bun + TypeScript backend (no framework). Holds the Sarvam API key, talks to Sarvam over HTTP, and talks to the phone over WebSocket (`/ws`).
- `android/`: Native Kotlin + Jetpack Compose Android app with an AccessibilityService (`MadadService`), floating button, large-text card, pulsing ring, and paper camera.
- `phone.sh`: One-command script that starts the server, opens a tunnel (or USB reverse proxy), builds the app with that URL, and installs it on a USB-connected phone.

## Quick start: run the server

Needs [Bun](https://bun.sh/) and a `SARVAM_API_KEY`.

```sh
cd server
bun install
cp .env.example .env    # put your key in SARVAM_API_KEY
bun run dev
```

The server prints the local Wi-Fi URL to enter in the app. Without `MADAD_PASSWORD` in `.env`, anyone on that network can use the server, so only run without a password on trusted Wi-Fi.

## Try the APIs without a phone

These call the same functions the Android app uses. If `MADAD_PASSWORD` is set, add `-H "Authorization: Bearer $MADAD_PASSWORD"`.

```sh
# Health check and active models
curl localhost:3000/health

# Text to speech (Bulbul v4 Flash)
curl localhost:3000/api/tts -o voice.wav \
  -H 'Content-Type: application/json' \
  -d '{"text":"आशु को वीडियो कॉल करना है"}'

# Speech to text (Saaras v4), using the file just created
curl 'localhost:3000/api/stt?names=Ashu,Priya' --data-binary @voice.wav

# Intent understanding (Sarvam 105B)
curl localhost:3000/api/understand -H 'Content-Type: application/json' \
  -d '{"request":"पोते को कॉल करना है","openable":["Priya","Ashu"],"alsoCalled":{"Ashu":["पोता"]}}'

# Device-aware settings intent
curl localhost:3000/api/understand -H 'Content-Type: application/json' \
  -d '{"request":"फ़ोन की घंटी नहीं बजती","device":{"info":{"osSkin":"oneui"},"availableSettings":["sound","display"]}}'

# Next step from labels alone (Sarvam 105B; box is [left, top, right, bottom] in 0..1000)
curl localhost:3000/api/step -H 'Content-Type: application/json' -d '{
  "request": "Ashu ko video call karna hai",
  "names": ["Ashu"],
  "callOnly": "Ashu",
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

# Bank / scam message check (Sarvam Prism + Mayura for Hindi text, then Sarvam 105B explanation)
curl localhost:3000/api/explain-sms -H 'Content-Type: application/json' \
  -d '{"sender":"VM-BANKIN","text":"Dear Customer, Rs 2,500.00 debited from A/c XX1234 on 24-Dec for electricity bill. Not you? Call your bank."}'

# Paper photo reader (Document AI twice, Prism fraud check, Sarvam 105B, deepseekv4.1-flash-1214 verifier; ~₹1.00)
curl localhost:3000/api/read-paper --data-binary @evals/papers/electricity-bill.jpg
```

In `/api/step`, `target` is the 1-based index of the label to highlight. `callOnly` enforces plain-code verification of the chat title and button so nobody else can be called. Adding `"screenshot": "<base64 JPEG>"` inside `screen` routes the call to `deepseekv4.1-flash-1214`, which is what the Android app sends at every step (with numbered boxes drawn on tappable items via `ScreenReader.kt`). Full schema is in [server/src/protocol.ts](server/src/protocol.ts).

## Put the app on an Android phone

Turn on USB debugging, connect the phone by USB, and run:

```sh
./phone.sh          # starts server + Cloudflare tunnel (needs: brew install cloudflared)
./phone.sh --usb    # fastest local testing via adb reverse (no tunnel needed)
```

The script builds the debug APK pointed at the live server URL with a fresh random password and installs it on the phone. Leave the script running while testing, and press `Ctrl+C` when done.

Then open **Madad** on the phone and finish the 5 setup steps (completed steps fold away):

1. **Server:** Auto-filled by `phone.sh` (or enter your own hosted URL and password).
2. **Who should Madad call for help?** Add up to five close people, with nicknames like `"पोता, छोटू"` and WhatsApp/phone numbers. Use **Test: open chat** to verify a number.
3. **Permissions:** Allow microphone, camera (for papers), and contacts (optional; lets Madad search contacts by sound without sending numbers to the server).
4. **Help button:** Enable Madad in Accessibility settings. (If you sideloaded an APK directly, Android may require *Settings > Apps > Madad > three dots > Allow restricted settings* first.)
5. **Keep it running:** Follow the phone-specific battery/autostart steps so Xiaomi, Oppo, Vivo, Realme, or OnePlus do not stop the service in the background.

**Hiding the button:** Tap **छिपाएँ** under the button (or toggle it in Setup) to collapse it into a small side **मदद** tab. The button, tab, and card can all be dragged anywhere on screen.

**Logs:** Run `adb logcat -s Madad`. A recording showing `peak 0` means Android gave silence instead of the microphone (common during an active call).

## Phone settings playbooks

[server/playbooks/base.json](server/playbooks/base.json) stores settings menu hints for Samsung One UI, Xiaomi HyperOS/MIUI, ColorOS, Funtouch OS, Nothing OS, and stock Android.

To capture the real settings menu of a USB-connected phone safely (read-only; never touches switches, sliders, passwords, lock screen, or reset):

```sh
cd server && bun run crawl-settings          # ~3 minutes
cd server && bun run crawl-settings --walk   # ~5 minutes, finds more (use for Hindi phones)
```

Saved files go to `server/playbooks/crawled/` and take priority over `base.json` for that phone model. Disable Madad's accessibility switch first if `adb` cannot dump the screen, then re-enable it afterwards.

## Tests and evals

### Unit tests (no API key needed)

```sh
cd server && bun test && bun run typecheck   # 727 tests (mock Sarvam) + TypeScript check
cd android && ./gradlew testDebugUnitTest    # 69 Kotlin unit tests
```

### Live Sarvam evals (uses Sarvam API credits)

```sh
cd server
bun run eval              # 22 saved phone screens (e.g. bun run eval group 5)
bun run eval:messages     # 123 scam & bank SMS cases (Prism fraud check)
bun run eval:earlier      # 34 follow-up context pairs (Prism earlier check)
bun run eval:gate         # 21 risky vs reversible action cases (Prism gate)
bun run eval:papers       # 15 paper photos (Document AI + verifier; ~₹1/photo)
```

To record screens from a real phone into `server/recordings/` (gitignored), set `RECORD=1` in `server/.env`, use the app, verify `expect` and set `"checked": true` in the saved JSON, then remove `RECORD=1` and run `bun run eval`.

## Deploy always-on server

Run [server/Dockerfile](server/Dockerfile) on any host that supports Docker and WebSockets (avoid free tiers that sleep after idle time, since cold starts break live WebSocket calls):

1. Build from `server/` (listens on `PORT` or `3000`).
2. Set `SARVAM_API_KEY` and `MADAD_PASSWORD` (required when `NODE_ENV=production`; generate with `openssl rand -hex 16`).
3. Set `/health` as the health check and run **1 instance** (active task sessions stay in memory).
4. Enter the `https://` URL and password under **Server** in the Android app.

Choose a region close to India for low voice latency, and review *"Before production"* in [hack.md](hack.md) before real family use.
