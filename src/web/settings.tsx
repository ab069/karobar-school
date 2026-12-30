import { formatDecimal } from "karobar-core/shared";
import { api, Dialog, Field, Form, Loaded, readMoney, Select, SettingsScreen, TextArea, useLang, useLoad, useToast } from "karobar-core/ui";
import { useState } from "react";
import { type Grade, type Head, headKinds, type School, type Year } from "../shared.ts";
import { Day, saveChanges, useNames, useSchool } from "./parts.tsx";

const kinds = { everyone: "Every month, every student", chosen: "Every month, only students who have it", once: "Once, only students who have it", asked: "Only in months you choose" } as const;

export function SettingsPage() {
  const school = useSchool();
  return <>
    <Loaded from={school}>{(s) => <><Years years={s.years} reload={school.reload} /><SchoolRules key={JSON.stringify(s)} school={s} reload={school.reload} /></>}</Loaded>
    <SettingsScreen />
  </>;
}

function Years({ years, reload }: { years: Year[]; reload: () => Promise<void> }) {
  const { t } = useLang();
  const [editing, setEditing] = useState<Year | "new">();
  const heads = useLoad<Head[]>("/fee-heads");
  const [head, setHead] = useState<Head | "new">();
  const [year, fee] = [editing === "new" ? undefined : editing, head === "new" ? undefined : head];
  return (
    <section className="narrow">
      <div className="title"><h2>{t("School years")}</h2><button type="button" onClick={() => setEditing("new")}>{t("Add year")}</button></div>
      <dl className="ledger facts">{years.map((y) => <div key={y.id}><dt><bdi>{y.name}</bdi><small>{t("Starts on")} <Day at={y.starts} /></small></dt>
        <dd><button type="button" className="link" onClick={() => setEditing(y)} aria-label={`${t("Edit")} ${y.name}`}>{t("Edit")}</button></dd></div>)}</dl>
      <div className="title"><h2>{t("Kinds of fees")}</h2><button type="button" onClick={() => setHead("new")}>{t("Add a fee")}</button></div>
      <Loaded from={heads}>{(all) => <dl className="ledger facts">{all.map((h) => <div key={h.id}><dt><bdi>{h.name}</bdi> {!h.active && <span className="tag">{t("Not in use")}</span>}<small>{t(kinds[h.kind])}</small></dt>
        <dd><button type="button" className="link" onClick={() => setHead(h)} aria-label={`${t("Edit")} ${h.name}`}>{t("Edit")}</button></dd></div>)}</dl>}</Loaded>
      <p className="hint">{t("The amounts are set for each class, on the Classes page.")}</p>
      {editing && <Dialog title={t(year ? "Edit year" : "Add year")} onClose={() => setEditing(undefined)}>
        <Form submit={t("Save")} onSubmit={async (data) => {
          const now = { name: data.get("name"), starts: data.get("starts") };
          if (year) await saveChanges(`/years/${year.id}`, year, now); else await api("POST", "/years", now);
          setEditing(undefined);
          await reload();
        }}>
          <Field label={t("Name")} name="name" defaultValue={year?.name} placeholder="2027-28" required maxLength={40} autoFocus />
          <Field label={t("First day")} name="starts" type="date" defaultValue={year?.starts} required hint={t("A year ends when the next one starts.")} />
        </Form>
      </Dialog>}
      {head && <Dialog title={t(fee ? "Edit fee" : "Add a fee")} onClose={() => setHead(undefined)}>
        <Form submit={t("Save")} onSubmit={async (data) => {
          const now = { name: data.get("name"), kind: data.get("kind") };
          if (fee) await saveChanges(`/fee-heads/${fee.id}`, fee, { ...now, active: data.has("active") }); else await api("POST", "/fee-heads", now);
          setHead(undefined);
          await heads.reload();
        }}>
          <Field label={t("Name")} name="name" defaultValue={fee?.name} required maxLength={60} autoFocus />
          <Select label={t("Who pays it, and when")} name="kind" defaultValue={fee?.kind} options={headKinds.map((k) => [k, t(kinds[k])] as const)} />
          {fee && <label className="check"><input type="checkbox" name="active" defaultChecked={fee.active} />{t("In use")}</label>}
        </Form>
      </Dialog>}
    </section>
  );
}

function SchoolRules({ school, reload }: { school: School; reload: () => Promise<void> }) {
  const { t } = useLang();
  const names = useNames();
  const toast = useToast();
  // In the order the form writes them, because they are compared as text.
  const [was] = useState(() => ({ ...school, grades: school.grades.map(({ name, from }) => ({ name, from })) }));
  const [grades, setGrades] = useState<(Omit<Grade, "from"> & { from: string; key: number })[]>(() => school.grades.map((g, key) => ({ ...g, from: String(g.from), key })));
  const change = (key: number, next: object) => setGrades(grades.map((g) => (g.key === key ? { ...g, ...next } : g)));
  return (
    <section className="narrow">
      <h2>{t("Fees, days off and grades")}</h2>
      <Form submit={t("Save")} onSubmit={async (data) => {
        await saveChanges("/school", was, {
          dueDay: Number(data.get("dueDay")), lateFee: readMoney(data, "lateFee"), bankDetails: data.get("bankDetails"), daysOff: data.getAll("daysOff").map(Number).toSorted((a, b) => a - b),
          grades: grades.map((g) => ({ name: g.name.trim(), from: Number(g.from) })),
        });
        await reload();
        toast(t("Saved"));
      }}>
        <Field label={t("Fees are due on this day of the month")} name="dueDay" type="number" min={1} max={28} defaultValue={school.dueDay} required dir="ltr" />
        <Field label={t("Late fee")} name="lateFee" inputMode="decimal" defaultValue={formatDecimal(school.lateFee ?? 0, 2).replaceAll(",", "")} required dir="ltr" hint={t("Added when someone presses the button on the Fees page. Use 0 for none.")} />
        <TextArea label={t("Bank account on the fee slip")} name="bankDetails" rows={2} defaultValue={school.bankDetails} maxLength={200} />
        <fieldset className="choices"><legend>{t("Weekly day off")}</legend>{[1, 2, 3, 4, 5, 6, 0].map((n) => <label key={n}><input type="checkbox" name="daysOff" value={n} defaultChecked={school.daysOff.includes(n)} />{names.weekdayNo(n)}</label>)}</fieldset>
        <fieldset className="grades"><legend>{t("Grades")}</legend>
          {grades.map((g) => <div key={g.key}><input aria-label={t("Grade")} value={g.name} maxLength={10} dir="ltr" required onChange={(e) => change(g.key, { name: e.target.value })} />
            <span>{t("from")}</span><input aria-label={t("{name} starts at percent", { name: g.name })} type="number" min={0} max={100} dir="ltr" value={g.from} required onChange={(e) => change(g.key, { from: e.target.value })} /><span>%</span>
            <button type="button" className="link" onClick={() => setGrades(grades.filter((x) => x.key !== g.key))} aria-label={`${t("Remove")} ${g.name}`}>{t("Remove")}</button></div>)}
          <button type="button" onClick={() => setGrades([...grades, { name: "", from: "", key: Math.max(0, ...grades.map((g) => g.key)) + 1 }])}>{t("Add grade")}</button>
          <p className="hint">{t("Results already locked keep the grades they had.")}</p></fieldset>
      </Form>
    </section>
  );
}
