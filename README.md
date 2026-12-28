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

It prints the address to type into the phone. Without a `MADAD_PASSWORD` in `.env`, anyone who has the address can use it, so then run it only on a Wi-Fi you trust.

## Try the APIs without a phone

These call the same functions the app uses. If the server has a password, add `-H "Authorization: Bearer $MADAD_PASSWORD"`.

```sh
# Is it running, and with which models?
curl localhost:3000/health

# Speak (Bulbul v4 Flash)
curl localhost:3000/api/tts -o voice.wav \
  -H 'Content-Type: application/json' \
  -d '{"text":"आशु को वीडियो कॉल करना है"}'

# Hear (Saaras v4), using the file you just made
curl 'localhost:3000/api/stt?names=Ashu,Priya' --data-binary @voice.wav

# What do they want? "openable" are the people whose number is saved. "alsoCalled" are other words for them.
curl localhost:3000/api/understand -H 'Content-Type: application/json' \
  -d '{"request":"पोते को कॉल करना है","openable":["Priya","Ashu"],"alsoCalled":{"Ashu":["पोता"]}}'

# Something about the phone itself. "device" says which phone it is, what it can open, and how it is set.
curl localhost:3000/api/understand -H 'Content-Type: application/json' \
  -d '{"request":"फ़ोन की घंटी नहीं बजती","device":{"info":{"osSkin":"oneui"},"availableSettings":["sound","display"]}}'

# Next step, from labels alone (Sarvam 105B on Token Factory).
# "box" is left, top, right, bottom, from 0 to 1000 across and down the screen.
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

# A message: the fraud check (Sarvam Prism), then the explanation (Mayura, then Sarvam 105B).
# "verdict" is fraud, clear or unsure. "sender" can be left out.
curl localhost:3000/api/explain-sms -H 'Content-Type: application/json' \
  -d '{"sender":"VM-BANKIN","text":"Dear Customer, Rs 2,500.00 debited from A/c XX1234 on 24-Dec for electricity bill. Not you? Call your bank."}'

# A photo of a paper (Document AI, the fraud check, Sarvam 105B, and deepseekv4.1-flash-1214 to check the explanation).
# "verdict" can also be blurred, cut off, medicine, or not understood. This costs ₹1.00.
curl localhost:3000/api/read-paper --data-binary @evals/papers/electricity-bill.jpg
```

In the reply, `target` is the number of the label to press, counting from 1. The phone draws the ring around it. `callOnly` is the one person they want to call: a call button that would ring anybody else is then refused. Plain code checks the button's name and the chat's title for this too, whatever the model says. A label can also have `"more"`, the other texts in the same row, such as the last message in a chat list. The app sends more than this example, such as the place of a slider and how the phone is set. All of it is in [protocol.ts](server/src/protocol.ts). `/api/step` takes `device`, `deviceState`, `initialState` and `setting` too.

With a `"screenshot": "<base64 JPEG>"` inside `screen`, `deepseekv4.1-flash-1214` decides instead, which is what the app does at every step. The app draws a box and a number on each tappable label in that picture first (see `numbered` in `ScreenReader.kt`).

## Where the settings are on each phone

`server/playbooks/base.json` says where Samsung, Xiaomi, Oppo, Vivo, Nothing and all other phones keep each setting. The format is in `server/src/playbooks.ts`. The model gets it as a hint, together with how the phone is really set, and still goes by the screen.

**Most of these paths were never tried on a real phone.** The stock Android ones were compared with an Android 17 emulator. The others come from support pages and general knowledge, and names change between versions. If Madad sends somebody the wrong way in the settings, correct the path there.

### Read the menu of a real phone

```sh
cd server && bun run crawl-settings          # about 3 minutes
cd server && bun run crawl-settings --walk   # about 5 minutes, and finds more
```

Connect the phone by USB, unlock it, and leave it alone meanwhile. The script opens the settings pages, uses the search of the settings, and saves what it finds in `server/playbooks/crawled/`. That file is used before `base.json` for this phone. What it does not find still comes from `base.json`. Read the file through, and restart the server to use it. `--dry-run` only shows it, `--device <serial>` chooses between several phones, and `--help` shows the rest.

- **It changes no setting.** It presses only rows that lead to another page, and never a switch, a slider or a menu such as the screen lock, passwords or reset. At the end it compares all settings with before, and names any that differ. A phone changes some by itself, such as the language of the keyboard when the search opens.
- **Madad stops working while it runs,** because Android interrupts accessibility services when a computer reads the screen. If it says that it cannot read the screen, switch Madad off there first. Check afterwards that it is on again.
- **Use the phone in the language that they use.** The names are saved as they are on the screen. On a phone in Hindi use `--walk`, because adb can type only English words into the search.
- The names of networks, Bluetooth devices and apps are not saved.

## Tests

```sh
cd server && bun test                     # needs no key, a stand-in answers for Sarvam
cd android && ./gradlew testDebugUnitTest
```

### Is the guidance still right?

`cd server && bun run eval` shows saved screens to the real models and checks what they answer. Run it after every change to a prompt or a model. It uses some Sarvam credit: one or two calls for each screen. The models do not answer the same every time, so repeat a doubtful one: `bun run eval group 5` runs the cases with "group" in the name five times.

`bun run eval:messages` does the same for the fraud check, with the made-up messages in `server/evals/messages.json`. Run it after every change to `scam.ts`. It takes about a minute, because of Sarvam's rate limit.

`bun run eval:earlier` checks whether "थोड़ी और बढ़ा दो" or "copy कैसे करते हैं" is understood together with what was asked before. The made-up requests are in `server/evals/earlier.json`. Run it after every change to `earlier.ts`, `errand.ts` or `request.ts`.

`bun run eval:papers` does it for photos of papers. The photos in `server/evals/papers` are made up, and `papers.json` says what Madad should answer. Each photo costs about ₹1. When a photo is read, the server prints how much the two readings agree. Real photos will show whether the limits in `paper.ts` are right, but do not put a photo of somebody's real paper into git.

The screens in `server/evals/screens` show made-up people. To add your own from a real phone:

1. Put `RECORD=1` in `server/.env` and use the app. Each screen, its picture and the answer land in `server/recordings`. They can show private messages, so that folder is not in git.
2. Open the JSON file, correct `expect` to what the right answer would have been, and set `checked` to `true`.
3. Take `RECORD=1` out again. `bun run eval` now replays your screens too.

## Put the app on a phone

Turn on USB debugging, connect the phone, then:

```sh
./phone.sh
```

It starts the server and a new Cloudflare tunnel, builds the app with the tunnel's link, and installs it. There is no address to type, and after that the phone works on any network without the cable. Needs `brew install cloudflared`.

Leave it running while you test, and stop it with Ctrl+C when you finish. The link and its password change each time, so run the script again with the phone connected. An address typed into the app under **Server** wins over the one from the script.

Open Madad on the phone and do the steps on its screen. Finished ones fold away. Madad needs the microphone, the camera for papers, and the contacts to find whom they want to call. The names of the contacts can go to the server and to Sarvam, so that speech recognition hears them correctly. The numbers are not sent with them. Under **Family**, add the people they call, with the name they say out loud, and other words they use for them, such as "पोता, छोटू". With a number, Madad opens that person's chat by itself, and offers to phone them when it cannot help. **Test: open chat** shows whether the number is right. The saved numbers are used only on the phone. The server gets the names, and what is on the screen during a task.

**Hide the button:** press **छिपाएँ** under it, or use the switch in the app. A small मदद tab stays at the edge of the screen, and brings it back. The button, the tab and the card with the words can all be dragged.

**Writing:** Madad can write a place or a search, but only after they say yes to the words on the card. It knows such a box by its name (see `mayWriteIn` in `AppGuard.kt`). If an app names it in some other way, Madad says how to speak into it with the keyboard's microphone instead.

If you installed the APK by opening the file instead, Android may block the accessibility switch. Fix it in Settings > Apps > Madad > three dots > Allow restricted settings.

**If the button disappears after a while,** the phone has stopped Madad to save battery. Xiaomi, Redmi, Poco, Oppo, Realme, OnePlus and Vivo do this the most. The step **Keep it running** in the app says what to change on that phone. On Xiaomi, Vivo and Oppo phones it also names the permission for pop-up windows, which Madad may need to open a chat or a settings page by itself. Without it the phone can block that without an error, and Madad guides them there by voice instead.

To watch what happens: `adb logcat -s Madad`. A recording with `peak 0` means the phone gave the app silence instead of the microphone.

## Keep it always on

`phone.sh` works only while your computer is on. For a real family, run the server on a hosting service that takes a Docker image and allows WebSockets:

1. Give it the folder `server/`, which has a `Dockerfile`. It listens on port 3000, or on `PORT` if the service sets that.
2. Set `SARVAM_API_KEY` and `MADAD_PASSWORD` there as secrets. Without a password it does not start. `openssl rand -hex 16` makes a good one.
3. Use `/health` as the health check, and run only **one** instance, because a task is kept in memory.
4. In the app, under **Server**, type the `https://` address and the password.

Pick a place close to India, so that the answers stay quick. Before that, read "Before production" in [hack.md](hack.md).
