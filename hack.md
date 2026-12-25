# Madad

Madad is a help button for grandparents who find smartphones confusing. They press it, say what they need in Hindi, and a friendly voice guides them one small step at a time.

## The problem

Many grandparents call their family less because the phone is hard to use, not because they forget. Menus, small icons and English text get in the way.

## How it works

1. A big help button always floats on the screen.
2. The grandparent presses it and says, "Ashu ko video call karna hai."
3. Madad looks at the screen and speaks one small step: "Neeche hara WhatsApp ka nishaan dabaiye."
4. When the screen changes, Madad gives the next step, until "Ho gaya."

They don't need to type, use menus or read English. A family member sets it up once.

## What it helps with

- **Calling family:** finding the right person in WhatsApp and starting a video call.
- **Trouble during a call:** for example, the camera flips by mistake and Madad says which button fixes it.
- **English bank messages:** Madad explains the SMS in simple Hindi.

## Safety limits

- Madad never presses anything itself. The grandparent always does the tapping.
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
| Decide the next step from the screen's text | Sarvam 105B |
| Read a screenshot (backup only) | Gemma 4 or Qwen 3.8, on Token Factory |
| Speak the step | Bulbul v4 Flash, with a warm Hindi voice |
| Explain an English bank SMS | Mayura translates it, then Sarvam 105B makes it simple |

### How Madad sees the screen

1. **Text labels first.** The accessibility service gives us the text and button names on screen, such as "Video call" or "Switch camera". This is plain text, so it is faster and cheaper than an image.
2. **Screenshot as backup.** We use this only when the labels are poor. It needs Android 11 or newer.

### How the parts connect

```text
Grandparent speaks
      |
Android app      records the voice, reads the screen labels
      |  WebSocket
Bun backend      holds the Sarvam API key
      |
Sarvam           hears, decides the next step, speaks it
      |
Android app      plays the step, then waits for the screen to change
```

## Repo layout

One repo holds both parts:

```text
madad/
  android/   Kotlin app
  server/    Bun backend
```
