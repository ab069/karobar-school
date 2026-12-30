import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { type Me, QTY } from "karobar-core/shared";
import { alreadySaved, AppError, audit, charge, dayRange, type Db, getSettings, idParam, inDays, MAX_MONEY, money, notFound, takePayment, type Tx, visibleBranch } from "karobar-core/server";
import { z } from "zod";
import { unmarkedToday } from "./attendance.ts";
import { monthInput, text, today } from "./common.ts";
import {
  type ChargeRow, type Child, type Defaulter, dueDate, type Entry, type Family, type FamilyRow, type FeePlan, type FeeReport, type HeadKind, type LatePlan,
  type OfficeDay, overdue, settle, type Slip, studentFees,
} from "./shared.ts";

type Discounted = { discountKind: "rupees" | "percent" | null; discountValue: number; discountReason: string };

/** Everything on the accounts of some families, oldest first. */
async function entriesOf(sql: Db | Tx, me: Me, family?: string): Promise<(Entry & { familyId: string })[]> {
  const { timezone } = await getSettings(sql);
  const whose = family ? sql`= ${family}` : sql`in (select id from families where branch_id = ${me.branchId})`;
  // shortcut: reads every family's whole history to settle it, keep yearly totals when this gets slow
  return sql<(Entry & { familyId: string })[]>`
    select e.*, f.name as staff_name from (
      select s.customer_id as family_id, s.id, s.at, case when b.sale_id is null then 'other' else 'fees' end as kind,
          to_char(coalesce(b.month, (s.at at time zone ${timezone})::date), 'YYYY-MM') as month, p.amount, b.due::text as due, null as method, coalesce(s.reason, s.note) as note, s.number, s.staff_id
        from sales s join payments p on p.sale_id = s.id and p.method = 'account' left join fee_bills b on b.sale_id = coalesce(s.refund_of, s.id)
        where s.customer_id ${whose}
      union all
      select c.customer_id, c.id, c.at, case when c.method = 'adjust' and c.amount < 0 then 'other' else 'payment' end,
          to_char(c.at at time zone ${timezone}, 'YYYY-MM'), -c.amount, null, c.method, c.note, r.number, c.staff_id
        from customer_payments c left join fee_receipts r on r.payment_id = c.id where c.customer_id ${whose}
    ) e join staff f on f.id = e.staff_id order by e.at, e.id`;
}
function byFamily<T extends { familyId: string }>(rows: Iterable<T>): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const list = map.get(row.familyId);
    if (list) list.push(row); else map.set(row.familyId, [row]);
  }
  return map;
}

const childrenOf = (sql: Db | Tx, me: Me) => sql<(Child & { familyId: string })[]>`
  select st.id, st.family_id, st.name, st.number, c.name || ' ' || s.name as section, c.id as class_id, coalesce(st.left_on < school_today(), false) as left
  from students st left join enrolled_on(school_today()) e on e.student_id = st.id left join sections s on s.id = e.section_id left join classes c on c.id = s.class_id
  where st.branch_id = ${me.branchId} order by st.born`;

/**
 * The core stops the office from putting more on an account than its credit limit. School fees must not be stopped, and the
 * server worked them out itself, so this one bill is made with leave to go over. Families keep a limit of zero for all else.
 */
const pastCreditLimit = (me: Me): Me => ({ ...me, permissions: [...me.permissions, "customers.manage"] });

interface Run { id: string; kind: "fees" | "late"; month: string; expectedTotal: number }
interface Bill { familyId: string; lines: { name: string; price: number }[]; total: number }
/** Makes one bill, and answers with its id and the id of each line. */
async function billFamily(tx: Tx, me: Me, run: Run, bill: Bill, note: string, due: string | null) {
  const id = randomUUID();
  const { sale } = await charge(tx, pastCreditLimit(me), {
    id, lines: bill.lines.map((l) => ({ ...l, qty: QTY, unit: "" })), settles: { run: run.id }, discount: 0, expectedTotal: bill.total,
    payments: bill.total > 0 ? [{ method: "account", tendered: bill.total, reference: "" }] : [], customerId: bill.familyId, note,
  });
  await tx`insert into fee_bills ${tx({ saleId: id, runId: run.id, familyId: bill.familyId, month: `${run.month}-01`, kind: run.kind, due })}`;
  return { id, lines: sale.lines.map((l) => l.id) };
}

/**
 * Bills many families side by side, because one after the other a big school would wait three times as long. All of a
 * batch have to end before an error is passed on, or some would run on after the transaction.
 */
async function billFamilies(tx: Tx, me: Me, run: Run, bills: Bill[], note: string, due: string | null) {
  const made: Awaited<ReturnType<typeof billFamily>>[] = [];
  while (made.length < bills.length) {
    const batch = await Promise.allSettled(bills.slice(made.length, made.length + 25).map((b) => billFamily(tx, me, run, b, note, due)));
    for (const b of batch) if (b.status === "fulfilled") made.push(b.value); else throw b.reason;
  }
  return made;
}

/** One person at a time creates fees for a campus. Whoever is second finds nothing left to do. */
async function startRun(tx: Tx, me: Me, run: Run) {
  await tx`select pg_advisory_xact_lock(hashtextextended(${`fees ${me.branchId}`}, 0))`;
  const [saved] = await tx<{ kind: string; month: string; branchId: string; bills: number; total: number }[]>`
    select kind, to_char(month, 'YYYY-MM') as month, branch_id, bills, total from fee_runs where id = ${run.id}`;
  if (!saved) return undefined;
  if (saved.kind !== run.kind || saved.month !== run.month || saved.branchId !== me.branchId || saved.total !== run.expectedTotal) throw alreadySaved();
  return { bills: saved.bills, total: saved.total };
}
const saveRun = (tx: Tx, me: Me, run: Run, bills: number) => tx`insert into fee_runs ${tx({
  id: run.id, branchId: me.branchId, kind: run.kind, month: `${run.month}-01`, bills, total: run.expectedTotal, staffId: me.id })}`;

const monthLabel = (month: string) => new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${month}-01`));

interface PlannedStudent {
  studentId: string; name: string; familyId: string; guardian: string; sectionId: string; section: string; reason: string;
  fees: { headId: string; head: string; kind: HeadKind; amount: number; discount: number; again: number }[];
}

/**
 * What creating a month's fees would charge now. Heads already charged to a student for the month are left out. Two things
 * wait for a person to ask, with a key in `also`: students who left before they were billed ("student"), because the
 * school may have let them off, and fees that were refunded ("student head"), because they may have been a mistake.
 */
async function planFees(sql: Db | Tx, me: Me, month: string, asked: string[], also: string[]): Promise<{ plan: FeePlan; students: PlannedStudent[] }> {
  const first = `${month}-01`;
  const rows = await sql<(Discounted & { studentId: string; name: string; number: string; familyId: string; guardian: string; sectionId: string | null; section: string | null;
    headId: string | null; head: string; kind: HeadKind; amount: number; given: number; again: number; refunded: boolean; billed: boolean; regular: boolean; leftOn: string | null })[]>`
    with span as (select ${first}::date as first, (${first}::date + interval '1 month - 1 day')::date as last),
      charged as materialized (select student_id, head_id, count(*) filter (where this)::int as again, bool_or(stands) as stands, sum(discount) filter (where this and stands) as given
        from (select x.student_id, x.head_id, x.discount, x.month = ${first} as this, exists (select from standing_charges k where k.line_id = x.line_id) as stands
          from fee_charges x join students st on st.id = x.student_id join fee_heads h on h.id = x.head_id
          where st.branch_id = ${me.branchId} and (x.month = ${first} or h.kind = 'once')) x group by student_id, head_id),
      billed as (select student_id, sum(given) as given from charged where again > 0 group by student_id)
    select st.id as student_id, st.name, st.number, st.family_id, g.name as guardian, s.id as section_id, c.name || ' ' || s.name as section,
      st.discount_kind, st.discount_value, st.discount_reason, h.id as head_id, h.name as head, h.kind, f.amount,
      coalesce(b.given, 0)::bigint as given, b.student_id is not null as billed, coalesce(p.again, 0) as again, p.head_id is not null as refunded,
      case when st.left_on < school_today() then st.left_on::text end as left_on,
      exists (select from class_fees f join fee_heads r on r.id = f.head_id where f.class_id = c.id and r.active and r.kind = 'everyone') as regular
    from span cross join students st join customers g on g.id = st.family_id left join enrolled_on((select last from span)) e on e.student_id = st.id
      left join sections s on s.id = e.section_id left join classes c on c.id = s.class_id left join billed b on b.student_id = st.id
      left join (class_fees f join fee_heads h on h.id = f.head_id and h.active) on f.class_id = c.id
          and (h.kind = 'everyone' or (h.kind = 'asked' and h.id = any(${asked}::uuid[]))
            or (h.kind in ('chosen', 'once') and exists (select from student_heads p where p.student_id = st.id and p.head_id = h.id)))
      left join charged p on p.student_id = st.id and p.head_id = h.id
    where st.branch_id = ${me.branchId} and st.admitted_on <= span.last and p.stands is not true
      and (st.left_on is null or st.left_on >= school_today() or (st.left_on >= span.first and b.student_id is null and h.id is not null))
    order by st.family_id, st.born, st.id, h.position`;

  const students = new Map<string, PlannedStudent & Discounted & { given: number }>();
  const skipped = new Map<string, FeePlan["skipped"][number]>();
  const wanted = new Set(also);
  for (const r of rows) {
    const who = { name: r.name, number: r.number };
    const refund = `${r.studentId} ${r.headId}`;
    if (r.leftOn && !wanted.has(r.studentId)) { skipped.set(r.studentId, { ...who, key: r.studentId, why: "Left on {day}, not charged", day: r.leftOn }); continue; }
    if (!r.sectionId) skipped.set(r.studentId, { ...who, why: "Not in a class that month" });
    else if (!r.regular && !r.billed) skipped.set(r.studentId, { ...who, why: "No monthly fee is set for this class" });
    if (!r.sectionId || !r.headId) continue;
    if (r.refunded && !wanted.has(refund)) { skipped.set(refund, { ...who, key: refund, why: "{head} was refunded, not charged again", head: r.head }); continue; }
    const student = students.get(r.studentId) ?? { ...r, sectionId: r.sectionId, section: r.section!, reason: "", fees: [] };
    student.fees.push({ headId: r.headId, head: r.head, kind: r.kind, amount: r.amount, discount: 0, again: r.again });
    students.set(r.studentId, student);
  }
  const planned = [...students.values()].map((s): PlannedStudent => ({
    studentId: s.studentId, name: s.name, familyId: s.familyId, guardian: s.guardian, sectionId: s.sectionId, section: s.section, reason: s.discountReason,
    fees: studentFees(s.fees, s.discountKind ? { kind: s.discountKind, value: s.discountValue } : null, s.given),
  }));
  const sums = (s: PlannedStudent) => {
    const gross = s.fees.reduce((n, f) => n + f.amount, 0);
    const discount = s.fees.reduce((n, f) => n + f.discount, 0);
    return { name: s.name, section: s.section, gross, discount, amount: gross - discount };
  };
  const bills = [...byFamily(planned)].map(([familyId, own]) => {
    const rowsOf = own.map(sums);
    return { familyId, guardian: own[0]!.guardian, total: rowsOf.reduce((n, s) => n + s.amount, 0), students: rowsOf };
  });
  const all = bills.flatMap((b) => b.students);
  const heads = new Map<string, FeePlan["heads"][number]>();
  for (const f of planned.flatMap((s) => s.fees)) {
    const sum = heads.get(f.headId) ?? { name: f.head, students: 0, amount: 0 };
    heads.set(f.headId, { ...sum, students: sum.students + 1, amount: sum.amount + f.amount });
  }
  const [gross, discount] = [all.reduce((n, s) => n + s.gross, 0), all.reduce((n, s) => n + s.discount, 0)];
  return { students: planned, plan: { bills, students: planned.length, gross, discount, total: gross - discount, heads: [...heads.values()], skipped: [...skipped.values()] } };
}

/** Families still owing something for a month after the date on their slip, who have had no late fee for it. */
async function planLate(sql: Db | Tx, me: Me, month: string): Promise<LatePlan> {
  const [settings] = await sql<{ dueDay: number; lateFee: number }[]>`select due_day, late_fee from school_settings`;
  const { dueDay, lateFee: fee } = settings!;
  const day = await today(sql);
  const [first] = await sql<{ due: string | null }[]>`select min(b.due)::text as due from fee_bills b join families f on f.id = b.family_id where f.branch_id = ${me.branchId} and b.month = ${`${month}-01`}`;
  const due = first!.due ?? dueDate(month, dueDay, day);
  if (fee === 0) return { families: [], fee, total: 0, due };
  const names = await sql<{ id: string; name: string }[]>`select f.id, g.name from families f join customers g on g.id = f.id where f.branch_id = ${me.branchId}
    and not exists (select from fee_bills b where b.family_id = f.id and b.month = ${`${month}-01`} and b.kind = 'late') order by g.name, f.id`;
  const accounts = byFamily(await entriesOf(sql, me));
  const families = names.flatMap((f) => {
    const owed = overdue(settle(accounts.get(f.id) ?? []).dues, day).find((d) => d.kind === "fees" && d.month === month)?.open ?? 0;
    return owed > 0 ? { ...f, owed } : [];
  });
  return { families, fee, total: families.length * fee, due };
}

/** A month a school might be charging for: up to a year back or ahead. */
async function nearMonth(sql: Db | Tx, month: string) {
  const now = await today(sql);
  const months = (m: string) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7));
  if (Math.abs(months(month) - months(now)) > 12) throw new AppError(422, "far_month", "Choose a month within a year of today");
}
const changed = () => new AppError(409, "fees_changed", "Something changed since you looked. Check the new total and try again.");

export function feeRoutes(app: FastifyInstance, sql: Db): void {
  // Through the core's customer list and till, someone could read or charge families in ways that skip this app's own
  // checks: a teacher the phone numbers, the office a bill without a month. This app has its own routes, and closes those.
  app.addHook("onRequest", async (req) => {
    const { url } = req.routeOptions;
    if (url?.startsWith("/api/customers") || (url === "/api/sales" && req.method === "POST")) throw notFound("Page");
  });

  const familyHere = async (db: Db | Tx, me: Me, id: string) => {
    const [family] = await db<Omit<Family, "children" | "entries" | "charges">[]>`
      select f.id, g.name, g.phone, g.address, g.note, customer_balance(f.id) as balance from families f join customers g on g.id = f.id
      where f.id = ${id} and f.branch_id = ${me.branchId}`;
    if (!family) throw notFound("Family");
    return family;
  };

  app.get("/api/families", { config: { permission: "fees.read" } }, async (req): Promise<FamilyRow[]> => {
    const { q } = z.object({ q: text(80).default("") }).parse(req.query);
    const like = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
    const digits = q.replace(/\D/g, "");
    const families = await sql<Omit<FamilyRow, "children">[]>`
      select f.id, g.name, g.phone, customer_balance(f.id) as balance from families f join customers g on g.id = f.id
      where f.branch_id = ${req.me.branchId} and (g.name ilike ${like} or g.phone ilike ${like}
        ${digits.length > 3 ? sql`or regexp_replace(g.phone, '\\D', '', 'g') like ${`%${digits}%`}` : sql``}
        or exists (select from students st where st.family_id = f.id and (st.name ilike ${like} or st.number ilike ${like})))
      order by exists (select from students st where st.family_id = f.id and lower(st.number) = lower(${q})) desc, g.name, f.id limit 31`; // one more than the screen shows, so it can say there are others
    const children = byFamily(await childrenOf(sql, req.me));
    return families.map((f) => ({ ...f, children: children.get(f.id) ?? [] }));
  });

  app.get("/api/families/:id", { config: { permission: "fees.read" } }, async (req): Promise<Family> => {
    const { id } = idParam.parse(req.params);
    const family = await familyHere(sql, req.me, id);
    const [entries, children, charges] = await Promise.all([
      entriesOf(sql, req.me, id), childrenOf(sql, req.me),
      sql<ChargeRow[]>`select to_char(x.month, 'YYYY-MM') as month, x.sale_id, st.name as student, c.name || ' ' || s.name as section, h.name as head, x.gross, x.discount, x.reason
        from fee_bills b join standing_charges x on x.sale_id = b.sale_id join students st on st.id = x.student_id join fee_heads h on h.id = x.head_id
          join sections s on s.id = x.section_id join classes c on c.id = s.class_id
        where b.family_id = ${id} order by x.month desc, st.born, h.position`,
    ]);
    return { ...family, entries, children: children.filter((c) => c.familyId === id), charges: [...charges] };
  });

  /** Money from a family, for what they owe or in advance. The core keeps the account; this adds a receipt number. */
  app.post("/api/families/:id/payments", { config: { permission: "fees.write" } }, async (req, reply) => {
    const { id: customerId } = idParam.parse(req.params);
    const body = z.object({
      id: z.uuid(), method: z.enum(["cash", "card", "wallet", "bank", "adjust"]),
      amount: z.int().min(-MAX_MONEY).max(MAX_MONEY).refine((n) => n !== 0, "Enter an amount"), note: text(200).default(""),
    }).refine((b) => b.method !== "adjust" || b.note !== "", "Give a reason").parse(req.body);
    const saved = await sql.begin(async (tx) => {
      await familyHere(tx, req.me, customerId);
      const { balance } = await takePayment(tx, req.me, { ...body, customerId });
      if (body.method !== "adjust") await tx`insert into fee_receipts (payment_id) values (${body.id}) on conflict (payment_id) do nothing`;
      return { id: body.id, balance };
    });
    return reply.code(201).send(saved);
  });

  // ---- A month's fees

  /** What a person asked to charge after all. An address can only be so long, hence the limit. */
  const alsoInput = z.array(z.string().regex(/^[0-9a-f-]{36}( [0-9a-f-]{36})?$/)).max(150, "Tick up to 150 at a time");
  app.get("/api/fees/plan", { config: { permission: "fees.write" } }, async (req) => {
    const { month, heads, also } = z.object({ month: monthInput, heads: text(2000).default(""), also: text(12_000).default("") }).parse(req.query);
    const asked = z.array(z.uuid()).max(50).parse(heads.split(",").filter(Boolean));
    await nearMonth(sql, month);
    return (await planFees(sql, req.me, month, asked, alsoInput.parse(also.split(",").filter(Boolean)))).plan;
  });

  app.post("/api/fees", { config: { permission: "fees.write" } }, async (req, reply) => {
    const { heads, also, ...body } = z.object({ id: z.uuid(), month: monthInput, heads: z.array(z.uuid()).max(50).default([]), also: alsoInput.default([]), expectedTotal: money }).parse(req.body);
    const run: Run = { ...body, kind: "fees" };
    const done = await sql.begin(async (tx) => {
      const saved = await startRun(tx, req.me, run);
      if (saved) return saved;
      await nearMonth(tx, run.month);
      const { plan, students } = await planFees(tx, req.me, run.month, heads, also);
      if (plan.bills.length === 0) throw new AppError(409, "nothing_new", "There is nothing left to create for this month. Someone may have just done it.");
      if (plan.total !== run.expectedTotal) throw changed();
      await saveRun(tx, req.me, run, plan.bills.length);
      const [settings] = await tx<{ dueDay: number }[]>`select due_day from school_settings`;
      const due = dueDate(run.month, settings!.dueDay, await today(tx));
      const total = new Map(plan.bills.map((b) => [b.familyId, b.total]));
      const families = [...byFamily(students)];
      const made = await billFamilies(tx, req.me, run, families.map(([familyId, own]) => ({
        familyId, total: total.get(familyId)!, lines: own.flatMap((s) => s.fees.map((f) => ({ name: `${s.name}: ${f.head}`, price: f.amount - f.discount }))),
      })), `Fees, ${monthLabel(run.month)}`, due);
      const charges = families.flatMap(([, own], i) => own.flatMap((s) => s.fees.map((f) => ({ ...f, s }))).map(({ s, ...f }, line) => ({
        lineId: made[i]!.lines[line]!, again: f.again, studentId: s.studentId, headId: f.headId, month: `${run.month}-01`, saleId: made[i]!.id, sectionId: s.sectionId,
        gross: f.amount, discount: f.discount, reason: f.discount > 0 ? s.reason : "",
      })));
      // In pieces, because one statement can't carry more than 65,535 values.
      for (let i = 0; i < charges.length; i += 5_000) await tx`insert into fee_charges ${tx(charges.slice(i, i + 5_000))}`;
      await audit(tx, req.me.id, "fees.create", run.id, { month: run.month, families: plan.bills.length, students: plan.students, total: plan.total });
      return { bills: plan.bills.length, total: plan.total };
    });
    return reply.code(201).send(done);
  });

  app.get("/api/fees/late", { config: { permission: "fees.write" } }, async (req) => planLate(sql, req.me, z.object({ month: monthInput }).parse(req.query).month));

  app.post("/api/fees/late", { config: { permission: "fees.write" } }, async (req, reply) => {
    const body = z.object({ id: z.uuid(), month: monthInput, expectedTotal: money }).parse(req.body);
    const run: Run = { ...body, kind: "late" };
    const done = await sql.begin(async (tx) => {
      const saved = await startRun(tx, req.me, run);
      if (saved) return saved;
      // Hold every account still, so nobody who is paying at this moment gets a late fee.
      await tx`select 1 from customers where id in (select id from families where branch_id = ${req.me.branchId}) order by id for no key update`;
      const plan = await planLate(tx, req.me, run.month);
      if (plan.families.length === 0) throw new AppError(409, "nothing_new", "Nobody is late for this month, or they already have a late fee.");
      if (plan.total !== run.expectedTotal) throw changed();
      await saveRun(tx, req.me, run, plan.families.length);
      await billFamilies(tx, req.me, run, plan.families.map((f) => ({ familyId: f.id, total: plan.fee, lines: [{ name: "Late fee", price: plan.fee }] })), `Late fee, ${monthLabel(run.month)}`, null);
      await audit(tx, req.me.id, "fees.late", run.id, { month: run.month, families: plan.families.length, total: plan.total });
      return { bills: plan.families.length, total: plan.total };
    });
    return reply.code(201).send(done);
  });

  // ---- Who owes, slips, the first page and the report

  async function defaulters(me: Me): Promise<Defaulter[]> {
    const [day, families, children, entries] = await Promise.all([
      today(sql),
      sql<{ id: string; name: string; phone: string }[]>`select f.id, g.name, g.phone from families f join customers g on g.id = f.id where f.branch_id = ${me.branchId}`,
      childrenOf(sql, me), entriesOf(sql, me),
    ]);
    const [accounts, kids] = [byFamily(entries), byFamily(children)];
    return families.flatMap((f) => {
      const late = overdue(settle(accounts.get(f.id) ?? []).dues, day);
      return late.length === 0 ? [] : { ...f, children: kids.get(f.id) ?? [], months: [...new Set(late.map((d) => d.month))], amount: late.reduce((n, d) => n + d.open, 0) };
    }).toSorted((a, b) => b.amount - a.amount);
  }
  app.get("/api/defaulters", { config: { permission: "fees.read" } }, async (req) => defaulters(req.me));

  /**
   * Fee slips for one family, for every family with a child in a section, or for the whole school. A family gets one slip,
   * printed with its eldest child's section, or a brother and a sister would each bring one home and it could be paid twice.
   */
  app.get("/api/slips", { config: { permission: "fees.read" } }, async (req): Promise<Slip[]> => {
    const query = z.object({ month: monthInput, family: z.uuid().optional(), section: z.uuid().optional(), all: z.literal("1").optional() })
      .refine((q) => Object.keys(q).length === 2, "Choose a family or a section").parse(req.query);
    const [settings] = await sql<{ dueDay: number; lateFee: number }[]>`select due_day, late_fee from school_settings`;
    const day = await today(sql);
    const families = await sql<{ id: string; name: string; home: string | null; homeTitle: string }[]>`select f.id, g.name, home.id as home, home.title as home_title from families f join customers g on g.id = f.id
      left join (select distinct on (x.family_id) x.family_id, s.id, c.name || ' ' || s.name as title, c.position from students x join enrolled_on(${day}::date) e on e.student_id = x.id
        join sections s on s.id = e.section_id join classes c on c.id = s.class_id where x.left_on is null or x.left_on >= ${day} order by x.family_id, x.born, x.id) home on home.family_id = f.id
      where f.branch_id = ${req.me.branchId} and ${query.family ? sql`f.id = ${query.family}` : query.all ? sql`home.id is not null`
        : sql`f.id in (select x.family_id from students x join enrolled_on(school_today()) e on e.student_id = x.id where e.section_id = ${query.section!}
          and (x.left_on is null or x.left_on >= school_today()))`} order by ${query.all ? sql`home.position, home.title,` : sql``} g.name, f.id`;
    const ids = families.map((f) => f.id);
    const [entries, children, lines, bills] = await Promise.all([
      entriesOf(sql, req.me, query.family), childrenOf(sql, req.me),
      sql<(Slip["lines"][number] & { familyId: string })[]>`select b.family_id, st.name as student, h.name as head, x.gross, x.discount
        from fee_bills b join standing_charges x on x.sale_id = b.sale_id join students st on st.id = x.student_id join fee_heads h on h.id = x.head_id
        where b.family_id = any(${ids}::uuid[]) and b.month = ${`${query.month}-01`} order by st.born, h.position`,
      sql<{ familyId: string; number: number; due: string }[]>`select b.family_id, s.number, b.due::text from fee_bills b join sales s on s.id = b.sale_id
        where b.family_id = any(${ids}::uuid[]) and b.month = ${`${query.month}-01`} and b.kind = 'fees' and exists (select from standing_charges x where x.sale_id = b.sale_id) order by s.number`,
    ]);
    const [accounts, kids, fees, numbers] = [byFamily(entries), byFamily(children), byFamily(lines), byFamily(bills)];
    return families.flatMap((f): Slip[] => {
      const dues = settle(accounts.get(f.id) ?? []).dues;
      const own = fees.get(f.id) ?? [];
      const now = dues.filter((d) => d.month === query.month);
      const charged = now.reduce((n, d) => n + d.charged, 0);
      const paid = now.reduce((n, d) => n + d.paid, 0);
      const earlier = dues.filter((d) => d.month < query.month).reduce((n, d) => n + d.open, 0);
      const made = numbers.get(f.id) ?? [];
      // The next date to pay by, or the last one if they have all gone by.
      const dates = made.map((n) => n.due).toSorted();
      const due = dates.find((d) => d >= day) ?? dates.at(-1) ?? dueDate(query.month, settings!.dueDay, day);
      // When many are printed, a family that owes nothing needs no slip.
      if (!query.family ? earlier + charged === paid : own.length === 0 && charged + earlier === 0) return [];
      return [{
        familyId: f.id, guardian: f.name, numbers: made.map((n) => n.number), month: query.month, due, lateFee: settings!.lateFee,
        children: (kids.get(f.id) ?? []).filter((c) => !c.left).map((c) => ({ name: c.name, number: c.number, section: c.section ?? "" })),
        lines: own, other: charged - own.reduce((n, l) => n + l.gross - l.discount, 0), earlier, paid, total: earlier + charged - paid,
        printedWith: query.section && f.home !== query.section ? f.homeTitle : null,
      }];
    });
  });

  app.get("/api/today/office", { config: { permission: "fees.read" } }, async (req): Promise<OfficeDay> => {
    const { timezone } = await getSettings(sql);
    const day = await today(sql);
    const [collected, late, attendance] = await Promise.all([
      sql<OfficeDay["collected"]>`select method, sum(amount)::bigint as amount from customer_payments
        where branch_id = ${req.me.branchId} and method <> 'adjust' and ${inDays(sql, { from: day, to: day }, timezone)} group by method order by amount desc`,
      defaulters(req.me), unmarkedToday(sql, req.me),
    ]);
    return { collected: [...collected], late: { families: late.length, amount: late.reduce((n, d) => n + d.amount, 0) }, ...attendance };
  });

  app.get("/api/fees/report", { config: { permission: "reports.read" } }, async (req): Promise<FeeReport> => {
    const { branch, ...range } = dayRange.extend({ branch: z.uuid().optional() }).parse(req.query);
    const { timezone } = await getSettings(sql);
    const at = visibleBranch(req.me, branch);
    const where = (column: string) => sql`where ${inDays(sql, range, timezone, column)} ${at ? sql`and branch_id = ${at}` : sql``}`;
    const [heads, discounts, [billed], collected, [corrections]] = await Promise.all([
      sql<FeeReport["heads"]>`select h.name, sum(x.gross)::bigint as gross, sum(x.discount)::bigint as discount from fee_charges x join fee_heads h on h.id = x.head_id
        where x.sale_id in (select id from sales ${where("at")}) group by h.id order by h.position`,
      sql<FeeReport["discounts"]>`select reason, sum(discount)::bigint as amount from fee_charges
        where discount > 0 and sale_id in (select id from sales ${where("at")}) group by reason order by amount desc, reason`,
      sql<{ late: number; refunds: number }[]>`select coalesce(sum(s.total) filter (where b.kind = 'late'), 0)::bigint as late, coalesce(-sum(s.total) filter (where s.refund_of is not null), 0)::bigint as refunds
        from (select id, total, refund_of from sales ${where("at")}) s left join fee_bills b on b.sale_id = s.id`,
      sql<FeeReport["collected"]>`select method, sum(amount)::bigint as amount from customer_payments ${where("at")} and method <> 'adjust' group by method order by amount desc`,
      sql<{ n: number }[]>`select coalesce(sum(amount), 0)::bigint as n from customer_payments ${where("at")} and method = 'adjust'`,
    ]);
    return { heads: [...heads], discounts: discounts.slice(0, 20), otherDiscounts: discounts.slice(20).reduce((n, d) => n + d.amount, 0), ...billed!, collected: [...collected], corrections: corrections!.n };
  });
}
