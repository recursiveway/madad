# Madad

Madad is a help button for grandparents who find smartphones confusing. They press it, say what they need in Hindi, and a friendly voice guides them one small step at a time.

## The problem

Many grandparents call their family less because the phone is hard to use, not because they forget. Menus, small icons and English text get in the way.

## How it works

1. A big help button always floats on the screen.
2. The grandparent presses it and says, "Ashu ko video call karna hai."
3. Madad looks at the screen, speaks one small step, "Neeche hara WhatsApp ka nishaan dabaiye," and draws a pulsing ring around that icon.
4. When the screen changes, Madad gives the next step, until "Ho gaya." If the step is still the same, it stays quiet.

They don't need to type, use menus or read English. A family member sets it up once.

## What it helps with

- **Calling family:** finding the right person in WhatsApp and starting a video call.
- **Trouble during a call:** for example, the camera flips by mistake and Madad says which button fixes it.
- **English bank messages:** Madad explains the SMS in simple Hindi.

## Safety limits

- Madad never presses anything itself. The grandparent always does the tapping, and the ring lets the tap through.
- It looks at the screen only during a task, and stops when the task is done.
- It does not read the screen when a banking or UPI app is open. It says, "Yahan main madad nahi kar sakta."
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
| Decide the next step from a picture of the screen and its labels | Gemma 4, on Token Factory |
| Decide the next step when no picture is possible | Sarvam 105B |
| Speak the step | Bulbul v4 Flash, with a warm Hindi voice |
| Explain an English bank SMS | Mayura translates it, then Sarvam 105B makes it simple |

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
Sarvam           hears, decides the next step, speaks it
      |
Android app      plays the step, draws the ring, then waits for the screen to change
```

## Before production

- Turn on zero data retention for the AI models. One-time codes are hidden in the labels, but a picture of the screen can still show them.

## Repo layout

One repo holds both parts:

```text
madad/
  android/   Kotlin app
  server/    Bun backend
```
