import type { FastifyInstance } from "fastify";
import type { Me } from "karobar-core/shared";
import { alreadySaved, AppError, audit, type Db, idParam, MAX_MONEY, notFound, type Tx } from "karobar-core/server";
import { z } from "zod";
import { ownSection, schoolDay, text } from "./common.ts";
import { enrol } from "./school.ts";
import type { Discount, Student, StudentRow, TeachersStudent } from "./shared.ts";

type Row = Omit<Student, "heads" | "discount" | "history" | "family"> & { discountKind: Discount["kind"] | null; discountValue: number; discountReason: string };

/** A student of this campus, with everything the office may know. */
async function getStudent(sql: Db | Tx, me: Me, id: string): Promise<Student> {
  const [row] = await sql<Row[]>`
    select st.id, st.number, st.name, st.sex, c.name || ' ' || s.name as section, s.id as section_id, g.name as guardian, g.phone, g.address,
      st.family_id, st.born::text, st.admitted_on::text, st.left_on::text, st.left_reason, st.health_note, st.collectors,
      st.discount_kind, st.discount_value, st.discount_reason
    from students st join customers g on g.id = st.family_id left join enrolled_on(school_today()) e on e.student_id = st.id
      left join sections s on s.id = e.section_id left join classes c on c.id = s.class_id
    where st.id = ${id} and st.branch_id = ${me.branchId}`;
  if (!row) throw notFound("Student");
  const { discountKind: kind, discountValue: value, discountReason: reason, ...student } = row;
  const [heads, history, family] = await Promise.all([
    sql<{ headId: string }[]>`select head_id from student_heads where student_id = ${id}`,
    sql<Student["history"]>`select y.name as year, c.name || ' ' || s.name as section from enrolments e join school_years y on y.id = e.year_id
      join sections s on s.id = e.section_id join classes c on c.id = s.class_id where e.student_id = ${id} order by y.starts desc`,
    sql<Student["family"]>`select st.id, st.name, c.name || ' ' || s.name as section from students st left join enrolled_on(school_today()) e on e.student_id = st.id
      left join sections s on s.id = e.section_id left join classes c on c.id = s.class_id where st.family_id = ${row.familyId} and st.id <> ${id} order by st.born`,
  ]);
  return { ...student, heads: heads.map((h) => h.headId), discount: kind ? { kind, value, reason } : null, history: [...history], family: [...family] };
}

const fields = {
  name: text(120).min(1), born: schoolDay, sex: z.enum(["boy", "girl"]), admittedOn: schoolDay,
  healthNote: text(500), collectors: text(300), heads: z.array(z.uuid()).max(50),
};
const guardian = { name: text(120).min(1), phone: text(40), address: text(200), note: text(500) };
const bornFirst = "The date of birth has to be before the date of admission";

/** Holds the campus's admission numbers still, so two people can't give out the same one. */
async function giveNumber(tx: Tx, me: Me, wanted: string, studentId: string): Promise<string> {
  await tx`select pg_advisory_xact_lock(hashtextextended(${`number ${me.branchId}`}, 0))`;
  if (wanted === "") {
    const [next] = await tx<{ number: string }[]>`select (coalesce(max(number::bigint), 0) + 1)::text as number from students
      where branch_id = ${me.branchId} and number ~ '^[0-9]{1,12}$'`;
    return next!.number;
  }
  const [taken] = await tx`select 1 from students where branch_id = ${me.branchId} and lower(number) = lower(${wanted}) and id <> ${studentId}`;
  if (taken) throw new AppError(409, "number_taken", "Another student already has this admission number");
  return wanted;
}
async function setHeads(tx: Tx, studentId: string, heads: string[]) {
  await tx`delete from student_heads where student_id = ${studentId}`;
  const added = await tx`insert into student_heads (student_id, head_id) select ${studentId}, id from fee_heads where id = any(${heads}::uuid[]) and kind in ('chosen', 'once') returning 1`;
  if (added.length !== new Set(heads).size) throw notFound("Fee");
}
const familyHere = async (tx: Tx, me: Me, id: string) => {
  const [row] = await tx`select 1 from families where id = ${id} and branch_id = ${me.branchId}`;
  if (!row) throw notFound("Family");
};

export function studentRoutes(app: FastifyInstance, sql: Db): void {
  app.get("/api/students", { config: { permission: "students.read" } }, async (req) => {
    const query = z.object({ q: text(80).default(""), section: z.uuid().optional(), left: z.literal("1").optional() }).parse(req.query);
    const like = `%${query.q.replace(/[\\%_]/g, "\\$&")}%`;
    // So 0300-1234567 is found by 03001234567, however either was typed.
    const digits = query.q.replace(/\D/g, "");
    // shortcut: the first 200 only, add paging when a school wants to scroll through more than it can search
    return sql<StudentRow[]>`
      select st.id, st.number, st.name, st.sex, c.name || ' ' || s.name as section, g.name as guardian, g.phone, st.left_on::text
      from students st join customers g on g.id = st.family_id left join enrolled_on(school_today()) e on e.student_id = st.id
        left join sections s on s.id = e.section_id left join classes c on c.id = s.class_id
      where st.branch_id = ${req.me.branchId} and ${query.left ? sql`st.left_on < school_today()` : sql`(st.left_on is null or st.left_on >= school_today())`}
        ${query.section ? sql`and s.id = ${query.section}` : sql``}
        and (st.name ilike ${like} or st.number ilike ${like} or g.name ilike ${like} or g.phone ilike ${like}
          ${digits.length > 3 ? sql`or regexp_replace(g.phone, '\\D', '', 'g') like ${`%${digits}%`}` : sql``})
      order by c.position nulls last, c.name, s.name, st.name, st.id limit 200`;
  });

  app.get("/api/students/:id", { config: { permission: "students.read" } }, async (req) => getStudent(sql, req.me, idParam.parse(req.params).id));

  app.post("/api/students", { config: { permission: "students.write" } }, async (req, reply) => {
    const body = z.object({
      id: z.uuid(), number: text(20).default(""), ...fields, healthNote: fields.healthNote.default(""), collectors: fields.collectors.default(""), heads: fields.heads.default([]),
      sectionId: z.uuid(), yearId: z.uuid().optional(),
      family: z.union([z.object({ id: z.uuid(), existing: z.literal(true) }),
        z.object({ id: z.uuid(), ...guardian, phone: guardian.phone.default(""), address: guardian.address.default(""), note: guardian.note.default("") })]),
    }).refine((b) => b.born < b.admittedOn, bornFirst).parse(req.body);
    const { family, heads, sectionId, yearId, ...student } = body;
    const saved = await sql.begin(async (tx) => {
      const number = await giveNumber(tx, req.me, "", student.id);
      const [was] = await tx<{ name: string; born: string; familyId: string; branchId: string; number: string }[]>`
        select name, born::text, family_id, branch_id, number from students where id = ${student.id}`;
      if (was) {
        const same = was.branchId === req.me.branchId && was.name === student.name && was.born === student.born && was.familyId === family.id
          && (student.number === "" || student.number === was.number);
        if (!same) throw alreadySaved();
        return getStudent(tx, req.me, student.id);
      }
      const given = student.number === "" ? number : await giveNumber(tx, req.me, student.number, student.id);
      if (!("existing" in family)) {
        const added = await tx`insert into customers ${tx(family)} on conflict (id) do nothing returning id`;
        if (added.length > 0) await tx`insert into families (id, branch_id) values (${family.id}, ${req.me.branchId})`;
      }
      await familyHere(tx, req.me, family.id);
      await tx`insert into students ${tx({ ...student, number: given, familyId: family.id, branchId: req.me.branchId })}`;
      await setHeads(tx, student.id, heads);
      const { title } = await enrol(tx, req.me, student.id, sectionId, yearId);
      await audit(tx, req.me.id, "student.admit", student.id, { name: student.name, number: given, section: title });
      return getStudent(tx, req.me, student.id);
    });
    return reply.code(201).send(saved);
  });

  app.patch("/api/students/:id", { config: { permission: "students.write" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { heads, sectionId, ...body } = z.object({ ...fields, number: text(20).min(1), familyId: z.uuid(), sectionId: z.uuid() }).partial()
      .refine((b) => Object.keys(b).length > 0, "Nothing to change").parse(req.body);
    return sql.begin(async (tx) => {
      await tx`select 1 from students where id = ${id} and branch_id = ${req.me.branchId} for no key update`;
      const before = await getStudent(tx, req.me, id);
      if ((body.born ?? before.born) >= (body.admittedOn ?? before.admittedOn)) throw new AppError(422, "bad_dates", bornFirst);
      if (before.leftOn && body.admittedOn && body.admittedOn > before.leftOn) throw new AppError(422, "bad_dates", "The last day can't be before the date of admission");
      if (body.number) await giveNumber(tx, req.me, body.number, id);
      if (body.familyId) await familyHere(tx, req.me, body.familyId);
      if (Object.keys(body).length > 0) await tx`update students set ${tx(body)} where id = ${id}`;
      if (heads) await setHeads(tx, id, heads);
      if (sectionId && sectionId !== before.sectionId) await enrol(tx, req.me, id, sectionId);
      const after = await getStudent(tx, req.me, id);
      const kept = ["name", "number", "born", "sex", "admittedOn", "section", "guardian"] as const;
      const changed = kept.filter((k) => before[k] !== after[k]);
      const pick = (from: Student) => Object.fromEntries(changed.map((k) => [k, from[k]]));
      // What a health note says stays out of the log, which more people can read and nobody can clean.
      const quiet = { ...(before.healthNote !== after.healthNote ? { healthNote: "changed" } : {}), ...(before.collectors !== after.collectors ? { collectors: "changed" } : {}),
        // Two families can have a guardian of the same name.
        ...(before.familyId !== after.familyId ? { family: "changed" } : {}), ...(heads && before.heads.toSorted().join() !== after.heads.toSorted().join() ? { heads: "changed" } : {}) };
      if (changed.length + Object.keys(quiet).length > 0) await audit(tx, req.me.id, "student.update", id, { from: pick(before), to: { ...pick(after), ...quiet, name: after.name } });
      return after;
    });
  });

  app.post("/api/students/:id/leave", { config: { permission: "students.write" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const body = z.object({ leftOn: schoolDay, reason: text(200).min(1, "Give a reason") }).parse(req.body);
    return sql.begin(async (tx) => {
      await tx`select 1 from students where id = ${id} and branch_id = ${req.me.branchId} for no key update`;
      const student = await getStudent(tx, req.me, id);
      if (body.leftOn < student.admittedOn) throw new AppError(422, "bad_dates", "The last day can't be before the date of admission");
      await tx`update students set left_on = ${body.leftOn}, left_reason = ${body.reason} where id = ${id}`;
      await audit(tx, req.me.id, "student.leave", id, { name: student.name, day: body.leftOn, reason: body.reason });
      return getStudent(tx, req.me, id);
    });
  });
  app.post("/api/students/:id/return", { config: { permission: "students.write" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    return sql.begin(async (tx) => {
      await tx`select 1 from students where id = ${id} and branch_id = ${req.me.branchId} for no key update`;
      const student = await getStudent(tx, req.me, id);
      if (!student.leftOn) return student;
      await tx`update students set left_on = null, left_reason = '' where id = ${id}`;
      await audit(tx, req.me.id, "student.return", id, { name: student.name });
      return getStudent(tx, req.me, id);
    });
  });

  app.put("/api/students/:id/discount", { config: { permission: "discounts.write" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { discount } = z.object({ discount: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("rupees"), value: z.int().min(1).max(MAX_MONEY / 1000), reason: text(200).min(1, "Give a reason") }),
      z.object({ kind: z.literal("percent"), value: z.int().min(1).max(100_000, "A discount can't be more than 100 percent"), reason: text(200).min(1, "Give a reason") }),
    ]).nullable() }).parse(req.body);
    return sql.begin(async (tx) => {
      await tx`select 1 from students where id = ${id} and branch_id = ${req.me.branchId} for no key update`;
      const before = await getStudent(tx, req.me, id);
      await tx`update students set discount_kind = ${discount?.kind ?? null}, discount_value = ${discount?.value ?? 0}, discount_reason = ${discount?.reason ?? ""} where id = ${id}`;
      const show = (d: Discount | null) => (!d ? { off: 0, percentOff: 0 } : d.kind === "rupees" ? { off: d.value, percentOff: 0 } : { off: 0, percentOff: d.value / 1000 });
      await audit(tx, req.me.id, "student.discount", id, { from: show(before.discount), to: { name: before.name, ...show(discount), reason: discount?.reason ?? "" } });
      return getStudent(tx, req.me, id);
    });
  });

  app.patch("/api/families/:id", { config: { permission: "students.write" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const body = z.object(guardian).partial().refine((b) => Object.keys(b).length > 0, "Nothing to change").parse(req.body);
    return sql.begin(async (tx) => {
      await familyHere(tx, req.me, id);
      const [before] = await tx<{ name: string; phone: string }[]>`select name, phone from customers where id = ${id} for no key update`;
      const [after] = await tx<{ id: string; name: string; phone: string; address: string; note: string }[]>`update customers set ${tx(body)} where id = ${id} returning id, name, phone, address, note`;
      await audit(tx, req.me.id, "family.update", id, { from: before, to: { name: after!.name, phone: after!.phone } });
      return after;
    });
  });

  /** A class list for its teacher: how to reach the family, and what to look out for. Nothing about money. */
  app.get("/api/sections/:id/students", { config: { permission: "attendance.write" } }, async (req) => {
    const { id } = await ownSection(sql, req.me, idParam.parse(req.params).id);
    return sql<TeachersStudent[]>`
      select st.id, st.number, st.name, g.name as guardian, g.phone, st.health_note, st.collectors
      from enrolled_on(school_today()) e join students st on st.id = e.student_id join customers g on g.id = st.family_id
      where e.section_id = ${id} and (st.left_on is null or st.left_on >= school_today()) order by st.name, st.id`;
  });
}
