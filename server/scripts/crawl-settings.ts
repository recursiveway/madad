// Finds out where one real phone keeps its settings, and saves it as a playbook for exactly that phone. For
// developers only: it runs on a computer with the phone connected, and is not part of the app or the server.
//
//   bun run crawl-settings              opens the settings pages, and asks the search of the settings
//   bun run crawl-settings --walk       also scrolls some pages and looks one step deeper
//
// It must never change a setting. It opens pages, types into the search of the settings, and presses only rows that
// lead to another page (see whyNotTap). When it is not sure about something, it leaves it out: a crawled playbook wins
// over base.json, so a wrong way is worse than none.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { withoutDots } from "../src/names.ts";
import { loadPlaybooks, type PlaybookFile, SETTING_TOPICS, type SettingPath, type SettingTopic, wrongIn } from "../src/playbooks.ts";

// --- What is on the screen ---

/** One <node> of a uiautomator dump. */
export interface Node {
  text: string;
  desc: string;
  /** The class without its package, such as "Switch". */
  type: string;
  app: string;
  id: string;
  clickable: boolean;
  checkable: boolean;
  scrollable: boolean;
  enabled: boolean;
  focused: boolean;
  /** Left, top, right, bottom, in pixels. */
  box: [number, number, number, number];
  parent?: Node;
  children: Node[];
}

const SIGNS: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decode = (text: string) =>
  text.replace(/&(?:#x([\da-f]+)|#(\d+)|(amp|lt|gt|quot|apos));/gi, (_, hex, number, sign) =>
    sign ? SIGNS[sign.toLowerCase()]! : String.fromCodePoint(hex ? parseInt(hex, 16) : Number(number)));

/** Reads a dump. A text with a " in it stands between ' signs, so both kinds of quotes occur. */
export function parseDump(xml: string): Node[] {
  const roots: Node[] = [];
  let parent: Node | undefined;
  for (const [tag, attributes, closed] of xml.matchAll(/<node\b((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>|<\/node>/g)) {
    if (tag === "</node>") {
      parent = parent?.parent;
      continue;
    }
    const all = new Map([...attributes!.matchAll(/([\w-]+)=(?:"([^"]*)"|'([^']*)')/g)].map((m) => [m[1]!, decode(m[2] ?? m[3] ?? "")]));
    const is = (name: string) => all.get(name) === "true";
    const node: Node = {
      text: (all.get("text") ?? "").trim(),
      desc: (all.get("content-desc") ?? "").trim(),
      type: (all.get("class") ?? "").split(".").at(-1)!,
      app: all.get("package") ?? "",
      id: (all.get("resource-id") ?? "").split("/").at(-1)!,
      clickable: is("clickable"),
      checkable: is("checkable"),
      scrollable: is("scrollable"),
      enabled: all.get("enabled") !== "false",
      focused: is("focused"),
      box: ((all.get("bounds") ?? "").match(/-?\d+/g) ?? [0, 0, 0, 0]).map(Number) as Node["box"],
      parent,
      children: [],
    };
    (parent?.children ?? roots).push(node);
    if (!closed) parent = node;
  }
  return roots;
}

const withAll = (nodes: Node[]): Node[] => nodes.flatMap((node) => [node, ...withAll(node.children)]);
const within = (node: Node) => withAll([node]);
const above = (node: Node): Node[] => (node.parent ? [node.parent, ...above(node.parent)] : []);

export const centerOf = ({ box: [left, top, right, bottom] }: Node) => ({ x: Math.round((left + right) / 2), y: Math.round((top + bottom) / 2) });
const covers = ({ box: [left, top, right, bottom] }: Node, { x, y }: { x: number; y: number }) => x >= left && x <= right && y >= top && y <= bottom;

/** The newest Androids leave a slider itself out of the dump. Then only its frame, called "slider_frame", tells. */
const isSlider = ({ type, id }: Node) => /SeekBar|Slider|RatingBar/i.test(type) || /slider|seek_?bar/i.test(id);
const isSwitch = ({ checkable, type }: Node) => checkable || /Switch|CheckBox|CheckedText|RadioButton|Toggle/i.test(type);
const isControl = (node: Node) => isSlider(node) || isSwitch(node);
const isButton = ({ type }: Node) => /Button$/.test(type);
const isField = ({ type }: Node) => /EditText|AutoComplete/.test(type);

/** What there is to type into, to find out why the search of a phone does not work. Without any text, which can be private. */
const fieldsOf = ({ app, nodes }: Screen) => {
  const some = nodes.filter((node) => isField(node) || node.focused || /search/i.test(node.id)).slice(0, 8);
  return `Seen in ${app}: ${some.map(({ type, id, focused }) => `${type}${id && ` "${id}"`}${focused ? " (has the focus)" : ""}`).join(", ") || "nothing to type into"}`;
};

/** What a finger on a row does: opens a page, or changes something at once. A "button" is a row too, such as "+". */
export type RowKind = "submenu" | "switch" | "slider" | "button";

export interface Row {
  title: string;
  /** What else it says, such as a summary, or in the search the pages that lead to it. */
  details: string[];
  kind: RowKind;
  node: Node;
}

/** The texts to read in [node]. A switch has "On" or its row's own name in it, which says nothing new. */
const textsIn = (node: Node) =>
  within(node).filter((one) => !isControl(one) && !isButton(one) && !/EditText/.test(one.type) && one.text).map(({ text }) => text);

/** The rows of a list, from top to bottom. */
export function rowsOf(roots: Node[]): Row[] {
  const nodes = withAll(roots);
  /** A slider or a switch often stands beside its name, in something around both of them that cannot be pressed. */
  const around = nodes.filter(isControl).map((control) => {
    let row = control;
    while (!textsIn(row).length && row.parent && !row.parent.scrollable) row = row.parent;
    return textsIn(row).length ? row : control;
  });
  const pressable = nodes.filter(({ clickable, scrollable, type }) => clickable && !scrollable && !/EditText/.test(type));
  const candidates = nodes.filter((node) => around.includes(node) || pressable.includes(node));
  // Of two in each other, the outer one is the row, unless it holds the names of several controls.
  const isWhole = (node: Node) => new Set(around.filter((one) => one !== node && above(one).includes(node))).size < 2;
  const chosen = candidates.filter((node) => isWhole(node) && !above(node).some((outer) => candidates.includes(outer) && isWhole(outer)));

  return chosen.flatMap((node) => {
    const inside = within(node);
    const [title = inside.find(({ text, desc }) => desc || text), ...details] = textsIn(node);
    const name = typeof title === "string" ? title : title?.desc || title?.text;
    if (!name) return [];
    const kind = inside.some(isSlider) ? "slider" : inside.some(isSwitch) ? "switch" : isButton(node) || !textsIn(node).length ? "button" : "submenu";
    return [{ title: name, details, kind, node }];
  });
}

/** The title of a page, or "". */
function titleOf(roots: Node[], rows: Row[]): string {
  const nodes = withAll(roots);
  const named = nodes.find((node) => /collapsing_(toolbar|appbar)|(action_?bar|toolbar|app_?bar|header)\w*_title/i.test(node.id) && (node.text || node.desc));
  if (named) return named.text || named.desc;
  const inRows = new Set(rows.flatMap(({ node }) => within(node)));
  const firstRow = Math.min(...rows.filter(({ kind }) => kind !== "button").map(({ node }) => node.box[1]));
  return nodes.find((node) => node.text && !inRows.has(node) && !/EditText/.test(node.type) && node.box[3] <= firstRow)?.text ?? "";
}

export interface Screen {
  /** The package of the app in front. */
  app: string;
  title: string;
  rows: Row[];
  nodes: Node[];
}

export function readScreen(xml: string): Screen {
  const roots = parseDump(xml);
  const rows = rowsOf(roots);
  return { app: roots[0]?.app ?? "", title: titleOf(roots, rows), rows, nodes: withAll(roots) };
}

// --- What may be touched ---

/** Without case, signs and the dots under Hindi letters. "&" is "and". */
const plain = (text: string) =>
  withoutDots(text).toLowerCase().replace(/&/g, " and ").replace(/[\u00ad\u200b-\u200f]/g, "").replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();
const isSame = (a: string, b: string) => plain(a) === plain(b);

/**
 * Menus that are never pressed. A part of a word is enough, so "Mapping" and "Surface" are refused as well. That
 * does no harm, because the crawler needs none of them.
 */
const DANGEROUS = [
  "reset", "erase", "factory", "format", "delete", "wipe", "screen lock", "lock screen", "pin", "password", "passkey", "pattern", "biometric",
  "fingerprint", "face", "security", "developer", "account", "google", "emergency", "sos", "sim", "system update", "software update", "restart",
  "reboot", "power off", "shut down", "uninstall", "clear data", "clear storage", "clear cache",
  "रीसेट", "मिटा", "हटा", "डिलीट", "फ़ॉर्मैट", "फ़ैक्ट्री", "फ़ैक्टरी", "पिन", "पासवर्ड", "पासकी", "पैटर्न", "फ़िंगरप्रिंट", "बायोमेट्रिक", "चेहरा", "चेहरे", "फ़ेस",
  "स्क्रीन लॉक", "लॉक स्क्रीन", "सुरक्षा", "डेवलपर", "खाता", "खाते", "अकाउंट", "गूगल", "आपातकाल", "एसओएस", "सिम", "सिस्टम अपडेट", "सॉफ़्टवेयर अपडेट",
  "रीस्टार्ट", "फिर से चालू", "बंद करें", "अनइंस्टॉल", "साफ़ करें",
  // Only opening the page for text-to-speech already saves a voice, as seen on Android 17.
  "speech", "स्पीच", "बोली",
].map(plain);

export const isDangerous = (text: string) => DANGEROUS.some((word) => plain(text).includes(word));

/** Why a row must not be pressed, or "" if it only opens a page. */
export function whyNotTap(row: Row, screen: Screen, isSettings: (app: string) => boolean): string {
  const { node } = row;
  if (!isSettings(screen.app) || !isSettings(node.app)) return "it is not in the settings";
  if (row.kind !== "submenu" || !node.clickable || isButton(node)) return `it is a ${row.kind}, which can change something at once`;
  if (!node.enabled) return "it is switched off";
  if (above(node).some((outer) => outer.checkable || (isControl(outer) && outer.clickable))) return "it is part of a switch";
  const point = centerOf(node);
  if (screen.nodes.some((one) => isControl(one) && covers(one, point))) return "a switch or a slider is in the same place";
  const words = [screen.title, ...within(node).flatMap(({ text, desc }) => [text, desc])];
  const dangerous = words.find(isDangerous);
  return dangerous ? `"${dangerous}" is on the list of dangerous menus` : "";
}

/**
 * Where a finger can go down to scroll, or null. Only on a row that opens a page: a slider would jump to the finger, and
 * not every slider can be seen in the dump.
 */
export function whereToSwipe(screen: Screen): { x: number; from: number; to: number } | null {
  const size = ({ box: [left, top, right, bottom] }: Node) => (right - left) * (bottom - top);
  const [list] = screen.nodes.filter(({ scrollable, type }) => scrollable && !/Pager|Horizontal/.test(type)).sort((a, b) => size(b) - size(a));
  if (!list) return null;
  const [, top, , bottom] = list.box;
  const height = bottom - top;
  // The strip at the bottom of the screen belongs to the phone's own gestures.
  const lowestPoint = Math.round(top + height * 0.96);
  const places = screen.rows
    .filter(({ kind, node }) => kind === "submenu" && node.box[1] + 10 < lowestPoint && covers(list, centerOf(node)))
    .map(({ node }) => ({ x: centerOf(node).x, y: Math.min(centerOf(node).y, lowestPoint) }))
    .filter((point) => point.y > top + height * 0.4 && !screen.nodes.some((one) => isControl(one) && covers(one, point)));
  const lowest = places.sort((a, b) => b.y - a.y)[0];
  return lowest ? { x: lowest.x, from: lowest.y, to: Math.max(top + 10, Math.round(lowest.y - height * 0.6)) } : null;
}

// --- What the search of the settings says ---

/** "Display > Display size and text". Some brands put "/" there, which can also be part of a name. */
export function splitBreadcrumb(text: string): string[] {
  const names = text.split(/[>›»→]/.test(text) ? /[>›»→]/ : "/").map((name) => name.trim()).filter(Boolean);
  // Some brands begin with the settings themselves.
  return names.length && ["settings", "सेटिंग", "सेटिंग्स"].includes(plain(names[0]!)) ? names.slice(1) : names;
}

/** One result: what it is called, and the pages that lead to it, as far as the phone says. */
export interface Found {
  title: string;
  pages: string[];
}

export function resultsOf(screen: Screen): Found[] {
  return screen.rows.filter(({ kind }) => kind === "submenu").map(({ title, details, node }) => {
    const marked = within(node).find(({ id, text }) => /breadcrumb|path/i.test(id) && text)?.text;
    return { title, pages: splitBreadcrumb(marked ?? details.find((text) => /[>›»→]/.test(text)) ?? details[0] ?? "") };
  });
}

// --- From what was seen to a playbook ---

/** Which phone it is. As in DeviceInfo in DeviceContext.kt, because the app compares its own values with these. */
export interface Info {
  manufacturer: string;
  brand: string;
  model: string;
  androidVersion: string;
  sdkInt: number;
  locale: string;
  osSkin: string;
}

const MAKERS: [skin: string, ...makers: string[]][] = [
  ["oneui", "samsung"],
  ["hyperos_or_miui", "xiaomi", "redmi", "poco"],
  ["coloros", "oppo", "realme", "oneplus"],
  ["funtouch", "vivo", "iqoo"],
  ["nothingos", "nothing"],
];

/** The same rules as DeviceInfo.skinOf. */
export function skinOf(manufacturer: string, brand: string): string {
  const names = `${manufacturer} ${brand}`.toLowerCase();
  return MAKERS.find(([, ...makers]) => makers.some((maker) => names.includes(maker)))?.[0] ?? "aosp";
}

const changes = (control: string | undefined) => control === "slider" || control === "switch";

/**
 * True if the name alone does not tell which setting it is, and what was seen speaks against [topic]. On some brands
 * "Ringtone" is the list of tunes, and also the slider for how loud it rings.
 */
function isAnother(topic: SettingTopic, title: string, kind: RowKind | undefined, osSkin: string, base: PlaybookFile[]): boolean {
  const controlOf = (one: SettingTopic) => base.find((book) => book.osSkin === osSkin)?.settings[one]?.control ?? base[0]?.settings[one]?.control;
  const isShared = SETTING_TOPICS.some((other) =>
    other !== topic && changes(controlOf(other)) !== changes(controlOf(topic)) && !ELSEWHERE.includes(other) && namesOf(other, osSkin, base).includes(plain(title)));
  return isShared && changes(controlOf(topic)) !== changes(kind);
}

/** A page that was open: a key of SettingDestination, and what was pressed from there. */
export interface Place {
  key: string;
  /** The title of the page that the key opens, and what was pressed after it. */
  trail: string[];
  rows: { title: string; kind: RowKind }[];
}

/** Their rows are the names of networks, devices and apps. They are not printed, and only a switch on them counts. */
const PERSONAL = ["wifi", "bluetooth", "apps", "notifications", "location", "data_usage"];

/** These are not in the settings: a button in the quick settings, and the clock. */
const ELSEWHERE: SettingTopic[] = ["torch", "alarms"];

export interface Mapped {
  topic: SettingTopic;
  /** Undefined if it was seen only where nobody would expect it. */
  path?: SettingPath;
  /** Where it comes from, for the table. */
  note: string;
}

/** Hindi names that base.json does not have. Read from Android 17. */
const IN_HINDI: Partial<Record<SettingTopic, string>> = {
  font_size: "फ़ॉन्ट साइज़",
  brightness: "स्क्रीन की रोशनी का लेवल",
  ring_volume: "रिंग की आवाज़",
  silent_or_vibrate: "रिंग की आवाज़",
  media_volume: "मीडिया की आवाज़",
  alarm_volume: "अलार्म की आवाज़",
  airplane_mode: "फ़्लाइट मोड",
  hotspot: "वाई-फ़ाई हॉटस्पॉट",
  location: "जगह की जानकारी का ऐक्सेस दें",
  date_time: "तारीख और समय अपने-आप सेट होने की सुविधा",
};

/** Good words for a search, but as the name of a row they are something else: "अलार्म" is the tune of the alarm. */
const TOO_SHORT = ["अलार्म", "मीडिया", "घंटी", "आवाज़"].map(plain);

/** "Display (or Display & touch)" is two names. */
const namesIn = (step: string) => {
  const [, name = step, other] = step.match(/^(.*?)\s*\((?:or\s+|on older phones:\s*)?(.*)\)$/) ?? [];
  return other ? [name, other] : [name];
};

/** What a setting can be called, the likeliest name first: what it is called on this brand, then on the others. */
export function namesOf(topic: SettingTopic, osSkin: string, base: PlaybookFile[]): string[] {
  const books = [...base.filter((book) => book.osSkin === osSkin), ...base.filter((book) => book.osSkin !== osSkin)];
  const names = books.flatMap(({ settings }) => {
    const path = settings[topic];
    // A way of only one step from the main page ends at a whole page, such as "Display". That is not the name of a setting.
    const ways = [(path?.stepsFromRoot?.length ?? 0) > 1 ? path!.stepsFromRoot! : [], ...Object.values(path?.stepsFromIntent ?? {})];
    const last = ways.flatMap((steps) => namesIn(steps.at(-1) ?? ""));
    return [...last, IN_HINDI[topic] ?? "", ...(path?.searchTerms ?? [])];
  }).map(plain).filter((name) => name && !TOO_SHORT.includes(name));
  // The switch on a page is often called "Use Wi-Fi". It is what they need, and not the row that leads to that page.
  return [...new Set(names.flatMap((name) => [`use ${name}`, plain(`${name} इस्तेमाल करें`), name]))];
}

/**
 * Finds each setting among what was seen. Its name must be exactly one that is known for it, and it must be on the main
 * page of the settings, or behind a page that is usual for it. "Notifications" is a row on the page for the time too.
 */
export function mapTopics(osSkin: string, mainPage: string[], places: Place[], found: Found[], base: PlaybookFile[]): Mapped[] {
  const own = base.find((book) => book.osSkin === osSkin) ?? base.find((book) => book.osSkin === "aosp")!;
  const landings = places.filter(({ trail }) => trail.length === 1 && trail[0]);
  const has = (names: string[], name: string) => names.some((one) => isSame(one, name));
  const tidy = (names: string[]) => names.filter((name, i) => i === 0 || !isSame(name, names[i - 1]!));

  /** All ways from the main page, if [names] is only the end of one. The search leaves out the first page sometimes. */
  const wholeWays = (names: string[], depth = 0): string[][] => {
    const first = names[0]!;
    if (has(mainPage, first)) return [names];
    if (depth === 3) return [];
    const before = [
      ...places.filter(({ trail, rows }) => trail[0] && rows.some(({ title }) => isSame(title, first))).map(({ trail }) => trail),
      ...found.filter(({ title, pages }) => isSame(title, first) && pages.length && !has(pages, first)).map(({ pages }) => pages),
    ];
    return before.flatMap((pages) => wholeWays(pages, depth + 1)).map((way) => tidy([...way, ...names]));
  };

  /** What to press after the phone opened one of its pages. The usual pages for this setting come first. */
  const fromPages = (way: string[], known: SettingPath): Record<string, string[]> => {
    const all = landings.flatMap(({ key, trail, rows }) => {
      const isUsual = known.preferredIntents.includes(key);
      const afterTitle = way.findLastIndex((name) => isSame(name, trail[0]!)) + 1;
      // A row with the same name on some other page may be something else.
      const onPage = isUsual && !PERSONAL.includes(key) ? way.findLastIndex((name) => rows.some(({ title }) => isSame(title, name))) : -1;
      if (afterTitle > 0 || onPage >= 0) return [{ key, steps: way.slice(Math.max(afterTitle, onPage)) }];
      // The page itself is what they want, whatever its title is. It opened, so that is right.
      return isUsual && !known.stepsFromIntent?.[key]?.length ? [{ key, steps: [] }] : [];
    });
    const usual = known.preferredIntents.flatMap((key) => all.filter((one) => one.key === key));
    const best = usual.length ? usual : all.sort((a, b) => a.steps.length - b.steps.length).slice(0, 1);
    return Object.fromEntries(best.map(({ key, steps }) => [key, steps]));
  };

  return SETTING_TOPICS.filter((topic) => !ELSEWHERE.includes(topic)).flatMap((topic) => {
    const known = own.settings[topic];
    if (!known) return [];
    const names = namesOf(topic, osSkin, base);
    const usualWay = (known.stepsFromRoot ?? []).flatMap(namesIn);

    const main: Place = { key: "settings", trail: [], rows: mainPage.map((title) => ({ title, kind: "submenu" })) };
    const seen = [main, ...places].flatMap((place) =>
      place.rows
        .filter(({ kind }) => kind !== "button" && (kind !== "submenu" || !PERSONAL.includes(place.key)))
        .map(({ title, kind }) => ({ title, kind, names: tidy([...place.trail, title]) })));
    const searched = found.map(({ title, pages }) => ({ title, kind: undefined, names: tidy([...pages, title]) }));

    const candidates = [...seen, ...searched].flatMap((one) => {
      const rank = names.indexOf(plain(one.title));
      if (rank < 0 || !one.names[0] || isAnother(topic, one.title, one.kind, osSkin, base)) return [];
      const whole = wholeWays(one.names);
      return (whole.length ? whole : [one.names]).map((way) => ({
        ...one, rank, way, isWhole: whole.length > 0, usual: way.filter((name) => has(usualWay, name)).length,
      }));
    });
    // Another setting can have the same name, such as the size of subtitles, so the usual way wins.
    candidates.sort((a, b) => a.rank - b.rank || Number(b.isWhole) - Number(a.isWhole) || b.usual - a.usual || a.way.length - b.way.length);

    for (const { title, kind, way, isWhole } of candidates) {
      const stepsFromIntent = fromPages(way, known);
      const keys = Object.keys(stepsFromIntent);
      const pagesOnWay = way.slice(0, -1);
      const isUsual = pagesOnWay.some((name) => has(usualWay, name)) ||
        landings.some(({ key, trail }) => known.preferredIntents.includes(key) && has(way, trail[0]!));
      if (!isUsual && !(isWhole && !pagesOnWay.length)) continue;
      if (!isWhole && !keys.length) continue; // Nobody could tell where this way begins.
      const widget = kind ?? seen.find((one) => isSame(one.title, title) && one.names.every((name) => has(way, name)))?.kind;
      return [{
        topic,
        path: {
          preferredIntents: keys.length ? keys : ["settings"],
          ...(keys.length && { stepsFromIntent }),
          stepsFromRoot: isWhole ? way : known.stepsFromRoot,
          searchTerms: [title, ...known.searchTerms].filter((term, i, all) => all.findIndex((one) => isSame(one, term)) === i),
          control: widget === "switch" || widget === "slider" ? widget : known.control,
        },
        note: `${widget ? "seen on its page" : "from the search"}${isWhole ? "" : ", main menu way from base.json"}`,
      }];
    }
    return candidates.length ? [{ topic, note: candidates[0]!.way.join(" > ") }] : [];
  });
}

export function toPlaybook(info: Info, mapped: Mapped[]): PlaybookFile {
  const { osSkin, manufacturer, model, sdkInt, locale } = info;
  return { osSkin, manufacturer, model, sdkInt, locale, settings: Object.fromEntries(mapped.flatMap(({ topic, path }) => (path ? [[topic, path]] : []))) };
}

/** One line for each setting, as in base.json, so that a change is easy to see in git. */
export function format({ settings, ...phone }: PlaybookFile): string {
  const head = Object.entries(phone).map(([key, value]) => `  ${JSON.stringify(key)}: ${JSON.stringify(value)},\n`).join("");
  const lines = Object.entries(settings).map(([topic, path]) => `    ${JSON.stringify(topic)}: ${JSON.stringify(path)}`).join(",\n");
  return `{\n${head}  "settings": {\n${lines}\n  }\n}\n`;
}

const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "unknown";
export const fileNameOf = ({ osSkin, manufacturer, model, sdkInt, locale }: Info) =>
  `${osSkin}-${slug(manufacturer)}-${slug(model)}-api${sdkInt}-${locale.replace(/[^\w-]+/g, "")}.json`;

// --- The phone ---

/** A problem that the person at the computer can solve. Shown without a stack trace. */
export class Trouble extends Error {}

/** Which phone to use, from what "adb devices -l" says. A real phone comes before an emulator. */
export function chooseDevice(list: string, wanted = ""): string {
  const all = list.split("\n").slice(1).map((line) => line.trim().split(/\s+/)).filter(([serial, state]) => serial && state);
  const listed = all.map(([serial, state, ...more]) => `  ${serial}  ${state}  ${more.find((one) => one.startsWith("model:"))?.slice(6) ?? ""}`).join("\n");
  const ready = all.filter(([, state]) => state === "device").map(([serial]) => serial!);
  if (wanted) {
    if (ready.includes(wanted)) return wanted;
    throw new Trouble(`"${wanted}" is not ready. These are connected:\n${listed || "  none"}`);
  }
  const phones = ready.filter((serial) => !serial.startsWith("emulator-"));
  const choice = phones.length ? phones : ready;
  if (choice.length === 1) return choice[0]!;
  if (choice.length) throw new Trouble(`More than one is connected. Choose one with --device <serial>:\n${listed}`);
  if (all.some(([, state]) => state === "unauthorized")) throw new Trouble("The phone asks whether to allow USB debugging. Unlock it, press Allow, and try again.");
  throw new Trouble(`No phone found. Connect it by USB and allow USB debugging.${listed ? `\n${listed}` : ""}`);
}

const PAGE = "android.settings.";
/** The pages of SettingDestination in DeviceContext.kt, in the same order. The first action that the phone knows is used. */
export const DESTINATIONS: Record<string, string[]> = {
  settings: [`${PAGE}SETTINGS`],
  display: [`${PAGE}DISPLAY_SETTINGS`],
  text_size: [`${PAGE}TEXT_READING_SETTINGS`],
  sound: [`${PAGE}SOUND_SETTINGS`],
  wifi: [`${PAGE}WIFI_SETTINGS`],
  bluetooth: [`${PAGE}BLUETOOTH_SETTINGS`],
  accessibility: [`${PAGE}ACCESSIBILITY_SETTINGS`],
  language: [`${PAGE}LOCALE_SETTINGS`],
  storage: [`${PAGE}INTERNAL_STORAGE_SETTINGS`],
  battery: ["android.intent.action.POWER_USAGE_SUMMARY", `${PAGE}BATTERY_SAVER_SETTINGS`],
  battery_saver: [`${PAGE}BATTERY_SAVER_SETTINGS`],
  apps: [`${PAGE}APPLICATION_SETTINGS`],
  notifications: [`${PAGE}ALL_APPS_NOTIFICATION_SETTINGS`, `${PAGE}SETTINGS`],
  date_time: [`${PAGE}DATE_SETTINGS`],
  location: [`${PAGE}LOCATION_SOURCE_SETTINGS`],
  airplane: [`${PAGE}AIRPLANE_MODE_SETTINGS`],
  wireless: [`${PAGE}WIRELESS_SETTINGS`],
  data_usage: [`${PAGE}DATA_USAGE_SETTINGS`],
  night_display: [`${PAGE}NIGHT_DISPLAY_SETTINGS`],
  volume_panel: [`${PAGE}panel.action.VOLUME`],
  internet_panel: [`${PAGE}panel.action.INTERNET_CONNECTIVITY`],
  wifi_panel: [`${PAGE}panel.action.WIFI`],
  alarms: ["android.intent.action.SHOW_ALARMS"],
};
/** These are only looked up, and never opened: a panel lies over another app, and the alarms are in the clock. */
const NOT_OPENED = ["volume_panel", "internet_panel", "wifi_panel", "alarms"];

const WALKED = ["display", "sound", "accessibility", "wireless", "storage"];
/** The only rows that --walk may press, if whyNotTap agrees. */
const WORTH_A_LOOK = new RegExp(
  ["font", "text", "display size", "screen zoom", "ringtone", "volume", "timeout", "time out", "hotspot", "magnif",
    "फ़ॉन्ट", "टेक्स्ट", "डिसप्ले साइज़", "डिसप्ले का साइज़", "रिंगटोन", "वॉल्यूम", "टाइम आउट", "टाइमआउट", "हॉटस्पॉट", "ज़ूम"].map(plain).join("|"),
);

const DUMP = "/sdcard/madad-crawl.xml";
const NO_DUMP = `The phone does not let uiautomator read its screen. Try this:
- Switch Madad off in the accessibility settings while this runs, and any other app there. Then try again.
- Unlock the phone, and close anything that moves, such as a video.`;

/** Runs adb for one phone, and gives back what it says. */
export type Adb = (...args: string[]) => Promise<string>;

/** For the shell on the phone. */
const quoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

/** Everything that the crawler does to the phone goes through here. */
export class Phone {
  /** The apps that hold this phone's settings. Brands move some pages into apps of their own. */
  private apps = new Set<string>();

  constructor(private adb: Adb, private pause: (ms: number) => Promise<unknown> = Bun.sleep) {}

  private shell = (command: string) => this.adb("shell", command);
  isSettings = (app: string) => this.apps.has(app) || /(^|[._])settings([._]|$)/i.test(app);

  async info(): Promise<Info> {
    const get = async (...names: string[]) => {
      for (const name of names) {
        const value = (await this.shell(`getprop ${name}`)).trim();
        if (value) return value;
      }
      return "";
    };
    const [manufacturer, brand, model] = [await get("ro.product.manufacturer"), await get("ro.product.brand"), await get("ro.product.model")];
    // The property is empty until somebody chooses a language, and ro.product.locale is only what the phone was made with.
    const chosen = (await this.shell("settings get system system_locales")).trim().split(",")[0]!;
    const locale = (await get("persist.sys.locale")) || (/^[a-z]{2,3}([-_]|$)/i.test(chosen) && chosen !== "null" ? chosen : await get("ro.product.locale"));
    return {
      manufacturer, brand, model,
      androidVersion: await get("ro.build.version.release"),
      sdkInt: Number(await get("ro.build.version.sdk")),
      locale: (locale || "en-US").replace("_", "-"),
      osSkin: skinOf(manufacturer, brand),
    };
  }

  /** True if Madad is switched on. Reading the screen from a computer switches it off for a while. */
  hasMadadOn = async () => (await this.shell("settings get secure enabled_accessibility_services")).includes("com.madad.app");

  /** Every setting that adb can read, by name. */
  async allSettings(): Promise<Map<string, string>> {
    const lists = [];
    for (const table of ["system", "secure", "global"]) lists.push((await this.shell(`settings list ${table}`)).replace(/^(?=\S)/gm, `${table}/`));
    return new Map(lists.join("\n").split(/\r?\n/).filter((line) => line.includes("=")).map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
  }

  /** The action for each page that this phone has. */
  async pages(): Promise<Map<string, string>> {
    const known = new Map<string, string>();
    for (const [key, actions] of Object.entries(DESTINATIONS)) {
      for (const action of actions) {
        let said = await this.shell(`cmd package resolve-activity --brief -a ${action}`);
        if (!/activity|\//i.test(said)) said = await this.shell(`pm resolve-activity --brief -a ${action}`);
        const app = said.match(/^\s*([\w.]+)\/[\w.$]+\s*$/m)?.[1];
        if (!app) continue;
        known.set(key, action);
        if (!NOT_OPENED.includes(key) && app !== "android" && app !== "com.android.systemui") this.apps.add(app);
        break;
      }
    }
    return known;
  }

  /** Reads the screen. The old file goes first, or a dump that failed would show the page before as if it were this one. */
  async look(): Promise<Screen> {
    let said = "";
    for (let left = 3; left > 0; left--) {
      said = await this.shell(`rm -f ${DUMP}; uiautomator dump ${DUMP} 2>&1`);
      const xml = await this.adb("exec-out", `cat ${DUMP} 2>/dev/null`);
      if (xml.includes("<node")) return readScreen(xml);
      await this.pause(800);
    }
    throw new Trouble(`${NO_DUMP}\nIt said: ${said.trim() || "nothing"}`);
  }

  /** Opens a page from its beginning. Null if it does not open in the settings. */
  async open(action: string): Promise<Screen | null> {
    // 0x10008000 is a new task without the pages that were open before.
    const said = await this.shell(`am start -W -f 0x10008000 -a ${action} 2>&1`);
    if (/error|exception/i.test(said)) return null;
    await this.pause(900);
    const screen = await this.look();
    if (this.isSettings(screen.app)) return screen;
    await this.back();
    return null;
  }

  back = async () => {
    await this.shell("input keyevent KEYCODE_BACK");
    await this.pause(700);
  };

  /** Presses a row that opens a page. It reads the screen again first, because the page may have moved. */
  async enter(title: string): Promise<{ screen: Screen | null; refused: string }> {
    const before = await this.look();
    const row = before.rows.find((one) => one.title === title);
    const refused = row ? whyNotTap(row, before, this.isSettings) : "it is not on the screen any more";
    if (refused) return { screen: null, refused };
    await this.tap(row!.node);
    await this.pause(900);
    const screen = await this.look();
    if (this.isSettings(screen.app)) return { screen, refused: "" };
    await this.back();
    return { screen: null, refused: `it left the settings for ${screen.app}` };
  }

  private async tap(node: Node) {
    const { x, y } = centerOf(node);
    await this.shell(`input tap ${x} ${y}`);
  }

  /** Scrolls down a little less than a page. Null if there is nothing more, or no safe place for the finger. */
  async scroll(screen: Screen): Promise<Screen | null> {
    const place = this.isSettings(screen.app) ? whereToSwipe(screen) : null;
    if (!place) return null;
    await this.shell(`input swipe ${place.x} ${place.from} ${place.x} ${place.to} 700`);
    await this.pause(600);
    const next = await this.look();
    if (!this.isSettings(next.app)) {
      await this.back();
      return null;
    }
    // Of a row that is cut off at the top, only the summary may be left, and that is not its name.
    next.rows = next.rows.filter(({ node }) => node.box[1] > (above(node).find(({ scrollable }) => scrollable)?.box[1] ?? -1));
    const before = new Set(screen.rows.map(({ title }) => title));
    return next.rows.every(({ title }) => before.has(title)) ? null : next;
  }

  /** Opens the search of the settings. No screen if there is none that is surely it, and then [why] says what was there. */
  async openSearch(main: Screen): Promise<{ screen: Screen | null; why: string }> {
    const isIt = ({ id, text, desc }: Node) => /search/i.test(id) || /search|खोज|सर्च/i.test(`${text} ${desc}`);
    const bars = main.nodes.filter(isIt).flatMap((node) => [node, ...above(node).slice(0, 3), ...within(node)].find(({ clickable }) => clickable) ?? []);
    const bar = bars.find((node) =>
      node.enabled && this.isSettings(node.app) && !within(node).some((one) => isControl(one) || isDangerous(`${one.text} ${one.desc}`)));
    if (!bar || !this.isSettings(main.app)) return { screen: null, why: `No search bar on the main page. ${fieldsOf(main)}` };
    await this.tap(bar);
    await this.pause(1_000);
    const screen = await this.look();
    if (this.fieldIn(screen)) return { screen, why: "" };
    if (!this.isSettings(screen.app)) await this.back();
    return { screen: null, why: `No text field after pressing the search bar. ${fieldsOf(screen)}` };
  }

  /** The field of the search: the one that has the focus, or the only one if the phone does not say which has it. */
  private fieldIn(screen: Screen): Node | undefined {
    const fields = this.isSettings(screen.app) ? screen.nodes.filter(isField) : [];
    return fields.find(({ focused }) => focused) ?? (fields.length === 1 ? fields[0] : undefined);
  }

  /**
   * The search with a field that surely gets what is typed, or null. Typed keys go to whatever has the focus, and a space
   * presses a row or a switch. So if the field does not say that it has the focus, one letter must arrive in it first.
   */
  private async readyToType(screen: Screen, letter: string): Promise<Screen | null> {
    const field = this.fieldIn(screen);
    if (!field || field.focused) return field ? screen : null;
    if (!field.enabled || screen.nodes.some((one) => isControl(one) && covers(one, centerOf(field)))) return null;
    await this.tap(field);
    await this.pause(500);
    screen = await this.look();
    if (!this.isSettings(screen.app)) {
      await this.back();
      return null;
    }
    const before = this.fieldIn(screen);
    if (!before || before.focused) return before ? screen : null;
    // Something else has the focus.
    if (screen.nodes.some(({ focused }) => focused)) return null;
    await this.shell(`input text ${quoted(letter)}`);
    await this.pause(500);
    screen = await this.look();
    const text = this.fieldIn(screen)?.text ?? "";
    return text !== before.text && text.toLowerCase().includes(letter.toLowerCase()) ? screen : null;
  }

  /**
   * Types into the search. adb can only type English letters, and a Hindi keyboard may still make something else of them.
   * No screen if typing does not reach the field. Then nothing more may be typed, and [why] says what was there.
   */
  async search(term: string, screen: Screen): Promise<{ screen: Screen | null; isTyped: boolean; why: string }> {
    for (let left = 2; left > 0; left--) {
      const ready = await this.readyToType(screen, term.match(/[a-z]/i)?.[0] ?? "a");
      if (!ready) return { screen: null, isTyped: false, why: fieldsOf(await this.look()) };
      // KEYCODE_MOVE_END, then KEYCODE_DEL for each letter. This needs no button, whatever a brand calls it.
      await this.shell(`input keyevent 123${" 67".repeat(this.fieldIn(ready)!.text.length + 1)}`);
      await this.shell(`input text ${quoted(term.replaceAll(" ", "%s"))}`);
      await this.pause(800);
      screen = await this.look();
      if (isSame(this.fieldIn(screen)?.text ?? "", term)) {
        if (!resultsOf(screen).length) {
          await this.pause(800); // A slow phone is still searching.
          screen = await this.look();
        }
        return { screen, isTyped: true, why: "" };
      }
    }
    return { screen, isTyped: false, why: fieldsOf(screen) };
  }

  /** Leaves the phone as it was found. */
  tidyUp = async () => {
    await this.shell(`input keyevent KEYCODE_HOME; rm -f ${DUMP}`);
  };
}

// --- The crawl ---

export interface Crawl {
  /** The keys that this phone has a page for, and those that opened. */
  known: string[];
  opened: string[];
  mainPage: string[];
  places: Place[];
  found: Found[];
}

const isTypable = (term: string) => /^[\x20-\x7e]+$/.test(term);

/** The names of the settings that differ. Not their values, which can be private. */
export const changedSettings = (before: Map<string, string>, after: Map<string, string>) =>
  [...new Set([...before.keys(), ...after.keys()])].filter((name) => before.get(name) !== after.get(name)).sort();

/** What is new on [screen], added to the rows that were seen on the same page. */
const addRows = (rows: Place["rows"], screen: Screen) => {
  for (const { title, kind, node } of screen.rows) {
    if (!/search/i.test(node.id) && !rows.some((row) => isSame(row.title, title))) rows.push({ title, kind });
  }
};

export async function crawl(phone: Phone, info: Info, base: PlaybookFile[], walk: boolean, tell: (line: string) => void): Promise<Crawl> {
  const pages = await phone.pages();
  const result: Crawl = { known: [...pages.keys()], opened: [], mainPage: [], places: [], found: [] };

  tell("\n1. Pages that the phone can open by itself");
  for (const [key, action] of pages) {
    if (NOT_OPENED.includes(key)) continue;
    // The app opens the main page for a key that an older phone does not have a page for.
    if (key !== "settings" && action === DESTINATIONS.settings![0]) continue;
    let screen = await phone.open(action);
    if (!screen) {
      if (key === "settings") throw new Trouble("The settings did not open. Unlock the phone, and try again.");
      tell(`   ${key}: did not open in the settings`);
      continue;
    }
    result.opened.push(key);
    const place: Place = { key, trail: [screen.title], rows: [] };
    addRows(place.rows, screen);
    if (key === "settings") {
      // The whole main menu, because every way must begin there.
      for (let left = 6; left > 0 && screen; left--) {
        screen = await phone.scroll(screen);
        if (screen) addRows(place.rows, screen);
      }
      result.mainPage = place.rows.filter(({ kind }) => kind === "submenu").map(({ title }) => title);
    } else {
      result.places.push(place);
    }
    const rows = place.rows.filter(({ kind }) => kind !== "button");
    tell(`   ${key}: "${place.trail[0] || "no title"}"${PERSONAL.includes(key) ? `, ${rows.length} rows` : `\n      ${rows.map(({ title, kind }) => (kind === "submenu" ? title : `${title} [${kind}]`)).join(" | ")}`}`);
  }

  tell("\n2. The search of the settings");
  const main = pages.has("settings") ? await phone.open(pages.get("settings")!) : null;
  const search = main && (await phone.openSearch(main));
  let screen = search?.screen ?? null;
  let isExplained = false;
  if (!screen) tell(`   Its search did not open, so only the pages count.${search ? `\n   ${search.why}` : ""}`);
  if (!info.locale.startsWith("en")) tell(`   adb can type only English words, and this phone is in "${info.locale}". It may find little. --walk helps then.`);
  for (const topic of SETTING_TOPICS) {
    if (!screen || ELSEWHERE.includes(topic)) continue;
    const names = namesOf(topic, info.osSkin, base);
    const own = base.find((book) => book.osSkin === info.osSkin)?.settings[topic]?.searchTerms ?? [];
    for (const term of own.filter(isTypable).slice(0, 2)) {
      const typed: Awaited<ReturnType<Phone["search"]>> = await phone.search(term, screen);
      screen = typed.screen;
      if (!screen) {
        tell(`   ${topic}, "${term}": what is typed does not reach the search, so it ends here.\n   ${typed.why}`);
        break;
      }
      if (!typed.isTyped) {
        tell(`   ${topic}, "${term}": could not be typed${isExplained ? "" : `. ${typed.why}`}`);
        isExplained = true;
        continue;
      }
      const results = resultsOf(screen);
      const right = results.filter(({ title }) => names.includes(plain(title)));
      result.found.push(...results);
      tell(`   ${topic}, "${term}": ${right.length ? right.slice(0, 2).map(({ title, pages }) => [...pages, title].join(" > ")).join(" | ") : `not among ${results.length} results`}`);
      if (right.length) break;
    }
  }
  if (!walk) return result;

  tell("\n3. One step deeper");
  for (const key of WALKED) {
    const place = result.places.find((one) => one.key === key);
    if (place) await walkPage(phone, pages.get(key)!, place, result, tell);
  }
  return result;
}

/** Reads a page to two swipes further down, and looks into the rows that are worth it. */
async function walkPage(phone: Phone, action: string, place: Place, result: Crawl, tell: (line: string) => void) {
  const done = new Set<string>();
  /** The page again, scrolled as far as before. */
  const reach = async (swipes: number) => {
    let screen = await phone.open(action);
    for (let left = swipes; left > 0 && screen; left--) screen = await phone.scroll(screen);
    return screen;
  };
  let screen = await reach(0);
  for (let swipes = 0; screen; swipes++) {
    addRows(place.rows, screen);
    for (;;) {
      const row: Row | undefined = screen.rows.find(({ title, kind }) => kind === "submenu" && !done.has(title) && WORTH_A_LOOK.test(plain(title)));
      if (!row) break;
      done.add(row.title);
      const inside = await phone.enter(row.title);
      if (inside.refused) {
        tell(`   ${key(place)} > ${row.title}: not pressed or not read, because ${inside.refused}`);
      } else {
        const rows: Place["rows"] = [];
        addRows(rows, inside.screen!);
        result.places.push({ key: place.key, trail: [...place.trail, row.title], rows });
        tell(`   ${key(place)} > ${row.title}: ${rows.filter(({ kind }) => kind !== "button").map(({ title, kind }) => `${title} [${kind}]`).join(" | ") || "nothing with a name"}`);
        await phone.back();
      }
      const now = await phone.look();
      const isBack: boolean = phone.isSettings(now.app) && now.title === screen.title && now.rows.some(({ title }) => title === row.title);
      const again: Screen | null = isBack ? now : await reach(swipes);
      if (!again) return;
      screen = again;
    }
    if (swipes === 2) return;
    screen = await phone.scroll(screen);
  }
}
const key = ({ key, trail }: Place) => trail[0] || key;

// --- On the computer ---

const HELP = `Finds out where a connected phone keeps its settings. It changes nothing on the phone.

  bun run crawl-settings [options]

  --device <serial>  which phone, if there are more (see "adb devices")
  --search-only      only the pages and the search of the settings. This is what it does without --walk too
  --walk             also scroll some pages, and look one step deeper
  --out <path>       where to save it, instead of playbooks/crawled/
  --dry-run          show the file, and save nothing`;

function options(args: string[]) {
  try {
    const { values } = parseArgs({
      args,
      options: {
        device: { type: "string" }, out: { type: "string" }, help: { type: "boolean", short: "h" },
        "search-only": { type: "boolean" }, walk: { type: "boolean" }, "dry-run": { type: "boolean" },
      },
    });
    if (values.walk && values["search-only"]) throw new Error("Use either --walk or --search-only.");
    return values;
  } catch (error) {
    throw new Trouble(`${error instanceof Error ? error.message : error}\n\n${HELP}`);
  }
}

async function run(command: string[]): Promise<string> {
  let child;
  try {
    child = Bun.spawn(command, { stdout: "pipe", stderr: "pipe", timeout: 30_000 });
  } catch {
    throw new Trouble("adb was not found. Install the Android platform tools, and put them on the PATH.");
  }
  const [out, problem] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (/^(error: )?(device|adb: device).*(not found|offline|unauthorized)|no devices/im.test(problem)) throw new Trouble(`The phone is gone: ${problem.trim()}`);
  return out;
}

async function main() {
  const { device, out, help, walk = false, "dry-run": dryRun = false } = options(process.argv.slice(2));
  if (help) return console.log(HELP);

  const serial = chooseDevice(await run(["adb", "devices", "-l"]), device);
  let stopped = false;
  const adb: Adb = (...args) => run(["adb", "-s", serial, ...args]);
  // After Ctrl+C nothing may reach the phone any more, except for tidying up.
  const phone = new Phone((...args) => (stopped ? new Promise(() => {}) : adb(...args)));
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await new Phone(adb).tidyUp().catch(() => {});
    console.error("\nStopped. Nothing was saved.");
    process.exit(130);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  const base = loadPlaybooks().filter(({ model }) => !model);
  const info = await phone.info();
  console.log(`${info.manufacturer} ${info.model} (${serial}): Android ${info.androidVersion}, API ${info.sdkInt}, ${info.locale}, "${info.osSkin}"`);
  const madadIsOn = await phone.hasMadadOn();
  if (madadIsOn) console.log("Madad is switched on. Reading the screen from here interrupts it, so do not use it meanwhile.");
  console.log("Leave the phone unlocked, and do not touch it. This takes a few minutes. Ctrl+C stops it.");

  let seen: Crawl;
  try {
    await adb("shell", "input keyevent KEYCODE_WAKEUP");
    const before = await phone.allSettings();
    seen = await crawl(phone, info, base, walk, console.log);
    const changed = changedSettings(before, await phone.allSettings());
    console.log(changed.length
      ? `\nNOT the same as before: ${changed.join(", ")}\nThe phone changes some by itself. If one of them is a real setting, put it back, and add its page to DANGEROUS.`
      : `\nAll ${before.size} settings of the phone are the same as before.`);
  } finally {
    if (!stopped) await phone.tidyUp().catch(() => {});
  }

  const all = mapTopics(info.osSkin, seen.mainPage, seen.places, seen.found, base);
  const mapped = all.flatMap(({ path, ...one }) => (path ? [{ ...one, path }] : []));
  const book = toPlaybook(info, mapped);
  const problem = wrongIn(book);
  if (problem) throw new Error(`The playbook is not right: ${problem}`);

  console.log(`\nPages that open: ${seen.opened.length} of ${Object.keys(DESTINATIONS).length - NOT_OPENED.length}. Also on this phone, but not opened: ${seen.known.filter((one) => NOT_OPENED.includes(one)).join(", ") || "none"}`);
  console.log(`Settings found: ${mapped.length} of ${SETTING_TOPICS.length - ELSEWHERE.length}`);
  console.table(mapped.map(({ topic, path, note }) => {
    const [first] = path.preferredIntents;
    return { topic, opens: first, "then press": (path.stepsFromIntent?.[first!] ?? path.stepsFromRoot ?? []).join(" > ") || "(nothing)", control: path.control, how: note };
  }));
  for (const { topic, path, note } of all) if (!path) console.log(`Seen, but not where it is usual, so not saved: ${topic} at "${note}". If that is right, add it to the file by hand.`);
  const missing = SETTING_TOPICS.filter((topic) => !mapped.some((one) => one.topic === topic));
  console.log(`Not found, so base.json is used for them: ${missing.map((topic) => (ELSEWHERE.includes(topic) ? `${topic} (not in the settings)` : topic)).join(", ")}`);
  if (madadIsOn) console.log("Check that Madad is still switched on in the phone's accessibility settings.");

  if (!mapped.length) throw new Trouble("Nothing was found, so nothing is saved.");
  const file = resolve(out ?? `${import.meta.dir}/../playbooks/crawled/${fileNameOf(info)}`);
  if (dryRun) return console.log(`\nWould save this as ${file}:\n\n${format(book)}`);
  const isNew = !existsSync(file);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, format(book));
  console.log(`\n${isNew ? "Saved" : "Replaced"}: ${file}\nRead it through, and restart the server to use it.`);
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    if (!(error instanceof Trouble)) throw error;
    console.error(error.message);
    process.exit(1);
  }
}
