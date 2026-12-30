import { randomUUID } from "node:crypto";
import { checkAccess, type Call } from "karobar-core/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Student } from "../src/shared.ts";
import { openSchool, type TestSchool } from "./school.ts";

let s: TestSchool;
let mine: { classId: string; sectionId: string }, theirs: typeof mine;
let ali: Student, zara: Student;
let maths: string, exam: string;
beforeAll(async () => {
  s = await openSchool();
  // "teacher" is the class teacher of one section, and teaches maths there. "teacher2" has the other.
  [mine, theirs] = [await s.klass(), await s.klass({ teacher: s.staff.teacher2! })];
  ali = await s.admit(mine.sectionId, { healthNote: "Asthma", collectors: "Uncle Tariq" });
  zara = await s.admit(theirs.sectionId, { name: "Zara" });
  await s.principal("PUT", `/api/students/${ali.id}/discount`, { discount: { kind: "rupees", value: 10_000, reason: "Scholarship" } });
  await s.billed(s.month(-1));
  maths = (await s.principal("POST", `/api/classes/${mine.classId}/subjects`, { name: "Maths", total: 1_000, pass: 330 })).body.id;
  await s.principal("POST", `/api/classes/${mine.classId}/subjects`, { name: "Urdu", total: 1_000, pass: 330 });
  await s.principal("PATCH", `/api/sections/${mine.sectionId}`, { name: "A", teacherId: s.staff.teacher, active: true, teaching: [{ subjectId: maths, teacherId: s.staff.teacher }] });
  exam = (await s.principal("POST", "/api/exams", { id: randomUUID(), name: "First term", starts: s.day(-2), ends: s.day() })).body.id;
});
afterAll(() => s.shop.close());

/** Every field name anywhere in an answer. */
const fieldsOf = (value: unknown): string[] => Array.isArray(value) ? [...new Set(value.flatMap(fieldsOf))]
  : value && typeof value === "object" ? [...new Set(Object.entries(value).flatMap(([k, v]) => [k, ...fieldsOf(v)]))] : [];

it("lets each role do its own job and no more", async () => {
  const [office, teaching, everyone, principal] = [["cashier", "manager"], ["teacher", "manager"], ["teacher", "cashier", "manager"], ["manager"]];
  expect(await checkAccess(s.shop, {
    "GET /api/school": everyone, "PATCH /api/school": [], "POST /api/years": [], "PATCH /api/years/:id": [],
    "GET /api/fee-heads": office, "POST /api/fee-heads": [], "PATCH /api/fee-heads/:id": [],
    "GET /api/sections": everyone, "GET /api/sections/:id/students": teaching, "PATCH /api/sections/:id": principal,
    "GET /api/sections/:id/move": principal, "POST /api/sections/:id/move": principal,
    "GET /api/classes": principal, "POST /api/classes": principal, "PATCH /api/classes/:id": principal, "PUT /api/classes/:id/fees": principal,
    "POST /api/classes/:id/subjects": principal, "PATCH /api/subjects/:id": principal, "POST /api/classes/:id/sections": principal, "GET /api/teachers": principal,
    "GET /api/holidays": principal, "POST /api/holidays": principal, "DELETE /api/holidays/:day": principal,
    "GET /api/students": office, "GET /api/students/:id": office, "POST /api/students": office, "PATCH /api/students/:id": office,
    "POST /api/students/:id/leave": office, "POST /api/students/:id/return": office, "PUT /api/students/:id/discount": principal,
    "GET /api/families": office, "GET /api/families/:id": office, "PATCH /api/families/:id": office, "POST /api/families/:id/payments": office,
    "GET /api/attendance/:id/:day": teaching, "PUT /api/attendance/:id/:day": teaching, "GET /api/attendance/:id": teaching,
    "GET /api/today/teacher": teaching, "GET /api/today/office": office,
    "GET /api/fees/plan": office, "POST /api/fees": office, "GET /api/fees/late": office, "POST /api/fees/late": office, "GET /api/fees/report": principal,
    "GET /api/defaulters": office, "GET /api/slips": office,
    "GET /api/exams": teaching, "POST /api/exams": principal, "GET /api/exams/:id": teaching, "PATCH /api/exams/:id": principal,
    "GET /api/exams/:id/papers": principal, "PUT /api/exams/:id/papers": principal,
    "GET /api/marks/:exam/:section/:subject": teaching, "PUT /api/marks/:exam/:section/:subject": teaching,
    "GET /api/results/:exam/:section": teaching, "POST /api/results/:exam/:section/lock": principal,
    // The core's own routes, for the role this app adds.
    "GET /api/items": office, "GET /api/sales?from=2026-01-01&to=2026-01-02": office, "GET /api/shift": office, "GET /api/reports?from=2026-01-01&to=2026-01-02": principal,
    "GET /api/audit?from=2026-01-01&to=2026-01-02": principal, "GET /api/staff": [],
  }, ["/api/school", "/api/years", "/api/fee", "/api/sections", "/api/classes", "/api/subjects", "/api/teachers", "/api/holidays", "/api/students", "/api/families",
    "/api/attendance", "/api/today", "/api/defaulters", "/api/slips", "/api/exams", "/api/marks", "/api/results"])).toEqual([]);
});

it("closes the core's customer list and till, which know nothing of campuses", async () => {
  for (const who of [s.owner, s.principal, s.office]) {
    for (const [method, url] of [["GET", "/api/customers"], ["GET", `/api/customers/${ali.familyId}`], ["PATCH", `/api/customers/${ali.familyId}`],
      ["POST", `/api/customers/${ali.familyId}/payments`], ["POST", "/api/customers"], ["POST", "/api/sales"]] as const) {
      expect((await who(method, url, method === "GET" ? undefined : {})).status, `${method} ${url}`).toBe(404);
    }
  }
});

describe("a teacher", () => {
  it("gets nothing about money, in any answer", async () => {
    const answers = await Promise.all(["/api/school", "/api/sections", `/api/sections/${mine.sectionId}/students`, "/api/today/teacher", `/api/attendance/${mine.sectionId}/${s.day()}`,
      `/api/attendance/${mine.sectionId}?month=${s.month()}`, "/api/exams", `/api/exams/${exam}`, `/api/marks/${exam}/${mine.sectionId}/${maths}`, `/api/results/${exam}/${mine.sectionId}`]
      .map((url) => s.teacher("GET", url)));
    expect(answers.map((a) => a.status)).toEqual(answers.map(() => 200));
    const fields = new Set(answers.flatMap((a) => fieldsOf(a.body)));
    for (const secret of ["balance", "discount", "discountReason", "amount", "gross", "fees", "fee", "lateFee", "dueDay", "bankDetails", "familyId", "address", "born", "entries", "collected"]) {
      expect(fields.has(secret), secret).toBe(false);
    }
    // The same page does tell the office.
    expect(fieldsOf((await s.office("GET", "/api/school")).body)).toContain("lateFee");
  });

  it("gets how to reach the family and the health note, for their own class only", async () => {
    const { body } = await s.teacher("GET", `/api/sections/${mine.sectionId}/students`);
    expect(body).toEqual([{ id: ali.id, number: ali.number, name: "Ali Raza", guardian: "Raza Ahmed", phone: "0300-1234567", healthNote: "Asthma", collectors: "Uncle Tariq" }]);
    expect((await s.teacher("GET", "/api/sections")).body.map((x: { id: string }) => x.id)).toEqual([mine.sectionId]);
  });

  it("can't read or mark another teacher's section by changing the address", async () => {
    const day = s.day();
    const tries: [Parameters<Call>[0], string, object?][] = [
      ["GET", `/api/sections/${theirs.sectionId}/students`], ["GET", `/api/attendance/${theirs.sectionId}/${day}`], ["GET", `/api/attendance/${theirs.sectionId}?month=${s.month()}`],
      ["PUT", `/api/attendance/${theirs.sectionId}/${day}`, { version: 0, away: [{ id: zara.id, mark: "absent" }] }],
      ["GET", `/api/results/${exam}/${theirs.sectionId}`], ["GET", `/api/marks/${exam}/${theirs.sectionId}/${maths}`],
    ];
    for (const [method, url, body] of tries) expect((await s.teacher(method, url, body)).status, url).toBe(404);
    const [n] = await s.shop.sql<{ n: number }[]>`select count(*)::int as n from attendance_days where section_id = ${theirs.sectionId}`;
    expect(n!.n).toBe(0);
    // Nor slip another section's child into their own.
    expect((await s.teacher("PUT", `/api/attendance/${mine.sectionId}/${day}`, { version: 0, away: [{ id: zara.id, mark: "absent" }] })).body.code).toBe("section_changed");
  });

  it("enters marks only for the subjects they teach", async () => {
    const urdu = ((await s.principal("GET", `/api/exams/${exam}/papers`)).body as { name: string; subjectId: string }[]).find((p) => p.name === "Urdu")!.subjectId;
    const rows = [{ id: ali.id, marks: 500 }];
    expect((await s.teacher("PUT", `/api/marks/${exam}/${mine.sectionId}/${urdu}`, { rows })).status).toBe(404);
    expect((await s.teacher("PUT", `/api/marks/${exam}/${mine.sectionId}/${maths}`, { rows })).status).toBe(200);
    expect((await s.teacher2("PUT", `/api/marks/${exam}/${mine.sectionId}/${maths}`, { rows })).status).toBe(404);
    const { sections } = (await s.teacher("GET", `/api/exams/${exam}`)).body;
    expect(sections).toMatchObject([{ id: mine.sectionId, results: true, sheets: [{ subject: "Maths" }] }]);
  });

  it("who teaches a subject but not the class sees names on the mark sheet, and nothing else", async () => {
    await s.principal("PATCH", `/api/sections/${mine.sectionId}`, { name: "A", teacherId: s.staff.teacher, active: true, teaching: [{ subjectId: maths, teacherId: s.staff.teacher2 }] });
    const { body } = await s.teacher2("GET", `/api/marks/${exam}/${mine.sectionId}/${maths}`);
    expect(Object.keys(body.students[0]).toSorted()).toEqual(["id", "marks", "name", "number"]);
    expect((await s.teacher2("GET", `/api/results/${exam}/${mine.sectionId}`)).status).toBe(404);
    expect((await s.teacher2("GET", `/api/sections/${mine.sectionId}/students`)).status).toBe(404);
  });
});

it("tells the office which sections are not marked, but not who was absent or what anyone scored", async () => {
  const { body } = await s.office("GET", "/api/today/office");
  expect(fieldsOf(body).toSorted()).toEqual(["amount", "collected", "families", "id", "late", "off", "teacher", "title", "unmarked"]);
});

it("keeps one campus from seeing or changing another's records", async () => {
  const { body: city } = await s.owner("POST", "/api/branches", { name: "City campus" });
  for (const code of ["cashier2", "teacher2"]) await s.owner("PATCH", `/api/staff/${s.staff[code]}`, { branchId: city.id });
  await s.owner("POST", "/api/staff", { code: "principal2", name: "Principal 2", role: "manager", secret: "246810", branchId: city.id });
  const [office2, principal2] = [await s.shop.as("cashier2"), await s.shop.as("principal2")];
  await office2("POST", "/api/shift/open", { openingFloat: 0 });
  for (const url of ["/api/students", "/api/families", "/api/sections", "/api/defaulters"]) {
    expect((await office2("GET", url)).body, url).toEqual([]);
    expect((await s.office("GET", url)).body.length, url).toBeGreaterThan(0);
  }
  expect((await office2("GET", `/api/fees/plan?month=${s.month()}`)).body.bills).toEqual([]);
  expect((await principal2("GET", "/api/classes")).body).toEqual([]);
  expect((await principal2("GET", "/api/exams")).body).toEqual([]);
  expect((await principal2("GET", `/api/fees/report?from=${s.day(-1)}&to=${s.day(1)}`)).body.heads).toEqual([]);
  // The owner's own campus shows only its own too. Another one has to be asked for by name, and only the owner may.
  const heads = async (who: Call, branch: string) => (await who("GET", `/api/fees/report?from=${s.day(-1)}&to=${s.day(1)}&branch=${branch}`)).body.heads.length as number;
  expect([await heads(s.owner, city.id), await heads(principal2, s.shop && ((await s.owner("GET", "/api/branches")).body[0].id))]).toEqual([0, 0]);

  const child = { id: randomUUID(), name: "Spy", born: "2015-01-01", sex: "boy", admittedOn: "2022-01-01" };
  const tries: [Call, Parameters<Call>[0], string, object?][] = [
    [office2, "GET", `/api/students/${ali.id}`], [office2, "PATCH", `/api/students/${ali.id}`, { name: "X" }], [office2, "POST", `/api/students/${ali.id}/leave`, { leftOn: s.day(), reason: "X" }],
    [office2, "GET", `/api/families/${ali.familyId}`], [office2, "PATCH", `/api/families/${ali.familyId}`, { name: "X" }],
    [office2, "POST", `/api/families/${ali.familyId}/payments`, { id: randomUUID(), method: "cash", amount: 100 }],
    [office2, "POST", "/api/students", { ...child, sectionId: mine.sectionId, family: { id: randomUUID(), name: "X" } }],
    [office2, "POST", "/api/students", { ...child, sectionId: mine.sectionId, family: { id: ali.familyId, name: "X" } }],
    [principal2, "PUT", `/api/students/${ali.id}/discount`, { discount: null }], [principal2, "GET", `/api/attendance/${mine.sectionId}/${s.day()}`],
    [principal2, "PUT", `/api/attendance/${mine.sectionId}/${s.day()}`, { version: 0, away: [] }], [principal2, "GET", `/api/results/${exam}/${mine.sectionId}`],
    [principal2, "PUT", `/api/marks/${exam}/${mine.sectionId}/${maths}`, { rows: [{ id: ali.id, marks: 1 }] }], [principal2, "PUT", `/api/classes/${mine.classId}/fees`, { fees: [] }],
    [principal2, "PATCH", `/api/sections/${mine.sectionId}`, { name: "A", teacherId: null, active: true }], [principal2, "GET", `/api/sections/${mine.sectionId}/move`],
    // A teacher who moved to another campus keeps their name on the old section, but not their way into it.
    [s.teacher2, "GET", `/api/attendance/${theirs.sectionId}/${s.day()}`],
  ];
  for (const [who, method, url, body] of tries) expect((await who(method, url, body)).status, `${method} ${url}`).toBe(404);
  expect((await office2("GET", `/api/slips?month=${s.month(-1)}&family=${ali.familyId}`)).body).toEqual([]);
  expect((await office2("GET", "/api/students?q=Ali")).body).toEqual([]);
  // The same class name and admission number may be used on both campuses.
  expect((await principal2("POST", "/api/classes", { name: "Class 1" })).status).toBe(201);
  expect((await s.principal("POST", "/api/classes", { name: "Class 1" })).status).toBe(201);
});
