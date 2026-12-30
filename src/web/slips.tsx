import { Loaded, Money, Select, useLang, useLoad, useWhen } from "karobar-core/ui";
import { Fragment, useState } from "react";
import type { School, Section, Slip } from "../shared.ts";
import { Day, MonthPicker, SchoolHead, useNames, usePaper, useSchool } from "./parts.tsx";

const copies = ["Bank copy", "School copy", "Parent copy"];

/** One page for each family: three copies side by side, to tear apart. */
export function SlipPages({ slips, bankDetails }: { slips: Slip[]; bankDetails: string }) {
  // A big family's slip is set smaller, so it stays on one page.
  const long = (s: Slip) => s.lines.length + s.children.length > 7;
  return <>{slips.map((slip) => <div key={slip.familyId} className={long(slip) ? "slip-page long" : "slip-page"}>{copies.map((copy) => <SlipCopy key={copy} slip={slip} copy={copy} bankDetails={bankDetails} />)}</div>)}</>;
}

function SlipCopy({ slip, copy, bankDetails }: { slip: Slip; copy: string; bankDetails: string }) {
  const { t } = useLang();
  const names = useNames();
  const { full } = useWhen();
  const pupils = [...new Set(slip.lines.map((l) => l.student))];
  const klass = (name: string) => { const c = slip.children.find((x) => x.name === name); return c && <><bdi>{c.section}</bdi> <bdi dir="ltr" className="num">({c.number})</bdi></>; };
  return (
    <article className="slip">
      <SchoolHead><p className="kind">{t("Fee slip")} · {t(copy)}</p></SchoolHead>
      <dl className="who-is">
        <div><dt>{t("Month")}</dt><dd>{names.month(slip.month)}</dd></div>
        <div><dt>{t("Pay by")}</dt><dd><Day at={slip.due} /></dd></div>
        {slip.numbers.length > 0 && <div><dt>{t("Bill")}</dt><dd><bdi dir="ltr" className="num">{slip.numbers.map((n) => `#${n}`).join(", ")}</bdi></dd></div>}
        <div><dt>{t("Guardian")}</dt><dd><bdi>{slip.guardian}</bdi></dd></div>
        {slip.children.filter((c) => !pupils.includes(c.name)).map((c) => <div key={c.number}><dt><bdi>{c.name}</bdi></dt><dd>{klass(c.name)}</dd></div>)}
      </dl>
      <table><tbody>
        {pupils.map((name) => <Fragment key={name}><tr className="pupil"><td><bdi>{name}</bdi></td><td>{klass(name)}</td></tr>
          {slip.lines.filter((l) => l.student === name).map((l, i) => <tr key={i}><td><bdi>{l.head}</bdi>{l.discount > 0 && <small>{t("Discount")} <Money value={-l.discount} /></small>}</td>
            <td><Money value={l.gross - l.discount} /></td></tr>)}</Fragment>)}
        {slip.other !== 0 && <tr><td>{t(slip.other > 0 ? "Late fee and other" : "Refunded")}</td><td><Money value={slip.other} /></td></tr>}
        {slip.earlier > 0 && <tr><td>{t("Owed from earlier months")}</td><td><Money value={slip.earlier} /></td></tr>}
        {slip.paid > 0 && <tr><td>{t("Already paid")}</td><td><Money value={-slip.paid} /></td></tr>}
      </tbody><tfoot><tr><td>{t("To pay")}</td><td><Money value={slip.total} /></td></tr></tfoot></table>
      {slip.lateFee > 0 && slip.total > 0 && <p>{t("Late fee after the date above:")} <Money value={slip.lateFee} /></p>}
      {bankDetails && <p><bdi>{bankDetails}</bdi></p>}
      <div className="signatures"><p>{t("Received by")}</p><p>{t("Date")}</p></div>
      <p className="printed"><bdi dir="ltr">{full(new Date().toISOString())}</bdi></p>
    </article>
  );
}

export function SlipsPanel() {
  const { t } = useLang();
  const { today } = useWhen();
  const sections = useLoad<Section[]>("/sections");
  const school = useSchool();
  const [month, setMonth] = useState(() => today().slice(0, 7));
  const [picked, setPicked] = useState("");
  const section = picked || sections.data?.[0]?.id;
  return (
    <div className="panel">
      <div className="range"><MonthPicker month={month} onChange={setMonth} />
        {sections.data && sections.data.length > 0 && <Select label={t("Section")} value={section} onChange={(e) => setPicked(e.target.value)} options={[...sections.data.map((s) => [s.id, s.title] as const), ["all", t("Whole school")]]} />}</div>
      {section && school.data ? <SectionSlips month={month} section={section} school={school.data} /> : sections.data?.length === 0 && <p className="quiet">{t("Add your classes and sections first, on the Classes page.")}</p>}
    </div>
  );
}

function SectionSlips({ month, section, school }: { month: string; section: string; school: School }) {
  const { t } = useLang();
  const slips = useLoad<Slip[]>(`/slips?month=${month}&${section === "all" ? "all=1" : `section=${section}`}`);
  const { print, paper } = usePaper();
  return (
    <>
      <Loaded from={slips}>{(all) => {
        const own = all.filter((s) => s.printedWith === null);
        return all.length === 0 ? <p className="quiet">{t("Nobody here has anything to pay for this month. Create the month's fees first.")}</p> : <>
        <div className="title"><p>{t("One page for each family with three copies. Brothers and sisters are on one slip, printed with the eldest's section.")}</p>
          <button type="button" className="primary" disabled={!slips.fresh || own.length === 0} onClick={() => print(<SlipPages slips={own} bankDetails={school.bankDetails ?? ""} />, "a4-wide")}>{t("Print slips ({n})", { n: own.length })}</button></div>
        <div className="scroll" tabIndex={0} role="region" aria-label={t("Print slips")}><table className="ledger rows">
          <thead><tr><th>{t("Guardian")}</th><th>{t("Children")}</th><th className="end">{t("To pay")}</th></tr></thead>
          <tbody>{all.map((s) => <tr key={s.familyId}><td><bdi>{s.guardian}</bdi></td><td><bdi>{s.children.map((c) => c.name).join(", ")}</bdi>{s.printedWith && <small>{t("Printed with {section}", { section: s.printedWith })}</small>}</td><td className="end"><Money value={s.total} /></td></tr>)}</tbody>
        </table></div></>;
      }}</Loaded>
      {paper}
    </>
  );
}
