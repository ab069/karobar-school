import { randomUUID } from "node:crypto";
import { openShop, PIN, type Call, type Shop } from "karobar-core/testing";
import { product } from "../src/product.ts";
import type { FeePlan, Student } from "../src/shared.ts";

export interface TestSchool {
  shop: Shop; owner: Call; principal: Call; office: Call; teacher: Call; teacher2: Call;
  /** Staff ids by code. */
  staff: Record<string, string>;
  /** A new class with a monthly fee, and one section. */
  klass: (over?: { fee?: number; teacher?: string | null; name?: string }) => Promise<{ classId: string; sectionId: string; name: string }>;
  admit: (sectionId: string, over?: object) => Promise<Student>;
  head: (name: string) => Promise<string>;
  create: (month: string, over?: object) => Promise<{ status: number; body: any }>;
  /** Creates a month's fees as if on its first day, so they are due on the usual date. */
  billed: (month: string) => Promise<unknown>;
  /** The school's day, moved by some days, and its month, moved by some months. */
  day: (offset?: number) => string;
  /** Makes the server believe it is another day, or the real one again. */
  setToday: (day: string | null) => Promise<unknown>;
  month: (offset?: number) => string;
}

export async function openSchool(): Promise<TestSchool> {
  const shop = await openShop(product);
  const owner = await shop.as("owner");
  await owner("POST", "/api/staff", { code: "teacher2", name: "teacher2", role: "teacher", secret: PIN });
  const [principal, office, teacher, teacher2] = await Promise.all(["manager", "cashier", "teacher", "teacher2"].map((c) => shop.as(c))) as [Call, Call, Call, Call];
  const staff = Object.fromEntries(((await owner("GET", "/api/staff")).body as { id: string; code: string }[]).map((s) => [s.code, s.id]));
  // One long year and no weekly day off, so the tests pass on every day of the week and of the year.
  await shop.sql`update school_years set name = 'Long year', starts = '2020-04-01'`;
  await shop.sql`update school_settings set days_off = '{}'`;
  await office("POST", "/api/shift/open", { openingFloat: 0 });
  await principal("POST", "/api/shift/open", { openingFloat: 0 });
  const today = (await owner("GET", "/api/school")).body.today as string;

  const ok = async (answer: Promise<{ status: number; body: any }>) => {
    const { status, body } = await answer;
    if (status >= 300) throw new Error(`${status} ${JSON.stringify(body)}`);
    return body;
  };
  const head = async (name: string) => ((await owner("GET", "/api/fee-heads")).body as { id: string; name: string }[]).find((h) => h.name === name)!.id;
  const month = (offset = 0) => {
    const at = new Date(`${today.slice(0, 7)}-01`);
    at.setUTCMonth(at.getUTCMonth() + offset);
    return at.toISOString().slice(0, 7);
  };
  const setToday = (day: string | null) => shop.sql.unsafe(`create or replace function school_today() returns date language sql stable as $$ select ${day ? `date '${day}'` : "(now() at time zone timezone)::date from settings"} $$`);
  const create: TestSchool["create"] = async (m, over = {}) => {
    const plan = (await office("GET", `/api/fees/plan?month=${m}`)).body as FeePlan;
    return office("POST", "/api/fees", { id: randomUUID(), month: m, expectedTotal: plan.total, ...over });
  };
  return {
    shop, owner, principal, office, teacher, teacher2, staff, head, month, setToday, create,
    billed: async (m) => { await setToday(`${m}-01`); await ok(create(m)); await setToday(null); },
    day: (offset = 0) => new Date(Date.parse(today) + offset * 86_400_000).toISOString().slice(0, 10),
    klass: async ({ fee = 400_000, teacher: teacherId = staff.teacher!, name = `Class ${randomUUID().slice(0, 6)}` } = {}) => {
      const { id: classId } = await ok(principal("POST", "/api/classes", { name }));
      if (fee > 0) await ok(principal("PUT", `/api/classes/${classId}/fees`, { fees: [{ headId: await head("Monthly fee"), amount: fee }] }));
      const { id: sectionId } = await ok(principal("POST", `/api/classes/${classId}/sections`, { name: "A", teacherId }));
      return { classId, sectionId, name };
    },
    admit: (sectionId, over = {}) => ok(office("POST", "/api/students", {
      id: randomUUID(), name: "Ali Raza", born: "2015-02-10", sex: "boy", admittedOn: "2021-04-05", sectionId,
      family: { id: randomUUID(), name: "Raza Ahmed", phone: "0300-1234567" }, ...over,
    })),
  };
}
