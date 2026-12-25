import { expect, test } from "bun:test";
import { whoFits } from "./names.ts";

test.each([
  ["आशु", "Ashu"], ["आशु", "Aashu"], ["प्रिया", "Priya"], ["Priya", "प्रिया"], ["नेहा", "Neha Didi"], ["मम्मी", "Mummy"],
  ["पापा", "Papa ❤️"], ["पूजा", "Pooja"], ["संजय", "Sanjay Gupta"], ["कृष्णा", "Krishna"], ["कृष्ण", "Krishna"], ["कमला", "Kamla"],
  ["चंदा", "Chanda"], ["विकास", "Vikas"], ["वैशाली", "Vaishali"], ["बंटी", "Bunty"], ["गुड्डू", "Guddu"], ["माँ", "Maa"],
  ["अंबिका", "Ambika"], ["राहुल", "Rahul"], ["मीनाक्षी", "Meenakshi"], ["दीपक", "Deepak"], ["सुनीता जी", "Sunita"],
  ["नेहा दीदी", "Neha"], ["डॉक्टर मेहता", "Dr Mehta"], ["रोहित बेटा", "Rohit Verma"], ["विजय", "Vijay"], ["गीता", "Geeta"], ["मुन्ना", "Munna"],
])("%s is %s", (said, saved) => expect(whoFits(said, [saved, "Zubin"])).toEqual([saved]));

test.each([
  ["मीना", "Meenakshi"], ["मीनाक्षी", "Meena"], ["राज", "Raju"], ["राजू", "Rajesh"], ["अमन", "Amna"], ["मामी", "Mummy"], ["मम्मी", "Mami"],
  ["रानी", "Rohini"], ["नेहा", "Priya Didi"], ["नेहा दीदी", "Priya Didi"], ["प्रिया वर्मा", "Priya Sharma"], ["", "Priya"], ["मोना", "Meena"],
  ["रीना", "Rani"], ["दादी", "Didi"], ["सीमा", "Soma"], ["नाना", "Nani"], ["चाचा", "Chachi"],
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
