import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AttendanceMonth, AttendanceSheet, TeachersDay } from "../src/shared.ts";
import { openSchool, type TestSchool } from "./school.ts";

let s: TestSchool;
beforeAll(async () => { s = await openSchool(); });
afterAll(() => s.shop.close());

const url = (sectionId: string, day = s.day()) => `/api/attendance/${sectionId}/${day}`;
const sheet = async (sectionId: string, day = s.day()): Promise<AttendanceSheet> => (await s.principal("GET", url(sectionId, day))).body;
const marksOf = (from: AttendanceSheet) => Object.fromEntries(from.students.map((x) => [x.name, x.mark]));
const section = async (names = ["Ali", "Bilal", "Sana"]) => {
  const { sectionId } = await s.klass();
  const ids: Record<string, string> = {};
  for (const name of names) ids[name] = (await s.admit(sectionId, { name })).id;
  return { sectionId, ids };
};

describe("marking a day", () => {
  it("counts everyone as present except those the teacher touched", async () => {
    const { sectionId, ids } = await section();
    expect(await sheet(sectionId)).toMatchObject({ version: 0, closed: null, markedBy: null });
    const saved = await s.teacher("PUT", url(sectionId), { version: 0, away: [{ id: ids.Bilal, mark: "absent" }, { id: ids.Sana, mark: "late" }] });
    expect([saved.status, marksOf(saved.body), saved.body.markedBy]).toEqual([200, { Ali: "present", Bilal: "absent", Sana: "late" }, "teacher"]);
  });

  it("never lets two people overwrite each other unseen", async () => {
    const { sectionId, ids } = await section();
    const tries = await Promise.all([s.teacher("PUT", url(sectionId), { version: 0, away: [{ id: ids.Ali, mark: "absent" }] }),
      s.principal("PUT", url(sectionId), { version: 0, away: [{ id: ids.Sana, mark: "leave" }] })]);
    expect(tries.map((t) => t.status).toSorted()).toEqual([200, 409]);
    expect(tries.find((t) => t.status === 409)!.body.code).toBe("marked_meanwhile");
    const now = await sheet(sectionId);
    expect(now.version).toBe(1);
    expect(Object.values(marksOf(now)).filter((m) => m !== "present")).toHaveLength(1);
    // Having seen what was saved, a correction goes through.
    expect((await s.principal("PUT", url(sectionId), { version: 1, away: [{ id: ids.Ali, mark: "late" }] })).body.version).toBe(2);
  });

  it("takes the same save twice without complaint, as after a lost answer", async () => {
    const { sectionId, ids } = await section();
    const body = { version: 0, away: [{ id: ids.Ali, mark: "absent" }] };
    const tries = await Promise.all([s.teacher("PUT", url(sectionId), body), s.teacher("PUT", url(sectionId), body)]);
    expect(tries.map((t) => [t.status, t.body.version])).toEqual([[200, 1], [200, 1]]);
  });

  it("lets the teacher correct the same day and only the principal a past one, and logs both", async () => {
    const { sectionId, ids } = await section();
    await s.teacher("PUT", url(sectionId), { version: 0, away: [{ id: ids.Ali, mark: "absent" }] });
    expect((await s.teacher("PUT", url(sectionId), { version: 1, away: [{ id: ids.Ali, mark: "late" }] })).status).toBe(200);
    await s.setToday(s.day(1));
    expect((await s.teacher("GET", url(sectionId))).body.closed).toBe("Only the principal can change an earlier day");
    expect((await s.teacher("PUT", url(sectionId), { version: 2, away: [] })).body.code).toBe("day_closed");
    expect((await s.principal("PUT", url(sectionId), { version: 2, away: [] })).status).toBe(200);
    await s.setToday(null);
    const log = await s.shop.sql<{ detail: unknown; code: string }[]>`select a.detail, f.code from audit_log a join staff f on f.id = a.staff_id where action = 'attendance.change' and entity_id = ${sectionId} order by a.id`;
    expect(log).toMatchObject([
      { code: "teacher", detail: { from: { mark: "absent" }, to: { name: "Ali", mark: "late", day: s.day() } } },
      { code: "manager", detail: { from: { mark: "late" }, to: { mark: "present" } } }]);
  });

  it("goes by the day at the school, not at the server", async () => {
    const { sectionId } = await section(["Ali"]);
    const dateIn = async (zone: string) => (await s.shop.sql<{ day: string }[]>`select (now() at time zone ${zone})::date::text as day`)[0]!.day;
    // It is never the same date in these two places.
    const [ahead, behind] = [await dateIn("Pacific/Kiritimati"), await dateIn("Pacific/Pago_Pago")];
    const tryDay = async (day: string) => (await s.teacher("PUT", url(sectionId, day), { version: 0, away: [] })).body;
    await s.shop.sql`update settings set timezone = 'Pacific/Pago_Pago'`;
    expect((await tryDay(ahead)).message).toBe("This day has not come yet");
    await s.shop.sql`update settings set timezone = 'Pacific/Kiritimati'`;
    expect((await tryDay(behind)).message).toBe("Only the principal can change an earlier day");
    expect((await tryDay(ahead)).version).toBe(1);
    await s.shop.sql`update settings set timezone = 'Asia/Karachi'`;
  });

  it("can't mark a holiday or the weekly day off, and a marked day can't become one", async () => {
    const { sectionId } = await section(["Ali"]);
    const holiday = { from: s.day(-8), to: s.day(-7), name: "Eid" };
    expect((await s.teacher("POST", "/api/holidays", holiday)).status).toBe(403);
    expect((await s.principal("POST", "/api/holidays", holiday)).status).toBe(201);
    expect((await s.principal("PUT", url(sectionId, s.day(-7)), { version: 0, away: [] })).body.message).toBe("Eid");
    expect((await s.principal("PUT", url(sectionId, s.day(-6)), { version: 0, away: [] })).status).toBe(200);
    expect((await s.principal("POST", "/api/holidays", { ...holiday, to: s.day(-6) })).body.code).toBe("day_marked");
    expect((await s.principal("DELETE", `/api/holidays/${s.day(-7)}`)).status).toBe(204);
    expect((await sheet(sectionId, s.day(-7))).closed).toBeNull();

    // Nobody has marked today yet.
    for (const table of ["attendance", "attendance_days"]) await s.shop.sql`delete from ${s.shop.sql(table)} where day = ${s.day()}`;
    await s.shop.sql`update school_settings set days_off = array[extract(dow from ${s.day()}::date)::int]`;
    expect((await s.teacher("PUT", url(sectionId), { version: 0, away: [] })).body.message).toBe("Weekly day off");
    expect((await s.teacher("GET", "/api/today/teacher")).body.sections.every((x: { off: string }) => x.off === "Weekly day off")).toBe(true);
    expect((await s.office("GET", "/api/today/office")).body).toMatchObject({ off: "Weekly day off", unmarked: [] });
    await s.shop.sql`update school_settings set days_off = '{}'`;
  });

  it("asks only about those who were at school that day", async () => {
    const { sectionId, ids } = await section(["Ali", "Bilal"]);
    await s.admit(sectionId, { name: "New", admittedOn: s.day() });
    await s.office("POST", `/api/students/${ids.Bilal}/leave`, { leftOn: s.day(-1), reason: "Moved" });
    expect(Object.keys(marksOf(await sheet(sectionId)))).toEqual(["Ali", "New"]);
    expect(Object.keys(marksOf(await sheet(sectionId, s.day(-1))))).toEqual(["Ali", "Bilal"]);
    expect((await s.teacher("PUT", url(sectionId), { version: 0, away: [{ id: ids.Bilal, mark: "absent" }] })).body.code).toBe("section_changed");
  });

  it("says nobody has marked a child who came after the section was, until someone does", async () => {
    const { sectionId } = await section(["Ali"]);
    await s.teacher("PUT", url(sectionId), { version: 0, away: [] });
    const marked = async () => ((await s.teacher("GET", "/api/today/teacher")).body as TeachersDay).sections.find((x) => x.id === sectionId)!.marked;
    const waiting = async () => (await s.office("GET", "/api/today/office")).body.unmarked.some((x: { id: string }) => x.id === sectionId);
    expect([await marked(), await waiting()]).toEqual([true, false]);
    await s.admit(sectionId, { name: "New", admittedOn: s.day() });
    expect(marksOf(await sheet(sectionId))).toEqual({ Ali: "present", New: null });
    expect([await marked(), await waiting()]).toEqual([false, true]);
    // A screen that was opened before the child came can't mark them present unseen.
    expect((await s.teacher("PUT", url(sectionId), { version: 1, seen: 1, away: [] })).body.code).toBe("section_changed");
    expect(marksOf((await s.teacher("PUT", url(sectionId), { version: 1, seen: 2, away: [] })).body)).toEqual({ Ali: "present", New: "present" });
    expect([await marked(), await waiting()]).toEqual([true, false]);
    const [log] = await s.shop.sql<{ n: number }[]>`select count(*)::int as n from audit_log where action = 'attendance.change' and entity_id = ${sectionId}`;
    expect(log!.n).toBe(0);
  });

  it("shows the health note only of children who are in the section today", async () => {
    const [{ sectionId }, other] = [await s.klass(), await s.klass({ teacher: s.staff.teacher2! })];
    const [, left, moved] = [await s.admit(sectionId, { name: "Here", healthNote: "Asthma" }), await s.admit(sectionId, { name: "Left", healthNote: "Epilepsy" }), await s.admit(sectionId, { name: "Moved", healthNote: "Peanuts" })];
    await s.principal("PUT", url(sectionId, s.day(-1)), { version: 0, away: [] });
    await s.office("POST", `/api/students/${left!.id}/leave`, { leftOn: s.day(-1), reason: "Moved" });
    await s.office("PATCH", `/api/students/${moved!.id}`, { sectionId: other.sectionId });
    const { students } = (await s.teacher("GET", url(sectionId, s.day(-1)))).body as AttendanceSheet;
    expect(students.map((x) => [x.name, x.healthNote])).toEqual([["Here", "Asthma"], ["Left", ""], ["Moved", ""]]);
  });

  it("keeps a day that was marked as a school day when the weekly day off changes", async () => {
    const { sectionId, ids } = await section(["Ali"]);
    await s.principal("PUT", url(sectionId, s.day(-7)), { version: 0, away: [{ id: ids.Ali, mark: "absent" }] });
    await s.owner("PATCH", "/api/school", { daysOff: [new Date(s.day(-7)).getUTCDay()] });
    expect([(await sheet(sectionId, s.day(-7))).closed, (await sheet(sectionId, s.day(-14))).closed]).toEqual([null, "Weekly day off"]);
    const off = async (day: string) => ((await s.teacher("GET", `/api/attendance/${sectionId}?month=${day.slice(0, 7)}`)).body as AttendanceMonth).days.find((d) => d.day === day)!.off;
    expect([await off(s.day(-7)), await off(s.day(-14))]).toEqual([null, "Weekly day off"]);
    await s.owner("PATCH", "/api/school", { daysOff: [] });
  });
});

describe("the register and the first page", () => {
  it("shows a month with its holidays, unmarked days and marks", async () => {
    const { sectionId, ids } = await section(["Ali", "Bilal"]);
    const month = s.month(-1);
    const day = (n: number) => `${month}-${String(n).padStart(2, "0")}`;
    await s.principal("PUT", url(sectionId, day(1)), { version: 0, away: [{ id: ids.Ali, mark: "leave" }] });
    await s.principal("POST", "/api/holidays", { from: day(20), to: day(20), name: "Local holiday" });
    const { body } = await s.teacher("GET", `/api/attendance/${sectionId}?month=${month}`) as { body: AttendanceMonth };
    expect(body.days.length).toBeGreaterThanOrEqual(28);
    expect([body.days[0], body.days[1], body.days[19]]).toEqual([{ day: day(1), off: null, marked: true }, { day: day(2), off: null, marked: false }, { day: day(20), off: "Local holiday", marked: false }]);
    expect(body.students.map((x) => x.marks)).toEqual([{ [day(1)]: "leave" }, { [day(1)]: "present" }]);
  });

  it("tells the teacher what is left, and the office which sections nobody marked", async () => {
    const { sectionId } = await section(["Ali"]);
    const mine = async () => ((await s.teacher("GET", "/api/today/teacher")).body as TeachersDay).sections.find((x) => x.id === sectionId);
    const waiting = async () => (await s.office("GET", "/api/today/office")).body.unmarked.some((x: { id: string }) => x.id === sectionId);
    expect([await mine(), await waiting()]).toMatchObject([{ students: 1, marked: false }, true]);
    await s.teacher("PUT", url(sectionId), { version: 0, away: [] });
    expect([await mine(), await waiting()]).toMatchObject([{ marked: true }, false]);
  });

  it("still finds the register of a section that was closed", async () => {
    const { sectionId, ids } = await section(["Ali"]);
    await s.principal("PUT", url(sectionId, s.day(-1)), { version: 0, away: [] });
    await s.office("POST", `/api/students/${ids.Ali}/leave`, { leftOn: s.day(-1), reason: "Moved" });
    expect((await s.principal("PATCH", `/api/sections/${sectionId}`, { active: false })).status).toBe(200);
    const listed = async (who: typeof s.office, more = "") => ((await who("GET", `/api/sections${more}`)).body as { id: string; active: boolean }[]).find((x) => x.id === sectionId)?.active;
    expect([await listed(s.principal), await listed(s.principal, "?closed=1"), await listed(s.teacher, "?closed=1"), await listed(s.teacher2, "?closed=1")]).toEqual([undefined, false, false, undefined]);
    expect((await s.principal("GET", `/api/attendance/${sectionId}?month=${s.day(-1).slice(0, 7)}`)).body.students).toHaveLength(1);
  });
});
