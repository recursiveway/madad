import { beforeEach, expect, test } from "bun:test";
import { fake, request, resetFake, step } from "./fake-sarvam.ts";
import { agree, explainPaper, paperLanguage, readPaper, withoutRuleNumbers } from "./paper.ts";
import type { ClientMessage, Screen, ServerMessage } from "./protocol.ts";
import { Session } from "./session.ts";

beforeEach(resetFake);

const never = new AbortController().signal;
const OTP = "ओटीपी किसी को मत बताइए।";
const BILL = "यह बिजली का बिल है। 1,240 रुपये भरने हैं।";
const RIGHT = { problem: "none", is_right: true };
const WRONG = { problem: "The condition is turned around", is_right: false };

// --- Reading ---

test("the same number may be written in different ways", () => {
  expect(agree("<table><tr><td>कुल</td><td>₹१,२४०.००</td></tr></table>", "| कुल | ₹1240 |")).toContain("1,240.00");
});

test("hides a number that was read in two ways, and keeps the others", () => {
  const paper = (account: string) => `Deposit ${account} of Rs 50,000 pays Rs 53,625 on 15 January 2027 at branch 6 in room 4 from 10 to 3`;
  expect(agree(paper("4471"), paper("6471"))).toBe(paper("[?]"));
});

test.each([
  ["different numbers", "Pay 988 by 10 January 2027", "Pay 198 by 10 January 2023"],
  ["different words", "Page one of a worksheet for you", "उत्तर विद्युत वितरण निगम"],
  ["nothing to read", "", ""],
])("is not clear: %s", (_, first, second) => expect(agree(first, second)).toBeNull());

test("a page of which nearly every word is the same is clear, and only the numbers that differ are left out", () => {
  const page = (...numbers: string[]) => `The contractor shall return all uniforms keys and equipment within ${numbers[0]} days and pay a penalty of Rs ${numbers[1]} for each breach of section ${numbers[2]} from ${numbers[3]} March`;
  expect(agree(page("7", "15,250", "71", "12"), page("7", "15.250", "71", "12"))).toBe(page("7", "[?]", "71", "12"));
  expect(agree(page("7", "15,250", "71", "12"), page("1", "75,250", "77", "12"))).toBeNull();
});

const picture = (name: string) => new TextEncoder().encode(name) as Uint8Array<ArrayBuffer>;
const SMALL = { printed: [{ text: "Tbe contractar shaII pay Rs 750 by" }], mixed: [{ text: "The contractor shall pay Rs 150 by" }] };
const LARGE = { "printed-half": [{ text: "The contractor shall pay Rs 750." }], "mixed-half": [{ text: "The contractor shall pay Rs 750." }] };

test("small print on the screen is read in halves", async () => {
  fake.page = { ...SMALL, ...LARGE };
  const reading = await readPaper(picture("whole"), "hi-IN", never, undefined, [picture("half"), picture("half")]);
  expect(reading).toEqual({ text: "The contractor shall pay Rs 750.\nThe contractor shall pay Rs 750." });
  expect(fake.pageLanguages).toHaveLength(6);
  expect((await readPaper(picture("whole"), "hi-IN", never)).problem).toBe("blurred");
});

test("the halves cost nothing when the whole page can be read", async () => {
  await readPaper(picture("whole"), "hi-IN", never, undefined, [picture("half"), picture("half")]);
  expect(fake.pageLanguages).toHaveLength(2);
});

test("compares the numbers of every Indian script", () => {
  expect(agree("ભાડું ૧૨,૦૦૦ રૂપિયા", "ભાડું 12000 રૂપિયા")).toBe("ભાડું 12,000 રૂપિયા");
  expect(agree("ભાડું ૧૨,૦૦૦ રૂપિયા", "ભાડું ૭૨,૦૦૦ રૂપિયા")).toBeNull();
  expect(agree("வாடகை ௧௨௦", "வாடகை 120")).toBe("வாடகை 120");
});

test.each([
  ["मेरे पास एक agreement है, वो गुजराती में है।", "gu-IN"],
  ["यह कागज़ Marathi में लिखा है, समझा दो", "mr-IN"],
  ["यह कागज़ पढ़ दो", "hi-IN"],
  ["यह English में है, हिंदी में बताओ", "en-IN"],
  ["उसपे English और गुजराती में कुछ लिखा हुआ है, पढ़ के सुनाओ", "gu-IN"],
  ["यह कागज़ मुझे गुजराती में बताओ", "hi-IN"],
])("%s: is in %s", (said, language) => expect(paperLanguage([said])).toBe(language));

const photo = new Uint8Array([1]);

test("reads a photo in both modes, and leaves out what the model says about pictures", async () => {
  const picture = { text: "A brown table", layout_tag: "image", bbox_norm: [0, 0, 1, 1] };
  fake.page = { printed: [{ text: "Bill 1,240.00", bbox_norm: [0.1, 0.1, 0.9, 0.2] }, picture], mixed: [{ text: "Bill 1240" }] };
  expect(await readPaper(photo, "hi-IN", never)).toEqual({ text: "Bill 1,240.00" });
});

test("sees that a paper is not whole", async () => {
  fake.page.printed = [{ text: "Bill 1,240.00", bbox_norm: [0.4, 0.1, 1, 0.2] }];
  expect(await readPaper(photo, "hi-IN", never)).toMatchObject({ problem: "cut off", text: "Bill 1,240.00" });
});

// --- Explaining ---

test("explains an ordinary paper", async () => {
  fake.replies = [BILL, RIGHT];
  expect(await explainPaper("Bill 1,240.00", never)).toEqual({ verdict: "clear", say: BILL });
});

test("adds the advice to ask the family when the fraud check is not sure", async () => {
  fake.replies = [BILL, RIGHT];
  fake.prism = { scam: 0.4, trick: "other" };
  const { verdict, say } = await explainPaper("Bill 1,240.00", never);
  expect(verdict).toBe("unsure");
  expect(say).toBe(`${BILL} कुछ भी करने से पहले घर में किसी से पूछ लीजिए। ${OTP}`);
});

test("explains again when the explanation was wrong", async () => {
  fake.replies = ["गलत।", WRONG, BILL, RIGHT];
  expect((await explainPaper("Bill 1,240.00", never)).say).toBe(BILL);
});

test("says nothing about a paper that it explained wrongly twice", async () => {
  fake.replies = ["गलत।", WRONG, "फिर गलत।", WRONG];
  const { verdict, say } = await explainPaper("Bill 1,240.00", never);
  expect(verdict).toBe("not understood");
  expect(say).not.toContain("गलत।");
});

test("warns about a fraud on paper, and repeats nothing of it", async () => {
  fake.prism = { scam: 0.93, trick: "prize" };
  fake.replies = ["आपने कार जीती है।", RIGHT];
  const { verdict, say } = await explainPaper("You won a car", never);
  expect(verdict).toBe("fraud");
  expect(say).toStartWith("सावधान! यह कागज़ धोखा लगता है। ऐसे कागज़ पैसे या इनाम का लालच");
  expect(say).toEndWith(OTP);
  expect(say).not.toMatch(/कार जीती|मैसेज|लिंक/);
  while (fake.replies.length) await Bun.sleep(1); // The explanation nobody hears must not reach into the next test.
});

test.each([
  "Tab. Amlodipine 5 mg 1-0-0 x 30 days", "Metformin [?] mg", "पैरासिटामोल ५०० मि.ग्रा.", "1 गोली रात को", "Rx",
  "सुबह शाम 1 - 0 - 1", "Capsule after food", "यह दवाई खाने के बाद लें",
])("never reads out medicine, even when the fraud check fails: %s", async (paper) => {
  fake.prism = 422;
  fake.replies = ["रोज़ दो लीजिए।", RIGHT];
  const { verdict, say } = await explainPaper(paper, never);
  expect(verdict).toBe("medicine");
  expect(say).toContain("डॉक्टर");
  expect(fake.asked).toEqual([]); // No model was asked to explain it.
});

test.each([
  "Crocin 650 BD x 5 days", "Syp. Ambrolite 5 ml", "Cap. Omez", "Inj. Vit B12", "Dolo 650 1–0–1", "Shelcal ½ - 0 - ½", "Ecosprin ०-१-०",
  "Montek once a day", "Pan 40 before food", "Dr. A. Sample, MBBS", "Thyronorm 50 खाली पेट", "क्रोसिन दिन में दो बार", "सुबह-शाम एक", "सुबह, दोपहर, शाम 1",
  "2 चम्मच रात को", "ख़ुराक: एक", "इंजेक्शन लगवाएं", "आँख में दो बूँद", "खाने के बाद", "५०० मि.ग्रा.", "10 मि.ली.", "दवाइयाँ",
])("takes this for medicine: %s", async (paper) => {
  fake.replies = [BILL, RIGHT];
  expect((await explainPaper(paper, never)).verdict).toBe("medicine");
});

test("trusts the model when it says that a paper is about medicine", async () => {
  fake.replies = ["MEDICINE"];
  expect((await explainPaper("Haemoglobin 9.1", never)).verdict).toBe("medicine");
});

test.each(["Due date 01-01-2027, table no. 5", "बिजली का बिल 1,240 रुपये, 10-1-2027", "Capital account, Tablighi road", "MG Road 14", "राशि ₹500 मिली", "पानी सुबह-शाम आएगा", "152 units", "खाते के बाद", "Phone 011-2-3456", "Hdfc 500 HSBC", "दबाव"])(
  "does not take this for medicine: %s",
  async (paper) => {
    fake.replies = [BILL, RIGHT];
    expect((await explainPaper(paper, never)).verdict).toBe("clear");
  },
);

// --- On the phone ---

const HOME: Screen = { app: "home", appName: "Home", title: "", labels: [{ text: "Phone", role: "button", box: [0, 200, 1000, 250], tappable: true }] };
const SPEAK: ClientMessage = { type: "speak", audio: "", names: [], openable: [], screen: HOME };
const PHOTO: ClientMessage = { type: "photo", photo: "AQ==" };
const aboutPaper = request({ goal: "Read the paper", call: "none", who: "", is_about_person: false, is_about_paper: true, say: "कागज़ पढ़ते हैं।" });

function phone() {
  const sent: ServerMessage[] = [];
  const session = new Session((message) => sent.push(message));
  const say = async (text: string, reply: object) => {
    fake.heard = text;
    fake.replies = [reply, ...fake.replies];
    await session.handle(SPEAK);
  };
  return { sent, session, say };
}

test("asks for a photo of the paper, then explains it", async () => {
  const { sent, session, say } = phone();
  await say("यह कागज़ क्या कह रहा है?", aboutPaper);
  expect(sent.map(({ type }) => type)).toEqual(["heard", "photo"]);

  fake.replies = [BILL, RIGHT];
  await session.handle(PHOTO);
  expect(sent.at(-1)).toMatchObject({ type: "say", say: BILL, done: true, callHome: false });
});

test("asks for another photo, but not for ever", async () => {
  const { sent, session, say } = phone();
  await say("यह चिट्ठी पढ़ दो", aboutPaper);
  fake.page.mixed = [{ text: "Something else 7" }];
  await session.handle(PHOTO);
  expect(sent.at(-1)).toMatchObject({ type: "photo", say: expect.stringContaining("साफ़ नहीं") });
  await session.handle(PHOTO);
  expect(sent.at(-1)).toMatchObject({ type: "photo" });
  await session.handle(PHOTO);
  expect(sent.at(-1)).toMatchObject({ type: "say", done: true, callHome: true });
});

test.each(["fraud", "medicine"])("offers to phone the family about %s", async (about) => {
  const { sent, session, say } = phone();
  await say("यह कागज़ पढ़ दो", aboutPaper);
  if (about === "fraud") fake.prism = { scam: 0.93, trick: "blocked" };
  else fake.page = { printed: [{ text: "Tab. Metformin 500 mg" }], mixed: [{ text: "Tab. Metformin 500 mg" }] };
  fake.replies = [BILL, RIGHT];
  await session.handle(PHOTO);
  expect(sent.at(-1)).toMatchObject({ type: "say", done: true, callHome: true });
  while (about === "fraud" && fake.replies.length) await Bun.sleep(1);
});

test("opens the camera again when they only comment, and leaves it when they want something else", async () => {
  const { sent, say } = phone();
  await say("यह कागज़ पढ़ दो", aboutPaper);
  await say("बटन कहाँ है", { ...aboutPaper, only_going_on: true });
  expect(sent.at(-1)).toMatchObject({ type: "photo" });
  fake.replies = [step({ say: "मैसेज खोलिए।" })];
  await say("नहीं, मैसेज", request({ goal: "Read the message", call: "none", who: "", is_about_person: false }));
  expect(sent.at(-1)).toMatchObject({ type: "say", say: "मैसेज खोलिए।" });
});

test.each(["कैमरा बंद करो", "Camera बंद कर दो", "रहने दो", "नहीं पढ़ना है", "मत पढ़ो", "छोड़ो", "फ़ोटो नहीं लेनी", "stop"])("leaves the paper after: %s", async (text) => {
  const { sent, say } = phone();
  await say("यह कागज़ पढ़ दो", aboutPaper);
  await say(text, aboutPaper);
  expect(sent.at(-1)).toMatchObject({ type: "say", say: "ठीक है, यह कागज़ रहने देते हैं।", done: true });

  // The model also calls this the same task, but not about a paper.
  await say("यह कागज़ पढ़ दो", aboutPaper);
  await say(text, { ...aboutPaper, only_going_on: true, is_about_paper: false });
  expect(sent.at(-1)).toMatchObject({ type: "say", done: true });
});

test.each(["मैं नहीं पढ़ पा रहा", "फ़ोटो कैसे लूँ", "अब क्या करूँ", "रुको"])("keeps the camera after: %s", async (text) => {
  const { sent, say } = phone();
  await say("यह कागज़ पढ़ दो", aboutPaper);
  await say(text, aboutPaper);
  expect(sent.at(-1)).toMatchObject({ type: "photo" });
});

test("does something else instead of the paper", async () => {
  const { sent, say } = phone();
  await say("यह कागज़ पढ़ दो", aboutPaper);
  fake.replies = [step({ say: "मैसेज खोलिए।" })];
  await say("कागज़ नहीं पढ़ना, मैसेज पढ़ दो", request({ goal: "Read the message", call: "none", who: "", is_about_person: false }));
  expect(sent.at(-1)).toMatchObject({ say: "मैसेज खोलिए।" });
});

test.each([["यह क्या लिखा है", false], ["बिल्कुल समझ नहीं आया", false], ["काग़ज़ पढ़ दो", true], ["यह bill कितने का है", true], ["दो चिट्ठियाँ आई हैं", true]])(
  "%s: opens the camera is %p, although the model always takes it for a paper",
  async (text, opens) => {
    const { sent, say } = phone();
    fake.replies = [step()];
    await say(text, aboutPaper);
    expect(sent.at(-1)!.type === "photo").toBe(opens);
  },
);

const AGREEMENT = "मेरे पास एक agreement है लेकिन मुझे समझ में नहीं आ रहा उसपे क्या लिखा हुआ है क्योंकि वो गुजराती में है।";
test.each([
  [AGREEMENT, true],
  ["मेरे पास यह घर का एग्रीमेंट है, इसमें क्या लिखा है बताओ", false], // "इसमें" can also be the screen, so the model decides.
  ["मेरे पास एक सर्टिफिकेट है, पढ़ दो", true],
  ["मेरे पास WhatsApp पर एक document आया है, पढ़ दो", false],
  ["मेरे पास SBI card है, balance बताओ", false],
])("%s: opens the camera is %p, although the model does not take it for a paper", async (text, opens) => {
  const { sent, say } = phone();
  fake.replies = [step()];
  await say(text, { ...aboutPaper, is_about_paper: false });
  expect(sent.at(-1)!.type === "photo").toBe(opens);
});

test("reads a paper in the language that they said it is in", async () => {
  const { sent, session, say } = phone();
  await say(AGREEMENT, { ...aboutPaper, is_reading_screen_text: true });
  expect(sent.at(-1)).toMatchObject({ type: "photo" });
  fake.replies = [BILL, RIGHT];
  await session.handle(PHOTO);
  expect(fake.pageLanguages).toEqual(["gu-IN", "gu-IN"]);
});

// --- Poor photos ---

const LETTER = "Dear customer, the meeting of the housing society about the new water tank will be held in the hall on";
const roughly = { printed: [{ text: `${LETTER} 15 January 2027 at 6` }], mixed: [{ text: `${LETTER} 18 March 2021 at 9` }] };
const cutOff = { printed: [{ text: `${LETTER} 15 January`, bbox_norm: [0.1, 0.1, 1, 0.9] }], mixed: [{ text: `${LETTER} 15 January` }] };
const ABOUT = "यह सोसाइटी की चिट्ठी है। पानी की नई टंकी पर मीटिंग होगी।";

test("a photo of which only the numbers are unsure can still be told roughly", async () => {
  fake.page = roughly;
  expect(await readPaper(photo, "hi-IN", never)).toMatchObject({ problem: "blurred", text: expect.stringContaining("water tank") });
  fake.page = { printed: [{ text: LETTER }], mixed: [{ text: "Something else, with hardly any of the same words in it at all" }] };
  expect((await readPaper(photo, "hi-IN", never)).text).toBeUndefined();
});

test("tells no number of a blurred photo to the model, also not one that was read twice the same", async () => {
  fake.replies = [ABOUT, RIGHT];
  const { say } = await explainPaper(`${LETTER} 15 January, pay 4500`, never, "blurred");
  expect(fake.asked[0]).not.toMatch(/4500|15 January/);
  expect(say).toStartWith(ABOUT);
  expect(say).toContain("रकम, तारीख और नंबर मैं नहीं बता सकता");
});

test("leaves out only the sentence with what could not be read", async () => {
  fake.replies = ["यह बिजली का बिल है। [?] रुपये भरने हैं। दफ़्तर जाना है।", RIGHT];
  const { say } = await explainPaper(LETTER, never, "cut off");
  expect(say).toStartWith("यह बिजली का बिल है। दफ़्तर जाना है। कागज़ का किनारा");
});

test("still finds medicine in a blurred photo by its numbers", async () => {
  expect((await explainPaper("Xyz 1-0-1", never, "blurred")).verdict).toBe("medicine");
});

test("never gives an Aadhaar number to the model that explains, and tells it what was wrong before", async () => {
  fake.replies = ["इस पर फ़ोन नंबर है।", { problem: "The paper has no phone number", is_right: false }, "यह आधार कार्ड है।", RIGHT];
  expect((await explainPaper("Unique Identification Authority of India, Asha Sample, 1234 5678 9012", never)).say).toBe("यह आधार कार्ड है।");
  expect(fake.asked.join()).not.toContain("5678");
  expect(fake.asked[2]).toContain("The paper has no phone number");
});

const told = (message: ServerMessage | undefined) => message as Extract<ServerMessage, { type: "say" }>;

test("tells at once what is on a paper of which only the edge is missing", async () => {
  const { sent, session, say } = phone();
  await say("यह कागज़ पढ़ दो", aboutPaper);
  fake.page = cutOff;
  fake.replies = [ABOUT, RIGHT];
  await session.handle(PHOTO);
  expect(told(sent.at(-1))).toMatchObject({ type: "say", done: true });
  expect(told(sent.at(-1)).say).toStartWith(ABOUT);
  expect(told(sent.at(-1)).say).toContain("कुछ छूट भी सकता है");
});

test("asks for one better photo of a blurred paper, and then tells the better one of both without numbers", async () => {
  const { sent, session, say } = phone();
  await say("यह कागज़ पढ़ दो", aboutPaper);
  fake.page = roughly;
  await session.handle(PHOTO);
  expect(sent.at(-1)).toMatchObject({ type: "photo" });
  fake.page = { printed: [{ text: "Page one" }], mixed: [{ text: "कुछ और" }] };
  fake.replies = [ABOUT, RIGHT];
  await session.handle(PHOTO);
  expect(told(sent.at(-1))).toMatchObject({ type: "say", done: true, callHome: true });
  expect(told(sent.at(-1)).say).toStartWith(ABOUT);
  expect(told(sent.at(-1)).say).toContain("रकम, तारीख और नंबर मैं नहीं बता सकता");
});

// --- All of a paper ---

const LONG = [{ text: `${LETTER} Monday. `.repeat(5) }];
const ALL = "यह सोसाइटी की चिट्ठी है। सोमवार को हॉल में मीटिंग है। सबको आना है।";

async function summedUp() {
  const one = phone();
  await one.say("यह कागज़ पढ़ दो", aboutPaper);
  fake.page = { printed: LONG, mixed: LONG };
  fake.replies = [ABOUT, RIGHT];
  await one.session.handle(PHOTO);
  expect(told(one.sent.at(-1))).toMatchObject({ type: "say", done: false, listen: true, offer: { yes: "हाँ, पूरा पढ़ो" } });
  expect(told(one.sent.at(-1)).say).toBe(`${ABOUT} पूरा पढ़कर सुनाऊँ?`);
  return one;
}

test.each(["हाँ", "पूरा पढ़ के बताओ", "button"])("reads all of a long paper after the summary: %s", async (answer) => {
  const { sent, session } = await summedUp();
  fake.replies = [ALL, RIGHT];
  fake.heard = answer;
  await session.handle(answer === "button" ? { type: "permission", allowed: true, screen: HOME } : SPEAK);
  expect(told(sent.at(-1))).toMatchObject({ type: "say", done: true, say: ALL });
  expect(fake.asked.at(-2)).toContain("everything that the paper says");
  expect(fake.asked.at(-2)).not.toContain("Otherwise write 2 to 4 sentences");
});

test("leaves it at the summary after a no, and waits quietly before that", async () => {
  const { sent, session, say } = await summedUp();
  await session.handle({ type: "screen", why: "changed", screen: HOME });
  expect(sent.at(-1)).toMatchObject({ type: "wait" });
  fake.replies = [];
  fake.heard = "नहीं";
  await session.handle(SPEAK);
  expect(told(sent.at(-1))).toMatchObject({ type: "say", done: true, say: "ठीक है, रहने देते हैं।" });
  void say;
});

test("reads all of it at once if they asked for that", async () => {
  const { sent, session, say } = phone();
  await say("यह कागज़ पूरा पढ़ के सुनाओ", aboutPaper);
  fake.page = { printed: LONG, mixed: LONG };
  fake.replies = [ALL, RIGHT];
  await session.handle(PHOTO);
  expect(told(sent.at(-1))).toMatchObject({ type: "say", done: true, say: ALL });
});

test.each([
  ["मैं फिर से photo खींचता हूँ।", true],
  ["फ़ोटो दोबारा लेता हूँ", true],
  ["पूरा पढ़ के बताओ, मैं फिर से photo भेज रहा हूँ।", true],
  ["फिर से फ़ोटो लो", true],
  ["पूरा पढ़ के बताओ", true],
  ["इस photo में क्या लिखा हुआ है वो पढ़ के बताओ", false],
  ["WhatsApp पे photo भेज दो", false],
])("after a paper that it could not read, %s: opens Madad's camera is %p", async (text, opens) => {
  const { sent, session } = phone();
  fake.heard = text;
  fake.goesOn = 0.82;
  fake.replies = [request({ goal: "Take a photo again", call: "none", who: "", is_about_person: false, app_name: "Camera" }), step()];
  await session.handle({ ...SPEAK, earlier: [{ secondsAgo: 15, asked: "मेरे पास एक document है वो गुजराती में है, पढ़ के सुनाओ", appName: "Home", answer: "फ़ोटो साफ़ नहीं आ रही" }] });
  expect(sent.at(-1)!.type === "photo").toBe(opens);
  if (opens) {
    fake.replies = [BILL, RIGHT];
    await session.handle(PHOTO);
    expect(fake.pageLanguages).toEqual(["gu-IN", "gu-IN"]);
  }
});

test("the numbers of the rules in a contract are not said again and again", () => {
  const told = "यह एक कॉन्ट्रैक्ट है। नियम 12 के अनुसार, सामान वापस करना होगा। नियम 12.3 में लिखा है कि रसीद रखनी है। धारा 4 (ख) के तहत, रिश्वत मना है। नियम 15 कहता है कि देरी माफ़ है।";
  expect(withoutRuleNumbers(told)).toBe("यह एक कॉन्ट्रैक्ट है। सामान वापस करना होगा। रसीद रखनी है। रिश्वत मना है। देरी माफ़ है।");
  const other = "कमरा नंबर 6 में जाना है। आपको 15 दिन के अंदर, सभी नियम मानने होंगे।";
  expect(withoutRuleNumbers(other)).toBe(other);
});
