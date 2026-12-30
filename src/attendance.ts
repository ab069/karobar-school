import type { FastifyInstance } from "fastify";
import { can, type Me } from "karobar-core/shared";
import { AppError, audit, type Db, idParam, type Tx } from "karobar-core/server";
import { z } from "zod";
import { dayOff, markedOn, monthInput, ownSection, schoolDay, today } from "./common.ts";
import { attendanceMarks, type AttendanceMark, type AttendanceMonth, type AttendanceSheet, type OfficeDay, type TeachersDay } from "./shared.ts";

const sheetParams = idParam.extend({ day: schoolDay });

/** Why this person can't mark this day, or null if they can. */
async function whyClosed(sql: Db | Tx, me: Me, day: string): Promise<string | null> {
  const now = await today(sql);
  if (day > now) return "This day has not come yet";
  const off = await dayOff(sql, me.branchId, day);
  if (off) return off;
  return day < now && !can(me, "attendance.any") ? "Only the principal can change an earlier day" : null;
}

/** Whether a section (`s`) has a child nobody has marked that day. One who was marked in another section first counts as marked. */
const waiting = (sql: Db | Tx, day: string) => sql`exists (select from enrolled_on(${day}::date) e join students st on st.id = e.student_id
  where e.section_id = s.id and st.admitted_on <= ${day} and (st.left_on is null or st.left_on >= ${day})
    and not exists (select from attendance a where a.student_id = st.id and a.day = ${day}))`;

async function getSheet(sql: Db | Tx, me: Me, id: string, day: string): Promise<AttendanceSheet> {
  const section = await ownSection(sql, me, id);
  const [saved] = await sql<{ version: number; markedBy: string; markedAt: string }[]>`select d.version, f.name as marked_by, d.marked_at
    from attendance_days d join staff f on f.id = d.marked_by where d.section_id = ${id} and d.day = ${day}`;
  // Everyone in the section that day, and anyone marked in it who has moved since. The health note is as private as
  // it is today: an old sheet must not tell a teacher about a child who is no longer in their class.
  const students = await sql<AttendanceSheet["students"]>`
    select st.id, st.number, st.name, a.mark,
      case when now.section_id = ${id} and (st.left_on is null or st.left_on >= school_today()) then st.health_note else '' end as health_note
    from students st left join attendance a on a.student_id = st.id and a.day = ${day} left join enrolled_on(${day}::date) e on e.student_id = st.id
      left join enrolled_on(school_today()) now on now.student_id = st.id
    where st.branch_id = ${me.branchId} and (a.section_id = ${id}
      or (a.section_id is null and e.section_id = ${id} and st.admitted_on <= ${day} and (st.left_on is null or st.left_on >= ${day})))
    order by st.name, st.id`;
  return {
    section: section.title, day, version: saved?.version ?? 0, markedBy: saved?.markedBy ?? null, markedAt: saved?.markedAt ?? null,
    closed: await whyClosed(sql, me, day), students: [...students],
  };
}

export function attendanceRoutes(app: FastifyInstance, sql: Db): void {
  app.get("/api/attendance/:id/:day", { config: { permission: "attendance.write" } }, async (req) => {
    const { id, day } = sheetParams.parse(req.params);
    return getSheet(sql, req.me, id, day);
  });

  /** Saves a section's day. Only those not present are sent; everyone else who was `seen` on the screen was there. */
  app.put("/api/attendance/:id/:day", { config: { permission: "attendance.write" } }, async (req) => {
    const { id, day } = sheetParams.parse(req.params);
    const body = z.object({
      version: z.int().min(0), seen: z.int().min(0).optional(),
      away: z.array(z.object({ id: z.uuid(), mark: z.enum(attendanceMarks) })).max(500)
        .refine((all) => new Set(all.map((a) => a.id)).size === all.length, "List each student once"),
    }).parse(req.body);
    return sql.begin(async (tx) => {
      await ownSection(tx, req.me, id);
      await tx`select 1 from branches where id = ${req.me.branchId} for share`;
      const closed = await whyClosed(tx, req.me, day);
      if (closed) throw new AppError(409, "day_closed", closed);
      // Held until the end, so a second person saving this section waits here and then finds a newer version.
      await tx`select 1 from sections where id = ${id} for update`;
      const sheet = await getSheet(tx, req.me, id, day);
      const away = new Map<string, AttendanceMark>(body.away.map((a) => [a.id, a.mark]));
      if (body.away.some((a) => !sheet.students.some((s) => s.id === a.id))) {
        throw new AppError(409, "section_changed", "The students in this section have changed. Check the list and try again.");
      }
      const next = sheet.students.map((s) => ({ ...s, was: s.mark, mark: away.get(s.id) ?? "present" }));
      const changed = next.filter((s) => s.mark !== s.was);
      if (sheet.version > 0 && changed.length === 0) return sheet;
      if (sheet.version !== body.version) {
        throw new AppError(409, "marked_meanwhile", "Someone else saved this section while you were marking it. This is what they saved. Check it before you change it.");
      }
      if (body.seen !== undefined && body.seen !== next.length) throw new AppError(409, "section_changed", "The students in this section have changed. Check the list and try again.");
      if (next.length === 0) throw new AppError(409, "nobody", "There are no students in this section");
      if (sheet.version === 0) await tx`insert into attendance_days (section_id, day, marked_by) values (${id}, ${day}, ${req.me.id})`;
      else await tx`update attendance_days set version = version + 1, marked_by = ${req.me.id}, marked_at = now() where section_id = ${id} and day = ${day}`;
      await tx`insert into attendance ${tx(next.map((s) => ({ studentId: s.id, day, sectionId: id, mark: s.mark })))}
        on conflict (student_id, day) do update set mark = excluded.mark`;
      // Marking someone for the first time is no change.
      for (const s of changed) {
        if (s.was !== null) await audit(tx, req.me.id, "attendance.change", id, { from: { mark: s.was }, to: { name: s.name, day, mark: s.mark } });
      }
      return getSheet(tx, req.me, id, day);
    });
  });

  /** A month as a register, with holidays and the days nobody marked. */
  app.get("/api/attendance/:id", { config: { permission: "attendance.write" } }, async (req): Promise<AttendanceMonth> => {
    const { id } = idParam.parse(req.params);
    const { month } = z.object({ month: monthInput }).parse(req.query);
    const section = await ownSection(sql, req.me, id);
    const first = `${month}-01`;
    const [days, students, marks] = await Promise.all([
      sql<AttendanceMonth["days"]>`select to_char(d, 'YYYY-MM-DD') as day, coalesce(h.name, case when extract(dow from d)::int = any(x.days_off) and not ${markedOn(sql, req.me.branchId, sql`d`)} then 'Weekly day off' end) as off,
          a.day is not null as marked
        from generate_series(${first}::date, ${first}::date + interval '1 month - 1 day', interval '1 day') d cross join school_settings x
          left join holidays h on h.branch_id = ${req.me.branchId} and h.day = d left join attendance_days a on a.section_id = ${id} and a.day = d order by d`,
      sql<{ id: string; number: string; name: string }[]>`select st.id, st.number, st.name from students st
        where st.branch_id = ${req.me.branchId} and (st.id in (select student_id from attendance where section_id = ${id} and day between ${first} and ${first}::date + interval '1 month - 1 day')
          or (st.id in (select student_id from enrolled_on((${first}::date + interval '1 month - 1 day')::date) where section_id = ${id})
            and st.admitted_on < ${first}::date + interval '1 month' and (st.left_on is null or st.left_on >= ${first})))
        order by st.name, st.id`,
      sql<{ studentId: string; day: string; mark: AttendanceMark }[]>`select student_id, day::text, mark from attendance
        where section_id = ${id} and day between ${first} and ${first}::date + interval '1 month - 1 day'`,
    ]);
    const byStudent = new Map<string, Record<string, AttendanceMark>>();
    for (const m of marks) byStudent.set(m.studentId, { ...byStudent.get(m.studentId), [m.day]: m.mark });
    return { section: section.title, teacher: section.teacher, month, days: [...days], students: students.map((s) => ({ ...s, marks: byStudent.get(s.id) ?? {} })) };
  });

  // ---- The first page

  /** What a teacher still has to do: their own sections, and the marks for what they teach. */
  app.get("/api/today/teacher", { config: { permission: "attendance.write" } }, async (req): Promise<TeachersDay> => {
    const day = await today(sql);
    const off = await dayOff(sql, req.me.branchId, day);
    const [sections, sheets] = await Promise.all([
      sql<TeachersDay["sections"]>`select s.id, c.name || ' ' || s.name as title,
          exists (select from attendance_days d where d.section_id = s.id and d.day = ${day}) and not ${waiting(sql, day)} as marked,
          (select count(*) from enrolled_on(${day}::date) e join students st on st.id = e.student_id
            where e.section_id = s.id and st.admitted_on <= ${day} and (st.left_on is null or st.left_on >= ${day}))::int as students
        from sections s join classes c on c.id = s.class_id where s.teacher_id = ${req.me.id} and s.active and c.branch_id = ${req.me.branchId} order by c.position, s.name`,
      sql<TeachersDay["sheets"]>`select x.id as exam_id, x.name as exam, s.id as section_id, c.name || ' ' || s.name as section, u.id as subject_id, u.name as subject,
          (select count(*) from marks m where m.exam_id = x.id and m.subject_id = u.id and m.section_id = s.id)::int as entered,
          (select count(*) from enrolled_on(x.ends) e join students st on st.id = e.student_id
            where e.section_id = s.id and st.admitted_on <= x.ends and (st.left_on is null or st.left_on >= x.ends))::int as students
        from teaching g join sections s on s.id = g.section_id join classes c on c.id = s.class_id join subjects u on u.id = g.subject_id
          join exam_papers p on p.subject_id = u.id join exams x on x.id = p.exam_id and x.branch_id = c.branch_id
        where g.teacher_id = ${req.me.id} and c.branch_id = ${req.me.branchId} and s.active and x.year_id = year_on(${day}::date) and x.starts <= ${day} and x.ends > ${day}::date - 120
          and not exists (select from exam_locks l where l.exam_id = x.id and l.section_id = s.id)
        order by x.starts desc, c.position, s.name, u.name`,
    ]);
    return { sections: sections.map((s) => ({ ...s, off })), sheets: [...sheets] };
  });
}

/** Sections with someone nobody has marked today. The office sees this without seeing who was absent. */
export async function unmarkedToday(sql: Db, me: Me): Promise<Pick<OfficeDay, "off" | "unmarked">> {
  const day = await today(sql);
  const off = await dayOff(sql, me.branchId, day);
  if (off) return { off, unmarked: [] };
  const unmarked = await sql<OfficeDay["unmarked"]>`select s.id, c.name || ' ' || s.name as title, f.name as teacher
    from sections s join classes c on c.id = s.class_id left join staff f on f.id = s.teacher_id
    where c.branch_id = ${me.branchId} and s.active and ${waiting(sql, day)}
    order by c.position, c.name, s.name`;
  return { off, unmarked: [...unmarked] };
}
