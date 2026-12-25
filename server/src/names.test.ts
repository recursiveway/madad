import { expect, test } from "bun:test";
import { type Named, whoFits as find } from "./names.ts";

const whoFits = (said: string, people: (string | Named)[]) =>
  find(said, people.map((person) => (typeof person === "string" ? { name: person } : person)));

test.each([
  ["आशु", "Ashu"], ["आशु", "Aashu"], ["प्रिया", "Priya"], ["Priya", "प्रिया"], ["नेहा", "Neha Didi"], ["मम्मी", "Mummy"],
  ["पापा", "Papa ❤️"], ["पूजा", "Pooja"], ["संजय", "Sanjay Gupta"], ["कृष्णा", "Krishna"], ["कृष्ण", "Krishna"], ["कमला", "Kamla"],
  ["चंदा", "Chanda"], ["विकास", "Vikas"], ["वैशाली", "Vaishali"], ["बंटी", "Bunty"], ["गुड्डू", "Guddu"], ["माँ", "Maa"],
  ["अंबिका", "Ambika"], ["राहुल", "Rahul"], ["मीनाक्षी", "Meenakshi"], ["दीपक", "Deepak"], ["सुनीता जी", "Sunita"],
  ["नेहा दीदी", "Neha"], ["डॉक्टर मेहता", "Dr Mehta"], ["रोहित बेटा", "Rohit Verma"], ["विजय", "Vijay"], ["गीता", "Geeta"], ["मुन्ना", "Munna"],
  ["रोहित बेटे", "Rohit Verma"], ["मुन्ने", "Munna"], ["मेरे बेटे रोहित", "Rohit"], ["अपनी प्रिया", "Priya"],
])("%s is %s", (said, saved) => expect(whoFits(said, [saved, "Zubin"])).toEqual([saved]));

test.each([
  ["मीना", "Meenakshi"], ["मीनाक्षी", "Meena"], ["राज", "Raju"], ["राजू", "Rajesh"], ["अमन", "Amna"], ["मामी", "Mummy"], ["मम्मी", "Mami"],
  ["रानी", "Rohini"], ["नेहा", "Priya Didi"], ["नेहा दीदी", "Priya Didi"], ["प्रिया वर्मा", "Priya Sharma"], ["", "Priya"], ["मोना", "Meena"],
  ["रीना", "Rani"], ["दादी", "Didi"], ["सीमा", "Soma"], ["नाना", "Nani"], ["चाचा", "Chachi"],
  ["बेटे", "Rohit"], ["मेरे बेटे", "Rohit"], ["मेरा", "Meera"], ["दादे", "Dadi"], ["आसू", "Ashu"],
])("%s is not %s", (said, saved) => expect(whoFits(said, [saved])).toEqual([]));

test("asks when several fit equally", () => {
  expect(whoFits("प्रिया", ["Priya Sharma", "Priya Verma", "Papa"])).toEqual(["Priya Sharma", "Priya Verma"]);
  expect(whoFits("दीदी", ["Neha Didi", "Priya Didi"])).toEqual(["Neha Didi", "Priya Didi"]);
});

test("prefers the closest", () => {
  expect(whoFits("प्रिया", ["Priya Sharma", "Priya"])).toEqual(["Priya"]);
  expect(whoFits("प्रिया वर्मा", ["Priya Sharma", "Priya Verma"])).toEqual(["Priya Verma"]);
  expect(whoFits("शर्मा वाली", ["Priya Sharma", "Priya Verma"])).toEqual(["Priya Sharma"]);
  expect(whoFits("नेहा दीदी", ["Neha", "Neha Didi"])).toEqual(["Neha Didi"]);
});

test("finds people by the other words they use", () => {
  const ashu = { name: "Ashu", alsoCalled: ["पोता", "छोटू", "Chhota Beta"] };
  const priya = { name: "Priya", alsoCalled: ["बेटी"] };
  const neha = { name: "Neha", alsoCalled: ["बेटी", "Doctor Didi"] };
  const family = [ashu, priya, neha];
  expect(whoFits("पोते", family)).toEqual(["Ashu"]);
  expect(whoFits("मेरे पोते", family)).toEqual(["Ashu"]);
  expect(whoFits("छोटू", family)).toEqual(["Ashu"]);
  expect(whoFits("छोटे बेटे", family)).toEqual(["Ashu"]);
  expect(whoFits("आशु", family)).toEqual(["Ashu"]);
  expect(whoFits("प्रिया बेटी", family)).toEqual(["Priya"]);
  expect(whoFits("बेटी", family)).toEqual(["Priya", "Neha"]);
  expect(whoFits("रोहित बेटा", [ashu, { name: "Rohit" }])).toEqual(["Rohit"]);
});

test("two people saved under one name stay two", () => {
  expect(whoFits("प्रिया", ["Priya", "Priya"])).toEqual(["Priya", "Priya"]);
});
