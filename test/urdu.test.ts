import { readdirSync, readFileSync } from "node:fs";
import { missingUrdu } from "karobar-core/testing";
import { urdu as core } from "karobar-core/ui";
import { expect, it } from "vitest";
import { labels, urdu } from "../src/web/urdu.ts";

const screens = readdirSync("src/web").filter((f) => /\.tsx?$/.test(f) && f !== "urdu.ts").map((f) => `src/web/${f}`);
const server = ["school", "students", "attendance", "fees", "exams", "common"].map((f) => `src/${f}.ts`);

it("has Urdu for every phrase on screen", () => {
  expect(missingUrdu([...screens, ...server], urdu)).toEqual([]);
  expect(Object.keys(labels).filter((key) => !urdu[key])).toEqual([]);
});

it("has Urdu for phrases kept in lists and picked by a rule", () => {
  // Any capitalised text in quotes that reads like a phrase, except what a person never sees.
  const never = /^(GET|POST|PUT|PATCH|DELETE|Enter|Asia|Page|PKR|Archivo|Noto|UTC|Karobar)/;
  const found = screens.concat(server).flatMap((f) => [...readFileSync(f, "utf8").matchAll(/(?<=[[(:?] ?|: |, |\? )"([A-Z][a-z]+(?: [^"$\\]+)?)"/g)].map((m) => m[1]!));
  expect([...new Set(found)].filter((text) => !never.test(text) && !urdu[text] && !core[text] && !urdu[`${text} not found`])).toEqual([]);
});
