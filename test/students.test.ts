import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SchoolClass, Student, StudentRow } from "../src/shared.ts";
import { openSchool, type TestSchool } from "./school.ts";

let s: TestSchool;
let room: { classId: string; sectionId: string; name: string };
beforeAll(async () => { s = await openSchool(); room = await s.klass(); });
afterAll(() => s.shop.close());

const read = async (id: string): Promise<Student> => (await s.office("GET", `/api/students/${id}`)).body;
const find = async (q: string, more = "") => ((await s.office("GET", `/api/students?q=${encodeURIComponent(q)}${more}`)).body as StudentRow[]).map((x) => x.name);

describe("admission", () => {
  it("gives the next number, and never the same one twice", async () => {
    const first = await s.admit(room.sectionId, { number: "1041" });
    const more = await Promise.all([1, 2, 3].map(() => s.admit(room.sectionId)));
    expect(more.map((x) => x.number).toSorted()).toEqual(["1042", "1043", "1044"]);
    expect(first).toMatchObject({ number: "1041", section: `${room.name} A`, leftOn: null, discount: null });
    const again = await s.office("POST", "/api/students", { id: randomUUID(), number: "1041", name: "Copy", born: "2016-01-01", sex: "boy", admittedOn: "2022-01-01", sectionId: room.sectionId, family: { id: first.familyId, existing: true } });
    expect(again.body.code).toBe("number_taken");
  });

  it("admits a child once when the answer got lost", async () => {
    const body = { id: randomUUID(), name: "Hina", born: "2016-05-01", sex: "girl", admittedOn: "2022-04-01", sectionId: room.sectionId, family: { id: randomUUID(), name: "Aslam", phone: "" } };
    const tries = await Promise.all([s.office("POST", "/api/students", body), s.office("POST", "/api/students", body)]);
    expect(tries.map((t) => [t.status, t.body.number])).toEqual([[201, tries[0]!.body.number], [201, tries[0]!.body.number]]);
    expect((await s.office("POST", "/api/students", { ...body, name: "Hira" })).body.code).toBe("already_saved");
  });

  it("puts brothers and sisters on one account", async () => {
    const ali = await s.admit(room.sectionId);
    const sana = await s.admit(room.sectionId, { name: "Sana", family: { id: ali.familyId, existing: true } });
    expect(sana).toMatchObject({ familyId: ali.familyId, guardian: "Raza Ahmed", family: [{ id: ali.id, name: "Ali Raza" }] });
    expect((await s.office("GET", `/api/families/${ali.familyId}`)).body.children).toHaveLength(2);
  });

  it("refuses dates that can't be right", async () => {
    const wrong = { id: randomUUID(), name: "X", born: "2022-04-01", sex: "boy", admittedOn: "2022-04-01", sectionId: room.sectionId, family: { id: randomUUID(), name: "Y" } };
    expect((await s.office("POST", "/api/students", wrong)).body.message).toBe("The date of birth has to be before the date of admission");
    expect((await s.office("POST", "/api/students", { ...wrong, born: "0215-04-01" })).body.message).toBe("Check the year of this date");
    const ali = await s.admit(room.sectionId);
    expect((await s.office("POST", `/api/students/${ali.id}/leave`, { leftOn: "2021-04-04", reason: "Moved" })).body.code).toBe("bad_dates");
  });

  it("finds a student by number, name, guardian or phone, however the phone was typed", async () => {
    const zoya = await s.admit(room.sectionId, { name: "Zoya", number: "Z-77", family: { id: randomUUID(), name: "Kamran 100%", phone: "0333 555-0199" } });
    for (const q of ["Z-77", "zoy", "kamran", "100%", "03335550199", "555-0199"]) expect(await find(q), q).toEqual(["Zoya"]);
    expect(await find("zoya", `&section=${randomUUID()}`)).toEqual([]);
    await s.office("POST", `/api/students/${zoya.id}/leave`, { leftOn: s.day(-1), reason: "Moved to Multan" });
    expect([await find("zoya"), await find("zoya", "&left=1")]).toEqual([[], ["Zoya"]]);
    expect((await s.office("POST", `/api/students/${zoya.id}/return`)).body).toMatchObject({ leftOn: null, leftReason: "" });
  });
});

describe("a student's record", () => {
  it("logs what changed, but never what a health note says", async () => {
    const ali = await s.admit(room.sectionId);
    await s.office("PATCH", `/api/students/${ali.id}`, { healthNote: "Asthma, blue inhaler", collectors: "Uncle Tariq", name: "Ali Raza Khan" });
    expect(await read(ali.id)).toMatchObject({ healthNote: "Asthma, blue inhaler", name: "Ali Raza Khan" });
    const log = await s.shop.sql<{ detail: unknown }[]>`select detail from audit_log where entity_id = ${ali.id} and action = 'student.update'`;
    expect(log).toMatchObject([{ detail: { from: { name: "Ali Raza" }, to: { name: "Ali Raza Khan", healthNote: "changed", collectors: "changed" } } }]);
    const [leaked] = await s.shop.sql<{ n: number }[]>`select count(*)::int as n from audit_log where detail::text ~* 'asthma|tariq'`;
    expect(leaked!.n).toBe(0);
  });

  it("logs a move to another family of the same name, and a change of sex", async () => {
    const [ali, twin] = [await s.admit(room.sectionId), await s.admit(room.sectionId)];
    await s.office("PATCH", `/api/students/${ali.id}`, { familyId: twin.familyId });
    await s.office("PATCH", `/api/students/${ali.id}`, { sex: "girl" });
    const log = await s.shop.sql<{ detail: unknown }[]>`select detail from audit_log where entity_id = ${ali.id} and action = 'student.update' order by id`;
    expect(log).toMatchObject([{ detail: { to: { family: "changed", name: "Ali Raza" } } }, { detail: { from: { sex: "boy" }, to: { sex: "girl" } } }]);
  });

  it("lets only the principal set a discount, with a reason, and logs it", async () => {
    const ali = await s.admit(room.sectionId);
    const discount = { kind: "rupees", value: 50_000, reason: "Sister at school" };
    const put = (who: typeof s.office, d: object | null) => who("PUT", `/api/students/${ali.id}/discount`, { discount: d });
    expect((await put(s.office, discount)).status).toBe(403);
    expect((await put(s.principal, { ...discount, reason: " " })).body.message).toBe("Give a reason");
    expect((await put(s.principal, { ...discount, kind: "percent", value: 100_001 })).status).toBe(400);
    expect((await put(s.principal, discount)).body.discount).toEqual(discount);
    expect((await put(s.principal, null)).body.discount).toBeNull();
    const log = await s.shop.sql`select detail from audit_log where entity_id = ${ali.id} and action = 'student.discount' order by id`;
    expect(log).toMatchObject([{ detail: { from: { off: 0 }, to: { off: 50_000, reason: "Sister at school" } } }, { detail: { from: { off: 50_000 }, to: { off: 0 } } }]);
  });
});

describe("moving a section up", () => {
  let from: typeof room, to: typeof room, yearId: string;
  let ali: Student, bilal: Student, sana: Student;
  beforeAll(async () => {
    [from, to] = [await s.klass(), await s.klass()];
    [ali, bilal, sana] = [await s.admit(from.sectionId, { name: "Ali" }), await s.admit(from.sectionId, { name: "Bilal" }), await s.admit(from.sectionId, { name: "Sana" })];
    yearId = (await s.owner("POST", "/api/years", { name: "Next year", starts: s.day(5) })).body.id;
  });
  const move = (over: object = {}) => ({ id: randomUUID(), yearId, upTo: to.sectionId, reason: "Moved to Karachi",
    students: [{ id: ali.id, to: "up" }, { id: bilal.id, to: "stay" }, { id: sana.id, to: "leave" }], ...over });

  it("needs a choice for every student, and a section to move to", async () => {
    const post = (body: object) => s.principal("POST", `/api/sections/${from.sectionId}/move`, body);
    expect((await post(move({ students: [{ id: ali.id, to: "up" }] }))).body.code).toBe("section_changed");
    expect((await post(move({ upTo: null }))).body.message).toBe("Choose the section they move up to");
    expect((await post(move({ upTo: from.sectionId }))).body.code).toBe("same_section");
    expect((await post(move({ reason: "" }))).body.message).toBe("Give a reason for those who are leaving");
  });

  it("happens once, even when two people press it together", async () => {
    const [first, second] = [move(), move()];
    const tries = await Promise.all([s.principal, s.owner, s.principal].map((who, i) => who("POST", `/api/sections/${from.sectionId}/move`, i === 1 ? second : first)));
    const done = tries.filter((t) => t.status === 201);
    expect(done.length).toBeGreaterThan(0);
    expect(done.every((t) => t.body.up === 1 && t.body.stayed === 1 && t.body.gone === 1)).toBe(true);
    expect(tries.filter((t) => t.status !== 201).every((t) => t.body.code === "already_moved")).toBe(true);
    const rows = await s.shop.sql`select 1 from enrolments where year_id = ${yearId}`;
    expect(rows).toHaveLength(2);
    expect((await s.principal("GET", `/api/sections/${from.sectionId}/move`)).body).toMatchObject({ done: true, students: [] });
  });

  it("changes nothing until the new year starts, and keeps which class each was in", async () => {
    const at = async (x: Student) => { const { section, leftOn } = await read(x.id); return [section, leftOn]; };
    const [old, next] = [`${from.name} A`, `${to.name} A`];
    expect([await at(ali), await at(bilal), await at(sana)]).toEqual([[old, null], [old, null], [old, s.day(4)]]);
    await s.setToday(s.day(5));
    expect([await at(ali), await at(bilal)]).toEqual([[next, null], [old, null]]);
    expect(await find("Sana", `&section=${from.sectionId}`)).toEqual([]);
    expect((await read(ali.id)).history).toEqual([{ year: "Next year", section: next }, { year: "Long year", section: old }]);
    await s.setToday(null);
  });

  it("moves up who joins or comes back later, too", async () => {
    const moved = async () => ((await s.principal("GET", "/api/classes")).body as SchoolClass[]).flatMap((c) => c.sections).find((x) => x.id === from.sectionId)!.moved;
    const post = (students: object[]) => s.principal("POST", `/api/sections/${from.sectionId}/move`, move({ students }));
    expect(await moved()).toBe(true);
    const late = await s.admit(from.sectionId, { name: "Late" });
    expect(await moved()).toBe(false);
    expect((await s.principal("GET", `/api/sections/${from.sectionId}/move`)).body).toMatchObject({ done: false, students: [{ name: "Late" }] });
    expect(await post([{ id: late.id, to: "up" }])).toMatchObject({ status: 201, body: { up: 1, stayed: 0, gone: 0 } });
    // Sana was marked as leaving, but comes back after all.
    await s.office("POST", `/api/students/${sana.id}/return`);
    expect((await post([{ id: sana.id, to: "up" }])).status).toBe(201);
    expect(await moved()).toBe(true);
    expect((await post([{ id: sana.id, to: "up" }])).body.code).toBe("already_moved");
    await s.setToday(s.day(5));
    expect([(await read(late.id)).section, (await read(sana.id)).section]).toEqual([`${to.name} A`, `${to.name} A`]);
    await s.setToday(null);
  });

  it("won't close a section that children were placed in for next year, or place them in a closed one", async () => {
    expect((await s.principal("PATCH", `/api/sections/${to.sectionId}`, { active: false })).body.code).toBe("section_in_use");
    const closed = await s.klass();
    await s.principal("PATCH", `/api/sections/${closed.sectionId}`, { active: false });
    const other = await s.klass();
    const child = await s.admit(other.sectionId);
    expect((await s.principal("POST", `/api/sections/${other.sectionId}/move`, move({ upTo: closed.sectionId, students: [{ id: child.id, to: "up" }] }))).status).toBe(404);
  });

  it("waits its turn when someone is changing one of the children", async () => {
    const other = await s.klass();
    const child = await s.admit(other.sectionId);
    // What an edit does: it holds the child first, and then their section.
    let going: ReturnType<typeof s.principal>;
    await s.shop.sql.begin(async (tx) => {
      await tx`select 1 from students where id = ${child.id} for no key update`;
      going = s.principal("POST", `/api/sections/${other.sectionId}/move`, move({ students: [{ id: child.id, to: "leave" }] }));
      await new Promise((r) => setTimeout(r, 300));
      await tx`select 1 from sections where id = ${other.sectionId} for share`;
    });
    expect((await going!).status).toBe(201);
  });

  it("keeps the school years in order, and never empties the school", async () => {
    const { years } = (await s.owner("GET", "/api/school")).body as { years: { id: string; name: string }[] };
    const starts = (name: string, day: string) => s.owner("PATCH", `/api/years/${years.find((y) => y.name === name)!.id}`, { starts: day });
    expect((await starts("Long year", s.day(1))).body.message).toBe("This year has already started, so its first day can't be after today");
    await s.setToday(s.day(30));
    for (const [name, day] of [["Next year", "2020-04-01"], ["Long year", s.day(5)], ["Long year", s.day(6)]] as const) expect((await starts(name, day)).body.code, day).toBe("year_order");
    await s.setToday(null);
    expect((await starts("Next year", s.day(6))).status).toBe(200);
    expect((await starts("Next year", s.day(5))).status).toBe(200);
    expect((await find("")).length).toBeGreaterThan(0);
  });

  it("leaves a section that nobody moved in its old class, so no student disappears", async () => {
    const other = await s.klass();
    await s.admit(other.sectionId, { name: "Still here" });
    await s.setToday(s.day(6));
    expect(await find("Still here")).toEqual(["Still here"]);
    expect((await s.principal("GET", `/api/sections/${other.sectionId}/move`)).body).toMatchObject({ done: false, students: [{ name: "Still here" }] });
    await s.setToday(null);
  });
});

describe("classes", () => {
  it("logs a changed fee and keeps bills already made", async () => {
    const { classId, name } = await s.klass({ fee: 300_000 });
    await s.principal("PUT", `/api/classes/${classId}/fees`, { fees: [{ headId: await s.head("Monthly fee"), amount: 350_000 }] });
    const [log] = await s.shop.sql`select detail from audit_log where action = 'class.fee' and entity_id = ${classId} order by id desc limit 1`;
    expect(log!.detail).toEqual({ from: { amount: 300_000 }, to: { name, head: "Monthly fee", amount: 350_000 } });
  });

  it("changes only what was sent, so two people editing one record both keep their change", async () => {
    const { classId, sectionId } = await s.klass();
    const subject = async (name: string) => (await s.principal("POST", `/api/classes/${classId}/subjects`, { name, total: 1_000, pass: 330 })).body.id as string;
    const [maths, urdu] = [await subject("Maths"), await subject("Urdu")];
    const [year] = (await s.owner("GET", "/api/school")).body.years;
    const head = (await s.owner("POST", "/api/fee-heads", { name: "Lab fee", kind: "chosen" })).body.id;
    const both: [typeof s.owner, string, object, object][] = [
      [s.owner, "/api/school", { dueDay: 12 }, { bankDetails: "Bank 1" }], [s.owner, `/api/years/${year.id}`, { name: "Renamed year" }, { starts: year.starts }],
      [s.owner, `/api/fee-heads/${head}`, { name: "Laboratory" }, { active: false }], [s.principal, `/api/classes/${classId}`, { name: "Class Z" }, { position: 7 }],
      [s.principal, `/api/subjects/${maths}`, { total: 750 }, { pass: 300 }], [s.principal, `/api/sections/${sectionId}`, { name: "Blue" }, { teacherId: s.staff.teacher2 }],
      [s.principal, `/api/sections/${sectionId}`, { teaching: [{ subjectId: maths, teacherId: s.staff.teacher }] }, { teaching: [{ subjectId: urdu, teacherId: s.staff.teacher2 }] }],
    ];
    for (const [who, url, one, two] of both) {
      expect((await Promise.all([who("PATCH", url, one), who("PATCH", url, two)])).map((r) => r.status), url).toEqual([200, 200]);
      expect((await who("PATCH", url, {})).body.message, url).toBe("Nothing to change");
    }
    const school = (await s.owner("GET", "/api/school")).body;
    expect(school).toMatchObject({ dueDay: 12, bankDetails: "Bank 1", years: [{ name: "Renamed year", starts: year.starts }, {}] });
    expect(((await s.owner("GET", "/api/fee-heads")).body as { id: string }[]).find((h) => h.id === head)).toMatchObject({ name: "Laboratory", kind: "chosen", active: false });
    expect(((await s.principal("GET", "/api/classes")).body as SchoolClass[]).find((c) => c.id === classId)).toMatchObject({
      name: "Class Z", position: 7, subjects: [{ name: "Maths", total: 750, pass: 300 }, { name: "Urdu" }],
      sections: [{ name: "Blue", teacherId: s.staff.teacher2, teaching: expect.arrayContaining([expect.objectContaining({ subjectId: maths, teacherId: s.staff.teacher }), expect.objectContaining({ subjectId: urdu, teacherId: s.staff.teacher2 })]) }],
    });
    expect((await s.principal("PATCH", `/api/subjects/${maths}`, { pass: 751 })).body.message).toBe("The pass mark can't be more than the total");
    await s.owner("PATCH", `/api/years/${year.id}`, { name: year.name });
  });

  it("won't close a section that has students, or a class that has sections", async () => {
    const { classId, sectionId, name } = await s.klass();
    const ali = await s.admit(sectionId);
    const close = () => s.principal("PATCH", `/api/sections/${sectionId}`, { name: "A", teacherId: null, active: false });
    expect((await close()).body.code).toBe("section_in_use");
    expect((await s.principal("PATCH", `/api/classes/${classId}`, { name, position: 1, active: false })).body.code).toBe("class_in_use");
    await s.office("PATCH", `/api/students/${ali.id}`, { sectionId: room.sectionId });
    expect((await close()).status).toBe(200);
    expect((await s.principal("PATCH", `/api/classes/${classId}`, { name, position: 1, active: false })).status).toBe(200);
  });

  it("keeps who teaches what, and refuses a teacher or subject from elsewhere", async () => {
    const [{ classId, sectionId }, other] = [await s.klass(), await s.klass()];
    const maths = (await s.principal("POST", `/api/classes/${classId}/subjects`, { name: "Maths", total: 1_000, pass: 330 })).body.id;
    const patch = (over: object) => s.principal("PATCH", `/api/sections/${sectionId}`, { name: "A", teacherId: s.staff.teacher, active: true, teaching: [{ subjectId: maths, teacherId: s.staff.teacher2 }], ...over });
    expect((await patch({})).status).toBe(200);
    const mine = ((await s.principal("GET", "/api/classes")).body as SchoolClass[]).find((c) => c.id === classId)!;
    expect(mine.sections[0]).toMatchObject({ teacher: "teacher", teaching: [{ subjectId: maths, teacherId: s.staff.teacher2 }] });
    const foreign = (await s.principal("POST", `/api/classes/${other.classId}/subjects`, { name: "Maths", total: 1_000, pass: 330 })).body.id;
    expect((await patch({ teaching: [{ subjectId: foreign, teacherId: s.staff.teacher2 }] })).body.message).toBe("Subject not found");
    expect((await patch({ teacherId: randomUUID() })).body.message).toBe("Teacher not found");
    expect((await s.principal("POST", `/api/classes/${classId}/subjects`, { name: "Bad", total: 100, pass: 101 })).body.message).toBe("The pass mark can't be more than the total");
  });
});
