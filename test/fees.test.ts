import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Defaulter, dueDate, type Family, type FeePlan, settle, type Slip, type Student } from "../src/shared.ts";
import { openSchool, type TestSchool } from "./school.ts";

let s: TestSchool;
beforeAll(async () => { s = await openSchool(); });
afterAll(() => s.shop.close());

const family = async (id: string): Promise<Family> => (await s.office("GET", `/api/families/${id}`)).body;
const plan = async (month: string, heads = "", also = ""): Promise<FeePlan> => (await s.office("GET", `/api/fees/plan?month=${month}&heads=${heads}&also=${encodeURIComponent(also)}`)).body;
const pay = (id: string, amount: number, over: object = {}) => s.office("POST", `/api/families/${id}/payments`, { id: randomUUID(), method: "cash", amount, ...over });
const sibling = (student: Student) => ({ family: { id: student.familyId, existing: true } });
/** The months' open totals, which must always be what the core says is owed. */
const owes = async (id: string) => {
  const f = await family(id);
  const account = settle(f.entries);
  expect(account.balance).toBe(f.balance);
  return Object.fromEntries(account.dues.map((d) => [d.month, d.open]));
};

describe("a month's fees", () => {
  it("makes one bill for brothers and sisters, listing each child and head", async () => {
    const { sectionId, classId } = await s.klass({ fee: 400_000 });
    await s.principal("PUT", `/api/classes/${classId}/fees`, { fees: [{ headId: await s.head("Transport"), amount: 150_000 }, { headId: await s.head("Admission fee"), amount: 1_000_000 }] });
    const ali = await s.admit(sectionId, { heads: [await s.head("Transport")] });
    const sana = await s.admit(sectionId, { name: "Sana", sex: "girl", born: "2017-01-01", heads: [await s.head("Admission fee")], ...sibling(ali) });
    expect((await s.principal("PUT", `/api/students/${sana.id}/discount`, { discount: { kind: "percent", value: 10_000, reason: "Brother at school" } })).status).toBe(200);

    const { bills, total, discount } = await plan(s.month());
    const mine = bills.find((b) => b.familyId === ali.familyId)!;
    expect(mine).toMatchObject({ guardian: "Raza Ahmed", total: 550_000 + 1_360_000, students: [{ name: "Ali Raza", amount: 550_000 }, { name: "Sana", gross: 1_400_000, discount: 40_000 }] });
    expect([total, discount]).toEqual([1_910_000, 40_000]);
    expect(await s.create(s.month())).toMatchObject({ status: 201, body: { bills: 1, total: 1_910_000 } });

    const f = await family(ali.familyId);
    expect(f.balance).toBe(1_910_000);
    expect(f.entries).toHaveLength(1);
    const { body: sale } = await s.office("GET", `/api/sales/${f.entries[0]!.id}`);
    expect(sale.lines.map((l: { name: string; total: number }) => [l.name, l.total])).toEqual([
      ["Ali Raza: Monthly fee", 400_000], ["Ali Raza: Transport", 150_000], ["Sana: Monthly fee", 360_000], ["Sana: Admission fee", 1_000_000]]);
    expect(f.charges.find((c) => c.student === "Sana" && c.head === "Monthly fee")).toMatchObject({ gross: 400_000, discount: 40_000, reason: "Brother at school" });

    // The admission fee is charged once, not every month.
    await s.create(s.month(1));
    expect((await family(ali.familyId)).charges.filter((c) => c.month === s.month(1)).map((c) => c.head)).toEqual(["Monthly fee", "Transport", "Monthly fee"]);
  });

  it("charges each student once when two people press it together, and again later", async () => {
    const { sectionId } = await s.klass();
    const students = [await s.admit(sectionId), await s.admit(sectionId, { name: "Bilal" })];
    const month = s.month(2);
    const { total } = await plan(month);
    const tries = await Promise.all([s.office, s.principal, s.owner].map((who) => who("POST", "/api/fees", { id: randomUUID(), month, expectedTotal: total })));
    expect(tries.map((t) => t.status).toSorted()).toEqual([201, 409, 409]);
    expect(tries.filter((t) => t.status === 409).every((t) => t.body.code === "nothing_new")).toBe(true);
    for (const x of students) expect((await owes(x.familyId))[month]).toBe(400_000);
    expect((await s.create(month)).body.code).toBe("nothing_new");

    // Someone admitted later gets a bill of their own, and nobody else gets a second.
    const late = await s.admit(sectionId, { name: "Late" });
    expect((await s.create(month)).body).toEqual({ bills: 1, total: 400_000 });
    expect((await owes(late.familyId))[month]).toBe(400_000);
  });

  it("answers a retry with what the first try did, and refuses one that asks for something else", async () => {
    const { sectionId } = await s.klass();
    await s.admit(sectionId);
    const month = s.month(3);
    const body = { id: randomUUID(), month, expectedTotal: (await plan(month)).total };
    const [a, b] = await Promise.all([s.office("POST", "/api/fees", body), s.office("POST", "/api/fees", body)]);
    expect([a.status, b.status, a.body]).toEqual([201, 201, b.body]);
    expect((await s.office("POST", "/api/fees", { ...body, month: s.month(4) })).body.code).toBe("already_saved");
    const [n] = await s.shop.sql<{ n: number }[]>`select count(*)::int as n from fee_runs where month = ${`${month}-01`}`;
    expect(n!.n).toBe(1);
  });

  it("creates nothing if the fees changed after they were shown", async () => {
    const { sectionId, classId } = await s.klass();
    await s.admit(sectionId);
    const month = s.month(4);
    const { total } = await plan(month);
    await s.principal("PUT", `/api/classes/${classId}/fees`, { fees: [{ headId: await s.head("Monthly fee"), amount: 450_000 }] });
    expect((await s.office("POST", "/api/fees", { id: randomUUID(), month, expectedTotal: total })).body.code).toBe("fees_changed");
    expect((await plan(month)).total).toBe(total + 50_000);
    expect((await s.create("2019-01", { expectedTotal: 0 })).body.code).toBe("far_month");
  });

  it("leaves out who has left or not started, and says who has no fee", async () => {
    const free = await s.klass({ fee: 0 });
    const { sectionId } = await s.klass();
    const month = s.month();
    const gone = await s.admit(sectionId, { name: "Gone" });
    await s.office("POST", `/api/students/${gone.id}/leave`, { leftOn: s.day(-1), reason: "Moved to Lahore" });
    const future = await s.admit(sectionId, { name: "Future", admittedOn: `${s.month(1)}-01` });
    const noFee = await s.admit(free.sectionId, { name: "No fee" });
    const last = await s.admit(sectionId, { name: "Last day today" });
    await s.office("POST", `/api/students/${last.id}/leave`, { leftOn: s.day(), reason: "Moved" });
    const p = await plan(month);
    const ids = p.bills.map((b) => b.familyId);
    expect([gone, future, noFee, last].map((x) => ids.includes(x.familyId))).toEqual([false, false, false, true]);
    expect(p.skipped.filter((x) => x.number === noFee.number)).toEqual([{ name: "No fee", number: noFee.number, why: "No monthly fee is set for this class" }]);
  });

  it("says who left before they were billed, and charges them if asked to", async () => {
    const { sectionId } = await s.klass();
    const month = s.month(-1);
    const lastDay = new Date(Date.parse(`${s.month()}-01`) - 86_400_000).toISOString().slice(0, 10);
    const [gone, billed] = [await s.admit(sectionId, { name: "Gone at the end" }), await s.admit(sectionId, { name: "Billed" })];
    const [other] = (await plan(month)).bills.filter((b) => b.familyId === billed.familyId);
    await s.office("POST", `/api/students/${gone.id}/leave`, { leftOn: lastDay, reason: "Moved" });
    const p = await plan(month);
    expect(p.skipped.filter((x) => x.number === gone.number)).toEqual([{ key: gone.id, name: "Gone at the end", number: gone.number, why: "Left on {day}, not charged", day: lastDay }]);
    expect(other!.total).toBe(400_000);
    const asked = await plan(month, "", gone.id);
    expect(asked.bills.find((b) => b.familyId === gone.familyId)?.total).toBe(400_000);
    expect((await s.office("POST", "/api/fees", { id: randomUUID(), month, also: [gone.id], expectedTotal: asked.total })).status).toBe(201);
    expect((await owes(gone.familyId))[month]).toBe(400_000);
    // Once billed there is nothing left to ask about, and the next month has nothing to do with them.
    for (const m of [month, s.month()]) expect((await plan(m)).skipped.some((x) => x.number === gone.number)).toBe(false);
  });

  it("can charge a month or an admission fee again after it was refunded, with its discount", async () => {
    const { sectionId, classId } = await s.klass();
    const [monthly, admission] = [await s.head("Monthly fee"), await s.head("Admission fee")];
    await s.principal("PUT", `/api/classes/${classId}/fees`, { fees: [{ headId: admission, amount: 1_000_000 }] });
    const ali = await s.admit(sectionId, { heads: [admission] });
    await s.principal("PUT", `/api/students/${ali.id}/discount`, { discount: { kind: "rupees", value: 50_000, reason: "Sister" } });
    await s.create(s.month());
    const refund = async (lines: number[]) => {
      const { body: sale } = await s.principal("GET", `/api/sales/${(await family(ali.familyId)).entries.find((e) => e.kind === "fees" && e.amount > 0)!.id}`);
      const res = await s.principal("POST", `/api/sales/${sale.id}/refund`, { id: randomUUID(), reason: "Wrong", method: "account", lines: lines.map((i) => ({ lineId: sale.lines[i].id, qty: 1_000 })) });
      expect(res.status).toBe(201);
    };
    const mine = (p: FeePlan) => [p.skipped.filter((x) => x.number === ali.number).map((x) => [x.key, x.head]), p.bills.find((b) => b.familyId === ali.familyId)?.total];
    await refund([1]);
    const [monthKey, admissionKey] = [`${ali.id} ${monthly}`, `${ali.id} ${admission}`];
    // It isn't charged again by itself: it may have been refunded because it never should have been charged.
    expect(mine(await plan(s.month()))).toEqual([[[admissionKey, "Admission fee"]], undefined]);
    expect(mine(await plan(s.month(1)))).toEqual([[[admissionKey, "Admission fee"]], 350_000]);
    await refund([0]);
    expect(mine(await plan(s.month(), "", monthKey))).toEqual([[[admissionKey, "Admission fee"]], 350_000]);
    const both = await plan(s.month(), "", `${monthKey},${admissionKey}`);
    expect(mine(both)).toEqual([[], 1_350_000]);
    const body = { month: s.month(), also: [monthKey, admissionKey], expectedTotal: both.total };
    const tries = await Promise.all([s.office, s.principal].map((who) => who("POST", "/api/fees", { id: randomUUID(), ...body })));
    expect(tries.map((t) => t.status).toSorted()).toEqual([201, 409]);
    const f = await family(ali.familyId);
    expect([f.balance, f.charges.map((c) => [c.head, c.gross, c.discount])]).toEqual([1_350_000, [["Monthly fee", 400_000, 50_000], ["Admission fee", 1_000_000, 0]]]);
    const [slip] = (await s.office("GET", `/api/slips?month=${s.month()}&family=${ali.familyId}`)).body as Slip[];
    expect(slip).toMatchObject({ total: 1_350_000, other: 0, numbers: [expect.any(Number)], lines: [{ head: "Monthly fee" }, { head: "Admission fee" }] });
    expect(mine(await plan(s.month(), "", `${monthKey},${admissionKey}`))).toEqual([[], undefined]);
  });

  it("says before creating which fees go to how many children", async () => {
    const { sectionId, classId } = await s.klass();
    const exam = await s.head("Exam fee");
    await s.principal("PUT", `/api/classes/${classId}/fees`, { fees: [{ headId: exam, amount: 80_000 }] });
    await s.admit(sectionId);
    await s.admit(sectionId);
    const month = s.month(7);
    const [before, after] = [await plan(month), await plan(month, exam)];
    expect(before.heads.some((h) => h.name === "Exam fee")).toBe(false);
    expect(after.heads.find((h) => h.name === "Exam fee")).toEqual({ name: "Exam fee", students: 2, amount: 160_000 });
    expect(after.heads.reduce((n, h) => n + h.amount, 0)).toBe(after.gross);
  });

  it("charges an exam fee only when asked, also after the month's fees were made", async () => {
    const { sectionId, classId } = await s.klass();
    const exam = await s.head("Exam fee");
    await s.principal("PUT", `/api/classes/${classId}/fees`, { fees: [{ headId: exam, amount: 80_000 }] });
    const ali = await s.admit(sectionId);
    const month = s.month(5);
    await s.create(month);
    expect((await owes(ali.familyId))[month]).toBe(400_000);
    const extra = await plan(month, exam);
    expect(extra.bills.find((b) => b.familyId === ali.familyId)?.total).toBe(80_000);
    await s.create(month, { heads: [exam], expectedTotal: extra.total });
    expect((await owes(ali.familyId))[month]).toBe(480_000);
  });

  it("charges nothing for a full scholarship, but keeps the record", async () => {
    const { sectionId } = await s.klass();
    const ali = await s.admit(sectionId);
    await s.principal("PUT", `/api/students/${ali.id}/discount`, { discount: { kind: "percent", value: 100_000, reason: "Scholarship" } });
    await s.create(s.month(6));
    const f = await family(ali.familyId);
    expect([f.balance, f.charges]).toMatchObject([0, [{ gross: 400_000, discount: 400_000, reason: "Scholarship" }]]);
  });
});

describe("the family's account", () => {
  it("is never stopped by the credit limit for fees, and the limit stays at zero", async () => {
    const { sectionId } = await s.klass({ fee: 9_000_000 });
    const ali = await s.admit(sectionId);
    expect((await s.create(s.month())).status).toBe(201);
    const [row] = await s.shop.sql<{ creditLimit: number }[]>`select credit_limit from customers where id = ${ali.familyId}`;
    expect(row!.creditLimit).toBe(0);
    expect((await owes(ali.familyId))[s.month()]).toBe(9_000_000);
  });

  it("settles the oldest month first with part payments and advances, and records a payment once", async () => {
    const { sectionId } = await s.klass();
    const ali = await s.admit(sectionId);
    for (const m of [-1, 0]) await s.create(s.month(m));
    const id = randomUUID();
    const twice = await Promise.all([pay(ali.familyId, 500_000, { id }), pay(ali.familyId, 500_000, { id })]);
    expect(twice.map((t) => [t.status, t.body.balance])).toEqual([[201, 300_000], [201, 300_000]]);
    expect((await pay(ali.familyId, 600_000, { id })).body.code).toBe("already_saved");
    expect(await owes(ali.familyId)).toEqual({ [s.month(-1)]: 0, [s.month()]: 300_000 });

    await pay(ali.familyId, 700_000, { method: "bank", note: "Slip 88" });
    expect((await family(ali.familyId)).balance).toBe(-400_000);
    await s.create(s.month(1));
    expect(await owes(ali.familyId)).toEqual({ [s.month(-1)]: 0, [s.month()]: 0, [s.month(1)]: 0 });
    const receipts = (await family(ali.familyId)).entries.filter((e) => e.kind === "payment").map((e) => e.number!);
    expect(receipts[1]).toBeGreaterThan(receipts[0]!);
  });

  it("lets only the principal correct a balance or pay an advance back", async () => {
    const { sectionId } = await s.klass();
    const ali = await s.admit(sectionId);
    const correct = { id: randomUUID(), method: "adjust", amount: -250_000, note: "Owed from the old register" };
    expect((await pay(ali.familyId, 0, correct)).status).toBe(403);
    expect((await s.principal("POST", `/api/families/${ali.familyId}/payments`, { ...correct, note: "" })).body.message).toBe("Give a reason");
    expect((await s.principal("POST", `/api/families/${ali.familyId}/payments`, correct)).status).toBe(201);
    expect(await owes(ali.familyId)).toEqual({ [s.month()]: 250_000 });
    await pay(ali.familyId, 350_000);
    const back = { id: randomUUID(), method: "cash", amount: -100_000, note: "" };
    expect((await s.office("POST", `/api/families/${ali.familyId}/payments`, back)).status).toBe(403);
    expect((await s.principal("POST", `/api/families/${ali.familyId}/payments`, { ...back, amount: -100_001 })).body.code).toBe("no_advance");
    expect((await s.principal("POST", `/api/families/${ali.familyId}/payments`, back)).status).toBe(201);
    expect((await family(ali.familyId)).balance).toBe(0);
  });

  it("lowers the month a wrong fee was charged in when the principal refunds it", async () => {
    const { sectionId } = await s.klass();
    const ali = await s.admit(sectionId);
    for (const m of [0, 1]) await s.create(s.month(m));
    const bill = (await family(ali.familyId)).entries.find((e) => e.month === s.month(1))!;
    const { body: sale } = await s.principal("GET", `/api/sales/${bill.id}`);
    const refund = { id: randomUUID(), lines: [{ lineId: sale.lines[0].id, qty: 1_000 }], reason: "School closed" };
    expect((await s.principal("POST", `/api/sales/${bill.id}/refund`, { ...refund, method: "cash" })).body.code).toBe("not_paid");
    expect((await s.principal("POST", `/api/sales/${bill.id}/refund`, { ...refund, method: "account" })).status).toBe(201);
    expect(await owes(ali.familyId)).toEqual({ [s.month()]: 400_000 });
  });
});

describe("late fees and defaulters", () => {
  const settings = (over: object) => s.owner("PATCH", "/api/school", { dueDay: 10, lateFee: 0, bankDetails: "", daysOff: [], grades: [{ name: "F", from: 0 }], ...over });
  const defaulter = async (id: string) => ((await s.office("GET", "/api/defaulters")).body as Defaulter[]).find((d) => d.id === id);

  it("adds a late fee once a month for each family that still owes, however often it is pressed", async () => {
    const { sectionId } = await s.klass();
    const [late, paid, part] = [await s.admit(sectionId), await s.admit(sectionId), await s.admit(sectionId)];
    const month = s.month(-2);
    await s.billed(month);
    await pay(paid.familyId, 400_000);
    await pay(part.familyId, 399_900);
    const look = async () => (await s.office("GET", `/api/fees/late?month=${month}`)).body as { families: { id: string }[]; total: number };
    expect((await look()).families).toEqual([]);
    expect((await settings({ lateFee: 20_000 })).status).toBe(200);
    const { families, total } = await look();
    expect([late, paid, part].map((x) => families.some((f) => f.id === x.familyId))).toEqual([true, false, true]);
    const tries = await Promise.all([s.office, s.principal].map((who) => who("POST", "/api/fees/late", { id: randomUUID(), month, expectedTotal: total })));
    expect(tries.map((t) => t.status).toSorted()).toEqual([201, 409]);
    expect([await owes(late.familyId), await owes(paid.familyId), await owes(part.familyId)]).toEqual([{ [month]: 420_000 }, { [month]: 0 }, { [month]: 20_100 }]);
    expect((await look()).families).toEqual([]);
    // Not late yet: the month after next isn't due.
    await s.create(s.month(2));
    expect((await s.office("GET", `/api/fees/late?month=${s.month(2)}`)).body.families).toEqual([]);
    await settings({});
  });

  it("does not charge someone who pays at the same moment, or tells the office to look again", async () => {
    const { sectionId } = await s.klass();
    const ali = await s.admit(sectionId);
    const month = s.month(-3);
    await s.billed(month);
    await settings({ lateFee: 20_000 });
    const { total } = (await s.office("GET", `/api/fees/late?month=${month}`)).body;
    const [paid, added] = await Promise.all([pay(ali.familyId, 400_000), s.principal("POST", "/api/fees/late", { id: randomUUID(), month, expectedTotal: total })]);
    expect(paid.status).toBe(201);
    const left = (await owes(ali.familyId))[month];
    expect(added.status === 201 ? left === 20_000 : left === 0 && ["fees_changed", "nothing_new"].includes(added.body.code)).toBe(true);
    await settings({});
  });

  it("lists who owes only once the due date has passed", async () => {
    const { sectionId } = await s.klass();
    const ali = await s.admit(sectionId);
    const month = s.month(-4);
    await s.billed(month);
    await s.create(s.month(3));
    expect(await defaulter(ali.familyId)).toMatchObject({ months: [month], amount: 400_000, children: [{ name: "Ali Raza" }] });
    await pay(ali.familyId, 100_000);
    expect(await defaulter(ali.familyId)).toMatchObject({ amount: 300_000 });
    await pay(ali.familyId, 300_000);
    expect(await defaulter(ali.familyId)).toBeUndefined();

    const sara = await s.admit(sectionId);
    await s.billed(s.month(-5));
    for (const [day, isLate] of [["10", false], ["11", true]] as const) {
      await s.setToday(`${s.month(-5)}-${day}`);
      expect((await defaulter(sara.familyId)) !== undefined).toBe(isLate);
    }
    await s.setToday(null);
    await settings({});
  });

  it("gives a few days to pay a bill made late in the month, and prints that date on the slip", async () => {
    await settings({ lateFee: 20_000 });
    const { sectionId } = await s.klass();
    const month = s.month(-7);
    await s.setToday(`${month}-02`);
    const early = await s.admit(sectionId);
    await s.create(month);
    // A child who came on the 20th, long after the 10th.
    await s.setToday(`${month}-20`);
    const late = await s.admit(sectionId, { admittedOn: `${month}-20` });
    await s.create(month);
    const slipDue = async (x: Student) => ((await s.office("GET", `/api/slips?month=${month}&family=${x.familyId}`)).body as Slip[])[0]!.due;
    expect([await slipDue(early), await slipDue(late)]).toEqual([`${month}-10`, `${month}-23`]);
    const isLate = async () => {
      const { families, due } = (await s.office("GET", `/api/fees/late?month=${month}`)).body as { families: { id: string }[]; due: string };
      expect(due).toBe(`${month}-10`);
      return [await defaulter(late.familyId) !== undefined, families.some((f) => f.id === late.familyId), await defaulter(early.familyId) !== undefined, families.some((f) => f.id === early.familyId)];
    };
    expect(await isLate()).toEqual([false, false, true, true]);
    await s.setToday(`${month}-23`);
    // Moving the due day later says nothing about bills already handed out.
    await settings({ lateFee: 20_000, dueDay: 28 });
    expect(await isLate()).toEqual([false, false, true, true]);
    await s.setToday(`${month}-24`);
    expect(await isLate()).toEqual([true, true, true, true]);
    await s.setToday(null);
    await settings({});
  });
});

describe("slips and the report", () => {
  it("prints one slip for a family with children in two sections, with the eldest", async () => {
    const [big, small] = [await s.klass(), await s.klass()];
    const younger = await s.admit(small.sectionId, { name: "Younger", born: "2018-01-01" });
    await s.admit(big.sectionId, { name: "Elder", born: "2012-01-01", ...sibling(younger) });
    await s.admit(small.sectionId, { name: "Alone" });
    await s.create(s.month());
    const slips = async (which: string) => (await s.office("GET", `/api/slips?month=${s.month()}&${which}`)).body as Slip[];
    const [ofBig, ofSmall, all] = [await slips(`section=${big.sectionId}`), await slips(`section=${small.sectionId}`), await slips("all=1")];
    expect(ofBig.map((x) => [x.familyId, x.printedWith])).toEqual([[younger.familyId, null]]);
    expect(ofSmall.map((x) => [x.familyId === younger.familyId, x.printedWith])).toEqual(expect.arrayContaining([[true, `${big.name} A`], [false, null]]));
    expect(all.filter((x) => x.familyId === younger.familyId)).toHaveLength(1);
    expect(new Set(all.map((x) => x.familyId)).size).toBe(all.length);
    expect(all.every((x) => x.printedWith === null)).toBe(true);
  });

  it("adds up the discounts that are too many to list", async () => {
    const { sectionId } = await s.klass();
    for (let i = 0; i < 22; i++) {
      const { id } = await s.admit(sectionId, { name: `Child ${i}` });
      await s.principal("PUT", `/api/students/${id}/discount`, { discount: { kind: "rupees", value: 1_000 + i, reason: `Reason ${i}` } });
    }
    await s.create(s.month(8));
    const { body } = await s.principal("GET", `/api/fees/report?from=${s.day(-1)}&to=${s.day(1)}`);
    expect([body.discounts.length, body.otherDiscounts > 0]).toEqual([20, true]);
  });

  it("shows the month, what is owed from before, and what was paid", async () => {
    const { sectionId } = await s.klass();
    const ali = await s.admit(sectionId);
    const settled = await s.admit(sectionId, { name: "Settled" });
    const nobody = await s.klass();
    for (const m of [-1, 0]) await s.create(s.month(m));
    await pay(ali.familyId, 550_000);
    await pay(settled.familyId, 800_000);
    const slips: Slip[] = (await s.office("GET", `/api/slips?month=${s.month()}&section=${sectionId}`)).body;
    expect(slips).toHaveLength(1);
    expect(slips[0]).toMatchObject({ guardian: "Raza Ahmed", earlier: 0, paid: 150_000, total: 250_000, due: dueDate(s.month(), 10, s.day()), lines: [{ student: "Ali Raza", head: "Monthly fee", gross: 400_000 }] });
    expect((await s.office("GET", `/api/slips?month=${s.month(-1)}&family=${ali.familyId}`)).body[0]).toMatchObject({ paid: 400_000, total: 0 });
    expect((await s.office("GET", `/api/slips?month=${s.month()}&section=${nobody.sectionId}`)).body).toEqual([]);
    expect((await s.office("GET", `/api/slips?month=${s.month()}`)).body.message).toBe("Choose a family or a section");
  });

  it("adds up what was charged, discounted and collected", async () => {
    const range = `from=${s.day(-1)}&to=${s.day(1)}`;
    const { body } = await s.principal("GET", `/api/fees/report?${range}`);
    const [charged] = await s.shop.sql<{ gross: number; discount: number }[]>`select sum(gross)::bigint as gross, sum(discount)::bigint as discount from fee_charges`;
    const sum = (rows: Record<string, number>[], key: string) => rows.reduce((n, r) => n + r[key]!, 0);
    expect([sum(body.heads, "gross"), sum(body.heads, "discount"), sum(body.discounts, "amount") + body.otherDiscounts]).toEqual([charged!.gross, charged!.discount, charged!.discount]);
    const [taken] = await s.shop.sql<{ n: number }[]>`select sum(amount)::bigint as n from customer_payments where method <> 'adjust'`;
    // Refunded above: one month of 4,000, then a month of 3,500 and an admission fee of 10,000.
    expect([sum(body.collected, "amount"), body.refunds, body.corrections]).toEqual([taken!.n, 1_750_000, -250_000]);
    const today = (await s.office("GET", "/api/today/office")).body;
    expect(sum(today.collected, "amount")).toBe(taken!.n);
  });

  it("can't be edited afterwards, even in the database", async () => {
    for (const table of ["fee_charges", "fee_bills", "fee_runs", "fee_receipts"]) {
      await expect(s.shop.sql`delete from ${s.shop.sql(table)}`).rejects.toThrow("append-only");
    }
  });
});
