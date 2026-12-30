import { api, ApiError, Loaded, Problem, Select, useLang, useLoad, useToast, useWhen } from "karobar-core/ui";
import { useState } from "react";
import type { AttendanceMark, AttendanceMonth, AttendanceSheet, Section } from "../shared.ts";
import { Arrow, Day, moveDay, MonthPicker, SchoolHead, Tabs, useNames, usePaper } from "./parts.tsx";

export function AttendanceScreen() {
  const { t } = useLang();
  const { today } = useWhen();
  const sections = useLoad<Section[]>("/sections?closed=1");
  const [picked, setPicked] = useState("");
  const [view, setView] = useState<"day" | "month">("day");
  const [day, setDay] = useState(today);
  return (
    <section className="wide">
      <div className="title"><h1>{t("Attendance")}</h1>
        <Tabs label={t("Show")} value={view} onChange={setView} options={[["day", t("One day")], ["month", t("Whole month")]]} /></div>
      <Loaded from={sections}>{(all) => {
        const id = picked || all[0]?.id;
        if (!id) return <p className="quiet">{t("You have no section yet. The principal chooses each section's class teacher on the Classes page.")}</p>;
        return <>
          <div className="range">
            <Select label={t("Section")} value={id} onChange={(e) => setPicked(e.target.value)} options={all.map((s) => [s.id, s.active ? s.title : `${s.title} (${t("Closed")})`])} />
            {view === "day" && <div className="stepper" role="group" aria-label={t("Day")}>
              <button type="button" aria-label={t("Day before")} onClick={() => setDay(moveDay(day, -1))}><Arrow back /></button>
              <input type="date" aria-label={t("Day")} value={day} max={today()} onChange={(e) => { if (e.target.value) setDay(e.target.value); }} />
              <button type="button" aria-label={t("Day after")} disabled={day >= today()} onClick={() => setDay(moveDay(day, 1))}><Arrow /></button>
            </div>}
          </div>
          {view === "day" ? <DaySheet key={`${id} ${day}`} sectionId={id} day={day} /> : <Register key={id} sectionId={id} />}
        </>;
      }}</Loaded>
    </section>
  );
}

const away = ["absent", "late", "leave"] as const;

/** One section on one day. Everyone is present until touched, so a full class is one press. */
export function DaySheet({ sectionId, day, onSaved }: { sectionId: string; day: string; onSaved?: () => void }) {
  const path = `/attendance/${sectionId}/${day}`;
  const sheet = useLoad<AttendanceSheet>(path);
  // Kept here, because the list below starts again with what someone else saved, and has to say so.
  const [problem, setProblem] = useState<Error>();
  return <Loaded from={sheet}>{(data) => <Marking key={data.version} sheet={data} path={path} reload={sheet.reload} onSaved={onSaved} problem={problem} setProblem={setProblem} />}</Loaded>;
}

function Marking({ sheet, path, reload, onSaved, problem, setProblem }: { sheet: AttendanceSheet; path: string; reload: () => Promise<void>; onSaved: (() => void) | undefined; problem: Error | undefined; setProblem: (e: Error | undefined) => void }) {
  const { t } = useLang();
  const when = useWhen();
  const toast = useToast();
  const [changed, setChanged] = useState<Record<string, AttendanceMark>>({});
  const [busy, setBusy] = useState(false);
  const markOf = (s: AttendanceSheet["students"][number]) => changed[s.id] ?? s.mark ?? "present";
  const count = (mark: AttendanceMark) => sheet.students.filter((s) => markOf(s) === mark).length;
  const save = async () => {
    setBusy(true);
    setProblem(undefined);
    try {
      await api("PUT", path, { version: sheet.version, seen: sheet.students.length, away: sheet.students.filter((s) => markOf(s) !== "present").map((s) => ({ id: s.id, mark: markOf(s) })) });
      toast(t("Attendance saved"));
      await reload();
      onSaved?.();
    } catch (e) {
      setProblem(e as Error);
      // Someone else's marks are there now, so show those instead of what was about to replace them.
      if (e instanceof ApiError && e.status === 409) { setChanged({}); await reload(); }
    }
    setBusy(false);
  };
  if (sheet.students.length === 0) return <p className="quiet">{t("There are no students in this section")}</p>;
  return (
    <div className="marking">
      {sheet.closed && <p className="notice" role="status">{t(sheet.closed)}</p>}
      {sheet.markedBy && <p className="quiet">{t("Saved by {name}", { name: sheet.markedBy })}, <bdi dir="ltr">{when.full(sheet.markedAt!)}</bdi></p>}
      {!sheet.closed && !sheet.markedBy && <p className="quiet">{t("Everyone is present. Press only for those who are not.")}</p>}
      <ul className="ledger roll">{sheet.students.map((s) => (
        <li key={s.id} className={markOf(s)}>
          <span><bdi>{s.name}</bdi><small><bdi dir="ltr" className="num">{s.number}</bdi>{s.healthNote && <> · <bdi>{s.healthNote}</bdi></>}</small>
            {sheet.version > 0 && s.mark === null && !sheet.closed && <small><span className="tag wait">{t("Not marked yet")}</span></small>}</span>
          <span className="marks" role="group" aria-label={s.name}>{away.map((mark) => (
            <button key={mark} type="button" className={mark} aria-pressed={markOf(s) === mark} disabled={!!sheet.closed || busy}
              onClick={() => setChanged({ ...changed, [s.id]: markOf(s) === mark ? "present" : mark })}>{t(mark)}</button>
          ))}</span>
        </li>
      ))}</ul>
      <div className="save-bar">
        {problem && <Problem error={problem} />}
        <p role="status">{t("Present: {n} of {all}", { n: count("present") + count("late"), all: sheet.students.length })}
          <small>{t("Absent: {absent}. Late: {late}. On leave: {leave}.", { absent: count("absent"), late: count("late"), leave: count("leave") })}</small></p>
        {!sheet.closed && <button type="button" className="primary" disabled={busy} aria-busy={busy} onClick={save}>{t(sheet.version === 0 ? "Save attendance" : "Save changes")}</button>}
      </div>
    </div>
  );
}

const letter: Record<AttendanceMark, string> = { present: "P", absent: "A", late: "L", leave: "V" };

function Register({ sectionId }: { sectionId: string }) {
  const { t } = useLang();
  const { today } = useWhen();
  const [month, setMonth] = useState(() => today().slice(0, 7));
  const from = useLoad<AttendanceMonth>(`/attendance/${sectionId}?month=${month}`);
  const { print, paper } = usePaper();
  return (
    <>
      <div className="title"><MonthPicker month={month} onChange={setMonth} />
        <button type="button" disabled={!from.fresh || !from.data?.students.length} onClick={() => print(<RegisterPaper data={from.data!} />, "a4-wide")}>{t("Print register")}</button></div>
      <Loaded from={from}>{(data) => data.students.length === 0 ? <p className="quiet">{t("No students were in this section that month.")}</p>
        : <div className="scroll" tabIndex={0} role="region" aria-label={t("Attendance register")}><RegisterTable data={data} /></div>}</Loaded>
      {paper}
    </>
  );
}

function RegisterTable({ data }: { data: AttendanceMonth }) {
  const { t } = useLang();
  const names = useNames();
  const total = (marks: Record<string, AttendanceMark>, of: AttendanceMark[]) => Object.values(marks).filter((m) => of.includes(m)).length;
  return <>
    <table className="ledger rows register">
      <thead><tr><th>{t("Name")}</th>
        {data.days.map((d) => <th key={d.day} className={d.off ? "off" : ""} title={d.off ? t(d.off) : undefined}><span className="num">{Number(d.day.slice(8))}</span><small aria-hidden="true">{names.letter(d.day)}</small></th>)}
        <th>{t("Present")}</th><th>{t("Absent")}</th><th>{t("On leave")}</th></tr></thead>
      <tbody>{data.students.map((s) => (
        <tr key={s.id}><td><bdi>{s.name}</bdi></td>
          {data.days.map((d) => { const mark = s.marks[d.day]; return <td key={d.day} className={d.off ? "off" : mark ?? ""}>{mark ? <abbr title={t(mark)}>{letter[mark]}</abbr> : ""}</td>; })}
          <td className="num">{total(s.marks, ["present", "late"])}</td><td className="num">{total(s.marks, ["absent"])}</td><td className="num">{total(s.marks, ["leave"])}</td></tr>
      ))}</tbody>
    </table>
    <p className="hint">{t("P present, A absent, L late, V on leave. Shaded days are holidays.")}</p>
  </>;
}

function RegisterPaper({ data }: { data: AttendanceMonth }) {
  const { t } = useLang();
  const names = useNames();
  return (
    <>
      <SchoolHead><p>{t("Attendance register")}: <bdi>{data.section}</bdi>, {names.month(data.month)}. {data.teacher && <>{t("Class teacher")}: <bdi>{data.teacher}</bdi></>}</p></SchoolHead>
      <RegisterTable data={data} />
      <ul className="holidays">{data.days.filter((d) => d.off && d.off !== "Weekly day off").map((d) => <li key={d.day}><Day at={d.day} /> <bdi>{d.off}</bdi></li>)}</ul>
    </>
  );
}
