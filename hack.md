# Madad

Madad is a help button for grandparents who find smartphones confusing. They press it, say what they need in Hindi, and a friendly voice guides them one small step at a time.

## The problem

Many grandparents call their family less because the phone is hard to use, not because they forget. Menus, small icons and English text get in the way.

## How it works

1. A big help button floats on the screen. "Chhipaen" under it leaves only a small tab at the edge, which brings the button back. Both can be dragged anywhere, also to the other side.
2. The grandparent presses it and says, "Ashu ko video call karna hai."
3. Madad says back what it understood: "Ashu ko video call karte hain."
4. If the family saved Ashu's number, Madad opens Ashu's WhatsApp chat by itself. Only the call button is left to press.
5. Madad looks at the screen, speaks one small step, "Upar daayin taraf camere jaise nishaan par dabaiye," and draws a pulsing ring around that icon.
6. When the screen changes, Madad gives the next step, until "Ho gaya." If they press before the sentence ends, it stops talking and moves on. If the step is still the same, it stays quiet.
7. If nothing happens for 10 seconds, it says the step again in simpler words. After three times it rests.
8. A card shows the words in big letters, with "Phir se suniye" to hear them again and "Band karen" to stop. The card and the button move away from the thing to press, and from the box they are writing in. The card can be dragged too, and stays there.
9. If Madad asks something, it listens by itself. If it understood wrongly, they press the button and say it again.
10. If Madad cannot help, or there is no internet, the card offers to phone someone in the family.

They don't need to type (see "Writing a place, or copying it"), use menus or read English. A family member sets it up once, with the names they say, other words for the same person such as "pota", and, if they like, the phone numbers.

## What it helps with

- **Calling family:** finding the right person in WhatsApp and starting a video call.
- **Trouble during a call:** for example, the camera flips by mistake and Madad says which button fixes it.
- **English bank messages:** Madad explains the SMS in simple Hindi.
- **Fraud messages:** Madad warns them and offers to phone the family.
- **Papers:** they take a photo of a bill or a letter, and Madad says what it is about.
- **The phone itself:** "akshar bade karo" or "ghanti nahi bajti". Madad opens the right page of the settings, says which slider or switch to move, and sees when it has changed. If Do Not Disturb is why the phone does not ring, it says so.

## Writing a place, or copying it

A taxi app or a search needs words, and typing is hard. So Madad helps in one of two ways:

- **Madad writes it.** It shows the exact words, says them, and asks, "Main likh doon?" It writes them only after "Haan", on the card or out loud. Then they press the right suggestion themselves.
- **They copy it.** If they say "Nahin", or ask how to copy, Madad guides them: keep a finger on the message, press Copy, open the other app, and paste.

If the words are in a message, as in "jo address aaya hai, wahan Rapido karna hai", Madad goes to the message first. It takes only the address from it, and plain code checks that it stands there letter by letter. Then it asks before it opens the other app.

## Remembering what they asked before

"Thoda aur badha do" or "copy kaise karte hain?" makes sense only with what came before. The phone keeps the last 20 requests for one hour, in memory only, and sends them along with the next one. Sarvam Prism then says how likely it is that the new request goes on with them. In the first 10 minutes 50% is enough, and later it must be 80%, because older requests count less. If it is a new wish, or Prism does not answer in 1.5 seconds, the earlier ones are left out.

## The fraud check with Sarvam Prism

When they ask what a message says, or whether it is true, Sarvam Prism checks it before Madad says anything about it. Prism is a decision model: it does not write text, it gives a probability for each possible answer. Madad asks it two things: what kind of message is this, with "a scam" as one of the kinds, and if it is a scam, what is the trick?

- **Looks like fraud** (80% or more): Madad gives a clear warning and offers to phone the family. It does not explain the message, so it never repeats the scam's claim. The warning is fixed text, and the trick decides one sentence of it, such as "aise message paise ya inaam ka laalach dekar thagte hain."
- **No warning signs** (under 10%): Madad explains the message in simple Hindi.
- **Not sure, or Prism does not answer in 4 seconds:** Madad explains the message, and says to ask someone in the family before doing anything.

Prism reads a Hindi message in English, translated by Mayura, because it took real Hindi bills for scams. If the screen shows who sent the message, Prism gets that too.

Madad is told never to say that a message is genuine, because the check can make mistakes. It checks only the message they ask about, not every message that arrives.

## Reading paper with Sarvam Document AI

Many bills, bank letters and pension notices still come on paper. They can show Madad a paper too.

1. They press the help button and ask, "Yeh kaagaz kya keh raha hai?"
2. Madad opens the camera, with one big button to take the photo. The home screen gets no new button.
3. Sarvam Document AI turns the photo into text. It is tried with printed Hindi and English.
4. The text goes through the same fraud check as a message. Then Madad explains it in simple Hindi, or warns them and offers to phone the family.

- **They take the photo themselves.** Madad opens the camera only when they ask about a paper, and never presses the button for them. The phone does not keep the photo.
- **If the photo is not clear,** Madad says so and asks for another one. It does not guess. Document AI does not say that a photo is blurred: it reads a wrong amount instead. So Madad has every photo read twice, in two different ways, and compares. If too many words or numbers differ, it asks for a new photo. A single number that differs is left out. After three photos it says to ask the family.
- **If a part of the paper is outside the photo,** it asks them to hold the phone a little higher.
- **It never reads out medicine doses,** because one wrong digit could hurt someone. For a prescription, it says to ask the doctor, the chemist or the family. Plain code looks for words such as "mg" and "goli", so this does not depend on a model.
- **A second model checks the explanation** against the paper before Madad says it. If it is wrong twice, Madad says to ask the family.
- **One page at a time.** Photos and PDFs that somebody sends on WhatsApp can come later.

The whole answer usually takes 2 to 5 seconds, without the voice. If the explanation has to be written again, it can take 9. A photo costs ₹1.00, because it is read twice. The limits for "not clear" come from made-up papers, so try them with real photos too. See [README.md](README.md).

## Safety limits

Madad supports two modes (switchable in Setup):

- **Autonomous Mode (default):**
  - Madad starts right away, and asks only before steps that matter or cannot be undone. A **रोकें** (Stop) button stays on screen while it runs, and pressing **मदद** and saying "रुको" stops it too.
  - It executes safe navigation, search, and media playback steps itself (tapping, scrolling, typing in search boxes, opening apps). Pressing Enter (`ACTION_IME_ENTER`) is enforced in plain code to work **only** in search boxes — never in chat or comment compose boxes.
  - Before any external, social, booking, or irreversible action — **sending a message, starting a call, booking a ride/order, paying, posting, sharing, following, liking, commenting, deleting, blocking, reporting, or tapping an unnamed send/action icon beside a compose bar** — Madad pauses with the orange ring around that exact button and asks.
  - To call somebody who was not added in the setup, the phone looks through its own contacts and matches the name by sound, in both scripts, also if it is saved as initials or without the surname. Speech recognition listens for the names too: for all of them if there are at most 20, else for the starred ones. If nobody is found, Madad listens to the same words once more, now for the names of all contacts (300 at most). So names go to the server and to Sarvam, but the numbers are not sent with them. If several fit, or the name only sounds alike, Madad asks which one. Without the Contacts permission it searches in the Phone app instead.
  - If an app asks for a permission of the phone, such as the camera, Madad says which button allows it and leaves the choice to them.
  - If something did not work, it says so. It does not call the text bigger while the phone still reports the old size.
  - "Saare alarm hata do" switches the alarms off and does not delete them. That can be undone, so it needs no question. Madad says which of the two it did.
  - It never presses "Premium", "Try it free" or "Upgrade" unless they asked for it.
  - After 20 steps in one task it asks whether to go on.
  - Both the server and the phone bind that approval to the exact app, button text, role, and bounds that were under the orange ring. If the screen changes before you say yes, the phone refuses to press anything.
  - Plain code blocks reading, screenshotting, or swiping the **lock screen / PIN keypad** (`KeyguardManager.isKeyguardLocked`), caps autonomous steps and consecutive swipes to stop endless loops, and keeps the screen awake while a task card is open.
- **Guide-Only Mode (when automatic mode is toggled off in Setup):**
  - Madad never presses anything itself. The user does every tap, and the ring lets the tap through.
  - It writes only into a box for searching or for a place, and only words that it showed them and that they said yes to. It never writes passwords, codes, amounts, e-mail, phone numbers, chats, or settings, and never presses "search" or "send".
- **Hard limits that apply in BOTH modes:**
  - It never reads or acts in banking or UPI apps (`AppGuard.isMoneyApp`), UPI PIN pages, or sensitive settings pages for screen lock, passwords, biometrics, and factory reset. It never toggles Madad itself in Accessibility settings.
  - It never enters passwords, OTPs, PINs, CVVs, card numbers, amounts, or links, and never clicks a link in a message.
  - It never changes a phone setting without user confirmation, and never opens a new app or settings page while a call is running.
  - When calling one person, plain code verifies the open chat title and button so a group or wrong person is never called.
  - It opens the camera only when asked about a paper, listens only after a button press or its own question, and looks at the screen only during an active task.
  - With every bank message it adds, "OTP kisi ko mat bataiye."

## Tech stack

| Part | What we use |
|---|---|
| Android app | Native Kotlin with Jetpack Compose |
| Screen reading and floating button | Android accessibility service |
| Backend | TypeScript on Bun, using its built-in server, no framework |
| Phone to backend | WebSocket |
| AI | Sarvam |

### Sarvam models

| Job | Model |
|---|---|
| Hear the Hindi request | Saaras v4 |
| Understand whom and what they want | Sarvam 105B |
| Decide the next step from a picture of the screen and its labels | deepseekv4.1-flash-1214, on Token Factory |
| Decide the next step when no picture is possible | Sarvam 105B |
| Speak the step | Bulbul v4 Flash, with a warm Hindi voice |
| Check a message for fraud | Sarvam Prism |
| Tell whether a request goes on with an earlier one | Sarvam Prism |
| Find out which words an app needs, and find them in a message | Sarvam 105B |
| Explain an English bank SMS | Mayura translates it, then Sarvam 105B makes it simple |
| Read a photo of a paper | Sarvam Document AI, twice |
| Explain a paper | Sarvam 105B, and deepseekv4.1-flash-1214 checks the explanation |

### How Madad sees the screen

At every step the phone sends two things together:

1. **Labels.** The accessibility service gives us the text and button names on screen, such as "Video call", and exactly where each one is. Icons that the app gave no name are included too.
2. **A picture.** The phone draws a box and a number on each item in the picture. The grandparent never sees these. The model looks at the picture and answers with a number, and the phone draws the ring around that item.

Without a picture, the model guessed what icons look like and where they are. Android 11 or newer is needed for pictures. On older phones, or in apps that forbid screenshots, Madad works from the labels alone.

### How the parts connect

```text
Grandparent speaks
      |
Android app      records the voice, takes a picture of the screen, reads its labels
      |  WebSocket
Bun backend      holds the Sarvam API key
      |
Sarvam           hears, understands, decides the next step, speaks it
      |
Android app      opens the person's chat, the page of the settings or the app, plays the
                 step, draws the ring, then waits for the screen or a setting to change
```

## Before production

- Run the server somewhere that is always on, with a password. See [README.md](README.md).
- Turn on zero data retention for the AI models. One-time codes are hidden in the labels, but a picture of the screen can still show them.
- Settle how long Sarvam keeps the photos of papers. Its documentation says 45 days by default, and our account shows 8 days. Keeping nothing needs an enterprise contract.

## Repo layout

One repo holds both parts:

```text
madad/
  android/   Kotlin app
  server/    Bun backend
```
