import { can, type Me } from "karobar-core/shared";
import { Loaded, Money, useLang, useLoad, useWhen } from "karobar-core/ui";
import { useState } from "react";
import type { OfficeDay, TeachersDay } from "../shared.ts";
import { DaySheet } from "./attendance.tsx";
import { MarksPage } from "./exams.tsx";
import { Day, Opened, useNames } from "./parts.tsx";
import { ClassList } from "./students.tsx";

type Opening = { kind: "attendance" | "list"; id: string; title: string } | { kind: "marks"; examId: string; sectionId: string; subjectId: string };

export function TodayScreen({ me }: { me: Me }) {
  const { t } = useLang();
  const { today } = useWhen();
  const names = useNames();
  const [open, setOpen] = useState<Opening>();
  const back = () => setOpen(undefined);
  if (open?.kind === "attendance") return <Opened title={<bdi>{open.title}</bdi>} onBack={back}><p className="quiet">{names.weekday(today())}, <Day at={today()} /></p>
    <DaySheet sectionId={open.id} day={today()} onSaved={back} /></Opened>;
  if (open?.kind === "list") return <ClassList id={open.id} title={open.title} onBack={back} />;
  if (open?.kind === "marks") return <MarksPage me={me} examId={open.examId} sectionId={open.sectionId} subjectId={open.subjectId} onBack={back} />;
  return (
    <section>
      <div className="title"><h1>{t("Today")}</h1><p className="quiet">{names.weekday(today())}, <Day at={today()} /></p></div>
      {can(me, "fees.read") && <Office me={me} onOpen={setOpen} />}
      {can(me, "attendance.write") && <Teacher quiet={can(me, "fees.read")} onOpen={setOpen} />}
    </section>
  );
}

function Office({ me, onOpen }: { me: Me; onOpen: (open: Opening) => void }) {
  const { t } = useLang();
  const from = useLoad<OfficeDay>("/today/office", 60_000);
  return (
    <Loaded from={from}>{(d) => (
      <div className="report">
        <div><h2>{t("Collected today")}</h2><dl className="ledger facts">
          <div className="grand"><dt>{t("Total")}</dt><dd><Money value={d.collected.reduce((n, c) => n + c.amount, 0)} /></dd></div>
          {d.collected.map((c) => <div key={c.method}><dt>{t(c.method)}</dt><dd><Money value={c.amount} /></dd></div>)}</dl></div>
        <div><h2>{t("Fees that are late")}</h2><dl className="ledger facts">
          <div className="grand"><dt>{t("Late amount")}</dt><dd><Money value={d.late.amount} /></dd></div>
          <div><dt>{t("Families")}</dt><dd className="num">{d.late.families}</dd></div></dl><p><a className="link" href="#fees">{t("Open Fees")}</a></p></div>
        <div><h2>{t("Attendance not marked yet")}</h2>
          {d.off ? <p className="ledger padded">{t("No school today")}: <bdi>{t(d.off)}</bdi></p> : d.unmarked.length === 0 ? <p className="ledger padded">{t("Every section is marked.")}</p>
            : <dl className="ledger facts">{d.unmarked.map((s) => <div key={s.id}><dt><bdi>{s.title}</bdi><small>{s.teacher ? <bdi>{s.teacher}</bdi> : t("No class teacher")}</small></dt>
              {can(me, "attendance.any") && <dd><button type="button" onClick={() => onOpen({ kind: "attendance", id: s.id, title: s.title })} aria-label={`${t("Mark attendance")} ${s.title}`}>{t("Mark")}</button></dd>}</div>)}</dl>}</div>
      </div>
    )}</Loaded>
  );
}

function Teacher({ quiet, onOpen }: { quiet: boolean; onOpen: (open: Opening) => void }) {
  const { t } = useLang();
  const from = useLoad<TeachersDay>("/today/teacher");
  return (
    <Loaded from={from}>{({ sections, sheets }) => sections.length + sheets.length === 0
      ? quiet ? null : <p className="quiet">{t("Nothing for you yet. The principal chooses who teaches each section and subject on the Classes page.")}</p> : <>
        {sections.length > 0 && <><h2>{t("Your sections")}</h2><div className="cards">{sections.map((s) => (
          <article key={s.id} className="ledger padded"><header><h3><bdi>{s.title}</bdi></h3>{s.off ? <span className="tag wait"><bdi>{t(s.off)}</bdi></span> : <span className={s.marked ? "tag paid" : "tag wait"}>{t(s.marked ? "Marked" : "Not marked yet")}</span>}</header>
            <p className="quiet">{t("Students: {n}", { n: s.students })}</p>
            <div className="actions">{!s.off && <button type="button" className={s.marked ? "" : "primary"} onClick={() => onOpen({ kind: "attendance", id: s.id, title: s.title })} aria-label={`${t(s.marked ? "Correct attendance" : "Mark attendance")} ${s.title}`}>{t(s.marked ? "Correct attendance" : "Mark attendance")}</button>}
              <button type="button" onClick={() => onOpen({ kind: "list", id: s.id, title: s.title })} aria-label={`${t("Class list")} ${s.title}`}>{t("Class list")}</button></div></article>
        ))}</div></>}
        {sheets.length > 0 && <><h2>{t("Marks to enter")}</h2><div className="cards">{sheets.map((x) => (
          <article key={`${x.examId} ${x.sectionId} ${x.subjectId}`} className="ledger padded"><header><h3><bdi>{x.subject}</bdi>, <bdi>{x.section}</bdi></h3>
            <span className={x.entered >= x.students ? "tag paid" : "tag wait"}>{t("{n} of {all}", { n: x.entered, all: x.students })}</span></header><p className="quiet"><bdi>{x.exam}</bdi></p>
            <div className="actions"><button type="button" className={x.entered >= x.students ? "" : "primary"} onClick={() => onOpen({ kind: "marks", examId: x.examId, sectionId: x.sectionId, subjectId: x.subjectId })}
              aria-label={`${t("Enter marks")} ${x.subject} ${x.section}`}>{t("Enter marks")}</button></div></article>
        ))}</div></>}
      </>}</Loaded>
  );
}
