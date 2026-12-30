import { formatDecimal, parseDecimal } from "karobar-core/shared";
import { api, ApiError, Dialog, Field, Form, Loaded, Money, newId, readMoney, Select, useLang, useLoad, useToast, useWhen } from "karobar-core/ui";
import { useRef, useState } from "react";
import { type Head, MARK_SCALE, type SchoolClass, type Subject } from "../shared.ts";
import { Day, Opened, saveChanges } from "./parts.tsx";

type SectionRow = SchoolClass["sections"][number];
type Doing = { what: "class"; row?: SchoolClass } | { what: "fees"; row: SchoolClass } | { what: "subject"; row: SchoolClass; subject?: Subject } | { what: "section"; row: SchoolClass; section?: SectionRow };

export function ClassesScreen() {
  const { t } = useLang();
  const classes = useLoad<SchoolClass[]>("/classes");
  const heads = useLoad<Head[]>("/fee-heads");
  const teachers = useLoad<{ id: string; name: string }[]>("/teachers");
  const [doing, setDoing] = useState<Doing>();
  const [moving, setMoving] = useState<string>();
  const close = () => setDoing(undefined);
  const done = () => { close(); void classes.reload(); };
  if (moving && classes.data) return <MoveUp id={moving} classes={classes.data} onBack={() => { setMoving(undefined); void classes.reload(); }} />;
  const teacherOf = (section: SectionRow, subjectId: string) => teachers.data?.find((x) => x.id === section.teaching.find((y) => y.subjectId === subjectId)?.teacherId)?.name;
  return (
    <section className="wide">
      <div className="title"><h1>{t("Classes")}</h1><button type="button" className="primary" onClick={() => setDoing({ what: "class" })}>{t("Add class")}</button></div>
      <Loaded from={classes}>{(rows) => rows.length === 0 ? <p className="quiet">{t("No classes yet. Add each class, then its sections, subjects and monthly fee.")}</p> : (
        <div className="cards wide-cards">{rows.map((c) => (
          <article key={c.id} className="ledger padded"><header><h2><bdi>{c.name}</bdi></h2>{!c.active && <span className="tag">{t("Closed")}</span>}
            <button type="button" className="link" onClick={() => setDoing({ what: "class", row: c })} aria-label={`${t("Edit")} ${c.name}`}>{t("Edit")}</button></header>
            <h3>{t("Fees")}</h3>
            <p>{c.fees.length === 0 ? <span className="tag wait">{t("No fee set")}</span> : c.fees.map((f, i) => <span key={f.headId} className="fee">{i > 0 && " · "}<bdi>{heads.data?.find((h) => h.id === f.headId)?.name}</bdi> <Money value={f.amount} /></span>)}{" "}
              <button type="button" className="link" onClick={() => setDoing({ what: "fees", row: c })} aria-label={`${t("Set fees")} ${c.name}`}>{t("Set fees")}</button></p>
            <h3>{t("Subjects")}</h3>
            <p className="chips">{c.subjects.filter((u) => u.active).map((u) => <button key={u.id} type="button" onClick={() => setDoing({ what: "subject", row: c, subject: u })}><bdi>{u.name}</bdi> <small className="num">{formatDecimal(u.total, MARK_SCALE)}</small></button>)}
              <button type="button" className="link" onClick={() => setDoing({ what: "subject", row: c })} aria-label={`${t("Add subject")} ${c.name}`}>{t("Add subject")}</button></p>
            <h3>{t("Sections")}</h3>
            {c.sections.length > 0 && <ul className="sections">{c.sections.map((s) => (
              <li key={s.id}><span><button type="button" className="link" onClick={() => setDoing({ what: "section", row: c, section: s })}><bdi>{s.title}</bdi></button> {!s.active && <span className="tag">{t("Closed")}</span>}
                <small>{t("Students: {n}", { n: s.students })}. {s.teacher ? <>{t("Class teacher")}: <bdi>{s.teacher}</bdi></> : t("No class teacher")}</small>
                {c.subjects.some((u) => u.active && !teacherOf(s, u.id)) && teachers.data && <small>{t("Some subjects have no teacher")}</small>}</span>
                {s.active && !s.moved && s.students > 0 && <button type="button" onClick={() => setMoving(s.id)} aria-label={`${t("Move up")} ${s.title}`}>{t("Move up")}</button>}</li>
            ))}</ul>}
            <p><button type="button" className="link" onClick={() => setDoing({ what: "section", row: c })} aria-label={`${t("Add section")} ${c.name}`}>{t("Add section")}</button></p>
          </article>
        ))}</div>
      )}</Loaded>
      <Holidays />
      {doing?.what === "class" && <ClassDialog row={doing.row} onClose={close} onSaved={done} />}
      {doing?.what === "fees" && <FeesDialog row={doing.row} heads={heads} onClose={close} onSaved={done} />}
      {doing?.what === "subject" && <SubjectDialog row={doing.row} subject={doing.subject} onClose={close} onSaved={done} />}
      {doing?.what === "section" && <SectionDialog row={doing.row} section={doing.section} teachers={teachers} onClose={close} onSaved={done} />}
    </section>
  );
}

/** A list a form needs. The form waits for it, because without it, saving would clear what was chosen. */
type Loading<T> = ReturnType<typeof useLoad<T>>;
interface Saves { onClose: () => void; onSaved: () => void }

function ClassDialog({ row, onClose, onSaved }: Saves & { row: SchoolClass | undefined }) {
  const { t } = useLang();
  return (
    <Dialog title={t(row ? "Edit class" : "Add class")} onClose={onClose}>
      <Form submit={t("Save")} onSubmit={async (data) => {
        const name = data.get("name");
        if (row) await saveChanges(`/classes/${row.id}`, row, { name, position: Number(data.get("position")), active: data.has("active") });
        else await api("POST", "/classes", { name });
        onSaved();
      }}>
        <Field label={t("Name")} name="name" defaultValue={row?.name} placeholder={t("Such as Class 5")} required maxLength={40} autoFocus />
        {row && <Field label={t("Place in the list")} name="position" type="number" min={0} max={1000} defaultValue={row.position} required dir="ltr" />}
        {row && <label className="check"><input type="checkbox" name="active" defaultChecked={row.active} />{t("In use")}</label>}
      </Form>
    </Dialog>
  );
}

const headHelp = { everyone: "Every month, every student", chosen: "Every month, only students who have it", once: "Once, only students who have it", asked: "Only in months you choose" } as const;

function FeesDialog({ row, heads, onClose, onSaved }: Saves & { row: SchoolClass; heads: Loading<Head[]> }) {
  const { t } = useLang();
  const now = (id: string) => row.fees.find((f) => f.headId === id)?.amount ?? 0;
  return (
    <Dialog title={t("Fees of {name}", { name: row.name })} onClose={onClose}>
      <Loaded from={heads}>{(all) => { const shown = all.filter((h) => h.active || now(h.id) > 0); return <Form submit={t("Save")} onSubmit={async (data) => {
        // Only what was changed here, so two people setting different fees don't undo each other.
        const fees = shown.map((h) => ({ headId: h.id, amount: String(data.get(h.id)).trim() === "" ? 0 : readMoney(data, h.id) })).filter((f) => f.amount !== now(f.headId));
        if (fees.length > 0) await api("PUT", `/classes/${row.id}/fees`, { fees });
        onSaved();
      }}>
        {shown.map((h, i) => <Field key={h.id} label={h.name} name={h.id} inputMode="decimal" dir="ltr" autoFocus={i === 0} hint={t(headHelp[h.kind])}
          defaultValue={now(h.id) ? formatDecimal(now(h.id), 2).replaceAll(",", "") : ""} />)}
        <p className="hint">{t("Leave empty for a fee this class does not pay. Bills already made keep their amounts.")}</p>
      </Form>; }}</Loaded>
    </Dialog>
  );
}

function SubjectDialog({ row, subject, onClose, onSaved }: Saves & { row: SchoolClass; subject: Subject | undefined }) {
  const { t } = useLang();
  return (
    <Dialog title={subject ? t("Edit subject") : t("Add a subject to {name}", { name: row.name })} onClose={onClose}>
      <Form submit={t("Save")} onSubmit={async (data) => {
        const [total, pass] = ["total", "pass"].map((k) => parseDecimal(String(data.get(k)), MARK_SCALE));
        if (total == null || pass == null) throw new Error("Enter marks like 40 or 17.5");
        const fields = { name: data.get("name"), total, pass };
        if (subject) await saveChanges(`/subjects/${subject.id}`, subject, { ...fields, active: data.has("active") });
        else await api("POST", `/classes/${row.id}/subjects`, fields);
        onSaved();
      }}>
        <Field label={t("Name")} name="name" defaultValue={subject?.name} required maxLength={60} autoFocus />
        <Field label={t("Total marks")} name="total" defaultValue={formatDecimal(subject?.total ?? 1_000, MARK_SCALE)} inputMode="decimal" required dir="ltr" />
        <Field label={t("Pass mark")} name="pass" defaultValue={formatDecimal(subject?.pass ?? 330, MARK_SCALE)} inputMode="decimal" required dir="ltr" hint={t("New exams start with these. You can change them for each exam.")} />
        {subject && <label className="check"><input type="checkbox" name="active" defaultChecked={subject.active} />{t("In use")}</label>}
      </Form>
    </Dialog>
  );
}

function SectionDialog({ row, section, teachers, onClose, onSaved }: Saves & { row: SchoolClass; section: SectionRow | undefined; teachers: Loading<{ id: string; name: string }[]> }) {
  const { t } = useLang();
  const subjects = row.subjects.filter((u) => u.active);
  return (
    <Dialog title={section ? section.title : t("Add a section to {name}", { name: row.name })} onClose={onClose}>
      <Loaded from={teachers}>{(all) => {
      // Someone chosen earlier stays on the list after they left the school, or saving would quietly take them away.
      const options = (id: string | null | undefined, name: string | null | undefined) => [["", t("Nobody")], ...(id && !all.some((x) => x.id === id) ? [[id, name ?? "–"] as const] : []), ...all.map((x) => [x.id, x.name] as const)] as const;
      const teaching = (subject: string) => section?.teaching.find((x) => x.subjectId === subject);
      return <Form submit={t("Save")} onSubmit={async (data) => {
        const teacherId = data.get("teacherId") || null;
        if (section) {
          const changed = subjects.map((u) => ({ subjectId: u.id, teacherId: data.get(u.id) || null })).filter((x) => x.teacherId !== (teaching(x.subjectId)?.teacherId ?? null));
          await saveChanges(`/sections/${section.id}`, { ...section, teaching: [] }, { name: data.get("name"), teacherId, active: data.has("active"), teaching: changed });
        }
        else await api("POST", `/classes/${row.id}/sections`, { name: data.get("name"), teacherId });
        onSaved();
      }}>
        <Field label={t("Name")} name="name" defaultValue={section?.name} placeholder={t("Such as A or Blue")} required maxLength={20} autoFocus />
        <Select label={t("Class teacher")} name="teacherId" defaultValue={section?.teacherId ?? ""} options={options(section?.teacherId, section?.teacher)} hint={t("Marks attendance, and sees the guardian's phone and health note.")} />
        {section && subjects.length > 0 && <fieldset className="teaching"><legend>{t("Who teaches what")}</legend>
          {subjects.map((u) => <Select key={u.id} label={u.name} name={u.id} defaultValue={teaching(u.id)?.teacherId ?? ""} options={options(teaching(u.id)?.teacherId, teaching(u.id)?.teacher)} />)}</fieldset>}
        {section && <label className="check"><input type="checkbox" name="active" defaultChecked={section.active} />{t("In use")}</label>}
      </Form>; }}</Loaded>
    </Dialog>
  );
}

// ---- Moving a section up

const choices = [["up", "Moves up"], ["stay", "Stays"], ["leave", "Leaves"]] as const;

function MoveUp({ id, classes, onBack }: { id: string; classes: SchoolClass[]; onBack: () => void }) {
  const { t } = useLang();
  const toast = useToast();
  const { today } = useWhen();
  const from = useLoad<{ title: string; year: { id: string; name: string; starts: string }; done: boolean; students: { id: string; number: string; name: string }[] }>(`/sections/${id}/move`);
  const run = useRef(newId());
  const [chosen, setChosen] = useState<Record<string, "up" | "stay" | "leave">>({});
  const active = classes.filter((c) => c.active);
  const at = active.findIndex((c) => c.sections.some((s) => s.id === id));
  const own = active[at]?.sections.find((s) => s.id === id);
  // The next class, and there the section with the same name, is nearly always right.
  const next = active[at + 1]?.sections.filter((s) => s.active);
  const likely = next?.find((s) => s.name === own?.name) ?? next?.[0];
  const targets = active.flatMap((c) => c.sections.filter((s) => s.active && s.id !== id));
  const of = (student: string) => chosen[student] ?? (likely ? "up" : "leave");
  return (
    <Opened title={<>{t("Move up")}: <bdi>{from.data?.title}</bdi></>} onBack={onBack}>
      <Loaded from={from}>{({ year, done, students }) => done || students.length === 0 ? <p className="quiet">{t(done ? "This section has already been moved up to that year" : "There is nobody to move up in this section")}</p> : <>
        <p>{t("Into the school year")} <strong><bdi>{year.name}</bdi></strong>, {t("which starts on")} <Day at={year.starts} />. {year.starts > today() ? t("Until then everyone stays where they are now.") : t("This takes effect at once.")}</p>
        <p className="hint">{t("Is this the wrong year? The owner adds the next school year in Settings.")}</p>
        <Form submit={t("Move students ({n})", { n: students.length })} onSubmit={async (data) => {
          const counts = (to: string) => students.filter((s) => of(s.id) === to).length;
          try {
            await api("POST", `/sections/${id}/move`, { id: run.current, yearId: year.id, upTo: counts("up") > 0 ? data.get("upTo") || null : null, reason: data.get("reason") ?? "", students: students.map((s) => ({ id: s.id, to: of(s.id) })) });
          } catch (e) {
            if (e instanceof ApiError && e.status === 409) { run.current = newId(); await from.reload(); }
            throw e;
          }
          toast(t("Moved up: {up}. Stayed: {stay}. Left: {leave}.", { up: counts("up"), stay: counts("stay"), leave: counts("leave") }));
          onBack();
        }}>
          {targets.length > 0 && <Select label={t("Those who move up go to")} name="upTo" defaultValue={likely?.id ?? ""} options={[["", t("Choose")], ...targets.map((s) => [s.id, s.title] as const)]} />}
          <ul className="ledger roll">{students.map((s) => (
            <li key={s.id} className={of(s.id) === "leave" ? "absent" : ""}><span><bdi>{s.name}</bdi><small><bdi dir="ltr" className="num">{s.number}</bdi></small></span>
              <span className="marks" role="group" aria-label={s.name}>{choices.map(([to, label]) => <button key={to} type="button" className={to} aria-pressed={of(s.id) === to} onClick={() => setChosen({ ...chosen, [s.id]: to })}>{t(label)}</button>)}</span></li>
          ))}</ul>
          {students.some((s) => of(s.id) === "leave") && <Field label={t("Reason for leaving")} name="reason" required maxLength={200} placeholder={t("Such as Finished school")} />}
          <p className="hint">{t("Anyone who joins or comes back later can be moved the same way. To change one student, use the Students page.")}</p>
        </Form>
      </>}</Loaded>
    </Opened>
  );
}

function Holidays() {
  const { t } = useLang();
  const { today } = useWhen();
  const toast = useToast();
  const list = useLoad<{ day: string; name: string }[]>("/holidays");
  const [adding, setAdding] = useState(false);
  return (
    <>
      <div className="title"><h2>{t("Holidays")}</h2><button type="button" onClick={() => setAdding(true)}>{t("Add holiday")}</button></div>
      <Loaded from={list}>{(rows) => rows.length === 0 ? <p className="quiet">{t("No holidays yet. Attendance can't be marked on a holiday.")}</p> : (
        <dl className="ledger facts">{rows.map((h) => <div key={h.day}><dt><bdi>{h.name}</bdi> <small><Day at={h.day} /></small></dt>
          <dd><button type="button" className="link" aria-label={`${t("Remove")} ${h.name} ${h.day}`} onClick={async () => {
            try { await api("DELETE", `/holidays/${h.day}`); } catch (e) { toast(t((e as Error).message)); }
            await list.reload();
          }}>{t("Remove")}</button></dd></div>)}</dl>
      )}</Loaded>
      {adding && <Dialog title={t("Add holiday")} onClose={() => setAdding(false)}>
        <Form submit={t("Save")} onSubmit={async (data) => {
          await api("POST", "/holidays", { name: data.get("name"), from: data.get("from"), to: data.get("to") || data.get("from") });
          setAdding(false);
          await list.reload();
        }}>
          <Field label={t("Name")} name="name" placeholder={t("Such as Eid or Summer holidays")} required maxLength={80} autoFocus />
          <Field label={t("First day")} name="from" type="date" defaultValue={today()} required />
          <Field label={t("Last day")} name="to" type="date" hint={t("Leave empty for a single day.")} />
        </Form>
      </Dialog>}
    </>
  );
}
