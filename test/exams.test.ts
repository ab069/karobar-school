import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { MarkSheet, Results } from "../src/shared.ts";
import { openSchool, type TestSchool } from "./school.ts";

let s: TestSchool;
beforeAll(async () => { s = await openSchool(); });
afterAll(() => s.shop.close());

/** A section with Maths (taught by "teacher2") and Urdu (by "teacher", who is also the class teacher), an exam and some students. */
async function setUp(names = ["Ali", "Bilal", "Sana"]) {
  const { classId, sectionId } = await s.klass();
  const subject = async (name: string, total: number, pass: number) => (await s.principal("POST", `/api/classes/${classId}/subjects`, { name, total, pass })).body.id as string;
  const [maths, urdu] = [await subject("Maths", 1_000, 330), await subject("Urdu", 500, 165)];
  await s.principal("PATCH", `/api/sections/${sectionId}`, { name: "A", teacherId: s.staff.teacher, active: true,
    teaching: [{ subjectId: maths, teacherId: s.staff.teacher2 }, { subjectId: urdu, teacherId: s.staff.teacher }] });
  const ids: Record<string, string> = {};
  for (const name of names) ids[name] = (await s.admit(sectionId, { name })).id;
  const exam = (await s.principal("POST", "/api/exams", { id: randomUUID(), name: `Term ${randomUUID().slice(0, 6)}`, starts: s.day(-3), ends: s.day() })).body.id as string;
  const url = (subjectId: string) => `/api/marks/${exam}/${sectionId}/${subjectId}`;
  const enter = async (subjectId: string, marks: Record<string, number | null>) => s.principal("PUT", url(subjectId), { rows: Object.entries(marks).map(([name, m]) => ({ id: ids[name], marks: m })) });
  const results = async (): Promise<Results> => (await s.principal("GET", `/api/results/${exam}/${sectionId}`)).body;
  const lock = () => s.principal("POST", `/api/results/${exam}/${sectionId}/lock`);
  return { classId, sectionId, maths, urdu, ids, exam, url, enter, results, lock };
}

describe("entering marks", () => {
  it("keeps absent apart from zero and from not entered yet", async () => {
    const { ids, url, maths } = await setUp();
    const res = await s.teacher2("PUT", url(maths), { rows: [{ id: ids.Ali, marks: 0 }, { id: ids.Bilal, marks: null }] });
    expect(res.status).toBe(200);
    expect((res.body as MarkSheet).students.map((x) => x.marks)).toEqual([0, null, undefined]);
  });

  it("takes the same rows again after a lost answer, and never overwrites someone else's marks unseen", async () => {
    const { ids, url, maths } = await setUp();
    const rows = [{ id: ids.Ali, marks: 875 }];
    const tries = await Promise.all([s.teacher2("PUT", url(maths), { rows }), s.teacher2("PUT", url(maths), { rows })]);
    expect(tries.map((t) => t.status)).toEqual([200, 200]);
    // Two people open the sheet and type a different mark for the same student.
    const both = await Promise.all([s.teacher2("PUT", url(maths), { rows: [{ id: ids.Sana, marks: 500 }] }), s.principal("PUT", url(maths), { rows: [{ id: ids.Sana, marks: 600 }] })]);
    expect(both.map((t) => t.status).toSorted()).toEqual([200, 409]);
    expect(both.find((t) => t.status === 409)!.body.code).toBe("marked_meanwhile");
    // Different students at once are no conflict.
    const apart = await Promise.all([s.teacher2("PUT", url(maths), { rows: [{ id: ids.Ali, marks: 900, was: 875 }] }), s.principal("PUT", url(maths), { rows: [{ id: ids.Bilal, marks: 450 }] })]);
    expect(apart.map((t) => t.status)).toEqual([200, 200]);
  });

  it("logs a changed mark also before the results are locked, but not a first one", async () => {
    const { ids, url, maths, exam } = await setUp(["Ali"]);
    await s.teacher2("PUT", url(maths), { rows: [{ id: ids.Ali, marks: 400 }] });
    await s.teacher2("PUT", url(maths), { rows: [{ id: ids.Ali, marks: null, was: 400 }] });
    const log = await s.shop.sql<{ detail: unknown }[]>`select detail from audit_log where action = 'marks.change' and entity_id = ${exam}`;
    expect(log).toMatchObject([{ detail: { from: { marks: "40" }, to: { name: "Ali", subject: "Maths", marks: "absent" } } }]);
  });

  it("takes back a mark that was typed in the wrong row, if it is still the one that was seen", async () => {
    const { ids, url, maths, enter, urdu, lock, exam } = await setUp(["Ali", "Bilal"]);
    await enter(maths, { Ali: 500, Bilal: 600 });
    const clear = (over: object = {}) => s.teacher2("PUT", url(maths), { rows: [{ id: ids.Ali, was: 500 }], ...over });
    expect((await clear({ rows: [{ id: ids.Ali, was: 400 }] })).body.code).toBe("marked_meanwhile");
    for (const _again of [1, 2]) expect((await clear()).body.students.map((x: { marks?: number }) => x.marks)).toEqual([undefined, 600]);
    const log = await s.shop.sql<{ detail: unknown }[]>`select detail from audit_log where action = 'marks.change' and entity_id = ${exam}`;
    expect(log).toMatchObject([{ detail: { from: { marks: "50" }, to: { name: "Ali", marks: "–" } } }]);
    // Locked results need a mark for everyone.
    await enter(maths, { Ali: 500 });
    await enter(urdu, { Ali: 300, Bilal: 200 });
    await lock();
    expect((await s.principal("PUT", url(maths), { rows: [{ id: ids.Ali, was: 500 }], reason: "Wrong row" })).body.code).toBe("needs_mark");
  });

  it("refuses more than the total, and a student from another section", async () => {
    const [a, b] = [await setUp(["Ali"]), await setUp(["Other"])];
    expect((await a.enter(a.urdu, { Ali: 501 })).body.code).toBe("too_many");
    expect((await s.principal("PUT", a.url(a.urdu), { rows: [{ id: b.ids.Other, marks: 100 }] })).body.code).toBe("section_changed");
    expect((await s.principal("GET", `/api/marks/${a.exam}/${a.sectionId}/${b.maths}`)).status).toBe(404);
  });

  it("shows a teacher which sheets are waiting, until they are locked", async () => {
    const { enter, exam, sectionId, maths, urdu, lock } = await setUp(["Ali", "Bilal"]);
    const mine = async () => (await s.teacher2("GET", "/api/today/teacher")).body.sheets.filter((x: { examId: string; sectionId: string }) => x.examId === exam && x.sectionId === sectionId);
    await enter(maths, { Ali: 500 });
    expect(await mine()).toMatchObject([{ subject: "Maths", entered: 1, students: 2 }]);
    await enter(maths, { Bilal: 400 });
    await enter(urdu, { Ali: 300, Bilal: null });
    expect((await lock()).status).toBe(200);
    expect(await mine()).toEqual([]);
  });
});

describe("results", () => {
  it("works out totals, grades and places, with ties and absences, and days at school", async () => {
    const { ids, enter, maths, urdu, results, sectionId } = await setUp(["Ali", "Bilal", "Hina", "Sana"]);
    await s.teacher("PUT", `/api/attendance/${sectionId}/${s.day()}`, { version: 0, away: [{ id: ids.Bilal, mark: "absent" }, { id: ids.Hina, mark: "late" }] });
    await enter(maths, { Ali: 850, Bilal: 900, Hina: 700, Sana: 950 });
    await enter(urdu, { Ali: 450, Bilal: 400, Hina: 100, Sana: null });
    const { students, papers } = await results();
    expect(papers.map((p) => [p.name, p.total])).toEqual([["Maths", 1_000], ["Urdu", 500]]);
    expect(students.map((x) => [x.name, x.obtained, x.total, x.grade, x.position, x.outcome, x.came, x.days])).toEqual([
      ["Ali", 1_300, 1_500, "A+", 1, "pass", 1, 1], ["Bilal", 1_300, 1_500, "A+", 1, "pass", 0, 1],
      ["Hina", 800, 1_500, "C", 3, "fail", 1, 1], ["Sana", 950, 1_000, "A+", null, "absent", 1, 1]]);
  });

  it("locks only when every mark is in, then lets only the principal change one, with a reason", async () => {
    const { ids, enter, maths, urdu, url, lock, results } = await setUp(["Ali", "Bilal"]);
    await enter(maths, { Ali: 500, Bilal: 600 });
    expect((await lock()).body.code).toBe("unfinished");
    await enter(urdu, { Ali: 200, Bilal: null });
    expect((await lock()).body.locked).toBe(true);
    const change = { rows: [{ id: ids.Ali, marks: 550, was: 500 }] };
    expect((await s.teacher2("PUT", url(maths), change)).body.code).toBe("locked");
    expect((await s.principal("PUT", url(maths), change)).body.code).toBe("no_reason");
    expect((await s.principal("PUT", url(maths), { ...change, reason: "Added up wrongly" })).status).toBe(200);
    expect((await results()).students[0]).toMatchObject({ name: "Ali", obtained: 750 });
    const [log] = await s.shop.sql`select detail from audit_log where action = 'marks.change' order by id desc limit 1`;
    expect(log!.detail).toMatchObject({ from: { marks: "50" }, to: { name: "Ali", subject: "Maths", marks: "55", reason: "Added up wrongly" } });
  });

  it("keeps locked results as they were when students move and the grades change", async () => {
    const [a, b] = [await setUp(["Ali", "Bilal"]), await setUp(["Other"])];
    await a.enter(a.maths, { Ali: 900, Bilal: 500 });
    await a.enter(a.urdu, { Ali: 450, Bilal: 200 });
    await a.lock();
    await s.office("PATCH", `/api/students/${a.ids.Ali}`, { sectionId: b.sectionId });
    await s.admit(a.sectionId, { name: "New" });
    const school = (await s.owner("GET", "/api/school")).body;
    const settings = { dueDay: school.dueDay, lateFee: 0, bankDetails: "", daysOff: [] };
    await s.owner("PATCH", "/api/school", { ...settings, grades: [{ name: "Pass", from: 0 }] });
    expect((await a.results()).students.map((x) => [x.name, x.position, x.grade])).toEqual([["Ali", 1, "A+"], ["Bilal", 2, "D"]]);
    await s.owner("PATCH", "/api/school", { ...settings, grades: school.grades });
  });

  it("prints a locked result card the same after names and attendance were corrected", async () => {
    const { ids, enter, maths, urdu, lock, results, sectionId, classId } = await setUp(["Ali", "Bilal"]);
    await s.teacher("PUT", `/api/attendance/${sectionId}/${s.day()}`, { version: 0, away: [{ id: ids.Bilal, mark: "absent" }] });
    await enter(maths, { Ali: 900, Bilal: 500 });
    await enter(urdu, { Ali: 450, Bilal: 200 });
    await lock();
    const before = await results();
    expect(before).toMatchObject({ teacher: "teacher", papers: [{ name: "Maths" }, { name: "Urdu" }], students: [{ came: 1, days: 1 }, { came: 0, days: 1 }] });
    const [year] = (await s.owner("GET", "/api/school")).body.years;
    await s.shop.sql`update subjects set name = 'Mathematics' where id = ${maths}`;
    await s.shop.sql`update sections set name = 'Blue', teacher_id = ${s.staff.teacher2!} where id = ${sectionId}`;
    await s.shop.sql`update classes set name = 'Renamed' where id = ${classId}`;
    await s.shop.sql`update school_years set name = 'Renamed' where id = ${year.id}`;
    await s.principal("PUT", `/api/attendance/${sectionId}/${s.day()}`, { version: 1, away: [] });
    expect(await results()).toEqual(before);
    await s.shop.sql`update school_years set name = ${year.name} where id = ${year.id}`;
  });

  it("still finds the results of a section that was closed", async () => {
    const { ids, enter, maths, urdu, exam, sectionId } = await setUp(["Ali"]);
    await enter(maths, { Ali: 900 });
    await enter(urdu, { Ali: 450 });
    await s.office("POST", `/api/students/${ids.Ali}/leave`, { leftOn: s.day(-1), reason: "Moved" });
    expect((await s.principal("PATCH", `/api/sections/${sectionId}`, { active: false })).status).toBe(200);
    expect((await s.principal("GET", `/api/exams/${exam}`)).body.sections.map((x: { id: string }) => x.id)).toContain(sectionId);
  });

  it("changes only what was sent of an exam and its papers", async () => {
    const { exam, classId, maths, urdu } = await setUp(["Ali"]);
    expect((await s.principal("PATCH", `/api/exams/${exam}`, { name: "Renamed term" })).body).toMatchObject({ name: "Renamed term", starts: s.day(-3), ends: s.day() });
    expect((await s.principal("PATCH", `/api/exams/${exam}`, { starts: s.day(-5) })).body).toMatchObject({ name: "Renamed term", starts: s.day(-5) });
    expect((await s.principal("PATCH", `/api/exams/${exam}`, { ends: s.day(-6) })).body.message).toBe("The last day can't be before the first");
    const put = (paper: object) => s.principal("PUT", `/api/exams/${exam}/papers`, { classId, papers: [paper] });
    expect((await put({ subjectId: maths, total: 750 })).status).toBe(200);
    expect((await put({ subjectId: maths, pass: 300 })).status).toBe(200);
    expect((await put({ subjectId: maths, pass: 751 })).body.message).toBe("The pass mark can't be more than the total");
    expect((await put({ subjectId: urdu, included: false })).status).toBe(200);
    expect((await s.principal("GET", `/api/exams/${exam}/papers`)).body.filter((p: { classId: string }) => p.classId === classId))
      .toMatchObject([{ name: "Maths", total: 750, pass: 300, included: true }, { name: "Urdu", included: false }]);
  });

  it("won't take out a paper that has marks, or shrink it below them", async () => {
    const { classId, exam, maths, urdu, enter, lock } = await setUp(["Ali"]);
    await enter(maths, { Ali: 800 });
    const put = (over: object) => s.principal("PUT", `/api/exams/${exam}/papers`, { classId, papers: [{ subjectId: maths, included: true, total: 1_000, pass: 330, ...over }] });
    expect((await put({ included: false })).body.code).toBe("has_marks");
    expect((await put({ total: 750 })).body.code).toBe("has_marks");
    expect((await put({ total: 800, pass: 400 })).status).toBe(200);
    await s.principal("PUT", `/api/exams/${exam}/papers`, { classId, papers: [{ subjectId: urdu, included: false, total: 500, pass: 165 }] });
    expect((await lock()).status).toBe(200);
    expect((await put({ total: 900 })).body.code).toBe("exam_locked");
  });

  it("makes an exam once when the answer got lost", async () => {
    const body = { id: randomUUID(), name: "Final term", starts: s.day(-3), ends: s.day() };
    const tries = await Promise.all([s.principal("POST", "/api/exams", body), s.principal("POST", "/api/exams", body)]);
    expect(tries.map((t) => t.status)).toEqual([201, 201]);
    expect((await s.principal("POST", "/api/exams", { ...body, name: "Other" })).body.code).toBe("already_saved");
  });

  it("closes last year's marks to teachers, whoever teaches the section now", async () => {
    const { ids, exam, url, maths, enter, sectionId } = await setUp(["Ali"]);
    await enter(maths, { Ali: 700 });
    const looks = async () => [
      (await s.teacher2("GET", url(maths))).status, (await s.teacher2("PUT", url(maths), { rows: [{ id: ids.Ali, marks: 710, was: 700 }] })).status,
      (await s.teacher("GET", `/api/results/${exam}/${sectionId}`)).status, (await s.teacher2("GET", `/api/exams/${exam}`)).status,
      (await s.teacher2("GET", "/api/exams")).body.some((x: { id: string }) => x.id === exam), (await s.teacher2("GET", "/api/today/teacher")).body.sheets.some((x: { examId: string }) => x.examId === exam)];
    await s.shop.sql`insert into school_years (name, starts) values ('This year', ${s.day(-1)})`;
    expect(await looks()).toEqual([404, 404, 404, 404, false, false]);
    expect((await s.principal("GET", url(maths))).body.students[0].marks).toBe(700);
    await s.shop.sql`delete from school_years where name = 'This year'`;
    expect(await looks()).toEqual([200, 200, 200, 200, true, true]);
  });
});
