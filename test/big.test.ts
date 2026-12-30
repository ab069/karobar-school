import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { FeePlan, Slip } from "../src/shared.ts";
import { openSchool, type TestSchool } from "./school.ts";

let s: TestSchool;
beforeAll(async () => { s = await openSchool(); });
afterAll(() => s.shop.close());

const timed = async <T>(work: Promise<T>) => { const from = performance.now(); return [await work, performance.now() - from] as const; };

// The browser gives up after 15 seconds. Six hundred families is the worst case for six hundred children: one bill each.
it("handles the fees of 600 children well before the browser stops waiting", async () => {
  const { sectionId } = await s.klass();
  await s.shop.sql`with made as (insert into customers (id, name) select gen_random_uuid(), 'Guardian ' || n from generate_series(1, 600) n returning id),
      family as (insert into families (id, branch_id) select made.id, c.branch_id from made, sections s join classes c on c.id = s.class_id where s.id = ${sectionId} returning id, branch_id),
      student as (insert into students (id, branch_id, family_id, number, name, born, sex, admitted_on)
        select gen_random_uuid(), branch_id, id, 'B' || row_number() over (), 'Child ' || row_number() over (), '2015-01-01', 'boy', '2021-04-05' from family returning id)
    insert into enrolments (student_id, year_id, section_id) select student.id, y.id, ${sectionId} from student, school_years y`;
  const month = s.month(-1);
  const [{ body: plan }, planning] = await timed(s.office("GET", `/api/fees/plan?month=${month}`));
  expect((plan as FeePlan).bills).toHaveLength(600);
  await s.setToday(`${month}-01`);
  const [made, creating] = await timed(s.office("POST", "/api/fees", { id: randomUUID(), month, expectedTotal: plan.total }));
  await s.setToday(null);
  expect(made).toMatchObject({ status: 201, body: { bills: 600 } });
  await s.owner("PATCH", "/api/school", { lateFee: 10_000 });
  const [late, adding] = await timed(s.office("POST", "/api/fees/late", { id: randomUUID(), month, expectedTotal: 6_000_000 }));
  expect(late).toMatchObject({ status: 201, body: { bills: 600 } });
  const [{ body: slips }, printing] = await timed(s.office("GET", `/api/slips?month=${month}&all=1`));
  expect(slips as Slip[]).toHaveLength(600);
  console.log(`600 families: plan ${Math.round(planning)} ms, create ${Math.round(creating)} ms, late fees ${Math.round(adding)} ms, slips ${Math.round(printing)} ms`);
  for (const ms of [planning, creating, adding, printing]) expect(ms).toBeLessThan(7_500);
}, 90_000);
