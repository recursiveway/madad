import { expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { loadPlaybooks, resolveSettingGuide, SETTING_TOPICS } from "../src/playbooks.ts";
import type { DeviceContext } from "../src/protocol.ts";
import {
  centerOf, changedSettings, chooseDevice, crawl, DESTINATIONS, fileNameOf, format, type Found, type Info, isDangerous, mapTopics, namesOf, parseDump,
  Phone, type Place, readScreen, resultsOf, skinOf, splitBreadcrumb, toPlaybook, whereToSwipe, whyNotTap,
} from "./crawl-settings.ts";

const KOTLIN = readFileSync(`${import.meta.dir}/../../android/app/src/main/java/com/madad/app/DeviceContext.kt`, "utf8");
const base = loadPlaybooks().filter(({ model }) => !model);

// --- Screens as uiautomator writes them ---

const escaped = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
type Look = { id?: string; desc?: string; app?: string; on?: string };
/** [on] has the names of what is true, such as "clickable". */
const node = (type: string, text: string, box: number[], { id = "", desc = "", app = "com.android.settings", on = "" }: Look = {}, ...inside: string[]) => {
  const is = (name: string) => `${name}="${on.split(" ").includes(name)}"`;
  return `<node index="0" text="${escaped(text)}" resource-id="${id}" class="android.widget.${type}" package="${app}" content-desc="${escaped(desc)}" ` +
    `${is("checkable")} ${is("clickable")} enabled="${!on.includes("disabled")}" ${is("focused")} ${is("scrollable")} bounds="[${box[0]},${box[1]}][${box[2]},${box[3]}]">${inside.join("")}</node>`;
};
const page = (title: string, rows: string[], app?: string) =>
  `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">${node("FrameLayout", "", [0, 0, 1080, 2400], { app },
    node("FrameLayout", "", [0, 100, 1080, 280], { app, id: "com.android.settings:id/collapsing_toolbar", desc: title }),
    node("RecyclerView", "", [0, 280, 1080, 2340], { app, on: "scrollable" }, ...rows))}</hierarchy>`;

/** The nth row of a list. */
const at = (n: number) => [0, 300 + n * 200, 1080, 480 + n * 200];
const menu = (n: number, title: string, summary = "", look: Look = {}) =>
  node("LinearLayout", "", at(n), { on: "clickable", ...look },
    node("TextView", title, [84, 320 + n * 200, 600, 380 + n * 200], { id: "android:id/title", app: look.app }),
    summary && node("TextView", summary, [84, 390 + n * 200, 600, 440 + n * 200], { id: "android:id/summary", app: look.app }));
const switchRow = (n: number, title: string) =>
  node("LinearLayout", "", at(n), { on: "clickable" }, node("TextView", title, [84, 320 + n * 200, 600, 380 + n * 200]), node("Switch", "", [860, 320 + n * 200, 1000, 440 + n * 200], { desc: title, on: "checkable" }));
/** As on Android 17: the slider itself is missing, and only its frame is there. */
const sliderRow = (n: number, title: string) =>
  node("LinearLayout", "", at(n), {}, node("RelativeLayout", "", at(n), {},
    node("TextView", title, [84, 320 + n * 200, 600, 380 + n * 200]), node("LinearLayout", "", [84, 390 + n * 200, 996, 470 + n * 200], { id: "com.android.settings:id/slider_frame" },
      node("Button", "", [84, 390 + n * 200, 210, 470 + n * 200], { desc: `Increase ${title}`, on: "clickable" }))));

const screenOf = (title: string, ...rows: string[]) => readScreen(page(title, rows));
const inSettings = (app: string) => app === "com.android.settings";
const kinds = (screen: ReturnType<typeof readScreen>) => Object.fromEntries(screen.rows.map(({ title, kind }) => [title, kind]));

// --- Reading a dump ---

test("reads the nodes, with both kinds of quotes and all kinds of signs", () => {
  // The second node is as Android wrote it for a text with quotes in it.
  const [root] = parseDump(`<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">
    <node NAF="true" text="Display &amp; touch &gt; Text&#8209;size&#x21;" resource-id="android:id/title" class="android.widget.TextView" package="com.android.settings" content-desc="" checkable="false" clickable="true" enabled="true" scrollable="false" bounds="[84,1529][423,1586]">
      <node text='Search Support for "Hotspot" > all' resource-id="" class="android.view.View" package="com.android.settings" content-desc="It's" checkable="true" clickable="false" enabled="false" scrollable="true" bounds="[-10,0][31,20]" /></node></hierarchy>`);
  expect(root).toMatchObject({ text: "Display & touch > Text‑size!", type: "TextView", id: "title", clickable: true, checkable: false, enabled: true, box: [84, 1529, 423, 1586] });
  expect(centerOf(root!)).toEqual({ x: 254, y: 1558 });
  expect(root!.children).toHaveLength(1);
  expect(root!.children[0]).toMatchObject({ text: 'Search Support for "Hotspot" > all', desc: "It's", checkable: true, enabled: false, scrollable: true, parent: root });
});

test("knows a row that opens a page from a switch and a slider", () => {
  const screen = screenOf("Display & touch",
    menu(0, "Display size & text", "Font size, bold text"), switchRow(1, "Dark theme"), sliderRow(2, "Font size"),
    node("LinearLayout", "", at(3), {}, node("TextView", "Volume", [84, 900, 300, 950]), node("SeekBar", "", [84, 960, 996, 1000])),
    node("CheckedTextView", "30 seconds", at(4), { on: "clickable checkable" }),
    node("ImageButton", "", [0, 100, 100, 200], { desc: "Navigate up", on: "clickable" }));
  expect(screen).toMatchObject({ app: "com.android.settings", title: "Display & touch" });
  expect(kinds(screen)).toEqual({ "Display size & text": "submenu", "Dark theme": "switch", "Font size": "slider", Volume: "slider", "30 seconds": "switch", "Navigate up": "button" });
  expect(screen.rows[0]!.details).toEqual(["Font size, bold text"]);
});

test.each([
  ["Display > Display size and text", ["Display", "Display size and text"]],
  ["Display & brightness › Text size", ["Display & brightness", "Text size"]],
  ["Settings → Sound → Ringtone", ["Sound", "Ringtone"]],
  ["Additional settings/Date & time", ["Additional settings", "Date & time"]],
  ["Network & internet > Wi-Fi/Bluetooth", ["Network & internet", "Wi-Fi/Bluetooth"]],
  ["Display", ["Display"]], ["", []],
])("the way in %p", (text, names) => {
  expect(splitBreadcrumb(text)).toEqual(names);
});

test("reads the results of a search, but not its heading or its button", () => {
  const screen = screenOf("",
    node("TextView", "Display & touch", [63, 290, 316, 299]),
    menu(0, "Font size", "Display & touch > Display size & text"), menu(1, "Storage", "Storage"),
    node("ImageButton", "", [933, 153, 1080, 300], { desc: "Clear text", on: "clickable" }));
  expect(resultsOf(screen)).toEqual([{ title: "Font size", pages: ["Display & touch", "Display size & text"] }, { title: "Storage", pages: ["Storage"] }]);
});

// --- What may be pressed ---

test.each([
  "Screen lock", "Lock screen", "Factory data reset", "Passwords", "Passwords & passkeys", "Reset options", "Erase all data", "Fingerprint", "Face unlock", "SIMs", "eSIM",
  "Security & privacy", "Developer options", "Accounts and backup", "Google", "Emergency SOS", "System update", "Restart", "Uninstall", "Clear storage", "Text-to-speech output",
  "फ़ैक्ट्री रीसेट", "सभी डेटा मिटाएं", "स्क्रीन लॉक", "पिन", "पासवर्ड और पासकी", "पैटर्न", "फ़िंगरप्रिंट", "सुरक्षा और निजता", "टेक्स्ट को बोली में बदलने का आउटपुट",
])("never presses %s", (title) => {
  expect(isDangerous(title)).toBe(true);
  const screen = screenOf("System", menu(0, title));
  expect(whyNotTap(screen.rows[0]!, screen, inSettings)).toContain("dangerous");
});

test.each([
  "Display", "Font size and style", "Sound & vibration", "Display size & text", "Screen timeout", "Phone ringtone", "Hotspot & tethering", "Magnification",
  "डिसप्ले का साइज़ और टेक्स्ट", "रिंगटोन", "हॉटस्पॉट और टेदरिंग",
])("may press %s", (title) => {
  const screen = screenOf("Display", menu(0, title));
  expect(whyNotTap(screen.rows[0]!, screen, inSettings)).toBe("");
});

test("never presses what can change something, or what it cannot be sure about", () => {
  const why = (title: string, row: string, ...more: string[]) => {
    const screen = screenOf(title, row, ...more);
    return whyNotTap(screen.rows[0]!, screen, inSettings);
  };
  expect(why("Display", switchRow(0, "Bold text"))).toContain("switch");
  expect(why("Display", sliderRow(0, "Font size"))).toContain("slider");
  expect(why("Display", node("Button", "Increase font size", at(0), { on: "clickable" }))).toContain("button");
  expect(why("Display", menu(0, "Font size", "", { on: "clickable disabled" }))).toContain("switched off");
  expect(why("Display", menu(0, "Font size", "Needs your PIN"))).toContain("dangerous");
  expect(why("Developer options", menu(0, "Font size"))).toContain("dangerous");
  expect(why("Display", menu(0, "Font size", "", { app: "com.android.vending", on: "clickable" }))).toContain("not in the settings");
  // Something else lies over the row, exactly where the finger would go.
  expect(why("Display", menu(0, "Font size"), node("SeekBar", "", [500, 350, 600, 420]))).toContain("same place");
  const elsewhere = readScreen(page("Display", [menu(0, "Font size", "", { app: "com.whatsapp", on: "clickable" })], "com.whatsapp"));
  expect(whyNotTap(elsewhere.rows[0]!, elsewhere, inSettings)).toContain("not in the settings");
});

test("a finger that scrolls never goes down on a slider or a switch", () => {
  const sound = screenOf("Sound", menu(0, "Audio will play on"), ...[1, 2, 3, 4, 5, 6, 7].map((n) => sliderRow(n, `Volume ${n}`)), switchRow(8, "Dial tones"));
  expect(whereToSwipe(sound)).toBeNull(); // The only safe row is too high up to scroll from.
  const more = screenOf("Sound", ...[0, 1, 2, 3, 4, 5].map((n) => sliderRow(n, `Volume ${n}`)), menu(6, "Vibration"), switchRow(7, "Dial tones"));
  expect(whereToSwipe(more)).toEqual({ x: 540, from: 1590, to: 354 });
  // A row at the very bottom is taken a little higher, away from the phone's own gestures.
  const low = screenOf("Sound", sliderRow(0, "Volume"), menu(9, "Vibration"));
  low.rows[1]!.node.box = [0, 2150, 1080, 2420];
  expect(whereToSwipe(low)!.from).toBe(2258);
  expect(whereToSwipe(readScreen(`<hierarchy>${node("FrameLayout", "", [0, 0, 1080, 2400], {}, menu(6, "Font size"))}</hierarchy>`))).toBeNull(); // Nothing scrolls.
});

// --- From what was seen to a playbook ---

const info: Info = { manufacturer: "samsung", brand: "samsung", model: "SM-A546E", androidVersion: "15", sdkInt: 35, locale: "en-IN", osSkin: "oneui" };
const device = (more: Partial<DeviceContext["info"]> = {}): DeviceContext => ({
  info: { ...info, ...more }, availableSettings: Object.keys(DESTINATIONS), installedApps: [],
});
const place = (key: string, title: string, ...rows: (string | [string, Place["rows"][number]["kind"]])[]): Place => ({
  key, trail: [title], rows: rows.map((row) => (typeof row === "string" ? { title: row, kind: "submenu" } : { title: row[0], kind: row[1] })),
});
const mapped = (mainPage: string[], places: Place[], found: Found[], osSkin = "aosp") =>
  Object.fromEntries(mapTopics(osSkin, mainPage, places, found, base).map(({ topic, path, note }) => [topic, path ?? note]));

test("a way from the search becomes the steps from the page that the phone opens", () => {
  const { font_size } = mapped(["Display", "Storage"], [place("display", "Display", ["Dark mode", "switch"], "Font size and style")],
    [{ title: "Font size", pages: ["Display", "Font size and style"] }], "oneui");
  expect(font_size).toMatchObject({
    preferredIntents: ["display"], stepsFromIntent: { display: ["Font size and style", "Font size"] }, stepsFromRoot: ["Display", "Font size and style", "Font size"], control: "slider",
  });
});

test("finds the first page when the search leaves it out, as on Android 17", () => {
  const found = [{ title: "Font size", pages: ["Display size & text"] }];
  const steps = ["Display & touch", "Display size & text", "Font size"];
  expect(mapped(["Display & touch"], [place("display", "Display & touch", "Display size & text")], found).font_size).toMatchObject({ stepsFromRoot: steps });
  // Another result can say it as well.
  expect(mapped(["Display & touch"], [], [...found, { title: "Display size & text", pages: ["Display & touch"] }]).font_size).toMatchObject({ stepsFromRoot: steps, preferredIntents: ["settings"] });
  // And if nothing does, it is not a guide.
  expect(mapped(["Display & touch"], [], found).font_size).toBe("Display size & text > Font size");
});

test("a row with the right name on a wrong page is not used", () => {
  const { notifications } = mapped(["System"], [place("date_time", "Date & time", "Notifications")], [{ title: "Date & time", pages: ["System"] }, { title: "Notifications", pages: ["Messages Settings"] }]);
  expect(notifications).toBe("System > Date & time > Notifications");
  const pages = [place("date_time", "Date & time", "Notifications"), place("notifications", "App notifications", "Clock")];
  expect(mapped(["System", "Notifications"], pages, []).notifications).toMatchObject({ preferredIntents: ["notifications"], stepsFromIntent: { notifications: [] }, stepsFromRoot: ["Notifications"] });
  expect(mapped(["System", "Notifications"], pages.slice(0, 1), []).notifications).toMatchObject({ preferredIntents: ["settings"], stepsFromRoot: ["Notifications"] });
});

test("only a switch counts on a page with the names of networks", () => {
  const search = [{ title: "Internet", pages: ["Network & internet"] }];
  expect(mapped(["Network & internet"], [place("wifi", "Internet", "Wi-Fi", "Ashu ka Wi-Fi")], search).wifi).toBeUndefined();
  expect(mapped(["Network & internet"], [place("wifi", "Internet", "Wi-Fi", ["Use Wi‑Fi", "switch"])], search).wifi).toMatchObject({
    preferredIntents: ["wifi"], stepsFromIntent: { wifi: ["Use Wi‑Fi"] }, stepsFromRoot: ["Network & internet", "Internet", "Use Wi‑Fi"], control: "switch",
  });
});

test("what is seen on the page decides how it is used, also in Hindi", () => {
  const sound = place("sound", "आवाज़ और वाइब्रेशन", ["रिंग की आवाज़", "slider"], ["अलार्म की आवाज़", "slider"], "अलार्म");
  const { ring_volume, alarm_volume, dark_mode } = mapped(["आवाज़ और वाइब्रेशन", "डिसप्ले"], [sound, place("display", "डिसप्ले", ["गहरे रंग वाली थीम", "switch"])], []);
  expect(ring_volume).toMatchObject({ preferredIntents: ["sound"], stepsFromIntent: { sound: ["रिंग की आवाज़"] }, control: "slider" });
  expect(alarm_volume).toMatchObject({ stepsFromIntent: { sound: ["अलार्म की आवाज़"] } }); // Not its tune, called only "अलार्म".
  expect(dark_mode).toMatchObject({ control: "switch" });
  // The switch, and not only the row that leads to it.
  const battery = [place("battery", "बैटरी", "बैटरी सेवर"), place("battery_saver", "बैटरी सेवर", ["बैटरी सेवर इस्तेमाल करें", "switch"])];
  expect(mapped(["बैटरी"], battery, []).battery_saver).toMatchObject({
    stepsFromIntent: { battery_saver: ["बैटरी सेवर इस्तेमाल करें"], battery: ["बैटरी सेवर", "बैटरी सेवर इस्तेमाल करें"] }, stepsFromRoot: ["बैटरी", "बैटरी सेवर", "बैटरी सेवर इस्तेमाल करें"],
  });
});

test("a name that two settings share is decided by what is there", () => {
  const sound = (...rows: Parameters<typeof place>[2][]) => mapped(["Sound"], [place("sound", "Sound", ...rows)], [], "hyperos_or_miui");
  expect(sound("Ringtone")).toMatchObject({ ringtone: { stepsFromIntent: { sound: ["Ringtone"] } } });
  expect(sound("Ringtone").ring_volume).toBeUndefined();
  expect(sound(["Ringtone", "slider"]).ring_volume).toMatchObject({ stepsFromIntent: { sound: ["Ringtone"] }, control: "slider" });
  expect(sound(["Ringtone", "slider"]).ringtone).toBeUndefined();
});

test("the main page alone is no way to a setting inside of it", () => {
  expect(mapped(["Display", "Sound & vibration", "Storage"], [place("display", "Display", "Colours")], [], "oneui")).toMatchObject({ storage: { stepsFromRoot: ["Storage"] } });
  for (const book of base) expect(Object.keys(mapped(["Display", "Display & brightness", "Sound & vibration", "Sounds & vibration"], [], [], book.osSkin))).toEqual([]);
});

test("every setting that is in the settings has a name to look for", () => {
  for (const topic of SETTING_TOPICS) expect(namesOf(topic, "oneui", base).length).toBeGreaterThan(0);
});

test("the server loads the saved file, and uses it before base.json for this phone only", () => {
  const book = toPlaybook(info, mapTopics("oneui", ["Display"], [place("display", "Display", "Text looks")], [{ title: "Font size", pages: ["Display", "Text looks"] }], base));
  expect(Object.keys(book.settings)).toEqual(["font_size"]);
  const folder = mkdtempSync(`${tmpdir()}/madad-playbooks-`);
  try {
    cpSync(`${import.meta.dir}/../playbooks/base.json`, `${folder}/base.json`);
    mkdirSync(`${folder}/crawled`);
    writeFileSync(`${folder}/crawled/${fileNameOf(info)}`, format(book));
    const playbooks = loadPlaybooks(folder);
    expect(playbooks[0]).toEqual(book);
    const steps = (topic: string, phone: DeviceContext) => resolveSettingGuide(topic, phone, playbooks)!.steps;
    expect(steps("font_size", device())).toEqual(["Text looks", "Font size"]);
    expect(steps("font_size", device({ model: "SM-S911B" }))).toEqual(resolveSettingGuide("font_size", device(), base)!.steps);
    // What was not found still comes from base.json.
    expect(steps("ringtone", device())).toEqual(resolveSettingGuide("ringtone", device(), base)!.steps);
  } finally {
    rmSync(folder, { recursive: true });
  }
});

test("the name of the file says which phone it is", () => {
  expect(fileNameOf(info)).toBe("oneui-samsung-sm-a546e-api35-en-IN.json");
  expect(fileNameOf({ ...info, model: "../Phone (2a)", osSkin: "nothingos", manufacturer: "Nothing" })).toBe("nothingos-nothing-phone-2a-api35-en-IN.json");
});

// --- The same as in the app ---

test("knows the same pages as the app, and the same number of ways to open each", () => {
  const list = KOTLIN.slice(KOTLIN.indexOf("enum class SettingDestination"), KOTLIN.indexOf("/** What opens this page"));
  const inApp = [...list.matchAll(/^ {4}[A-Z_]+\("(\w+)", (.*?)\)[,;]/gm)].map(([, key, actions]) => [key, actions!.split(",").length]);
  expect(inApp.length).toBeGreaterThan(20);
  expect(Object.entries(DESTINATIONS).map(([key, actions]) => [key, actions.length])).toEqual(inApp as [string, number][]);
});

test("tells the brands apart like the app", () => {
  const rules = [...KOTLIN.matchAll(/isOneOf\(((?:"\w+"(?:, )?)+)\) -> "(\w+)"/g)];
  expect(rules).toHaveLength(5);
  for (const [, makers, skin] of rules) for (const maker of makers!.match(/\w+/g)!) expect(skinOf("", maker.toUpperCase())).toBe(skin!);
  expect(skinOf("Xiaomi", "POCO")).toBe("hyperos_or_miui");
  expect(skinOf("Google", "google")).toBe("aosp");
});

// --- Which phone ---

const devices = (...lines: string[]) => ["List of devices attached", ...lines, ""].join("\n");
const [REAL, OTHER, EMULATOR] = ["R5CT1  device usb:1 model:SM_A546E", "00112  device usb:2 model:A065", "emulator-5554  device model:sdk_gphone"] as const;

test("takes the real phone, or the only emulator", () => {
  expect(chooseDevice(devices(EMULATOR, REAL))).toBe("R5CT1");
  expect(chooseDevice(devices(EMULATOR))).toBe("emulator-5554");
  expect(chooseDevice(devices(REAL, OTHER), "00112")).toBe("00112");
});

test("says what to do when it cannot choose", () => {
  expect(() => chooseDevice(devices(REAL, OTHER))).toThrow(/--device[^]*SM_A546E[^]*A065/);
  expect(() => chooseDevice(devices(REAL), "nope")).toThrow(/"nope" is not ready[^]*R5CT1/);
  expect(() => chooseDevice(devices("R5CT1  unauthorized usb:1"))).toThrow("press Allow");
  expect(() => chooseDevice(devices())).toThrow("Connect it by USB");
});

// --- A whole crawl, on a made-up phone ---

const SEARCH_APP = "com.google.android.settings.intelligence";
const S = "android.settings.";

/** Answers like adb. It remembers all that was done to it, by the name of the row under the finger. */
function madeUpPhone(focus: "shown" | "after a press" | "never shown" | "elsewhere" | "on a row" = "shown") {
  const searchBar = node("LinearLayout", "", [40, 100, 1040, 270], { id: "com.android.settings:id/search_action_bar", on: "clickable" }, node("TextView", "Search settings", [190, 150, 500, 220]));
  const pages: Record<string, (typed: string) => string> = {
    [`${S}SETTINGS`]: () => page("", [searchBar, menu(1, "Display"), menu(2, "Sound"), menu(3, "Screen lock"), menu(4, "Storage")]),
    [`${S}DISPLAY_SETTINGS`]: () => page("Display", [menu(0, "Font size and style"), switchRow(1, "Bold text"), sliderRow(2, "Text brightness"), menu(3, "Font password"), menu(4, "Text effects"), menu(5, "Screen saver")]),
    [`${S}SOUND_SETTINGS`]: () => page("Sound", [sliderRow(0, "Ring volume"), menu(1, "Ringtone"), menu(2, "Volume")]),
    "Font size and style": () => page("Font size and style", [sliderRow(0, "Font size"), switchRow(1, "Bold font")]),
    Ringtone: () => page("Pick one", [menu(0, "Volume")], "com.brand.themes"),
    Volume: () => page("Volume", [sliderRow(0, "Media volume")]),
    "Text effects": () => page("Text effects", [menu(0, "Nothing")]),
    "Search settings": (typed) => page("", [
      node("EditText", typed || "Search settings", [126, 100, 933, 270], { app: SEARCH_APP, on: `clickable ${focus === "shown" || (focus === "after a press" && phone.isFieldPressed) ? "focused" : ""}` }),
      ...(focus === "on a row" ? [menu(5, "Wi-Fi", "Off", { app: SEARCH_APP, on: "clickable focused" })] : []),
      ...(/font/i.test(typed) ? [menu(0, "Font size", "Display > Font size and style", { app: SEARCH_APP, on: "clickable" })] : []),
    ], SEARCH_APP),
  };
  const phone = { pressed: [] as string[], keys: [] as string[], swipes: [] as number[], opened: [] as string[], stack: ["home"], typed: "", texts: [] as string[], isFieldPressed: false, file: "", canDump: true };
  const now = () => pages[phone.stack.at(-1)!]?.(phone.typed) ?? page("", [], "com.launcher");
  const adb = async (_: string, command = ""): Promise<string> => {
    const [, action] = command.match(/-a (\S+)/) ?? [];
    if (command.includes("resolve-activity")) return pages[action!] ? "priority=0\ncom.android.settings/.Settings$Page" : "No activity found";
    if (command.startsWith("am start")) phone.stack = ["home", action!], phone.opened.push(action!);
    if (command.includes("rm -f")) phone.file = "";
    if (command.includes("uiautomator") && phone.canDump) phone.file = now(); // If it cannot, then an old file stays.
    if (command.startsWith("cat")) return phone.file;
    if (command.startsWith("input tap")) {
      const [x, y] = command.match(/\d+/g)!.map(Number) as [number, number];
      const hit = readScreen(now()).rows.find(({ node: { box } }) => x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3])?.title ?? "nothing";
      phone.isFieldPressed = phone.stack.at(-1) === "Search settings" && y <= 270;
      phone.pressed.push(phone.isFieldPressed ? "the search field" : hit);
      if (pages[hit]) phone.stack.push(hit);
    }
    if (command.includes("KEYCODE_BACK")) phone.stack.pop();
    if (command.includes("KEYCODE_HOME")) phone.stack = ["home"];
    if (command.startsWith("input keyevent")) phone.keys.push(command.slice(15));
    if (command.startsWith("input keyevent 123")) phone.typed = "";
    if (command.startsWith("input text")) {
      phone.texts.push(command.slice(12, -1));
      if (focus !== "elsewhere") phone.typed += command.slice(12, -1).replaceAll("%s", " ");
      if (focus === "after a press") phone.isFieldPressed = false; // The results took the focus.
    }
    if (command.startsWith("input swipe")) phone.swipes.push(Number(command.split(" ")[3]));
    return "";
  };
  return { phone, crawler: new Phone(adb, async () => {}), adb };
}

test("a whole crawl presses the search bar and safe menus, and nothing else", async () => {
  const { phone, crawler } = madeUpPhone();
  const lines: string[] = [];
  const seen = await crawl(crawler, info, base, true, (line) => lines.push(line));
  // Not "Bold text", "Text brightness", "Font password" or "Screen lock".
  expect(phone.pressed).toEqual(["Search settings", "Font size and style", "Text effects", "Ringtone", "Volume"]);
  expect(seen.opened).toEqual(["settings", "display", "sound"]);
  expect(seen.mainPage).toEqual(["Display", "Sound", "Screen lock", "Storage"]);
  expect(seen.found).toContainEqual({ title: "Font size", pages: ["Display", "Font size and style"] });
  // The ringtones are in another app, so nothing was read there, and it went back at once.
  expect(seen.places.map(({ trail }) => trail.join(" > "))).toEqual(["Display", "Sound", "Display > Font size and style", "Display > Text effects", "Sound > Volume"]);
  expect(lines.join("\n")).toContain("it left the settings for com.brand.themes");

  const { font_size, media_volume } = toPlaybook(info, mapTopics("oneui", seen.mainPage, seen.places, seen.found, base)).settings;
  expect(font_size).toMatchObject({ stepsFromIntent: { display: ["Font size and style", "Font size"] }, control: "slider" });
  expect(media_volume).toMatchObject({ stepsFromIntent: { sound: ["Volume", "Media volume"] } });

  await crawler.tidyUp();
  expect(phone).toMatchObject({ stack: ["home"], file: "" });
});

test("without --walk only the search bar is pressed", async () => {
  const { phone, crawler } = madeUpPhone();
  await crawl(crawler, info, base, false, () => {});
  expect(phone.pressed).toEqual(["Search settings"]);
});

test.each(["after a press", "never shown"] as const)("the search works when the focus of its field is %s", async (focus) => {
  const { phone, crawler } = madeUpPhone(focus);
  const { found } = await crawl(crawler, info, base, false, () => {});
  expect(found).toContainEqual({ title: "Font size", pages: ["Display", "Font size and style"] });
  // It presses the search bar, then the field before each word, and nothing else.
  expect(phone.pressed.length).toBeGreaterThan(2);
  expect(phone.pressed.filter((name) => !["Search settings", "the search field"].includes(name))).toEqual([]);
  // If the field still does not say so, then a single letter goes first.
  expect(phone.texts.slice(0, 2)).toEqual(focus === "never shown" ? ["F", "Font%ssize"] : ["Font%ssize", expect.any(String)]);
});

test.each([["elsewhere", ["F"]], ["on a row", []]] as const)("types no word when the focus is %s", async (focus, texts) => {
  const { phone, crawler } = madeUpPhone(focus);
  const lines: string[] = [];
  const { found } = await crawl(crawler, info, base, false, (line) => lines.push(line));
  // One letter does nothing on a row. A word with a space would press it.
  expect(phone).toMatchObject({ texts, keys: [] });
  expect(found).toEqual([]);
  expect(lines.filter((line) => line.includes("does not reach the search"))).toHaveLength(1);
  expect(lines.at(-1)).toContain(`Seen in ${SEARCH_APP}: EditText`);
});

test("types nothing when it cannot tell which of two fields is the search", async () => {
  const field = (n: number, on = "clickable") => node("EditText", "", at(n), { app: SEARCH_APP, on });
  const done: string[] = [];
  const typeInto = async (xml: string) => {
    const phone = new Phone(async (_, command = "") => (command.startsWith("input") && done.push(command), command.startsWith("cat") ? xml : ""), async () => {});
    return phone.search("Font size", readScreen(xml));
  };
  expect(await typeInto(page("", [field(0), field(1)], SEARCH_APP))).toMatchObject({ screen: null, isTyped: false });
  expect(await typeInto(page("", [node("EditText", "", at(0), { app: "com.whatsapp", on: "focused" })], "com.whatsapp"))).toMatchObject({ screen: null });
  expect(done).toEqual([]);
  // Pressing the only field opened another app, so it goes back at once.
  const outside = page("", [node("EditText", "", at(0), { app: "com.whatsapp", on: "focused" })], "com.whatsapp");
  const phone = new Phone(async (_, command = "") => (command.startsWith("input") && done.push(command), command.startsWith("cat") ? outside : ""), async () => {});
  expect(await phone.search("Font size", readScreen(page("", [field(0)], SEARCH_APP)))).toMatchObject({ screen: null });
  expect(done.splice(0)).toEqual([expect.stringContaining("input tap"), "input keyevent KEYCODE_BACK"]);
  // With the focus on one of them there is no doubt.
  await typeInto(page("", [field(0), field(1, "clickable focused")], SEARCH_APP));
  expect(done).toContain("input text 'Font%ssize'");
});

test("when the screen cannot be read, it says what to do and presses nothing", async () => {
  const { phone, crawler } = madeUpPhone();
  phone.canDump = false;
  await expect(crawl(crawler, info, base, true, () => {})).rejects.toThrow("Switch Madad off in the accessibility settings");
  expect(phone.pressed).toEqual([]);
});

test("never goes by an old picture of the screen", async () => {
  const { phone, crawler } = madeUpPhone();
  await crawler.pages();
  await crawler.open(`${S}DISPLAY_SETTINGS`);
  phone.canDump = false;
  await expect(crawler.enter("Font size and style")).rejects.toThrow("does not let uiautomator read its screen");
  expect(phone.pressed).toEqual([]);
});

test("goes back at once when a row leads out of the settings", async () => {
  const { phone, crawler } = madeUpPhone();
  await crawler.pages();
  await crawler.open(`${S}SOUND_SETTINGS`);
  expect((await crawler.enter("Ringtone")).refused).toContain("com.brand.themes");
  expect(phone).toMatchObject({ pressed: ["Ringtone"], keys: ["KEYCODE_BACK"], stack: ["home", `${S}SOUND_SETTINGS`] });
});

test("says so at once when the phone is locked", async () => {
  const locked = page("", [menu(0, "Font size", "", { app: "com.android.systemui", on: "clickable" })], "com.android.systemui");
  const done: string[] = [];
  const crawler = new Phone(async (_, command = "") => {
    done.push(command);
    return command.startsWith("cat") ? locked : command.includes("resolve-activity") ? "com.android.settings/.Page" : "";
  }, async () => {});
  await expect(crawl(crawler, info, base, true, () => {})).rejects.toThrow("Unlock the phone");
  expect(done.filter((command) => command.startsWith("am start"))).toHaveLength(1);
  expect(done.some((command) => command.startsWith("input tap"))).toBe(false);
});

test("a row that is gone by now is not pressed", async () => {
  const { phone, crawler } = madeUpPhone();
  await crawler.pages();
  await crawler.open(`${S}DISPLAY_SETTINGS`);
  expect(await crawler.enter("Ringtone")).toEqual({ screen: null, refused: "it is not on the screen any more" });
  expect((await crawler.enter("Bold text")).refused).toContain("switch");
  expect(phone.pressed).toEqual([]);
});

test("reads which phone it is, and its language from where Android keeps it", async () => {
  const known: Record<string, string> = {
    "getprop ro.product.manufacturer": "Nothing\n", "getprop ro.product.brand": "Nothing\n", "getprop ro.product.model": "A065\n",
    "getprop ro.build.version.release": "15\n", "getprop ro.build.version.sdk": "35\n", "getprop ro.product.locale": "en-GB\n",
  };
  const ask = (more: Record<string, string>) => new Phone(async (_, command = "") => ({ ...known, ...more })[command] ?? "\n").info();
  expect(await ask({ "settings get system system_locales": "hi-IN,en-US\n" })).toEqual({
    manufacturer: "Nothing", brand: "Nothing", model: "A065", androidVersion: "15", sdkInt: 35, locale: "hi-IN", osSkin: "nothingos",
  });
  expect((await ask({ "getprop persist.sys.locale": "en-IN\n", "settings get system system_locales": "hi-IN\n" })).locale).toBe("en-IN");
  expect((await ask({ "settings get system system_locales": "null\n" })).locale).toBe("en-GB");
});

test("notices a setting that is not the same as before, and names it without its value", async () => {
  const read = (font: string) => new Phone(async (_, command = "") => (command.endsWith("system") ? `font_scale=${font}\nringtone=a=b\n` : "")).allSettings();
  const before = await read("1.0");
  expect(before.get("system/ringtone")).toBe("a=b");
  expect(changedSettings(before, await read("1.0"))).toEqual([]);
  expect(changedSettings(before, await read("1.3"))).toEqual(["system/font_scale"]);
});
