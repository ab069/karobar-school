import { can, formatDecimal, parseDecimal, type Me } from "karobar-core/shared";
import { api, ApiError, Dialog, edited, Field, Form, Loaded, newId, Problem, useLang, useLoad, useToast, useWhen } from "karobar-core/ui";
import { useEffect, useRef, useState } from "react";
import { MARK_SCALE, type Exam, type ExamSection, type MarkSheet, type Paper, type Results } from "../shared.ts";
import { type Draft, keepDraft, openSheet, readDraft, readMark, rowsOf, saveMarks, type Typed, type Typing } from "./drafts.ts";
import { Day, moveDay, Opened, saveChanges, SchoolHead, usePaper } from "./parts.tsx";

const show = (marks: number) => formatDecimal(marks, MARK_SCALE);
const Marks = ({ value }: { value: number }) => <bdi dir="ltr" className="num">{show(value)}</bdi>;

export function ExamsScreen({ me }: { me: Me }) {
  const { t } = useLang();
  const exams = useLoad<Exam[]>("/exams");
  const [open, setOpen] = useState<string>();
  const [adding, setAdding] = useState(false);
  const manages = can(me, "exams.manage");
  if (open) return <ExamPage id={open} me={me} onBack={() => { setOpen(undefined); void exams.reload(); }} />;
  return (
    <section>
      <div className="title"><h1>{t("Exams")}</h1>{manages && <button type="button" className="primary" onClick={() => setAdding(true)}>{t("Add exam")}</button>}</div>
      <Loaded from={exams}>{(rows) => rows.length === 0 ? <p className="quiet">{t(manages ? "No exams yet. Add subjects to your classes first, then add an exam." : "No exams yet. The principal adds them.")}</p> : (
        <div className="scroll"><table className="ledger rows">
          <thead><tr><th>{t("Exam")}</th><th>{t("School year")}</th><th>{t("First day")}</th><th>{t("Last day")}</th></tr></thead>
          <tbody>{rows.map((x) => <tr key={x.id}><td><button type="button" className="link" onClick={() => setOpen(x.id)}><bdi>{x.name}</bdi></button></td>
            <td><bdi>{x.year}</bdi></td><td><Day at={x.starts} /></td><td><Day at={x.ends} /></td></tr>)}</tbody>
        </table></div>
      )}</Loaded>
      {adding && <ExamForm onClose={() => setAdding(false)} onSaved={(id) => { setAdding(false); setOpen(id); }} />}
    </section>
  );
}

function ExamForm({ exam: opened, onClose, onSaved }: { exam?: Exam; onClose: () => void; onSaved: (id: string) => void }) {
  const { t } = useLang();
  const { today } = useWhen();
  const id = useRef(newId());
  const [exam] = useState(opened);
  return (
    <Dialog title={t(exam ? "Edit exam" : "Add exam")} onClose={onClose}>
      <Form submit={t("Save")} onSubmit={async (data) => {
        const fields = { name: data.get("name"), starts: data.get("starts"), ends: data.get("ends") };
        try {
          if (exam) await saveChanges(`/exams/${exam.id}`, exam, fields);
          else await api("POST", "/exams", { id: id.current, ...fields });
          onSaved(exam?.id ?? id.current);
        } catch (e) {
          if (e instanceof ApiError && e.code === "already_saved") id.current = newId();
          throw e;
        }
      }}>
        <Field label={t("Name")} name="name" defaultValue={exam?.name} placeholder={t("Such as First term")} required maxLength={60} autoFocus />
        <Field label={t("First day")} name="starts" type="date" defaultValue={exam?.starts ?? today()} required />
        <Field label={t("Last day")} name="ends" type="date" defaultValue={exam?.ends ?? moveDay(today(), 7)} required hint={t("Results show the students who were in the section on this day.")} />
      </Form>
    </Dialog>
  );
}

type Opening = { kind: "marks"; section: ExamSection; subjectId: string } | { kind: "results"; section: ExamSection } | { kind: "papers" };

function ExamPage({ id, me, onBack }: { id: string; me: Me; onBack: () => void }) {
  const { t } = useLang();
  const from = useLoad<{ exam: Exam; sections: ExamSection[] }>(`/exams/${id}`);
  const [open, setOpen] = useState<Opening>();
  const [editing, setEditing] = useState(false);
  const manages = can(me, "exams.manage");
  const back = () => { setOpen(undefined); void from.reload(); };
  if (open?.kind === "marks") return <MarksPage me={me} examId={id} sectionId={open.section.id} subjectId={open.subjectId} onBack={back} />;
  if (open?.kind === "results") return <ResultsPage me={me} examId={id} sectionId={open.section.id} onBack={back} />;
  if (open?.kind === "papers") return <PapersPage examId={id} onBack={back} />;
  return (
    <Opened title={<bdi>{from.data?.exam.name}</bdi>} onBack={onBack} actions={manages && <>
      <button type="button" onClick={() => setOpen({ kind: "papers" })}>{t("Subjects and totals")}</button>
      <button type="button" onClick={() => setEditing(true)}>{t("Edit exam")}</button></>}>
      <Loaded from={from}>{({ exam, sections }) => <>
        <p className="quiet"><Day at={exam.starts} /> – <Day at={exam.ends} /></p>
        {sections.length === 0 && <p className="quiet">{t(manages ? "This exam has no subjects. Add them under Subjects and totals." : "You don't teach a subject in this exam.")}</p>}
        <div className="cards">{sections.map((s) => (
          <article key={s.id} className="ledger">
            <header><h2><bdi>{s.title}</bdi></h2>{s.locked && <span className="tag paid">{t("Locked")}</span>}
              {s.results && <button type="button" onClick={() => setOpen({ kind: "results", section: s })} aria-label={`${t("Results")} ${s.title}`}>{t("Results")}</button>}</header>
            <ul>{s.sheets.map((p) => (
              <li key={p.subjectId}><button type="button" className="plain" onClick={() => setOpen({ kind: "marks", section: s, subjectId: p.subjectId })} aria-label={`${s.title} ${p.subject}`}>
                <span><bdi>{p.subject}</bdi>{manages && <small>{p.teacher ? <bdi>{p.teacher}</bdi> : t("No teacher chosen")}</small>}</span>
                {s.students > 0 && <span className={p.entered >= s.students ? "tag paid" : "tag wait"}>{t("{n} of {all}", { n: p.entered, all: s.students })}</span>}</button></li>
            ))}</ul>
          </article>
        ))}</div>
        {editing && <ExamForm exam={exam} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); void from.reload(); }} />}
      </>}</Loaded>
    </Opened>
  );
}

// ---- Entering marks

/**
 * What was typed, against what the server has now. Where someone else changed a mark after typing began, theirs stays
 * and `lost` says what was typed.
 */
function reconcile(sheet: MarkSheet, typed: Typed): { typed: Typed; lost: { name: string; typing: Typing }[] } {
  const lost: { name: string; typing: Typing }[] = [];
  const left = Object.entries(typed).filter(([id, typing]) => {
    const student = sheet.students.find((s) => s.id === id);
    if (!student || readMark(typing, sheet.total) === student.marks) return false;
    if (typing.was === student.marks) return true;
    lost.push({ name: student.name, typing });
    return false;
  });
  return { typed: Object.fromEntries(left), lost };
}

export function MarksPage({ me, examId, sectionId, subjectId, onBack }: { me: Me; examId: string; sectionId: string; subjectId: string; onBack: () => void }) {
  const path = `/marks/${examId}/${sectionId}/${subjectId}`;
  const sheet = useLoad<MarkSheet>(path);
  const { t } = useLang();
  const draft = readDraft(me, path);
  return (
    <Opened title={sheet.data ? <><bdi>{sheet.data.subject}</bdi>, <bdi>{sheet.data.section}</bdi></> : t("Marks")} onBack={onBack}>
      <Loaded from={sheet}>{(data) => <MarkRows first={data} path={path} me={me} />}</Loaded>
      {/* The section was given to someone else, or the exam is over. */}
      {draft && !sheet.data && sheet.error instanceof ApiError && sheet.error.status === 404 && <ThrowAway onPress={() => { keepDraft(me, { ...draft, typed: {} }); onBack(); }} />}
    </Opened>
  );
}
function ThrowAway({ onPress }: { onPress: () => void }) {
  const { t } = useLang();
  return <p>{t("What you typed can't be saved here any more.")} <button type="button" onClick={onPress}>{t("Throw away what I typed")}</button></p>;
}

function MarkRows({ first, path, me }: { first: MarkSheet; path: string; me: Me }) {
  const { t } = useLang();
  const toast = useToast();
  const [sheet, setSheet] = useState(first);
  // What was typed stays in this tab until the server has it, so a dropped connection or a reload loses nothing.
  const [begun] = useState(() => { const kept = readDraft(me, path); return { kept, ...reconcile(first, kept?.typed ?? {}) }; });
  const [draft, setDraft] = useState<Draft>(() => ({ path, subject: first.subject, section: first.section, total: first.total, reason: begun.kept?.reason ?? "", send: begun.kept?.send ?? false, typed: begun.typed }));
  const [lost, setLost] = useState(begun.lost);
  useEffect(() => keepDraft(me, draft), [me, draft]);
  useEffect(() => openSheet(path), [path]);
  const [problem, setProblem] = useState<Error>();
  const [busy, setBusy] = useState(false);
  const { typed, reason } = draft;
  const saved = (s: MarkSheet["students"][number]): Typing => ({ text: typeof s.marks === "number" ? show(s.marks) : "", absent: s.marks === null });
  const valueOf = (s: MarkSheet["students"][number]) => typed[s.id] ?? saved(s);
  const change = (s: MarkSheet["students"][number], next: Typing) => setDraft({ ...draft, typed: { ...typed, [s.id]: { ...next, was: typed[s.id] ? typed[s.id]!.was : s.marks } } });

  const rows = rowsOf(draft);
  const bad = sheet.students.filter((s) => readMark(valueOf(s), sheet.total) === "bad");
  const open = !sheet.locked || can(me, "exams.manage");
  const done = sheet.students.filter((s) => s.marks !== undefined).length;
  const waiting = draft.send && rows.length > 0;

  const latest = useRef({ draft, save: async () => {} });
  /** Shows what the server has now, and keeps what was typed since. */
  const take = (next: MarkSheet, now: Typed) => {
    const left = reconcile(next, now);
    setSheet(next);
    setDraft({ ...latest.current.draft, total: next.total, send: false, typed: left.typed });
    if (left.lost.length > 0) setLost(left.lost);
    return left;
  };
  const save = async () => {
    if (busy || rows.length === 0) return;
    setBusy(true);
    setProblem(undefined);
    try {
      const next = await saveMarks(draft);
      // Something typed while it was saving stays, and now follows what was just saved.
      const sent = new Map(rows.map((r) => [r.id, r.marks]));
      take(next, Object.fromEntries(Object.entries(latest.current.draft.typed).map(([id, v]) => [id, sent.has(id) ? { ...v, was: sent.get(id) } : v])));
      setLost([]);
      toast(t("Marks saved"));
    } catch (e) {
      const status = e instanceof ApiError ? e.status : undefined;
      const next = status === 409 ? await api<MarkSheet>("GET", path).catch(() => undefined) : undefined;
      const left = next && take(next, latest.current.draft.typed);
      if (!next) setDraft({ ...latest.current.draft, send: status === 0 });
      // The notice above the list says it better.
      if (!left?.lost.length) setProblem(e as Error);
    }
    setBusy(false);
  };
  latest.current = { draft, save };
  // Sends the marks by itself once the connection is back.
  useEffect(() => {
    if (!waiting) return;
    const again = () => void latest.current.save();
    again();
    const timer = setInterval(again, 5_000);
    window.addEventListener("online", again);
    return () => { clearInterval(timer); window.removeEventListener("online", again); };
  }, [waiting]);

  return (
    <form className="marking" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <p className="quiet"><bdi>{sheet.exam}</bdi>. {t("Out of")} <Marks value={sheet.total} />, {t("pass mark")} <Marks value={sheet.pass} />.</p>
      {sheet.locked && <p className="notice" role="status">{t(open ? "These results are locked. A change needs a reason, and is written in the activity log." : "These results are locked. Only the principal can change them.")}</p>}
      {lost.length > 0 && <div className="notice" role="alert"><p>{t("Someone else changed these marks after you typed yours. The list shows theirs. You had typed:")}</p>
        <ul>{lost.map((l, i) => <li key={i}><span><bdi>{l.name}</bdi>: <bdi dir="ltr" className="num">{l.typing.absent ? t("absent") : l.typing.text || "–"}</bdi></span></li>)}</ul></div>}
      {!open && rows.length > 0 && <ThrowAway onPress={() => setDraft({ ...draft, typed: {}, send: false })} />}
      {sheet.students.length === 0 ? <p className="quiet">{t("There are no students in this section")}</p> : <>
        <ul className="ledger roll">{sheet.students.map((s) => {
          const value = valueOf(s);
          const wrong = readMark(value, sheet.total) === "bad";
          return (
            <li key={s.id}>
              <span><bdi>{s.name}</bdi><small><bdi dir="ltr" className="num">{s.number}</bdi></small></span>
              <span className="marks">
                <input aria-label={t("Marks for {name}", { name: s.name })} inputMode="decimal" dir="ltr" autoComplete="off" value={value.absent ? "" : value.text} disabled={!open || value.absent} aria-invalid={wrong || undefined}
                  onChange={(e) => change(s, { text: e.target.value, absent: false })}
                  onKeyDown={(e) => {
                    if (e.key !== "Enter") return;
                    // Down the list, as on paper.
                    e.preventDefault();
                    const boxes = [...e.currentTarget.form!.querySelectorAll<HTMLElement>(".roll input:not(:disabled)")];
                    (boxes[boxes.indexOf(e.currentTarget) + 1] ?? e.currentTarget.form!.querySelector<HTMLElement>("button.primary"))?.focus();
                  }} />
                <button type="button" className="absent" aria-pressed={value.absent} disabled={!open} aria-label={`${t("absent")} ${s.name}`} onClick={() => change(s, { text: "", absent: !value.absent })}>{t("absent")}</button>
              </span>
            </li>
          );
        })}</ul>
        {sheet.locked && open && <Field label={t("Reason")} value={reason} onChange={(e) => setDraft({ ...draft, reason: e.target.value })} maxLength={200} />}
        <div className="save-bar">
          {waiting ? <div className="problem" role="alert"><p>{t("No connection. Your marks are kept on this device, and will be sent when it is back.")}</p></div> : problem && <Problem error={problem} />}
          <p role="status">{bad.length > 0 ? t("Check the marks for {name}. The most is {n}.", { name: bad[0]!.name, n: show(sheet.total) }) : t("Entered: {n} of {all}", { n: done, all: sheet.students.length })}
            {rows.length > 0 && <small>{t("Not saved yet: {n}", { n: rows.length })}</small>}</p>
          {open && <button className="primary" disabled={busy || rows.length === 0} aria-busy={busy}>{t("Save marks")}</button>}
        </div>
      </>}
    </form>
  );
}

// ---- Which subjects, and out of how much

function PapersPage({ examId, onBack }: { examId: string; onBack: () => void }) {
  const { t } = useLang();
  const toast = useToast();
  const papers = useLoad<(Paper & { classId: string; className: string; included: boolean })[]>(`/exams/${examId}/papers`);
  return (
    <Opened title={t("Subjects and totals")} onBack={onBack}>
      <Loaded from={papers}>{(all) => all.length === 0 ? <p className="quiet">{t("Add subjects to your classes first, on the Classes page.")}</p> : (
        <div className="cards">{[...new Map(all.map((p) => [p.classId, p.className]))].map(([classId, name]) => {
          const own = all.filter((p) => p.classId === classId);
          return (
            <article key={classId} className="ledger padded"><h2><bdi>{name}</bdi></h2>
              <Form submit={t("Save")} onSubmit={async (data) => {
                const read = (field: string) => { const n = parseDecimal(String(data.get(field)), MARK_SCALE); if (n === null) throw new Error("Enter marks like 40 or 17.5"); return n; };
                const changes = own.map((p) => ({ subjectId: p.subjectId, ...edited(p, { included: data.has(`in ${p.subjectId}`), total: read(`total ${p.subjectId}`), pass: read(`pass ${p.subjectId}`) }) }))
                  .filter((p) => Object.keys(p).length > 1);
                if (changes.length > 0) await api("PUT", `/exams/${examId}/papers`, { classId, papers: changes });
                await papers.reload();
                toast(t("Saved"));
              }}>
                <table className="rows papers"><thead><tr><th>{t("Subject")}</th><th>{t("Total")}</th><th>{t("Pass")}</th></tr></thead>
                  <tbody>{own.map((p) => <tr key={p.subjectId}>
                    <td><label className="check"><input type="checkbox" name={`in ${p.subjectId}`} defaultChecked={p.included} /><bdi>{p.name}</bdi></label></td>
                    <td><input name={`total ${p.subjectId}`} aria-label={`${t("Total")} ${p.name}`} defaultValue={show(p.total)} inputMode="decimal" dir="ltr" required /></td>
                    <td><input name={`pass ${p.subjectId}`} aria-label={`${t("Pass")} ${p.name}`} defaultValue={show(p.pass)} inputMode="decimal" dir="ltr" required /></td></tr>)}</tbody></table>
              </Form>
            </article>
          );
        })}</div>
      )}</Loaded>
    </Opened>
  );
}

// ---- Results

type Student = Results["students"][number];
const place = (n: number) => `${n}${["th", "st", "nd", "rd"][n % 100 > 10 && n % 100 < 14 ? 0 : n % 10] ?? "th"}`;
const outcomes = { pass: "Pass", fail: "Fail", absent: "Missed a paper", unfinished: "Marks missing" } as const;
const Percent = ({ of }: { of: Student }) => (of.percent === null ? "–" : <bdi dir="ltr" className="num">{formatDecimal(of.percent, 2)}%</bdi>);

function ResultsPage({ me, examId, sectionId, onBack }: { me: Me; examId: string; sectionId: string; onBack: () => void }) {
  const { t, lang } = useLang();
  const toast = useToast();
  const results = useLoad<Results>(`/results/${examId}/${sectionId}`);
  const { print, paper } = usePaper();
  const [locking, setLocking] = useState(false);
  const cards = (r: Results, students: Student[]) => print(<>{students.map((s) => <ResultCard key={s.id} results={r} student={s} />)}</>, "a4");
  return (
    <Opened wide title={<>{t("Results")}: <bdi>{results.data?.section}</bdi></>} onBack={onBack} actions={results.data && results.data.students.length > 0 && <>
      <button type="button" onClick={() => cards(results.data!, results.data!.students)}>{t("Print all result cards")}</button>
      {can(me, "exams.manage") && !results.data.locked && <button type="button" className="primary" onClick={() => setLocking(true)}>{t("Lock results")}</button>}</>}>
      <Loaded from={results}>{(r) => r.students.length === 0 ? <p className="quiet">{t("There are no students in this section")}</p> : <>
        <p className="quiet"><bdi>{r.exam.name}</bdi> {r.locked ? <span className="tag paid">{t("Locked")}</span> : t("These results can still change. Lock them before you hand out result cards.")}</p>
        <div className="scroll"><table className="ledger rows">
          <thead><tr><th>{t("Name")}</th>{r.papers.map((p) => <th key={p.subjectId} className="end"><bdi>{p.name}</bdi> <small>/ <Marks value={p.total} /></small></th>)}
            <th className="end">{t("Total")}</th><th className="end">{t("Percent")}</th><th>{t("Grade")}</th><th>{t("Position")}</th><th>{t("Result")}</th><th>{t("Result card")}</th></tr></thead>
          <tbody>{r.students.map((s) => (
            <tr key={s.id}><td><bdi>{s.name}</bdi></td>
              {r.papers.map((p) => { const m = s.marks[p.subjectId]; return <td key={p.subjectId} className={`end ${typeof m === "number" && m < p.pass ? "short" : ""}`}>{m === undefined ? "–" : m === null ? t("absent") : <Marks value={m} />}</td>; })}
              <td className="end"><Marks value={s.obtained} /></td><td className="end"><Percent of={s} /></td><td><bdi>{s.grade || "–"}</bdi></td>
              <td>{s.position === null ? "–" : <bdi dir="ltr" className="num">{lang === "ur" ? s.position : place(s.position)}</bdi>}</td>
              <td><span className={s.outcome === "pass" ? "tag paid" : s.outcome === "fail" ? "tag" : "tag wait"}>{t(outcomes[s.outcome])}</span></td>
              <td><button type="button" onClick={() => cards(r, [s])} aria-label={t("Print the result card of {name}", { name: s.name })}>{t("Print")}</button></td></tr>
          ))}</tbody>
        </table></div>
        {locking && <Dialog title={t("Lock results")} onClose={() => setLocking(false)}>
          <p>{t("Teachers can't change these marks after this. You still can, with a reason that is written in the activity log.")}</p>
          <Form submit={t("Lock results")} onSubmit={async () => {
            await api("POST", `/results/${examId}/${sectionId}/lock`);
            setLocking(false);
            toast(t("Results locked"));
            await results.reload();
          }}>{null}</Form>
        </Dialog>}
      </>}</Loaded>
      {paper}
    </Opened>
  );
}

function ResultCard({ results: r, student: s }: { results: Results; student: Student }) {
  const { t, lang } = useLang();
  return (
    <article className="result-card">
      <SchoolHead><p className="kind">{t("Result card")}: <bdi>{r.exam.name}</bdi>, <bdi>{r.exam.year}</bdi></p></SchoolHead>
      {!r.locked && <p className="draft">{t("Not final")}</p>}
      <dl className="who-is">
        <div><dt>{t("Name")}</dt><dd><bdi>{s.name}</bdi></dd></div><div><dt>{t("Admission number")}</dt><dd><bdi dir="ltr" className="num">{s.number}</bdi></dd></div>
        <div><dt>{t("Guardian")}</dt><dd><bdi>{s.guardian}</bdi></dd></div><div><dt>{t("Class")}</dt><dd><bdi>{r.section}</bdi></dd></div>
      </dl>
      <table className="ledger rows">
        <thead><tr><th>{t("Subject")}</th><th className="end">{t("Total")}</th><th className="end">{t("Pass mark")}</th><th className="end">{t("Marks")}</th><th>{t("Result")}</th></tr></thead>
        <tbody>{r.papers.map((p) => { const m = s.marks[p.subjectId]; return (
          <tr key={p.subjectId}><td><bdi>{p.name}</bdi></td><td className="end"><Marks value={p.total} /></td><td className="end"><Marks value={p.pass} /></td>
            <td className="end">{typeof m === "number" ? <Marks value={m} /> : "–"}</td><td>{m === undefined ? "–" : t(m === null ? "Absent" : m < p.pass ? "Fail" : "Pass")}</td></tr>); })}</tbody>
        <tfoot><tr><td>{t("Total")}</td><td className="end"><Marks value={s.total} /></td><td /><td className="end"><Marks value={s.obtained} /></td><td /></tr></tfoot>
      </table>
      {Object.values(s.marks).includes(null) && <p className="hint">{t("Papers this student was absent from are left out of the total, and there is no position.")}</p>}
      <dl className="verdicts">
        <div><dt>{t("Percent")}</dt><dd><Percent of={s} /></dd></div><div><dt>{t("Grade")}</dt><dd><bdi>{s.grade || "–"}</bdi></dd></div>
        <div><dt>{t("Position")}</dt><dd>{s.position === null ? "–" : <><bdi dir="ltr" className="num">{lang === "ur" ? s.position : place(s.position)}</bdi> <small>{t("of {n}", { n: r.students.filter((x) => x.position !== null).length })}</small></>}</dd></div>
        <div><dt>{t("Result")}</dt><dd>{t(outcomes[s.outcome])}</dd></div>
        <div><dt>{t("Attendance")}</dt><dd>{s.days === 0 ? "–" : <><bdi dir="ltr" className="num">{s.came}</bdi> <small>{t("of {n} days", { n: s.days })}</small></>}</dd></div>
      </dl>
      <p className="steps">{r.grades.map((g, i) => <span key={g.from}><bdi>{g.name}</bdi> <bdi dir="ltr" className="num">{g.from}{i === 0 ? "+" : `–${r.grades[i - 1]!.from - 1}`}%</bdi></span>)}</p>
      <div className="remarks"><p>{t("Remarks")}</p></div>
      <div className="signatures"><p>{t("Class teacher")}{r.teacher && <small><bdi>{r.teacher}</bdi></small>}</p><p>{t("Principal")}</p><p>{t("Guardian")}</p></div>
    </article>
  );
}
