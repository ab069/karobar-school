import { can, formatDecimal, parseDecimal, type Me } from "karobar-core/shared";
import { api, ApiError, Dialog, Field, Form, Loaded, Money, newId, readMoney, Select, TextArea, useLang, useLoad, useSettled, useToast, useWhen } from "karobar-core/ui";
import { useRef, useState } from "react";
import type { Discount, FamilyRow, Head, Section, Student, StudentRow, TeachersStudent, Year } from "../shared.ts";
import { Children, FamilyAccount } from "./fees.tsx";
import { Day, Opened, saveChanges, useSchool } from "./parts.tsx";

const sexes = [["boy", "Boy"], ["girl", "Girl"]] as const;

export function StudentsScreen({ me }: { me: Me }) {
  const { t } = useLang();
  const { today } = useWhen();
  const [typed, setTyped] = useState("");
  const [section, setSection] = useState("");
  const [left, setLeft] = useState(false);
  const [open, setOpen] = useState<string>();
  const [adding, setAdding] = useState(false);
  const [account, setAccount] = useState<string>();
  const q = useSettled(typed.trim());
  const sections = useLoad<Section[]>("/sections");
  const list = useLoad<StudentRow[]>(`/students?q=${encodeURIComponent(q)}${section && `&section=${section}`}${left ? "&left=1" : ""}`);
  if (account) return <FamilyAccount id={account} me={me} onBack={() => setAccount(undefined)} />;
  return (
    <section>
      <div className="title"><h1>{t("Students")}</h1><button type="button" className="primary" onClick={() => setAdding(true)}>{t("Admit a student")}</button></div>
      <div className="filters">
        <input type="search" value={typed} onChange={(e) => setTyped(e.target.value)} aria-label={t("Find a student")} placeholder={t("Name, number, guardian or phone")} />
        <select className="short-select" aria-label={t("Section")} value={section} onChange={(e) => setSection(e.target.value)}>
          <option value="">{t("All sections")}</option>{sections.data?.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}</select>
        <label className="check"><input type="checkbox" checked={left} onChange={(e) => setLeft(e.target.checked)} />{t("Those who left")}</label>
      </div>
      <Loaded from={list}>{(rows) => rows.length === 0
        ? <p className="quiet">{q || section || left ? t("Nobody matches.") : sections.data?.length === 0 ? t("Add your classes and sections first, on the Classes page.") : t("No students yet. Admit your first student.")}</p> : <>
        <div className="scroll"><table className="ledger rows">
          <thead><tr><th>{t("Name")}</th><th>{t("Number")}</th><th>{t("Class")}</th><th>{t("Guardian")}</th><th>{t("Phone")}</th></tr></thead>
          <tbody>{rows.map((s) => (
            <tr key={s.id}><td><button type="button" className="link" onClick={() => setOpen(s.id)}><bdi>{s.name}</bdi></button></td>
              <td><bdi dir="ltr" className="num">{s.number}</bdi></td><td><bdi>{s.section ?? "–"}</bdi> {s.leftOn && <span className="tag">{t(s.leftOn > today() ? "Leaves on" : "Left")} <Day at={s.leftOn} /></span>}</td>
              <td><bdi>{s.guardian}</bdi></td><td><bdi dir="ltr" className="num">{s.phone}</bdi></td></tr>
          ))}</tbody>
        </table></div>
        {rows.length === 200 && <p className="quiet">{t("Showing the first {n}. Search to find the rest.", { n: 200 })}</p>}</>}</Loaded>
      {adding && <AdmitDialog onClose={() => setAdding(false)} onSaved={(s) => { setAdding(false); setOpen(s.id); void list.reload(); }} />}
      {open && <StudentDialog key={open} id={open} me={me} onOther={setOpen} onAccount={(id) => { setOpen(undefined); setAccount(id); }}
        onClose={() => { setOpen(undefined); void list.reload(); }} />}
    </section>
  );
}

/** Finds a family that is already here, so brothers and sisters share one account. */
export function FamilyPicker({ onPick }: { onPick: (family: FamilyRow) => void }) {
  const { t } = useLang();
  const [typed, setTyped] = useState("");
  const q = useSettled(typed.trim());
  const found = useLoad<FamilyRow[]>(`/families?q=${encodeURIComponent(q)}`);
  return (
    <div className="picker">
      <Field label={t("Is a brother or sister already here?")} type="search" value={typed} placeholder={t("Name, number, guardian or phone")} onChange={(e) => setTyped(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }} hint={t("Find the family to put them on the same account. For a new family, leave this empty.")} />
      {q !== "" && <Loaded from={found}>{(rows) => rows.length === 0 ? <p className="quiet">{t("Nobody matches.")}</p> : <>
        <ul className="matches">{rows.slice(0, 5).map((f) => <li key={f.id}><button type="button" onClick={() => onPick(f)}><bdi>{f.name}</bdi> <small><bdi dir="ltr" className="num">{f.phone}</bdi> <Children of={f.children} /></small></button></li>)}</ul>
        {rows.length > 5 && <p className="quiet">{t("Showing the first {n}. Search to find the rest.", { n: 5 })}</p>}
      </>}</Loaded>}
    </div>
  );
}

function HeadChoices({ heads, chosen }: { heads: Head[]; chosen: string[] }) {
  const { t } = useLang();
  const some = heads.filter((h) => (h.kind === "chosen" || h.kind === "once") && (h.active || chosen.includes(h.id)));
  if (some.length === 0) return null;
  return (
    <fieldset className="choices"><legend>{t("Fees besides the regular ones")}</legend>
      {some.map((h) => <label key={h.id}><input type="checkbox" name="heads" value={h.id} defaultChecked={chosen.includes(h.id)} /><bdi>{h.name}</bdi>{h.kind === "once" && <small>({t("once only")})</small>}</label>)}
    </fieldset>
  );
}

const About = ({ student }: { student?: Student }) => {
  const { t } = useLang();
  return <>
    <Field label={t("Student's name")} name="name" defaultValue={student?.name} required maxLength={120} />
    <Field label={t("Date of birth")} name="born" type="date" defaultValue={student?.born} required />
    <fieldset className="choices"><legend>{t("Boy or girl")}</legend>{sexes.map(([id, label]) => <label key={id}><input type="radio" name="sex" value={id} defaultChecked={student?.sex === id} required />{t(label)}</label>)}</fieldset>
  </>;
};
const Care = ({ student }: { student?: Student }) => {
  const { t } = useLang();
  return <>
    <TextArea label={t("Health note")} name="healthNote" rows={2} defaultValue={student?.healthNote} maxLength={500} hint={t("Only what the class teacher has to know, such as asthma or an allergy.")} />
    <TextArea label={t("Who may collect them")} name="collectors" rows={2} defaultValue={student?.collectors} maxLength={300} hint={t("Besides the guardian. Name and relation.")} />
  </>;
};

/** Everything a student's form offers a choice from. */
function useFormLists() {
  return { sections: useLoad<Section[]>("/sections"), heads: useLoad<Head[]>("/fee-heads"), school: useSchool() };
}
/** Shows a form only once its lists are here. One without them would save as if nothing had been chosen. */
function WithLists({ from, children }: { from: ReturnType<typeof useFormLists>; children: (lists: { sections: Section[]; heads: Head[]; coming: Year[] }) => React.ReactNode }) {
  const { today } = useWhen();
  return <Loaded from={from.sections}>{(sections) => <Loaded from={from.heads}>{(heads) => <Loaded from={from.school}>{(school) =>
    children({ sections, heads, coming: school.years.filter((y) => y.starts > today()) })}</Loaded>}</Loaded>}</Loaded>;
}

function AdmitDialog({ onClose, onSaved }: { onClose: () => void; onSaved: (student: Student) => void }) {
  const { t } = useLang();
  const toast = useToast();
  const { today } = useWhen();
  const lists = useFormLists();
  const ids = useRef({ student: newId(), family: newId() });
  const [family, setFamily] = useState<FamilyRow>();
  return (
    <Dialog title={t("Admit a student")} onClose={onClose}>
      <WithLists from={lists}>{({ sections, heads, coming }) => sections.length === 0 ? <p>{t("Add your classes and sections first, on the Classes page.")}</p> : (
        <Form submit={t("Admit")} onSubmit={async (data) => {
          const fields = Object.fromEntries(["name", "born", "sex", "admittedOn", "number", "sectionId", "healthNote", "collectors"].map((k) => [k, data.get(k)]));
          try {
            const student = await api<Student>("POST", "/students", {
              ...fields, id: ids.current.student, heads: data.getAll("heads"), ...(data.get("yearId") ? { yearId: data.get("yearId") } : {}),
              family: family ? { id: family.id, existing: true } : { id: ids.current.family, name: data.get("guardian"), phone: data.get("phone"), address: data.get("address") },
            });
            toast(t("Admitted with number {number}", { number: student.number }));
            onSaved(student);
          } catch (e) {
            if (e instanceof ApiError && e.code === "already_saved") ids.current = { student: newId(), family: newId() };
            throw e;
          }
        }}>
          {family ? <div className="picked"><span>{t("Family")}: <bdi>{family.name}</bdi> <small>{family.children.map((c) => c.name).join(", ")}</small></span>
            <button type="button" className="link" onClick={() => setFamily(undefined)}>{t("Another family")}</button></div> : <>
            <FamilyPicker onPick={setFamily} />
            <Field label={t("Guardian's name")} name="guardian" required maxLength={120} />
            <Field label={t("Guardian's phone")} name="phone" type="tel" maxLength={40} dir="ltr" />
            <Field label={t("Address")} name="address" maxLength={200} />
          </>}
          <hr />
          <About />
          <Select label={t("Section")} name="sectionId" required options={sections.map((s) => [s.id, s.title])} />
          {coming.length > 0 && <Select label={t("School year")} name="yearId" options={[["", t("This year")], ...coming.map((y) => [y.id, y.name] as const)]} />}
          <Field label={t("Date of admission")} name="admittedOn" type="date" defaultValue={today()} required />
          <Field label={t("Admission number")} name="number" maxLength={20} dir="ltr" hint={t("Leave empty for the next number.")} />
          <HeadChoices heads={heads} chosen={heads.filter((h) => h.kind === "once" && h.active).map((h) => h.id)} />
          <Care />
        </Form>
      )}</WithLists>
    </Dialog>
  );
}

function StudentDialog({ id, me, onClose, onOther, onAccount }: { id: string; me: Me; onClose: () => void; onOther: (id: string) => void; onAccount: (family: string) => void }) {
  const { t } = useLang();
  const { today } = useWhen();
  const student = useLoad<Student>(`/students/${id}`);
  const heads = useLoad<Head[]>("/fee-heads");
  const [doing, setDoing] = useState<"edit" | "leave" | "discount" | "return">();
  const done = () => { setDoing(undefined); void student.reload(); };
  const Fact = ({ label, children }: { label: string; children: React.ReactNode }) => <div><dt>{label}</dt><dd>{children}</dd></div>;
  return (
    <Dialog title={student.data?.name ?? t("Student")} onClose={onClose}>
      <Loaded from={student}>{(s) => <>
        {s.leftOn && <p className="notice">{t(s.leftOn > today() ? "Leaves on" : "Left on")} <Day at={s.leftOn} />. <bdi>{s.leftReason}</bdi></p>}
        {s.healthNote && <p className="notice"><strong>{t("Health note")}:</strong> <bdi>{s.healthNote}</bdi></p>}
        <div className="actions">
          <button type="button" className="primary" onClick={() => onAccount(s.familyId)}>{t("Fees")}</button>
          <button type="button" onClick={() => setDoing("edit")}>{t("Edit")}</button>
          {can(me, "discounts.write") && <button type="button" onClick={() => setDoing("discount")}>{t("Discount")}</button>}
          {s.leftOn ? <button type="button" onClick={() => setDoing("return")}>{t("Came back")}</button> : <button type="button" onClick={() => setDoing("leave")}>{t("Left the school")}</button>}
        </div>
        <dl className="ledger facts">
          <Fact label={t("Admission number")}><bdi dir="ltr" className="num">{s.number}</bdi></Fact>
          <Fact label={t("Class")}><bdi>{s.section ?? "–"}</bdi></Fact>
          <Fact label={t("Guardian")}><bdi>{s.guardian}</bdi></Fact>
          <Fact label={t("Phone")}><bdi dir="ltr" className="num">{s.phone || "–"}</bdi></Fact>
          {s.address && <Fact label={t("Address")}><bdi>{s.address}</bdi></Fact>}
          <Fact label={t("Date of birth")}><Day at={s.born} /></Fact>
          <Fact label={t("Date of admission")}><Day at={s.admittedOn} /></Fact>
          {s.collectors && <Fact label={t("Who may collect them")}><bdi>{s.collectors}</bdi></Fact>}
          {s.heads.length > 0 && <Fact label={t("Fees besides the regular ones")}><bdi>{heads.data?.filter((h) => s.heads.includes(h.id)).map((h) => h.name).join(", ")}</bdi></Fact>}
          {s.discount && <Fact label={t("Discount")}><DiscountText discount={s.discount} /><small><bdi>{s.discount.reason}</bdi></small></Fact>}
        </dl>
        {s.family.length > 0 && <><h3>{t("Brothers and sisters")}</h3><ul className="matches">{s.family.map((f) => (
          <li key={f.id}><button type="button" onClick={() => onOther(f.id)}><bdi>{f.name}</bdi> <small><bdi>{f.section}</bdi></small></button></li>))}</ul></>}
        <h3>{t("Classes so far")}</h3>
        <dl className="ledger facts">{s.history.map((h) => <Fact key={h.year} label={h.year}><bdi>{h.section}</bdi></Fact>)}</dl>
        {doing === "edit" && <EditDialog student={s} onClose={() => setDoing(undefined)} onSaved={done} />}
        {doing === "leave" && <LeaveDialog student={s} onClose={() => setDoing(undefined)} onSaved={done} />}
        {doing === "discount" && <DiscountDialog student={s} onClose={() => setDoing(undefined)} onSaved={done} />}
        {doing === "return" && <Dialog title={t("Came back")} onClose={() => setDoing(undefined)}>
          <p>{t("{name} will be studying again, in {section}.", { name: s.name, section: s.section ?? "–" })}</p>
          <Form submit={t("Came back")} onSubmit={async () => { await api("POST", `/students/${s.id}/return`); done(); }}>{null}</Form></Dialog>}
      </>}</Loaded>
    </Dialog>
  );
}

export function DiscountText({ discount: d }: { discount: Discount }) {
  return d.kind === "percent" ? <bdi dir="ltr" className="num">{formatDecimal(d.value, 3)}%</bdi> : <Money value={d.value} />;
}

function EditDialog({ student, onClose, onSaved }: { student: Student; onClose: () => void; onSaved: () => void }) {
  const { t } = useLang();
  const lists = useFormLists();
  const [was] = useState(student);
  const [family, setFamily] = useState<FamilyRow>();
  const [moving, setMoving] = useState(false);
  return (
    <Dialog title={t("Edit student")} onClose={onClose}>
      <WithLists from={lists}>{({ sections, heads }) => <Form submit={t("Save")} onSubmit={async (data) => {
        await saveChanges(`/students/${was.id}`, { ...was, heads: was.heads.toSorted() }, {
          ...Object.fromEntries(["name", "born", "sex", "admittedOn", "number", "sectionId", "healthNote", "collectors"].map((k) => [k, data.get(k)])),
          familyId: family?.id ?? was.familyId, heads: (data.getAll("heads") as string[]).toSorted(),
        });
        onSaved();
      }}>
        <About student={was} />
        <Select label={t("Section")} name="sectionId" defaultValue={was.sectionId ?? ""} hint={t("Changes the class for this school year.")}
          options={[...(sections.some((s) => s.id === was.sectionId) ? [] : [[was.sectionId ?? "", was.section ?? "–"] as const]), ...sections.map((s) => [s.id, s.title] as const)]} />
        <Field label={t("Admission number")} name="number" defaultValue={was.number} required maxLength={20} dir="ltr" />
        <Field label={t("Date of admission")} name="admittedOn" type="date" defaultValue={was.admittedOn} required />
        <HeadChoices heads={heads} chosen={was.heads} />
        <Care student={was} />
        <div className="picked"><span>{t("Family")}: <bdi>{family?.name ?? was.guardian}</bdi></span><button type="button" className="link" onClick={() => setMoving(!moving)}>{t("Another family")}</button></div>
        {moving && <><FamilyPicker onPick={(f) => { setFamily(f); setMoving(false); }} /><p className="hint">{t("Fees already made stay with the family they were made for.")}</p></>}
      </Form>}</WithLists>
    </Dialog>
  );
}

function LeaveDialog({ student, onClose, onSaved }: { student: Student; onClose: () => void; onSaved: () => void }) {
  const { t } = useLang();
  const { today } = useWhen();
  return (
    <Dialog title={t("Left the school")} onClose={onClose}>
      <Form submit={t("Save")} onSubmit={async (data) => { await api("POST", `/students/${student.id}/leave`, { leftOn: data.get("leftOn"), reason: data.get("reason") }); onSaved(); }}>
        <Field label={t("Last day at school")} name="leftOn" type="date" defaultValue={today()} min={student.admittedOn} required />
        <Field label={t("Reason")} name="reason" required maxLength={200} autoFocus />
        <p className="hint">{t("No more fees are made after this day. What the family still owes stays on their account.")}</p>
      </Form>
    </Dialog>
  );
}

function DiscountDialog({ student, onClose, onSaved }: { student: Student; onClose: () => void; onSaved: () => void }) {
  const { t } = useLang();
  const [kind, setKind] = useState(student.discount?.kind ?? "percent");
  const save = async (discount: Discount | null) => { await api("PUT", `/students/${student.id}/discount`, { discount }); onSaved(); };
  return (
    <Dialog title={t("Discount")} onClose={onClose}>
      <p>{t("Taken off the regular fee every month, from the next fees you create. Admission, exam and transport fees stay as they are.")}</p>
      <Form submit={t("Save")} onSubmit={async (data) => {
        const percent = parseDecimal(String(data.get("value")), 3);
        if (kind === "percent" && percent === null) throw new Error("Enter a percent like 25");
        await save({ kind, value: kind === "percent" ? percent! : readMoney(data, "value"), reason: String(data.get("reason")).trim() });
      }}>
        <fieldset className="choices"><legend>{t("How much")}</legend>
          <label><input type="radio" name="kind" checked={kind === "percent"} onChange={() => setKind("percent")} />{t("Percent")}</label>
          <label><input type="radio" name="kind" checked={kind === "rupees"} onChange={() => setKind("rupees")} />{t("Rupees a month")}</label></fieldset>
        <Field key={kind} label={t(kind === "percent" ? "Percent" : "Amount")} name="value" inputMode="decimal" dir="ltr" required autoFocus
          defaultValue={student.discount?.kind === kind ? formatDecimal(student.discount.value, kind === "percent" ? 3 : 2).replaceAll(",", "") : undefined} />
        <Field label={t("Reason")} name="reason" list="discount-reasons" defaultValue={student.discount?.reason} required maxLength={200} />
        <datalist id="discount-reasons"><option value={t("Brother or sister at school")} /><option value={t("Scholarship")} /><option value={t("Staff child")} /></datalist>
      </Form>
      {student.discount && <Form submit={t("Take the discount away")} className="quiet-form" onSubmit={() => save(null)}>{null}</Form>}
    </Dialog>
  );
}

/** What a class teacher may see: how to reach the family, and what to look out for. */
export function ClassList({ id, title, onBack }: { id: string; title: string; onBack: () => void }) {
  const { t } = useLang();
  const list = useLoad<TeachersStudent[]>(`/sections/${id}/students`);
  return (
    <Opened title={<bdi>{title}</bdi>} onBack={onBack}>
      <Loaded from={list}>{(rows) => rows.length === 0 ? <p className="quiet">{t("There are no students in this section")}</p> : (
        <div className="scroll" tabIndex={0} role="region" aria-label={t("Students")}><table className="ledger rows">
          <thead><tr><th>{t("Name")}</th><th>{t("Number")}</th><th>{t("Guardian")}</th><th>{t("Phone")}</th><th>{t("Health note")}</th><th>{t("Who may collect them")}</th></tr></thead>
          <tbody>{rows.map((s) => <tr key={s.id}><td><bdi>{s.name}</bdi></td><td><bdi dir="ltr" className="num">{s.number}</bdi></td><td><bdi>{s.guardian}</bdi></td>
            <td><bdi dir="ltr" className="num">{s.phone}</bdi></td><td><bdi>{s.healthNote}</bdi></td><td><bdi>{s.collectors}</bdi></td></tr>)}</tbody>
        </table></div>
      )}</Loaded>
    </Opened>
  );
}
