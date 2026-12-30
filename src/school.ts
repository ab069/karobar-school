import type { FastifyInstance } from "fastify";
import { can, type Me } from "karobar-core/shared";
import { alreadySaved, AppError, audit, type Db, idParam, MAX_MONEY, money, notFound, type Tx } from "karobar-core/server";
import { z } from "zod";
import { auditEdit, partly, schoolDay, text, today, yearOf } from "./common.ts";
import { type Head, headKinds, type School, type SchoolClass, type Section, type Subject, type Year } from "./shared.ts";

const name = (max: number) => text(max).min(1);
const dayNames = "Sunday Monday Tuesday Wednesday Thursday Friday Saturday".split(" ");

/** Teachers have to work at this campus, or they could be given a section they are not allowed to open. */
async function checkTeachers(tx: Tx, me: Me, ids: (string | null)[]) {
  const wanted = [...new Set(ids.filter((id) => id !== null))];
  const found = await tx`select id from staff where id = any(${wanted}::uuid[]) and branch_id = ${me.branchId} and active`;
  if (found.length !== wanted.length) throw notFound("Teacher");
}

/** The school's own settings, years, classes, sections, subjects and holidays, and moving a section up. */
export function schoolRoutes(app: FastifyInstance, sql: Db): void {
  app.get("/api/school", { config: { permission: "today.read" } }, async (req): Promise<School> => {
    const [[row], years, day] = await Promise.all([
      sql<Omit<School, "years" | "today">[]>`select days_off, grades, due_day, late_fee, bank_details from school_settings`,
      sql<Year[]>`select id, name, starts::text from school_years order by starts desc`, today(sql),
    ]);
    const { dueDay, lateFee, bankDetails, ...open } = row!;
    return { ...open, years: [...years], today: day, ...(can(req.me, "fees.read") ? { dueDay, lateFee, bankDetails } : {}) } as School;
  });

  app.patch("/api/school", { config: { permission: "settings.write" } }, async (req) => {
    const body = partly({
      dueDay: z.int().min(1).max(28), lateFee: money, bankDetails: text(200),
      daysOff: z.array(z.int().min(0).max(6)).max(6).transform((days) => [...new Set(days)].toSorted((a, b) => a - b)),
      grades: z.array(z.object({ name: name(10), from: z.int().min(0).max(100) })).min(1).max(20)
        .refine((g) => new Set(g.map((x) => x.from)).size === g.length, "Each grade needs its own percent")
        .refine((g) => g.some((x) => x.from === 0), "One grade has to start at 0 percent").transform((g) => g.toSorted((a, b) => b.from - a.from)),
    }).parse(req.body);
    const shown = ({ grades, daysOff, ...rest }: Partial<Omit<School, "years" | "today">>) => ({
      ...rest, ...(grades ? { grades: grades.map((g) => `${g.name} ${g.from}%`).join(", ") } : {}), ...(daysOff ? { daysOff: daysOff.map((d) => dayNames[d]).join(", ") } : {}),
    });
    await sql.begin(async (tx) => {
      const [before] = await tx<Omit<School, "years" | "today">[]>`select days_off, grades, due_day, late_fee, bank_details from school_settings for update`;
      await tx`update school_settings set ${tx({ ...body, ...(body.grades ? { grades: tx.json(body.grades as never) } : {}) } as never)}`;
      await auditEdit(tx, req.me, "school.update", null, {}, shown(before!), shown(body));
    });
    return { ok: true };
  });

  const yearFields = { name: name(40), starts: schoolDay };
  const year = z.object(yearFields);
  app.post("/api/years", { config: { permission: "settings.write" } }, async (req, reply) => {
    const body = year.parse(req.body);
    const created = await sql.begin(async (tx) => {
      const [row] = await tx<{ id: string }[]>`insert into school_years ${tx(body)} returning id`;
      await audit(tx, req.me.id, "year.create", row!.id, body);
      return row;
    });
    return reply.code(201).send(created);
  });
  app.patch("/api/years/:id", { config: { permission: "settings.write" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const body = partly(yearFields).parse(req.body);
    return sql.begin(async (tx) => {
      const years = await tx<Year[]>`select id, name, starts::text from school_years order by starts for update`;
      const at = years.findIndex((y) => y.id === id);
      const [before, previous, next, day] = [years[at], years[at - 1], years[at + 1], await today(tx)];
      if (!before) throw notFound("School year");
      if (body.starts && body.starts !== before.starts) {
        // Every student's place hangs on the year it is in, so a year can't move away from under them.
        if ((previous && body.starts <= previous.starts) || (next && body.starts >= next.starts)) {
          throw new AppError(409, "year_order", "A school year has to start after the one before it and before the one after it");
        }
        if (before.starts <= day && body.starts > day) throw new AppError(409, "year_started", "This year has already started, so its first day can't be after today");
      }
      await tx`update school_years set ${tx(body)} where id = ${id}`;
      await auditEdit(tx, req.me, "year.update", id, { name: before.name }, before, body);
      return { id };
    });
  });

  // ---- Fee heads

  app.get("/api/fee-heads", { config: { permission: "fees.read" } }, async () =>
    sql<Head[]>`select id, name, kind, active from fee_heads order by active desc, position`);
  const headFields = { name: name(60), kind: z.enum(headKinds) };
  const head = z.object(headFields);
  app.post("/api/fee-heads", { config: { permission: "settings.write" } }, async (req, reply) => {
    const body = head.parse(req.body);
    const created = await sql.begin(async (tx) => {
      const [row] = await tx<{ id: string }[]>`insert into fee_heads ${tx(body)} returning id`;
      await audit(tx, req.me.id, "head.create", row!.id, body);
      return row;
    });
    return reply.code(201).send(created);
  });
  app.patch("/api/fee-heads/:id", { config: { permission: "settings.write" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const body = partly({ ...headFields, active: z.boolean() }).parse(req.body);
    return sql.begin(async (tx) => {
      const [before] = await tx<Head[]>`select id, name, kind, active from fee_heads where id = ${id} for update`;
      if (!before) throw notFound("Fee");
      await tx`update fee_heads set ${tx(body)} where id = ${id}`;
      await auditEdit(tx, req.me, "head.update", id, { name: before.name }, before, body);
      return { id };
    });
  });

  // ---- Classes, sections and subjects

  /** The sections this person works with. A teacher gets only the ones they are the class teacher of. */
  app.get("/api/sections", { config: { permission: "sections.read" } }, async (req) => {
    const { closed } = z.object({ closed: z.literal("1").optional() }).parse(req.query);
    return sql<Section[]>`select s.id, s.name, s.class_id, c.name as class_name, c.name || ' ' || s.name as title, s.teacher_id, f.name as teacher, s.active,
        (select count(*) from enrolled_on(school_today()) e join students st on st.id = e.student_id
          where e.section_id = s.id and (st.left_on is null or st.left_on >= school_today()))::int as students
      from sections s join classes c on c.id = s.class_id left join staff f on f.id = s.teacher_id
      where c.branch_id = ${req.me.branchId} ${closed ? sql`` : sql`and s.active`} ${can(req.me, "students.read") ? sql`` : sql`and s.teacher_id = ${req.me.id}`}
      order by s.active desc, c.position, c.name, s.name`;
  });

  app.get("/api/classes", { config: { permission: "classes.write" } }, async (req): Promise<SchoolClass[]> => {
    const at = req.me.branchId;
    const [classes, sections, subjects, fees, teaching] = await Promise.all([
      sql<Omit<SchoolClass, "sections" | "subjects" | "fees">[]>`select id, name, position, active from classes where branch_id = ${at} order by active desc, position, name`,
      sql<(Section & { moved: boolean })[]>`select s.id, s.name, s.class_id, c.name as class_name, c.name || ' ' || s.name as title, s.teacher_id, f.name as teacher, s.active,
          (select count(*) from enrolled_on(school_today()) e join students st on st.id = e.student_id
            where e.section_id = s.id and (st.left_on is null or st.left_on >= school_today()))::int as students,
          waiting.section_id is null and exists (select from year_moves m join school_years y on y.id = m.year_id where m.section_id = s.id and y.starts = (select max(starts) from school_years)) as moved
        from sections s join classes c on c.id = s.class_id left join staff f on f.id = s.teacher_id
          left join (select distinct section_id from to_move((select max(starts) from school_years))) waiting on waiting.section_id = s.id where c.branch_id = ${at} order by s.active desc, s.name`,
      sql<(Subject & { classId: string })[]>`select u.id, u.class_id, u.name, u.total, u.pass, u.active from subjects u join classes c on c.id = u.class_id
        where c.branch_id = ${at} order by u.active desc, u.name`,
      sql<{ classId: string; headId: string; amount: number }[]>`select class_id, head_id, amount from class_fees`,
      sql<{ sectionId: string; subjectId: string; teacherId: string; teacher: string }[]>`select t.section_id, t.subject_id, t.teacher_id, f.name as teacher from teaching t join staff f on f.id = t.teacher_id`,
    ]);
    return classes.map((c) => ({
      ...c, subjects: subjects.filter((u) => u.classId === c.id), fees: fees.filter((f) => f.classId === c.id),
      sections: sections.filter((s) => s.classId === c.id).map((s) => ({ ...s, teaching: teaching.filter((x) => x.sectionId === s.id) })),
    }));
  });
  app.get("/api/teachers", { config: { permission: "classes.write" } }, async (req) =>
    sql<{ id: string; name: string }[]>`select id, name from staff where branch_id = ${req.me.branchId} and active and role <> 'cashier' order by name`);

  const lockClass = async (tx: Tx, me: Me, id: string) => {
    const [row] = await tx<{ name: string; position: number; active: boolean }[]>`select name, position, active from classes where id = ${id} and branch_id = ${me.branchId} for update`;
    if (!row) throw notFound("Class");
    return row;
  };
  const position = z.int().min(0).max(1000);
  app.post("/api/classes", { config: { permission: "classes.write" } }, async (req, reply) => {
    const body = z.object({ name: name(40), position: position.optional() }).parse(req.body);
    const created = await sql.begin(async (tx) => {
      const [row] = await tx<{ id: string }[]>`insert into classes (branch_id, name, position) values (${req.me.branchId}, ${body.name},
        ${body.position ?? tx`(select coalesce(max(position), 0) + 1 from classes where branch_id = ${req.me.branchId})`}) returning id`;
      await audit(tx, req.me.id, "class.create", row!.id, { name: body.name });
      return row;
    });
    return reply.code(201).send(created);
  });
  app.patch("/api/classes/:id", { config: { permission: "classes.write" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const body = partly({ name: name(40), position, active: z.boolean() }).parse(req.body);
    return sql.begin(async (tx) => {
      const before = await lockClass(tx, req.me, id);
      const [busy] = body.active !== false ? [] : await tx`select 1 from sections where class_id = ${id} and active`;
      if (busy) throw new AppError(409, "class_in_use", "Close this class's sections first");
      await tx`update classes set ${tx(body)} where id = ${id}`;
      await auditEdit(tx, req.me, "class.update", id, { name: before.name }, before, body);
      return { id };
    });
  });

  /** What this class pays for each head. The next fees use it; bills already made keep their amounts. */
  app.put("/api/classes/:id/fees", { config: { permission: "classes.write" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { fees } = z.object({ fees: z.array(z.object({ headId: z.uuid(), amount: z.int().min(0).max(MAX_MONEY / 1000) })).max(50) }).parse(req.body);
    return sql.begin(async (tx) => {
      const { name: className } = await lockClass(tx, req.me, id);
      const before = new Map((await tx<{ headId: string; amount: number }[]>`select head_id, amount from class_fees where class_id = ${id}`).map((f) => [f.headId, f.amount]));
      const heads = new Map((await tx<{ id: string; name: string }[]>`select id, name from fee_heads`).map((h) => [h.id, h.name]));
      for (const { headId, amount } of fees) {
        if (!heads.has(headId)) throw notFound("Fee");
        const was = before.get(headId) ?? 0;
        if (was === amount) continue;
        if (amount === 0) await tx`delete from class_fees where class_id = ${id} and head_id = ${headId}`;
        else await tx`insert into class_fees (class_id, head_id, amount) values (${id}, ${headId}, ${amount}) on conflict (class_id, head_id) do update set amount = ${amount}`;
        await audit(tx, req.me.id, "class.fee", id, { from: { amount: was }, to: { name: className, head: heads.get(headId), amount } });
      }
      return { ok: true };
    });
  });

  const subjectFields = { name: name(60), total: z.int().min(10).max(10_000), pass: z.int().min(0) };
  const passTooHigh = "The pass mark can't be more than the total";
  const subject = z.object(subjectFields).refine((b) => b.pass <= b.total, passTooHigh);
  app.post("/api/classes/:id/subjects", { config: { permission: "classes.write" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const body = subject.parse(req.body);
    const created = await sql.begin(async (tx) => {
      await lockClass(tx, req.me, id);
      const [row] = await tx<{ id: string }[]>`insert into subjects ${tx({ ...body, classId: id })} returning id`;
      await audit(tx, req.me.id, "subject.create", row!.id, { name: body.name });
      return row;
    });
    return reply.code(201).send(created);
  });
  app.patch("/api/subjects/:id", { config: { permission: "classes.write" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const body = partly({ ...subjectFields, active: z.boolean() }).parse(req.body);
    return sql.begin(async (tx) => {
      const [before] = await tx<Subject[]>`select u.id, u.name, u.total, u.pass, u.active from subjects u join classes c on c.id = u.class_id
        where u.id = ${id} and c.branch_id = ${req.me.branchId} for update of u`;
      if (!before) throw notFound("Subject");
      const { total, pass } = { ...before, ...body };
      if (pass > total) throw new AppError(422, "bad_pass", passTooHigh);
      await tx`update subjects set ${tx(body)} where id = ${id}`;
      // Marks are kept in tenths.
      const shown = ({ total: t, pass: p, ...rest }: Partial<Subject>) => ({ ...rest, ...(t === undefined ? {} : { total: String(t / 10) }), ...(p === undefined ? {} : { pass: String(p / 10) }) });
      await auditEdit(tx, req.me, "subject.update", id, { name: before.name }, shown(before), shown(body));
      return { id };
    });
  });

  app.post("/api/classes/:id/sections", { config: { permission: "classes.write" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const body = z.object({ name: name(20), teacherId: z.uuid().nullable().default(null) }).parse(req.body);
    const created = await sql.begin(async (tx) => {
      const { name: className } = await lockClass(tx, req.me, id);
      await checkTeachers(tx, req.me, [body.teacherId]);
      const [row] = await tx<{ id: string }[]>`insert into sections ${tx({ ...body, classId: id })} returning id`;
      await audit(tx, req.me.id, "section.create", row!.id, { section: `${className} ${body.name}` });
      return row;
    });
    return reply.code(201).send(created);
  });
  app.patch("/api/sections/:id", { config: { permission: "classes.write" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { teaching = [], ...body } = partly({
      name: name(20), teacherId: z.uuid().nullable(), active: z.boolean(),
      teaching: z.array(z.object({ subjectId: z.uuid(), teacherId: z.uuid().nullable() })).max(60),
    }).parse(req.body);
    return sql.begin(async (tx) => {
      const [before] = await tx<{ name: string; classId: string; className: string; teacherId: string | null; active: boolean }[]>`
        select s.name, s.class_id, c.name as class_name, s.teacher_id, s.active from sections s join classes c on c.id = s.class_id
        where s.id = ${id} and c.branch_id = ${req.me.branchId} for update of s`;
      if (!before) throw notFound("Section");
      await checkTeachers(tx, req.me, [body.teacherId ?? null, ...teaching.map((x) => x.teacherId)]);
      if (body.active === false) {
        // Also those already placed in it for a year that hasn't started.
        const [busy] = await tx`select 1 from enrolments e join school_years y on y.id = e.year_id join students st on st.id = e.student_id left join enrolled_on(school_today()) now on now.student_id = e.student_id
          where e.section_id = ${id} and (st.left_on is null or st.left_on >= school_today()) and (y.starts > school_today() or now.year_id = e.year_id) limit 1`;
        if (busy) throw new AppError(409, "section_in_use", "Move this section's students to another section first");
      }
      const subjects = new Map((await tx<{ id: string; name: string }[]>`select id, name from subjects where class_id = ${before.classId}`).map((u) => [u.id, u.name]));
      if (teaching.some((x) => !subjects.has(x.subjectId))) throw notFound("Subject");
      if (Object.keys(body).length > 0) await tx`update sections set ${tx(body)} where id = ${id}`;
      for (const { subjectId, teacherId } of teaching) {
        if (teacherId === null) await tx`delete from teaching where section_id = ${id} and subject_id = ${subjectId}`;
        else await tx`insert into teaching (section_id, subject_id, teacher_id) values (${id}, ${subjectId}, ${teacherId}) on conflict (section_id, subject_id) do update set teacher_id = ${teacherId}`;
      }
      const staff = new Map((await tx<{ id: string; name: string }[]>`select id, name from staff where branch_id = ${req.me.branchId}`).map((f) => [f.id, f.name]));
      const { teacherId, ...rest } = body;
      await auditEdit(tx, req.me, "section.update", id, { section: `${before.className} ${before.name}` }, { ...before, teacher: staff.get(before.teacherId ?? "") ?? "–" }, {
        ...rest, ...(teacherId === undefined ? {} : { teacher: staff.get(teacherId ?? "") ?? "–" }),
        ...(teaching.length > 0 ? { teaching: teaching.map((x) => `${subjects.get(x.subjectId)}: ${staff.get(x.teacherId ?? "") ?? "–"}`).join(", ") } : {}),
      });
      return { id };
    });
  });

  // ---- Moving up

  /** The students of a section who have no place in the newest year yet. Those who join or come back later turn up here again. */
  const toMove = (db: Db | Tx, sectionId: string, year: { starts: string }) => db<{ id: string; number: string; name: string }[]>`
    select st.id, st.number, st.name from to_move(${year.starts}::date) m join students st on st.id = m.student_id
    where m.section_id = ${sectionId} order by st.name, st.id`;
  const newestYear = async (db: Db | Tx) => {
    const [year] = await db<Year[]>`select id, name, starts::text from school_years order by starts desc limit 1`;
    return year!;
  };
  const movedBefore = async (db: Db | Tx, sectionId: string, year: { id: string }) =>
    (await db`select 1 from year_moves where section_id = ${sectionId} and year_id = ${year.id} limit 1`).length > 0;
  const campusSection = async (db: Db | Tx, me: Me, id: string) => {
    const [row] = await db<{ title: string; active: boolean }[]>`select c.name || ' ' || s.name as title, s.active from sections s join classes c on c.id = s.class_id
      where s.id = ${id} and c.branch_id = ${me.branchId}`;
    if (!row) throw notFound("Section");
    return row;
  };

  app.get("/api/sections/:id/move", { config: { permission: "classes.write" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { title } = await campusSection(sql, req.me, id);
    const newest = await newestYear(sql);
    const students = await toMove(sql, id, newest);
    return { title, year: newest, done: students.length === 0 && await movedBefore(sql, id, newest), students };
  });

  app.post("/api/sections/:id/move", { config: { permission: "classes.write" } }, async (req, reply) => {
    const { id: sectionId } = idParam.parse(req.params);
    const body = z.object({
      id: z.uuid(), yearId: z.uuid(), upTo: z.uuid().nullable(), reason: text(200).default(""),
      students: z.array(z.object({ id: z.uuid(), to: z.enum(["up", "stay", "leave"]) })).max(500),
    }).refine((b) => b.upTo !== null || b.students.every((s) => s.to !== "up"), "Choose the section they move up to")
      .refine((b) => b.reason !== "" || b.students.every((s) => s.to !== "leave"), "Give a reason for those who are leaving").parse(req.body);
    const count = (to: string) => body.students.filter((s) => s.to === to).length;
    const result = await sql.begin(async (tx) => {
      const { title } = await campusSection(tx, req.me, sectionId);
      // Students before sections, the way an edit of one student takes them, or the two could wait for each other for ever.
      await tx`select 1 from students where id = any(${body.students.map((s) => s.id)}::uuid[]) and branch_id = ${req.me.branchId} order by id for no key update`;
      await tx`select 1 from sections where id = any(${[sectionId, body.upTo].filter((x) => x !== null)}::uuid[]) order by id for update`;
      const [saved] = await tx<{ sectionId: string; yearId: string; up: number; stayed: number; gone: number }[]>`
        select section_id, year_id, up, stayed, gone from year_moves where id = ${body.id}`;
      if (saved) {
        if (saved.sectionId !== sectionId || saved.yearId !== body.yearId || saved.up !== count("up") || saved.stayed !== count("stay") || saved.gone !== count("leave")) throw alreadySaved();
        return saved;
      }
      const newest = await newestYear(tx);
      if (newest.id !== body.yearId) throw new AppError(409, "year_changed", "A newer school year was added. Open this again.");
      if (body.upTo) {
        if (!(await campusSection(tx, req.me, body.upTo)).active) throw notFound("Section");
        if (body.upTo === sectionId) throw new AppError(422, "same_section", "Choose the section they move up to");
      }
      const students = await toMove(tx, sectionId, newest);
      if (students.length === 0) {
        throw await movedBefore(tx, sectionId, newest) ? new AppError(409, "already_moved", "This section has already been moved up to that year")
          : new AppError(409, "nobody", "There is nobody to move up in this section");
      }
      const wanted = new Map(body.students.map((s) => [s.id, s.to]));
      if (wanted.size !== students.length || students.some((s) => !wanted.has(s.id))) {
        throw new AppError(409, "section_changed", "The students in this section have changed. Check the list and try again.");
      }
      const placed = students.filter((s) => wanted.get(s.id) !== "leave");
      if (placed.length > 0) {
        await tx`insert into enrolments ${tx(placed.map((s) => ({ studentId: s.id, yearId: newest.id, sectionId: wanted.get(s.id) === "up" ? body.upTo! : sectionId })))}`;
      }
      const leaving = students.filter((s) => wanted.get(s.id) === "leave").map((s) => s.id);
      // Their last day is the one before the new year, or their first if they joined after that.
      if (leaving.length > 0) {
        await tx`update students set left_on = greatest(admitted_on, ${newest.starts}::date - 1), left_reason = ${body.reason} where id = any(${leaving}::uuid[])`;
      }
      const done = { up: count("up"), stayed: count("stay"), gone: leaving.length };
      await tx`insert into year_moves ${tx({ id: body.id, sectionId, yearId: newest.id, staffId: req.me.id, ...done })}`;
      await audit(tx, req.me.id, "section.move", sectionId, { section: title, year: newest.name, ...done });
      return done;
    });
    return reply.code(201).send({ up: result.up, stayed: result.stayed, gone: result.gone });
  });

  // ---- Holidays

  app.get("/api/holidays", { config: { permission: "classes.write" } }, async (req) =>
    sql<{ day: string; name: string }[]>`select day::text, name from holidays where branch_id = ${req.me.branchId} and day > school_today() - 366 order by day`);
  app.post("/api/holidays", { config: { permission: "classes.write" } }, async (req, reply) => {
    const body = z.object({ from: schoolDay, to: schoolDay, name: name(80) })
      .refine((b) => b.to >= b.from && Date.parse(b.to) - Date.parse(b.from) <= 120 * 86_400_000, "Choose up to 120 days, first day first").parse(req.body);
    await sql.begin(async (tx) => {
      // Marking attendance holds the branch too, so a day can't become a holiday while someone is marking it.
      await tx`select 1 from branches where id = ${req.me.branchId} for update`;
      const [marked] = await tx<{ day: string }[]>`select d.day::text from attendance_days d join sections s on s.id = d.section_id join classes c on c.id = s.class_id
        where c.branch_id = ${req.me.branchId} and d.day between ${body.from} and ${body.to} limit 1`;
      if (marked) throw new AppError(409, "day_marked", "Attendance was already marked on one of these days");
      await tx`insert into holidays (branch_id, day, name) select ${req.me.branchId}, d, ${body.name} from generate_series(${body.from}::date, ${body.to}::date, interval '1 day') d
        on conflict (branch_id, day) do update set name = excluded.name`;
      await audit(tx, req.me.id, "holiday.create", null, { name: body.name, day: body.from, until: body.to });
    });
    return reply.code(201).send({ ok: true });
  });
  app.delete("/api/holidays/:day", { config: { permission: "classes.write" } }, async (req, reply) => {
    const { day } = z.object({ day: schoolDay }).parse(req.params);
    await sql.begin(async (tx) => {
      const [gone] = await tx<{ name: string }[]>`delete from holidays where branch_id = ${req.me.branchId} and day = ${day} returning name`;
      if (!gone) throw notFound("Holiday");
      await audit(tx, req.me.id, "holiday.delete", null, { name: gone.name, day });
    });
    return reply.code(204).send();
  });
}

/** Puts a student into a section for a school year, checking that both can be used. */
export async function enrol(tx: Tx, me: Me, studentId: string, sectionId: string, yearId?: string) {
  const [section] = await tx<{ title: string; classId: string }[]>`select c.name || ' ' || s.name as title, c.id as class_id from sections s join classes c on c.id = s.class_id
    where s.id = ${sectionId} and c.branch_id = ${me.branchId} and s.active for share of s`;
  if (!section) throw notFound("Section");
  const year = yearId ? (await tx<Year[]>`select id, name from school_years where id = ${yearId}`)[0] : await yearOf(tx, await today(tx));
  if (!year) throw notFound("School year");
  await tx`insert into enrolments (student_id, year_id, section_id) values (${studentId}, ${year.id}, ${sectionId})
    on conflict (student_id, year_id) do update set section_id = ${sectionId}`;
  return section;
}
