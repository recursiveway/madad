// What Madad knows about phone settings: where each brand keeps them, how they are set right now, and what
// changed. All of it is plain code. The paths are hints for the model, which still goes by the screen.
import { readdirSync, readFileSync } from "node:fs";
import { soundOf, withoutDots } from "./names.ts";
import type { DeviceContext, DeviceState } from "./protocol.ts";

/** Every setting that Madad knows how to find. The model may only choose from these. */
export const SETTING_TOPICS = [
  "font_size", "display_size", "brightness", "auto_brightness", "screen_timeout", "dark_mode",
  "ringtone", "ring_volume", "media_volume", "alarm_volume", "silent_or_vibrate", "dnd",
  "wifi", "bluetooth", "airplane_mode", "hotspot", "mobile_data",
  "language", "storage", "battery_saver", "notifications", "accessibility", "alarms", "date_time", "location", "torch",
] as const;
export type SettingTopic = (typeof SETTING_TOPICS)[number];

export const isSettingTopic = (topic: unknown): topic is SettingTopic => SETTING_TOPICS.includes(topic as SettingTopic);

const CONTROLS = ["slider", "switch", "list", "info", "quick_settings"] as const;

/** Where one setting is on one kind of phone. */
export interface SettingPath {
  /** Keys of SettingDestination in DeviceContext.kt, the best one first. The first that the phone has is opened. */
  preferredIntents: string[];
  /** What to press after one of them opened, such as { display: ["Font size and style", "Font size"] }. */
  stepsFromIntent?: Record<string, string[]>;
  /** What to press from the main page of the settings, if no page can be opened directly. */
  stepsFromRoot?: string[];
  /** Words for the search bar of the settings, if the menu is different. For "quick_settings", the names of the tile. */
  searchTerms: string[];
  /** What they use at the end. */
  control: (typeof CONTROLS)[number];
}

/** The settings of one kind of phone, or of one phone that was crawled. What is left out fits any value. */
export interface PlaybookFile {
  /** As in DeviceInfo. "aosp" is also used for every phone that nothing else fits. */
  osSkin: string;
  manufacturer?: string;
  model?: string;
  sdkInt?: number;
  locale?: string;
  settings: Partial<Record<string, SettingPath>>;
}

const FOLDER = `${import.meta.dir}/../playbooks`;

const isListOfText = (value: unknown): value is string[] => Array.isArray(value) && value.every((one) => typeof one === "string");

/** What is wrong with a playbook, or "". Nobody writes the crawled ones by hand, so they are checked. */
export function wrongIn(book: PlaybookFile): string {
  if (typeof book?.osSkin !== "string" || typeof book.settings !== "object" || !book.settings) return "it has no osSkin or no settings";
  for (const [topic, path] of Object.entries(book.settings)) {
    if (!isSettingTopic(topic)) return `"${topic}" is not a topic`;
    const lists = [path?.preferredIntents, path?.searchTerms, path?.stepsFromRoot ?? [], ...Object.values(path?.stepsFromIntent ?? {})];
    if (!lists.every(isListOfText) || !CONTROLS.includes(path!.control)) return `"${topic}" is not complete`;
  }
  return "";
}

const read = (file: string) => [JSON.parse(readFileSync(file, "utf8")) as PlaybookFile | PlaybookFile[]].flat();

/** base.json, and everything in crawled/ if there is such a folder. A crawled file that is broken is left out. */
export function loadPlaybooks(folder = FOLDER): PlaybookFile[] {
  const base = read(`${folder}/base.json`);
  const problem = base.map(wrongIn).find(Boolean);
  if (problem) throw new Error(`playbooks/base.json: ${problem}`);

  let files: string[] = [];
  try {
    files = readdirSync(`${folder}/crawled`).filter((file) => file.endsWith(".json")).sort();
  } catch {
    // No phone was crawled yet.
  }
  const crawled = files.flatMap((file) => {
    try {
      const books = read(`${folder}/crawled/${file}`);
      const problem = books.map(wrongIn).find(Boolean);
      if (problem) throw new Error(problem);
      return books;
    } catch (error) {
      console.error(`playbooks/crawled/${file} is not used: ${error instanceof Error ? error.message : error}`);
      return [];
    }
  });
  // For two that fit equally well, the first one is used.
  return [...crawled, ...base];
}

const PLAYBOOKS = loadPlaybooks();

const same = (a: string | undefined, b: string | undefined) => (a ?? "").toLowerCase() === (b ?? "").toLowerCase();

/** "hi" fits "hi-IN" too. */
const sameLocale = (file: string, phone: string) => same(file, phone) || same(file, phone.split("-")[0]);

/**
 * How closely a playbook fits a phone, or -1 if it is about another one. From best to worst: this very model with
 * its Android and language, this model, this brand's system in this language, this brand's system, "aosp".
 */
function fit(book: PlaybookFile, info: DeviceContext["info"] | undefined): number {
  const locale = Boolean(info && book.locale && sameLocale(book.locale, info.locale));
  const sdk = Boolean(info && book.sdkInt === info.sdkInt);
  if (book.model) {
    const isModel = info && same(book.model, info.model) && (!book.manufacturer || same(book.manufacturer, info.manufacturer));
    // After an update or in another language, the map of the same phone is still the best one there is. But one
    // that names no Android or language is better than one that names another.
    const points = (named: unknown, fits: boolean) => (fits ? 1 : named ? -1 : 0);
    return isModel ? 100 + 2 * points(book.locale, locale) + points(book.sdkInt, sdk) : -1;
  }
  if (book.locale && !locale) return -1;
  if (book.sdkInt !== undefined && !sdk) return -1;
  if (book.manufacturer && !same(book.manufacturer, info?.manufacturer)) return -1;
  const more = (locale ? 4 : 0) + (sdk ? 2 : 0) + (book.manufacturer ? 1 : 0);
  if (info && same(book.osSkin, info.osSkin)) return 10 + more;
  return same(book.osSkin, "aosp") ? more : -1;
}

export interface SettingGuide {
  /** The page that the phone can open by itself, or "". */
  openSetting: string;
  /** What to press from there. If no page can be opened, then from the main page of the settings. */
  steps: string[];
  /** The way from the main page, because opening a page can fail. */
  stepsFromRoot: string[];
  searchTerms: string[];
  control: SettingPath["control"];
  /** What is known about this setting right now. */
  diagnosis: string[];
}

/** Where to find a setting on this phone. Null if [topic] is not one of SETTING_TOPICS. */
export function resolveSettingGuide(topic: string, device?: DeviceContext, playbooks = PLAYBOOKS): SettingGuide | null {
  if (!isSettingTopic(topic)) return null;
  let best: SettingPath | undefined;
  let bestFit = -1;
  for (const book of playbooks) {
    const path = book.settings[topic];
    const fits = path ? fit(book, device?.info) : -1;
    if (fits > bestFit) [best, bestFit] = [path, fits];
  }
  if (!best) return null;

  const { preferredIntents, stepsFromIntent = {}, stepsFromRoot = [], searchTerms, control } = best;
  const openSetting = preferredIntents.find((key) => device?.availableSettings.includes(key)) ?? "";
  // Before Android 13 there is no page for all notifications, so the app opens the main page for that key.
  const opensMainPage = !openSetting || openSetting === "settings" || (openSetting === "notifications" && device!.info.sdkInt < 33);
  return {
    openSetting,
    steps: opensMainPage ? stepsFromRoot : (stepsFromIntent[openSetting] ?? []),
    stepsFromRoot,
    searchTerms,
    control,
    diagnosis: diagnoseSetting(topic, device?.state),
  };
}

const onOff = (on: boolean) => (on ? "on" : "off");

/** The phone sends 1.15 as 1.149999976158142. */
const scale = (value: number) => {
  const rounded = Math.round(value * 100) / 100;
  return Number.isInteger(rounded) ? rounded.toFixed(1) : String(rounded);
};

const level = (value: number, max: number | undefined) => (max === undefined ? String(value) : `${value}/${max}`);

const DAY_MS = 24 * 60 * 60_000;

function duration(ms: number): string {
  if (ms >= DAY_MS) return "never";
  return ms >= 60_000 && ms % 60_000 === 0 ? `${ms / 60_000} min` : `${Math.round(ms / 1000)}s`;
}

const freeSpace = (mb: number) => (mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb} MB`);

/** Android 17 reads its slider for the text out as "100%" at the normal size, and the model took that for the end of it. */
const NORMAL_IS_100 = '. A slider for the size can call this "100%", which is not its largest: go by its range';

/** Facts about one setting that explain a trouble with it, such as Do Not Disturb when the phone does not ring. */
export function diagnoseSetting(topic: string, state?: DeviceState): string[] {
  if (!state) return [];
  const s = state;
  const notes: string[] = [];
  const say = (known: unknown, note: () => string) => {
    if (known !== undefined && known !== null) notes.push(note());
  };
  const isAbout = (...topics: SettingTopic[]) => topics.includes(topic as SettingTopic);

  if (isAbout("ring_volume", "ringtone", "silent_or_vibrate", "dnd")) {
    if (s.dndOn) notes.push("Do Not Disturb is ON, which silences incoming calls. Tell them, and guide them to turn it off if they want the phone to ring");
    else say(s.dndOn, () => "Do Not Disturb is off");
    if (s.ringerMode === "silent") notes.push("The phone is on SILENT, so it does not ring");
    else if (s.ringerMode === "vibrate") notes.push("The phone is on VIBRATE, so it only shakes and does not ring");
    else say(s.ringerMode, () => "The phone is not on silent");
    if (s.dndOn && s.ringVolume === 0) notes.push("Until it is off, the phone says 0 for the ring volume, whatever they have set");
    else if (s.ringVolume === 0) notes.push("The ring volume is 0, so no ringing can be heard");
    else say(s.ringVolume, () => `The ring volume is ${level(s.ringVolume!, s.ringVolumeMax)}`);
    if (s.airplaneMode) notes.push("Airplane mode is ON, so nobody can call them");
  }
  if (isAbout("ringtone", "ring_volume")) say(s.ringtoneTitle, () => `The ringtone is "${s.ringtoneTitle}"`);
  if (isAbout("media_volume")) {
    say(s.mediaVolume, () => `The media volume is ${level(s.mediaVolume!, s.mediaVolumeMax)}`);
    if (s.mediaRaisedByMadad) {
      notes.push("Media volume was temporarily raised by Madad to be heard, so the current number is not their usual setting");
    }
  }
  if (isAbout("alarm_volume", "alarms")) {
    if (s.alarmVolume === 0) notes.push("The alarm volume is 0, so no alarm can be heard");
    else say(s.alarmVolume, () => `The alarm volume is ${level(s.alarmVolume!, s.alarmVolumeMax)}`);
  }
  if (isAbout("font_size")) {
    say(s.fontScale, () => `fontScale is ${scale(s.fontScale)}, and 1.0 is the normal size of the text${NORMAL_IS_100}`);
    if (Math.round(s.fontScale * 100) >= 130) {
      notes.push("The text is large already. If they want it even bigger, Display size or Magnification may help");
    }
  }
  if (isAbout("display_size")) say(s.densityScale, () => `densityScale is ${scale(s.densityScale)}, and 1.0 is the normal size of everything${NORMAL_IS_100}`);
  if (isAbout("brightness", "auto_brightness")) {
    say(s.autoBrightness, () => `Auto brightness is ${onOff(s.autoBrightness!)}${s.autoBrightness ? ", so the phone changes the brightness by itself" : ""}`);
    say(s.brightness, () => `brightness is ${s.brightness}. This is not the percentage on the screen`);
    if (s.batterySaver) notes.push("Battery saver is ON, which can make the screen darker");
  }
  if (isAbout("screen_timeout")) say(s.screenTimeoutMs, () => `The screen turns off after: ${duration(s.screenTimeoutMs!)}`);
  if (isAbout("dark_mode")) say(s.darkMode, () => `Dark mode is ${onOff(s.darkMode)}`);
  if (isAbout("wifi")) say(s.wifiEnabled, () => `Wi-Fi is ${onOff(s.wifiEnabled!)}`);
  if (isAbout("bluetooth")) say(s.bluetoothEnabled, () => `Bluetooth is ${onOff(s.bluetoothEnabled!)}`);
  if (isAbout("airplane_mode")) say(s.airplaneMode, () => `Airplane mode is ${onOff(s.airplaneMode!)}`);
  else if (isAbout("wifi", "bluetooth", "mobile_data", "hotspot") && s.airplaneMode) {
    notes.push("Airplane mode is ON, which turns off the connections of the phone");
  }
  if (isAbout("battery_saver")) say(s.batterySaver, () => `Battery saver is ${onOff(s.batterySaver!)}`);
  if (isAbout("storage")) say(s.freeStorageMb, () => `Free storage: ${freeSpace(s.freeStorageMb!)}`);
  return notes;
}

/** The phone's state in one line. What it does not say is left out. */
export function describeState(state: DeviceState): string {
  const s = state;
  const has = <T>(value: T | null | undefined, text: (value: T) => string) => (value === undefined || value === null ? "" : text(value));
  return [
    has(s.fontScale, (size) => `text size ${scale(size)}`),
    has(s.densityScale, (size) => `display size ${scale(size)}`),
    has(s.autoBrightness, (on) => `auto brightness ${onOff(on)}`),
    has(s.screenTimeoutMs, (ms) => `screen turns off after ${duration(ms)}`),
    has(s.ringerMode, (mode) => `ringer ${mode}`),
    has(s.dndOn, (on) => `Do Not Disturb ${onOff(on)}`),
    has(s.ringVolume, (volume) => (s.dndOn && volume === 0 ? "" : `ring volume ${level(volume, s.ringVolumeMax)}`)),
    has(s.mediaVolume, (volume) => `media volume ${level(volume, s.mediaVolumeMax)}${s.mediaRaisedByMadad ? " (raised by you, to be heard)" : ""}`),
    has(s.alarmVolume, (volume) => `alarm volume ${level(volume, s.alarmVolumeMax)}`),
    has(s.wifiEnabled, (on) => `Wi-Fi ${onOff(on)}`),
    has(s.bluetoothEnabled, (on) => `Bluetooth ${onOff(on)}`),
    has(s.airplaneMode, (on) => `airplane mode ${onOff(on)}`),
    has(s.batterySaver, (on) => `battery saver ${onOff(on)}`),
    has(s.darkMode, (on) => `dark mode ${onOff(on)}`),
  ].filter(Boolean).join(", ");
}

/** Less than this is only the light in the room, while the phone chooses the brightness itself. */
const BRIGHTNESS_DRIFT = 10;

/** What somebody changed between two states of the phone. What moves by itself is left out. */
export function describeStateChanges(before?: DeviceState, after?: DeviceState): string[] {
  if (!before || !after) return [];
  const changes: string[] = [];
  /** Something that the phone does not say is not a change. */
  const compare = <K extends keyof DeviceState>(
    key: K,
    text: (value: NonNullable<DeviceState[K]>, state: DeviceState) => string = String,
    note = "",
  ) => {
    const was = before[key] as NonNullable<DeviceState[K]> | null | undefined;
    const is = after[key] as NonNullable<DeviceState[K]> | null | undefined;
    if (was === undefined || was === null || is === undefined || is === null) return;
    const [from, to] = [text(was, before), text(is, after)];
    if (from !== to) changes.push(`${key} changed from ${from} to ${to}${note}`);
  };
  const seconds = (ms: number) => (ms >= DAY_MS ? "never" : `${Math.round(ms / 1000)}s`);

  compare("fontScale", scale);
  compare("densityScale", scale);
  const drift = after.autoBrightness === true && Math.abs((after.brightness ?? 0) - (before.brightness ?? 0)) < BRIGHTNESS_DRIFT;
  if (!drift) compare("brightness", String, after.autoBrightness ? " (auto brightness is on, so it may have moved by itself)" : "");
  compare("autoBrightness", onOff);
  compare("screenTimeoutMs", seconds);
  compare("ringerMode");
  compare("ringVolume", (value, state) => level(value, state.ringVolumeMax));
  if (!after.mediaRaisedByMadad && after.mediaVolume !== undefined) {
    // The first number was Madad's own then, so it says nothing about what they had.
    if (!before.mediaRaisedByMadad) compare("mediaVolume", (value, state) => level(value, state.mediaVolumeMax));
    else if (before.mediaVolume !== after.mediaVolume) changes.push(`mediaVolume is now ${level(after.mediaVolume, after.mediaVolumeMax)}, as they set it`);
  }
  compare("alarmVolume", (value, state) => level(value, state.alarmVolumeMax));
  for (const key of ["dndOn", "airplaneMode", "wifiEnabled", "bluetoothEnabled", "batterySaver", "darkMode"] as const) compare(key, onOff);
  // No title means that no ringtone is set.
  const [was, is] = [before.ringtoneTitle || "none", after.ringtoneTitle || "none"];
  if (was !== is) changes.push(`ringtoneTitle changed from ${was} to ${is}`);
  return changes;
}

/** Without case, signs and the dots under Hindi letters. */
const plain = (text: string) =>
  withoutDots(text).toLowerCase().replace(/[\u200c\u200d]/g, "").replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();

/**
 * Apps that do the same but are called differently by each brand. Each line is one kind of app, and each list in it
 * is one name with its spellings. Package names are never in here: only an app that the phone has can be the answer.
 */
const KINDS_OF_APPS = [
  [["Gallery", "गैलरी", "गैलेरी", "गेलरी"], ["Photos", "Photo", "फ़ोटो", "फ़ोटोज़", "फोटोस", "तस्वीर", "तस्वीरें"], ["Albums", "Album", "एल्बम"]],
  [["Clock", "घड़ी", "क्लॉक"], ["Alarm", "Alarms", "Alarm Clock", "Alarm & Clock", "अलार्म", "अलार्म घड़ी"]],
  [["Camera", "कैमरा", "कैमरे", "केमरा"]],
  [["YouTube", "You Tube", "यूट्यूब", "यू ट्यूब", "युट्यूब"]],
  [["YouTube Music", "YT Music", "यूट्यूब म्यूजिक", "यूट्यूब म्यूज़िक", "युट्यूब म्यूजिक", "वाईटी म्यूजिक", "वाइटी म्यूजिक"]],
  [["Spotify", "स्पॉटिफाई", "स्पॉटिफ़ाई", "स्पोटिफाई", "स्पोटिफ़ाई"]],
  [["Instagram", "Insta", "इंस्टाग्राम", "इंस्टा"]],
  [["X", "Twitter", "ट्विटर", "एक्स"]],
  [["Phone", "फ़ोन"], ["Dialer", "Dialler", "डायलर"]],
  [["Messages", "Message", "मैसेज", "मैसेजेस", "मेसेज", "संदेश"], ["Messaging"], ["SMS", "एसएमएस"]],
  [["Contacts", "कॉन्टैक्ट", "कॉन्टैक्ट्स", "संपर्क"]],
  [["Calculator", "कैलकुलेटर", "कैल्कुलेटर"]],
  [["Calendar", "कैलेंडर", "कैलेण्डर"]],
  [["Settings", "Setting", "सेटिंग", "सेटिंग्स", "सेटिंग्ज़"]],
  [["WhatsApp", "Whats App", "व्हाट्सएप", "व्हाट्सऐप", "व्हाट्सअप", "वॉट्सऐप", "वॉट्सएप", "वाट्सएप", "वाट्सऐप"]],
  [["Facebook", "फ़ेसबुक"]],
  [["Chrome", "क्रोम"]],
  [["Maps", "Map", "मैप", "मैप्स", "नक्शा"]],
  [["Play Store", "प्ले स्टोर"]],
  [["Files", "फ़ाइल", "फ़ाइल्स"], ["File Manager", "फ़ाइल मैनेजर"], ["My Files"]],
  [["Voice Recorder", "वॉइस रिकॉर्डर"], ["Recorder", "रिकॉर्डर"], ["Sound Recorder"]],
  [["Radio", "रेडियो"], ["FM Radio", "एफ़एम रेडियो"]],
].map((kind) => kind.map((name) => name.map(plain)));

/** Words around a name that do not tell two apps apart, such as in "Google Photos" and "यूट्यूब ऐप". */
const AROUND_A_NAME = new Set(["google", "samsung", "mi", "app", "apps", "application", "गूगल", "सैमसंग", "ऐप", "एप", "ऐप्प", "वाला", "वाली"].map(plain));

/**
 * The package name of the app they mean, or "". The model only gives a name, and this finds it among the apps that
 * the phone has. When two fit equally well it finds nothing, and the usual steps go on.
 */
export function matchInstalledApp(spokenApp: string, installedApps: DeviceContext["installedApps"]): string {
  const bare = (name: string) => {
    const words = plain(name).split(" ");
    return words.filter((word) => !AROUND_A_NAME.has(word)).join(" ") || words.join(" ");
  };
  // The "a" that Hindi adds after two last consonants, as in कृष्ण, is not in an English name.
  const soundOfAll = (name: string) => bare(name).split(" ").map((word) => soundOf(word).replace(/a$/, "")).join("");
  const said = bare(spokenApp);
  if (!said) return "";
  const kinds = KINDS_OF_APPS.filter((kind) => kind.flat().includes(said));
  const spellings = kinds.flatMap((kind) => kind.filter((name) => name.includes(said))).flat();
  const sound = soundOfAll(spokenApp);

  // From the surest to the least sure. The first way that finds anything decides.
  const ways: ((name: string) => boolean)[] = [
    (name) => plain(name) === plain(spokenApp),
    (name) => bare(name) === said,
    (name) => spellings.includes(bare(name)),
    // A name that is written in the other script, such as "फ्लिपकार्ट". Very short ones sound like too many others.
    (name) => sound.length >= 4 && soundOfAll(name) === sound,
    (name) => kinds.some((kind) => kind.flat().includes(bare(name))),
  ];
  for (const fits of ways) {
    const found = new Set(installedApps.filter(({ name }) => fits(name)).map(({ app }) => app));
    if (found.size) return found.size === 1 ? [...found][0]! : "";
  }
  return "";
}
