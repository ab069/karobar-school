import type { FastifyInstance } from "fastify";
import { can, type Me } from "karobar-core/shared";
import { alreadySaved, AppError, audit, type Db, idParam, notFound, type Tx } from "karobar-core/server";
import { z } from "zod";
import { auditEdit, ownSection, partly, schoolDay, text, yearOf } from "./common.ts";
import type { SectionInfo } from "./common.ts";
import { type Exam, type ExamSection, type Grade, type MarkSheet, type Paper, rank, type Results, type SheetSummary } from "./shared.ts";

const examColumns = (sql: Db | Tx) => sql`x.id, x.name, y.name as year, x.starts::text, x.ends::text`;
/** The exams this person may open. Who teaches a section changes each year, so last year's marks are closed to teachers. */
const ownExams = (sql: Db | Tx, me: Me) => sql`x.branch_id = ${me.branchId} ${can(me, "exams.manage") ? sql`` : sql`and x.year_id = year_on(school_today())`}`;
async function getExam(sql: Db | Tx, me: Me, id: string): Promise<Exam> {
  const [exam] = await sql<Exam[]>`select ${examColumns(sql)} from exams x join school_years y on y.id = x.year_id where x.id = ${id} and ${ownExams(sql, me)}`;
  if (!exam) throw notFound("Exam");
  return exam;
}
const isLocked = async (sql: Db | Tx, examId: string, sectionId: string) =>
  (await sql`select 1 from exam_locks where exam_id = ${examId} and section_id = ${sectionId}`).length > 0;

/**
 * Who belongs on a section's results: everyone with a mark there, even if they have moved or left since,
 * and until the results are locked also everyone in the section when the exam ended.
 */
const roster = (sql: Db | Tx, me: Me, exam: Exam, sectionId: string, locked: boolean) => sql<{ id: string; number: string; name: string; guardian: string }[]>`
  select st.id, st.number, st.name, g.name as guardian from students st join customers g on g.id = st.family_id
    left join (select distinct student_id, section_id from marks where exam_id = ${exam.id}) m on m.student_id = st.id
    left join enrolled_on(${exam.ends}::date) e on e.student_id = st.id
  where st.branch_id = ${me.branchId} and (m.section_id = ${sectionId} ${locked ? sql`` : sql`or (m.section_id is null and e.section_id = ${sectionId}
      and st.admitted_on <= ${exam.ends} and (st.left_on is null or st.left_on >= ${exam.ends}))`})
  order by st.name, st.id`;

/** The paper of one subject in one section, if this person teaches it or looks after all exams. */
async function ownPaper(sql: Db | Tx, me: Me, sectionId: string, subjectId: string, exam: Exam) {
  const [paper] = await sql<{ section: string; subject: string; total: number; pass: number }[]>`
    select c.name || ' ' || s.name as section, u.name as subject, p.total, p.pass
    from exam_papers p join subjects u on u.id = p.subject_id join sections s on s.class_id = u.class_id join classes c on c.id = s.class_id
    where p.exam_id = ${exam.id} and u.id = ${subjectId} and s.id = ${sectionId} and c.branch_id = ${me.branchId}
      ${can(me, "exams.manage") ? sql`` : sql`and exists (select from teaching g where g.section_id = s.id and g.subject_id = u.id and g.teacher_id = ${me.id})`}`;
  if (!paper) throw notFound("Mark sheet");
  return paper;
}

async function getSheet(sql: Db | Tx, me: Me, examId: string, sectionId: string, subjectId: string): Promise<MarkSheet> {
  const exam = await getExam(sql, me, examId);
  const paper = await ownPaper(sql, me, sectionId, subjectId, exam);
  const locked = await isLocked(sql, examId, sectionId);
  const [students, saved] = await Promise.all([
    roster(sql, me, exam, sectionId, locked),
    sql<{ studentId: string; marks: number | null }[]>`select student_id, marks from marks where exam_id = ${examId} and subject_id = ${subjectId}`,
  ]);
  const marks = new Map(saved.map((m) => [m.studentId, m.marks]));
  return { exam: exam.name, ...paper, locked, students: students.map(({ id, number, name }) => ({ id, number, name, ...(marks.has(id) ? { marks: marks.get(id)! } : {}) })) };
}

/** What a result card shows besides marks, kept when the results are locked. */
interface Card { year: string; section: string; teacher: string | null; papers: Paper[]; grades: Grade[]; attendance: { id: string; came: number; days: number }[] }
async function cardNow(sql: Db | Tx, exam: Exam, section: SectionInfo): Promise<Card> {
  const [papers, attendance, [settings]] = await Promise.all([
    sql<Paper[]>`select p.subject_id, u.name, p.total, p.pass from exam_papers p join subjects u on u.id = p.subject_id
      where p.exam_id = ${exam.id} and u.class_id = ${section.classId} order by u.name`,
    sql<Card["attendance"]>`select a.student_id as id, count(*) filter (where a.mark in ('present', 'late'))::int as came, count(*)::int as days
      from attendance a, exams x join school_years y on y.id = x.year_id where x.id = ${exam.id} and a.day between y.starts and x.ends group by a.student_id`,
    sql<{ grades: Grade[] }[]>`select grades from school_settings`,
  ]);
  return { year: exam.year, section: section.title, teacher: section.teacher, papers: [...papers], grades: settings!.grades, attendance: [...attendance] };
}

async function getResults(sql: Db | Tx, me: Me, examId: string, sectionId: string): Promise<Results> {
  const section = await ownSection(sql, me, sectionId);
  const exam = await getExam(sql, me, examId);
  const [lock] = await sql<{ card: Card }[]>`select card from exam_locks where exam_id = ${examId} and section_id = ${sectionId}`;
  const [{ year, papers, grades, attendance, ...names }, students, marks] = await Promise.all([
    lock ? lock.card : cardNow(sql, exam, section), roster(sql, me, exam, sectionId, !!lock),
    sql<{ studentId: string; subjectId: string; marks: number | null }[]>`select student_id, subject_id, marks from marks where exam_id = ${examId} and section_id = ${sectionId}`,
  ]);
  const byStudent = new Map<string, Record<string, number | null>>(students.map((s) => [s.id, {}]));
  for (const m of marks) { const own = byStudent.get(m.studentId); if (own) own[m.subjectId] = m.marks; }
  const days = new Map(attendance.map((a) => [a.id, a]));
  const ranked = new Map(rank(papers, students.map((s) => ({ id: s.id, marks: byStudent.get(s.id)! })), grades).map((r) => [r.id, r]));
  return {
    exam: { ...exam, year }, ...names, locked: !!lock, papers, grades,
    students: students.map((s) => ({ ...s, ...ranked.get(s.id)!, came: days.get(s.id)?.came ?? 0, days: days.get(s.id)?.days ?? 0 })),
  };
}

export function examRoutes(app: FastifyInstance, sql: Db): void {
  app.get("/api/exams", { config: { permission: "marks.write" } }, async (req) =>
    sql<Exam[]>`select ${examColumns(sql)} from exams x join school_years y on y.id = x.year_id where ${ownExams(sql, req.me)} order by x.starts desc, x.name`);

  /** An exam's sections and mark sheets. A teacher sees only what they teach, and the results of their own class. */
  app.get("/api/exams/:id", { config: { permission: "marks.write" } }, async (req): Promise<{ exam: Exam; sections: ExamSection[] }> => {
    const { id } = idParam.parse(req.params);
    const exam = await getExam(sql, req.me, id);
    const all = can(req.me, "exams.manage");
    const rows = await sql<(SheetSummary & Pick<ExamSection, "title" | "students" | "locked"> & { sectionId: string; classTeacher: boolean; mine: boolean })[]>`
      select s.id as section_id, c.name || ' ' || s.name as title, u.id as subject_id, u.name as subject, f.name as teacher,
        coalesce(s.teacher_id = ${req.me.id}, false) as class_teacher, coalesce(g.teacher_id = ${req.me.id}, false) as mine,
        exists (select from exam_locks l where l.exam_id = ${id} and l.section_id = s.id) as locked,
        (select count(*) from marks m where m.exam_id = ${id} and m.subject_id = u.id and m.section_id = s.id)::int as entered,
        (select count(*) from enrolled_on(${exam.ends}::date) e join students st on st.id = e.student_id
          where e.section_id = s.id and st.admitted_on <= ${exam.ends} and (st.left_on is null or st.left_on >= ${exam.ends}))::int as students
      from exam_papers p join subjects u on u.id = p.subject_id join classes c on c.id = u.class_id join sections s on s.class_id = c.id
        left join teaching g on g.section_id = s.id and g.subject_id = u.id left join staff f on f.id = g.teacher_id
      where p.exam_id = ${id} and (s.active or exists (select from marks m where m.exam_id = ${id} and m.section_id = s.id)) ${all ? sql`` : sql`and (s.teacher_id = ${req.me.id} or g.teacher_id = ${req.me.id})`}
      order by c.position, c.name, s.name, u.name`;
    const sections = new Map<string, ExamSection>();
    for (const r of rows) {
      const section = sections.get(r.sectionId) ?? { id: r.sectionId, title: r.title, students: r.students, locked: r.locked, results: all || r.classTeacher, sheets: [] };
      if (all || r.mine) section.sheets.push({ subjectId: r.subjectId, subject: r.subject, teacher: r.teacher, entered: r.entered });
      sections.set(r.sectionId, section);
    }
    return { exam, sections: [...sections.values()] };
  });

  const details = { name: text(60).min(1), starts: schoolDay, ends: schoolDay };
  const inOrder = "The last day can't be before the first";
  /** A new exam starts with a paper for every subject in every class. */
  app.post("/api/exams", { config: { permission: "exams.manage" } }, async (req, reply) => {
    const body = z.object({ id: z.uuid(), ...details }).refine((b) => b.ends >= b.starts, inOrder).parse(req.body);
    const exam = await sql.begin(async (tx) => {
      const year = await yearOf(tx, body.starts);
      const [added] = await tx`insert into exams ${tx({ ...body, branchId: req.me.branchId, yearId: year.id })} on conflict (id) do nothing returning id`;
      if (!added) {
        const saved = await getExam(tx, req.me, body.id);
        if (saved.name !== body.name || saved.starts !== body.starts || saved.ends !== body.ends) throw alreadySaved();
        return saved;
      }
      await tx`insert into exam_papers (exam_id, subject_id, total, pass) select ${body.id}, u.id, u.total, u.pass from subjects u join classes c on c.id = u.class_id
        where c.branch_id = ${req.me.branchId} and c.active and u.active`;
      await audit(tx, req.me.id, "exam.create", body.id, { name: body.name, year: year.name });
      return getExam(tx, req.me, body.id);
    });
    return reply.code(201).send(exam);
  });
  app.patch("/api/exams/:id", { config: { permission: "exams.manage" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const body = partly(details).parse(req.body);
    return sql.begin(async (tx) => {
      await tx`select 1 from exams where id = ${id} for update`;
      const before = await getExam(tx, req.me, id);
      const { starts, ends } = { ...before, ...body };
      if (ends < starts) throw new AppError(422, "bad_dates", inOrder);
      const [locked] = await tx`select 1 from exam_locks where exam_id = ${id} limit 1`;
      if (locked) throw new AppError(409, "exam_locked", "Results of this exam are locked, so it can't be changed");
      const year = await yearOf(tx, starts);
      await tx`update exams set ${tx({ ...body, yearId: year.id })} where id = ${id}`;
      await auditEdit(tx, req.me, "exam.update", id, { name: before.name }, before, body);
      return getExam(tx, req.me, id);
    });
  });

  // ---- Papers: which subjects are in the exam, and out of how much

  app.get("/api/exams/:id/papers", { config: { permission: "exams.manage" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    await getExam(sql, req.me, id);
    return sql<(Paper & { classId: string; className: string; included: boolean })[]>`select u.id as subject_id, u.name, c.id as class_id, c.name as class_name,
        coalesce(p.total, u.total) as total, coalesce(p.pass, u.pass) as pass, p.exam_id is not null as included
      from subjects u join classes c on c.id = u.class_id left join exam_papers p on p.subject_id = u.id and p.exam_id = ${id}
      where c.branch_id = ${req.me.branchId} and ((u.active and c.active) or p.exam_id is not null) order by c.position, c.name, u.name`;
  });
  app.put("/api/exams/:id/papers", { config: { permission: "exams.manage" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { classId, papers } = z.object({ classId: z.uuid(), papers: z.array(z.object({
      subjectId: z.uuid(), included: z.boolean().optional(), total: z.int().min(10).max(10_000).optional(), pass: z.int().min(0).optional(),
    })).max(60) }).parse(req.body);
    return sql.begin(async (tx) => {
      const exam = await getExam(tx, req.me, id);
      await tx`select 1 from exams where id = ${id} for update`;
      const [locked] = await tx`select 1 from exam_locks l join sections s on s.id = l.section_id where l.exam_id = ${id} and s.class_id = ${classId} limit 1`;
      if (locked) throw new AppError(409, "exam_locked", "Results of this exam are locked, so it can't be changed");
      const now = await tx<{ subjectId: string; included: boolean; total: number; pass: number }[]>`select u.id as subject_id, p.exam_id is not null as included, coalesce(p.total, u.total) as total, coalesce(p.pass, u.pass) as pass
        from subjects u join classes c on c.id = u.class_id left join exam_papers p on p.subject_id = u.id and p.exam_id = ${id} where c.id = ${classId} and c.branch_id = ${req.me.branchId}`;
      for (const changed of papers) {
        const was = now.find((x) => x.subjectId === changed.subjectId);
        if (!was) throw notFound("Subject");
        const p = { ...was, ...changed };
        if (p.pass > p.total) throw new AppError(422, "bad_pass", "The pass mark can't be more than the total");
        const [entered] = await tx<{ n: number; most: number | null }[]>`select count(*)::int as n, max(marks) as most from marks where exam_id = ${id} and subject_id = ${p.subjectId}`;
        if (!p.included && entered!.n > 0) throw new AppError(409, "has_marks", "Marks were already entered for a subject you are taking out");
        if ((entered!.most ?? 0) > p.total) throw new AppError(409, "has_marks", "A student already has more marks than this total");
        if (p.included) {
          await tx`insert into exam_papers (exam_id, subject_id, total, pass) values (${id}, ${p.subjectId}, ${p.total}, ${p.pass})
            on conflict (exam_id, subject_id) do update set total = excluded.total, pass = excluded.pass`;
        } else await tx`delete from exam_papers where exam_id = ${id} and subject_id = ${p.subjectId}`;
      }
      await audit(tx, req.me.id, "exam.papers", id, { name: exam.name });
      return { ok: true };
    });
  });

  // ---- Marks

  const sheetParams = z.object({ exam: z.uuid(), section: z.uuid(), subject: z.uuid() });
  app.get("/api/marks/:exam/:section/:subject", { config: { permission: "marks.write" } }, async (req) => {
    const { exam, section, subject } = sheetParams.parse(req.params);
    return getSheet(sql, req.me, exam, section, subject);
  });

  /**
   * Saves some rows of a mark sheet. Each row says what the person saw before (`was`), so sending the same rows again after
   * a lost answer changes nothing, and marks someone else entered meanwhile are never overwritten unseen. A row without
   * marks takes back what was entered.
   */
  app.put("/api/marks/:exam/:section/:subject", { config: { permission: "marks.write" } }, async (req) => {
    const { exam: examId, section: sectionId, subject: subjectId } = sheetParams.parse(req.params);
    const mark = z.int().min(0).max(10_000).nullable();
    const body = z.object({
      rows: z.array(z.object({ id: z.uuid(), marks: mark.optional(), was: mark.optional() })).min(1).max(500), reason: text(200).default(""),
    }).refine((b) => new Set(b.rows.map((r) => r.id)).size === b.rows.length, "List each student once").parse(req.body);
    return sql.begin(async (tx) => {
      const exam = await getExam(tx, req.me, examId);
      const { subject, total } = await ownPaper(tx, req.me, sectionId, subjectId, exam);
      // Locking the results waits for this, and people saving the same paper take turns.
      await tx`select 1 from exams where id = ${examId} for share`;
      await tx`select 1 from exam_papers where exam_id = ${examId} and subject_id = ${subjectId} for update`;
      const sheet = await getSheet(tx, req.me, examId, sectionId, subjectId);
      const now = new Map(sheet.students.map((s) => [s.id, s]));
      const fresh = body.rows.filter((r) => {
        const student = now.get(r.id);
        if (!student) throw new AppError(409, "section_changed", "The students in this section have changed. Check the list and try again.");
        if (typeof r.marks === "number" && r.marks > total) throw new AppError(422, "too_many", "Marks can't be more than the total");
        if (student.marks === r.marks) return false;
        if (student.marks !== r.was) throw new AppError(409, "marked_meanwhile", "Someone else changed these marks meanwhile. The sheet now shows what they saved.");
        return true;
      });
      if (fresh.length === 0) return sheet;
      if (sheet.locked) {
        if (!can(req.me, "exams.manage")) throw new AppError(409, "locked", "These results are locked. Only the principal can change them.");
        if (body.reason === "") throw new AppError(422, "no_reason", "These results are locked. Give a reason to change them.");
        if (fresh.some((r) => r.marks === undefined)) throw new AppError(422, "needs_mark", "These results are locked, so everyone needs a mark. Press absent for someone who did not sit the paper.");
      }
      const entered = fresh.flatMap((r) => (r.marks === undefined ? [] : { examId, subjectId, studentId: r.id, sectionId, marks: r.marks }));
      const taken = fresh.filter((r) => r.marks === undefined).map((r) => r.id);
      if (entered.length > 0) await tx`insert into marks ${tx(entered)} on conflict (exam_id, subject_id, student_id) do update set marks = excluded.marks`;
      if (taken.length > 0) await tx`delete from marks where exam_id = ${examId} and subject_id = ${subjectId} and student_id = any(${taken}::uuid[])`;
      const show = (m: number | null | undefined) => (m === undefined ? "–" : m === null ? "absent" : String(m / 10));
      for (const r of fresh) {
        const { name, marks } = now.get(r.id)!;
        // Entering a mark for the first time is no change.
        if (marks !== undefined) await audit(tx, req.me.id, "marks.change", examId, { from: { marks: show(marks) }, to: { name, exam: exam.name, subject, marks: show(r.marks), reason: body.reason } });
      }
      return getSheet(tx, req.me, examId, sectionId, subjectId);
    });
  });

  // ---- Results

  const resultParams = z.object({ exam: z.uuid(), section: z.uuid() });
  app.get("/api/results/:exam/:section", { config: { permission: "marks.write" } }, async (req) => {
    const { exam, section } = resultParams.parse(req.params);
    return getResults(sql, req.me, exam, section);
  });

  /** Makes a section's results final. Every student needs marks, or to be marked absent, in every paper. */
  app.post("/api/results/:exam/:section/lock", { config: { permission: "exams.manage" } }, async (req) => {
    const { exam: examId, section: sectionId } = resultParams.parse(req.params);
    return sql.begin(async (tx) => {
      await tx`select 1 from exams where id = ${examId} for update`;
      const results = await getResults(tx, req.me, examId, sectionId);
      if (results.locked) return results;
      if (results.students.length === 0 || results.papers.length === 0) throw new AppError(409, "nobody", "There are no results to lock");
      if (results.students.some((s) => s.outcome === "unfinished")) throw new AppError(409, "unfinished", "Some marks are missing. Enter them, or mark the student absent, then lock.");
      const card = await cardNow(tx, results.exam, await ownSection(tx, req.me, sectionId));
      const own = new Set(results.students.map((s) => s.id));
      await tx`insert into exam_locks ${tx({ examId, sectionId, staffId: req.me.id, card: tx.json({ ...card, attendance: card.attendance.filter((a) => own.has(a.id)) } as never) } as never)}`;
      await audit(tx, req.me.id, "exam.lock", examId, { exam: results.exam.name, section: results.section });
      return { ...results, locked: true };
    });
  });
}
