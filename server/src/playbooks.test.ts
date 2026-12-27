import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import {
  describeState, describeStateChanges, diagnoseSetting, loadPlaybooks, matchInstalledApp, type PlaybookFile, resolveSettingGuide, SETTING_TOPICS, type SettingPath,
} from "./playbooks.ts";
import type { DeviceContext, DeviceInfo, DeviceState } from "./protocol.ts";

const SKINS = ["aosp", "oneui", "hyperos_or_miui", "coloros", "funtouch", "nothingos"];

/** Every key of SettingDestination, read from the app itself, so that the two cannot drift apart. */
const KEYS = [...readFileSync(`${import.meta.dir}/../../android/app/src/main/java/com/madad/app/DeviceContext.kt`, "utf8")
  .matchAll(/^    [A-Z_]+\("([a-z_]+)", /gm)].map(([, key]) => key!);

const phone = (info: Partial<DeviceInfo> = {}, more: Partial<DeviceContext> = {}): DeviceContext => ({
  info: { manufacturer: "samsung", brand: "samsung", model: "SM-A546E", sdkInt: 34, androidVersion: "14", locale: "en-IN", osSkin: "oneui", ...info },
  availableSettings: KEYS, installedApps: [], ...more,
});
const state = (changes: Partial<DeviceState> = {}): DeviceState => ({
  fontScale: 1, densityScale: 1, brightness: 100, autoBrightness: false, screenTimeoutMs: 30_000, ringerMode: "normal", ringVolume: 5, ringVolumeMax: 7,
  mediaVolume: 6, mediaVolumeMax: 15, dndOn: false, wifiEnabled: true, darkMode: false, freeStorageMb: 5000, ringtoneTitle: "Homecoming", ...changes,
});

// Which playbook is used.

const path = (name: string): SettingPath => ({ preferredIntents: ["display"], stepsFromIntent: { display: [name] }, stepsFromRoot: ["Display", name], searchTerms: [name], control: "slider" });
const book = (name: string, fits: Omit<PlaybookFile, "settings">): PlaybookFile => ({ ...fits, settings: { font_size: path(name) } });

const model = { osSkin: "oneui", manufacturer: "Samsung", model: "SM-A546E" };
const BOOKS = [
  book("any phone", { osSkin: "aosp" }),
  book("One UI", { osSkin: "oneui" }),
  book("One UI in Hindi", { osSkin: "oneui", locale: "hi-IN" }),
  book("this model", model),
  book("this model with Android 14 in Hindi", { ...model, sdkInt: 34, locale: "hi-IN" }),
  book("another model", { ...model, model: "SM-S921B", sdkInt: 34, locale: "hi-IN" }),
];

test.each([
  ["this model with Android 14 in Hindi", { locale: "hi-IN" }],
  ["this model", { locale: "en-IN", sdkInt: 33 }],
  ["One UI in Hindi", { model: "SM-M145F", locale: "hi-IN" }],
  ["One UI", { model: "SM-M145F" }],
  ["any phone", { manufacturer: "motorola", model: "moto g54", osSkin: "aosp" }],
  ["any phone", { manufacturer: "vivo", model: "V2322", osSkin: "funtouch" }],
])("uses the playbook for %s", (name, info) => {
  for (const books of [BOOKS, BOOKS.toReversed()]) {
    expect(resolveSettingGuide("font_size", phone(info), books)?.steps).toEqual([name]);
  }
});

test("still uses the map of a model after an update, before the one of its brand", () => {
  const books = [BOOKS[1]!, BOOKS[4]!];
  expect(resolveSettingGuide("font_size", phone({ sdkInt: 35, locale: "en-IN" }), books)?.steps).toEqual(["this model with Android 14 in Hindi"]);
});

test("without a phone, the usual way from the main page is given and nothing is opened", () => {
  expect(resolveSettingGuide("font_size", undefined, BOOKS)).toMatchObject({ openSetting: "", steps: ["Display", "any phone"], diagnosis: [] });
  expect(resolveSettingGuide("screen_lock", phone())).toBeNull();
});

let folder = "";
beforeAll(() => {
  folder = mkdtempSync(`${tmpdir()}/playbooks-`);
  mkdirSync(`${folder}/crawled`);
  writeFileSync(`${folder}/base.json`, JSON.stringify([BOOKS[0], BOOKS[1]]));
});
afterAll(() => rmSync(folder, { recursive: true }));

test("a crawled phone wins over base.json, and a broken file does not stop the server", () => {
  writeFileSync(`${folder}/crawled/a546e.json`, JSON.stringify(BOOKS[3]));
  writeFileSync(`${folder}/crawled/again.json`, JSON.stringify([book("crawled One UI", { osSkin: "oneui" })]));
  writeFileSync(`${folder}/crawled/broken.json`, "{");
  writeFileSync(`${folder}/crawled/wrong.json`, JSON.stringify({ osSkin: "oneui", settings: { font_size: { control: "slider" } } }));
  const log = console.error;
  const complaints: string[] = [];
  console.error = (text: string) => complaints.push(text);
  const books = loadPlaybooks(folder);
  console.error = log;
  expect(complaints).toHaveLength(2);
  expect(resolveSettingGuide("font_size", phone(), books)?.steps).toEqual(["this model"]);
  expect(resolveSettingGuide("font_size", phone({ model: "SM-M145F" }), books)?.steps).toEqual(["crawled One UI"]);
});

test("a missing base.json is not overlooked", () => {
  expect(() => loadPlaybooks(`${folder}/crawled`)).toThrow();
});

// What is in base.json.

test("base.json has every topic for every brand, and opens only pages that the app knows", () => {
  expect(KEYS.length).toBeGreaterThan(20);
  const base = loadPlaybooks();
  for (const osSkin of SKINS) {
    const settings = base.find((one) => one.osSkin === osSkin && !one.model)!.settings;
    expect(Object.keys(settings).sort()).toEqual([...SETTING_TOPICS].sort());
    for (const { preferredIntents, stepsFromIntent = {}, searchTerms } of Object.values(settings) as SettingPath[]) {
      expect(KEYS).toEqual(expect.arrayContaining(preferredIntents));
      expect(preferredIntents).toEqual(expect.arrayContaining(Object.keys(stepsFromIntent)));
      expect(searchTerms.length).toBeGreaterThan(0);
    }
  }
});

test.each(SKINS)("knows the way to the common settings on %s", (osSkin) => {
  for (const topic of ["font_size", "brightness", "ringtone", "wifi", "hotspot", "language"]) {
    const guide = resolveSettingGuide(topic, phone({ osSkin, model: "" }))!;
    expect(KEYS).toContain(guide.openSetting);
    expect(guide.steps.length).toBeGreaterThan(topic === "language" ? -1 : 0);
    expect(guide.stepsFromRoot.length).toBeGreaterThan(0);
  }
});

test("opens the first page that the phone has, and gives the steps from there", () => {
  const guide = (availableSettings: string[], sdkInt = 34) => resolveSettingGuide("ring_volume", phone({ sdkInt }, { availableSettings }))!;
  expect(guide(["volume_panel", "sound"])).toMatchObject({ openSetting: "sound", steps: ["Volume", "Ringtone"] });
  expect(guide(["volume_panel"])).toMatchObject({ openSetting: "volume_panel", steps: ["Ringtone"] });
  expect(guide([])).toMatchObject({ openSetting: "", steps: ["Sounds and vibration", "Volume", "Ringtone"] });
});

test("before Android 13, the page for notifications is only the main page", () => {
  const steps = (sdkInt: number) => resolveSettingGuide("notifications", phone({ sdkInt }))!.steps;
  expect(steps(31)).toEqual(["Notifications", "App notifications"]);
  expect(steps(34)).toEqual([]);
});

// How the phone is set.

test.each(["ring_volume", "ringtone", "silent_or_vibrate", "dnd"])("%s: says that Do Not Disturb keeps the phone quiet", (topic) => {
  expect(diagnoseSetting(topic, state({ dndOn: true })).join()).toContain("Do Not Disturb is ON");
  expect(resolveSettingGuide(topic, phone({}, { state: state({ dndOn: true }) }))!.diagnosis.join()).toContain("Do Not Disturb is ON");
  expect(diagnoseSetting(topic, state()).join()).not.toContain("is ON");
});

test("does not take the volume that Do Not Disturb hides for a volume of 0", () => {
  const quiet = state({ dndOn: true, ringVolume: 0 });
  expect(diagnoseSetting("ring_volume", quiet).join()).toContain("whatever they have set");
  expect(diagnoseSetting("ring_volume", quiet).join()).not.toContain("no ringing can be heard");
  expect(describeState(quiet)).not.toContain("ring volume");
  expect(describeState(state({ ringVolume: 0 }))).toContain("ring volume 0/7");
});

test.each([
  ["ring_volume", { ringerMode: "silent" }, "SILENT"],
  ["silent_or_vibrate", { ringerMode: "vibrate" }, "VIBRATE"],
  ["ring_volume", { ringVolume: 0 }, "The ring volume is 0"],
  ["ring_volume", { airplaneMode: true }, "nobody can call"],
  ["ringtone", {}, "Homecoming"],
  ["media_volume", { mediaRaisedByMadad: true }, "temporarily raised by Madad"],
  ["font_size", { fontScale: 1.2999999523162842 }, "Display size or Magnification"],
  ["font_size", { fontScale: 1.149999976158142 }, "fontScale is 1.15,"],
  ["brightness", { autoBrightness: true }, "Auto brightness is on"],
  ["brightness", {}, "Auto brightness is off"],
  ["screen_timeout", {}, "30s"],
  ["screen_timeout", { screenTimeoutMs: 120_000 }, "2 min"],
  ["screen_timeout", { screenTimeoutMs: 2147483647 }, "never"],
  ["wifi", { wifiEnabled: false }, "Wi-Fi is off"],
  ["wifi", { airplaneMode: true }, "Airplane mode is ON"],
  ["battery_saver", { batterySaver: true }, "Battery saver is on"],
  ["dark_mode", { darkMode: true }, "Dark mode is on"],
  ["storage", { freeStorageMb: 300 }, "300 MB"],
] as [string, Partial<DeviceState>, string][])("%s with %o: %s", (topic, changes, note) => {
  expect(diagnoseSetting(topic, state(changes)).join(". ")).toContain(note);
});

test("says nothing about what it does not know", () => {
  expect(diagnoseSetting("font_size", undefined)).toEqual([]);
  expect(diagnoseSetting("something", state())).toEqual([]);
  expect(diagnoseSetting("media_volume", state()).join()).not.toContain("Madad");
  expect(diagnoseSetting("font_size", state()).join()).not.toContain("Magnification");
  const { wifiEnabled: _, ...silent } = state();
  expect(diagnoseSetting("wifi", silent)).toEqual([]);
});

test.each([
  [{ fontScale: 1.149999976158142 }, "fontScale changed from 1.0 to 1.15"],
  [{ ringVolume: 0 }, "ringVolume changed from 5/7 to 0/7"],
  [{ ringerMode: "silent" }, "ringerMode changed from normal to silent"],
  [{ wifiEnabled: false }, "wifiEnabled changed from on to off"],
  [{ dndOn: true }, "dndOn changed from off to on"],
  [{ screenTimeoutMs: 120_000 }, "screenTimeoutMs changed from 30s to 120s"],
  [{ ringtoneTitle: "Over the Horizon" }, "ringtoneTitle changed from Homecoming to Over the Horizon"],
  [{ ringtoneTitle: undefined }, "ringtoneTitle changed from Homecoming to none"],
  [{ brightness: 180 }, "brightness changed from 100 to 180"],
  [{ mediaVolume: 12 }, "mediaVolume changed from 6/15 to 12/15"],
] as [Partial<DeviceState>, string][])("after %o: %s", (changes, text) => {
  expect(describeStateChanges(state(), state(changes))).toEqual([text]);
});

test("leaves out what moves by itself", () => {
  expect(describeStateChanges(state(), state({ freeStorageMb: 10 }))).toEqual([]);
  expect(describeStateChanges(state(), state({ mediaVolume: 8, mediaRaisedByMadad: true }))).toEqual([]);
  const auto = (brightness: number) => state({ brightness, autoBrightness: true });
  expect(describeStateChanges(auto(100), auto(109))).toEqual([]);
  expect(describeStateChanges(auto(100), auto(200)).join()).toContain("may have moved by itself");
  expect(describeStateChanges(state({ fontScale: 1.15 }), state({ fontScale: 1.149999976158142 }))).toEqual([]);
  expect(describeStateChanges(undefined, state())).toEqual([]);
  expect(describeStateChanges(state(), undefined)).toEqual([]);
  expect(describeStateChanges(state({ wifiEnabled: undefined }), state())).toEqual([]);
});

test("does not take Madad's own volume for theirs", () => {
  const raised = state({ mediaVolume: 8, mediaRaisedByMadad: true });
  expect(describeStateChanges(raised, state({ mediaVolume: 12 }))).toEqual(["mediaVolume is now 12/15, as they set it"]);
});

// Which app they mean.

const apps = (...names: string[]) => names.map((name) => ({ name, app: `app.${name}` }));
const APPS = apps("Clock", "Camera", "Gallery", "Google Photos", "YouTube", "YouTube Music", "Phone", "Messages", "Calculator", "Calendar", "Settings", "Flipkart", "WhatsApp", "WhatsApp Business");

test.each([
  ["Gallery", "Gallery"], ["गैलरी", "Gallery"], ["Photos", "Google Photos"], ["फ़ोटो", "Google Photos"], ["फोटो", "Google Photos"],
  ["घड़ी", "Clock"], ["अलार्म", "Clock"], ["clock", "Clock"], ["कैमरा", "Camera"], ["Camera app", "Camera"],
  ["यूट्यूब", "YouTube"], ["youtube", "YouTube"], ["फ़ोन", "Phone"], ["Dialer", "Phone"], ["मैसेज", "Messages"],
  ["कैलकुलेटर", "Calculator"], ["कैलेंडर", "Calendar"], ["सेटिंग्स", "Settings"], ["फ्लिपकार्ट", "Flipkart"], ["व्हाट्सएप", "WhatsApp"],
])("%s is the app %s", (said, name) => {
  expect(matchInstalledApp(said, APPS)).toBe(`app.${name}`);
});

test("finds an app under the name that this brand gives it, in the language of the phone", () => {
  expect(matchInstalledApp("Photos", apps("Gallery", "Camera"))).toBe("app.Gallery");
  expect(matchInstalledApp("Gallery", apps("Albums"))).toBe("app.Albums");
  expect(matchInstalledApp("Clock", apps("घड़ी"))).toBe("app.घड़ी");
});

test("matches Spotify, YouTube Music (including YT Music), Instagram, and WhatsApp in English and Hindi", () => {
  const four = [
    { app: "com.spotify.music", name: "Spotify" },
    { app: "com.google.android.apps.youtube.music", name: "YT Music" },
    { app: "com.google.android.youtube", name: "YouTube" },
    { app: "com.instagram.android", name: "Instagram" },
    { app: "com.whatsapp", name: "WhatsApp" },
    { app: "com.twitter.android", name: "X" },
  ];
  for (const [said, expected] of [
    ["Spotify", "com.spotify.music"],
    ["स्पॉटिफ़ाई", "com.spotify.music"],
    ["स्पॉटिफाई", "com.spotify.music"],
    ["YouTube Music", "com.google.android.apps.youtube.music"],
    ["YT Music", "com.google.android.apps.youtube.music"],
    ["यूट्यूब म्यूज़िक", "com.google.android.apps.youtube.music"],
    ["YouTube", "com.google.android.youtube"],
    ["Instagram", "com.instagram.android"],
    ["Insta", "com.instagram.android"],
    ["इंस्टाग्राम", "com.instagram.android"],
    ["इंस्टा", "com.instagram.android"],
    ["WhatsApp", "com.whatsapp"],
    ["Twitter", "com.twitter.android"],
    ["ट्विटर", "com.twitter.android"],
    ["X", "com.twitter.android"],
    ["एक्स", "com.twitter.android"],
  ] as const) {
    expect(matchInstalledApp(said, four)).toBe(expected);
  }
});

test.each([
  ["an app that is not there", "Spotify", APPS],
  ["a part of a name", "Music", APPS],
  ["nothing", "", APPS],
  ["only the word app", "ऐप", APPS],
  ["two that fit equally", "Photos", apps("Gallery", "Albums")],
  ["two with the same name", "Messages", [{ name: "Messages", app: "a" }, { name: "Messages", app: "b" }]],
  ["a package name, which only a model would make up", "app.Clock.fake", APPS],
])("does not guess for %s", (_, said, installed) => {
  expect(matchInstalledApp(said, installed)).toBe("");
});
