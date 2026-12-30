import { can, formatDecimal, parseDecimal, type Me, type Shift } from "karobar-core/shared";
import {
  api, ApiError, Dialog, Field, Form, Loaded, Money, newId, PaidBy, readMoney, useLang, useLoad, useMoney, usePrinter, useSettings, useSettled, useToast, useWhen, type TicketRow,
} from "karobar-core/ui";
import { useRef, useState } from "react";
import { type Defaulter, type Due, type Entry, type Family, type FamilyRow, type FeePlan, type Head, type LatePlan, overdue, paymentCover, type Section, settle, type Slip } from "../shared.ts";
import { Day, day, MonthPicker, Opened, Tabs, Ticket, useCopy, useNames, usePaper, useSchool } from "./parts.tsx";
import { SlipPages, SlipsPanel } from "./slips.tsx";

const views = [["pay", "Take a payment"], ["owes", "Who is late"], ["create", "Create fees"], ["slips", "Print slips"], ["late", "Late fee"]] as const;
type View = (typeof views)[number][0];

export function FeesScreen({ me }: { me: Me }) {
  const { t } = useLang();
  const [view, setView] = useState<View>("pay");
  const [family, setFamily] = useState<string>();
  if (family) return <FamilyAccount id={family} me={me} onBack={() => setFamily(undefined)} />;
  return (
    <section>
      <h1>{t("Fees")}</h1>
      <Tabs label={t("Show")} value={view} onChange={setView} options={views.map(([id, label]) => [id, t(label)] as const)} />
      {view === "pay" && <FindFamily onOpen={setFamily} />}
      {view === "owes" && <LateFamilies onOpen={setFamily} />}
      {view === "create" && <CreateFees />}
      {view === "slips" && <SlipsPanel />}
      {view === "late" && <LateFees />}
    </section>
  );
}

function Balance({ value }: { value: number }) {
  const { t } = useLang();
  return value < 0 ? <><Money value={-value} /> <span className="tag paid">{t("Paid ahead")}</span></> : value === 0 ? <span className="quiet">{t("Nothing owed")}</span> : <Money value={value} />;
}

function FindFamily({ onOpen }: { onOpen: (id: string) => void }) {
  const { t } = useLang();
  const [typed, setTyped] = useState("");
  const q = useSettled(typed.trim());
  const found = useLoad<FamilyRow[]>(`/families?q=${encodeURIComponent(q)}`);
  return <>
    <input className="search" type="search" autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} aria-label={t("Find a family")} placeholder={t("Name, number, guardian or phone")}
      onKeyDown={(e) => { if (e.key === "Enter" && found.fresh && q === typed.trim() && found.data?.length === 1) onOpen(found.data[0]!.id); }} />
    <Loaded from={found}>{(rows) => rows.length === 0 ? <p className="quiet">{t(q ? "Nobody matches." : "No families yet. They are added when you admit a student.")}</p> : <>
      <div className="scroll"><table className="ledger rows">
        <thead><tr><th>{t("Guardian")}</th><th className="end">{t("Owes")}</th><th>{t("Children")}</th><th>{t("Phone")}</th></tr></thead>
        <tbody>{rows.slice(0, 30).map((f) => (
          <tr key={f.id}><td><button type="button" className="link" onClick={() => onOpen(f.id)}><bdi>{f.name}</bdi></button></td><td className="end"><Balance value={f.balance} /></td><td><Children of={f.children} /></td>
            <td><bdi dir="ltr" className="num">{f.phone}</bdi></td></tr>
        ))}</tbody>
      </table></div>
      {rows.length > 30 && <p className="quiet">{t("Showing the first {n}. Search to find the rest.", { n: 30 })}</p>}
    </>}</Loaded>
  </>;
}
export const Children = ({ of }: { of: FamilyRow["children"] }) => <>{of.map((c, i) => <span key={c.id}>{i > 0 && ", "}<bdi>{c.name}</bdi>{c.section && !c.left && <small> <bdi>{c.section}</bdi></small>}</span>)}</>;

// ---- One family's account

export function FamilyAccount({ id, me, onBack }: { id: string; me: Me; onBack: () => void }) {
  const { t } = useLang();
  const { today } = useWhen();
  const family = useLoad<Family>(`/families/${id}`);
  const school = useSchool();
  const names = useNames();
  const toast = useToast();
  const { print, paper } = usePaper();
  const [doing, setDoing] = useState<"pay" | "adjust" | "back" | "edit">();
  const [receipt, setReceipt] = useState<string>();
  const close = () => { setDoing(undefined); void family.reload(); };
  const slip = async (month: string) => {
    try {
      const slips = await api<Slip[]>("GET", `/slips?month=${month}&family=${id}`);
      if (slips.length === 0) toast(t("There is nothing to pay for this month"));
      else print(<SlipPages slips={slips} bankDetails={school.data?.bankDetails ?? ""} />, "a4-wide");
    } catch (e) { toast(t((e as Error).message)); }
  };
  return (
    <Opened title={<bdi>{family.data?.name ?? t("Family")}</bdi>} onBack={onBack}>
      <Loaded from={family}>{(f) => {
        const { dues, advance } = settle(f.entries);
        const late = new Set(overdue(dues, today()).map((d) => `${d.month} ${d.kind}`));
        const newest = dues.at(-1)?.month;
        return <>
          <div className="account">
            <div className="ledger total">
              <p className="due"><span>{t(f.balance < 0 ? "Paid ahead" : "To pay")}</span> <Money value={Math.abs(f.balance)} /></p>
              <div className="actions">
                <button type="button" className="pay" onClick={() => setDoing("pay")}>{t("Take payment")}</button>
                {newest && <button type="button" onClick={() => slip(newest)}>{t("Print slip")}</button>}
              </div>
            </div>
            <div className="about">
              <p><Children of={f.children} /></p>
              {f.phone && <p><bdi dir="ltr" className="num">{f.phone}</bdi></p>}
              {f.address && <p><bdi>{f.address}</bdi></p>}
              {f.note && <p className="quiet"><bdi>{f.note}</bdi></p>}
              <div className="actions"><button type="button" onClick={() => setDoing("edit")}>{t("Edit family")}</button>
                {can(me, "customers.manage") && <button type="button" onClick={() => setDoing("adjust")}>{t("Correct balance")}</button>}
                {can(me, "customers.manage") && advance > 0 && <button type="button" onClick={() => setDoing("back")}>{t("Pay back their advance")}</button>}</div>
            </div>
          </div>
          <div className="report">
            <div><h2>{t("Months")}</h2>
              {dues.length === 0 ? <p className="quiet">{t("No fees yet. Create a month's fees on the Fees page.")}</p>
                : <div className="ledger months">{dues.toReversed().map((d) => <MonthRow key={`${d.month} ${d.kind}`} due={d} late={late.has(`${d.month} ${d.kind}`)} family={f} onSlip={d.kind === "fees" ? () => slip(d.month) : undefined} name={names.month(d.month)} />)}</div>}</div>
            <div><h2>{t("Payments and bills")}</h2>
              {f.entries.length > 0 && <dl className="ledger facts">{f.entries.toReversed().map((e) => <EntryRow key={e.id} entry={e} onReceipt={() => setReceipt(e.id)} />)}</dl>}</div>
          </div>
          {(doing === "pay" || doing === "adjust" || doing === "back") && <MoneyDialog family={f} way={doing} onClose={close} onDone={(paid) => { close(); if (doing === "pay") setReceipt(paid); }} />}
          {doing === "edit" && <FamilyDialog family={f} onClose={() => setDoing(undefined)} onSaved={close} />}
          {receipt && f.entries.some((e) => e.id === receipt) && <ReceiptDialog family={f} id={receipt} print={print} onClose={() => setReceipt(undefined)} />}
        </>;
      }}</Loaded>
      {paper}
    </Opened>
  );
}

function MonthRow({ due, late, family, name, onSlip }: { due: Due; late: boolean; family: Family; name: string; onSlip: (() => void) | undefined }) {
  const { t } = useLang();
  const charges = due.kind === "fees" ? family.charges.filter((c) => c.month === due.month) : [];
  const listed = charges.reduce((n, c) => n + c.gross - c.discount, 0);
  return (
    <details open={due.open > 0}>
      <summary><span>{due.kind === "fees" ? name : <>{t("Other")}, {name}</>}</span>
        <span>{due.open === 0 ? <span className="tag paid">{t("Paid")}</span> : <>{late && <span className="tag">{t("Late")}</span>} <Money value={due.open} /></>}</span></summary>
      <dl>
        {charges.map((c, i) => <div key={i}><dt><bdi>{c.student}</bdi>: <bdi>{c.head}</bdi>{c.discount > 0 && <small>{t("Discount")} <Money value={-c.discount} /> <bdi>{c.reason}</bdi></small>}</dt><dd><Money value={c.gross - c.discount} /></dd></div>)}
        {due.charged !== listed && charges.length > 0 && <div><dt>{t(due.charged > listed ? "Late fee and other" : "Refunded")}</dt><dd><Money value={due.charged - listed} /></dd></div>}
        {due.paid > 0 && <div><dt>{t("Paid")}</dt><dd><Money value={-due.paid} /></dd></div>}
        {onSlip && <div><dt /><dd><button type="button" className="link" onClick={onSlip} aria-label={`${t("Print slip")} ${name}`}>{t("Print slip")}</button></dd></div>}
      </dl>
    </details>
  );
}

function EntryRow({ entry: e, onReceipt }: { entry: Entry; onReceipt: () => void }) {
  const { t } = useLang();
  const when = useWhen();
  const what = e.method === "adjust" ? "Correction" : e.method !== null ? (e.amount > 0 ? "Advance paid back" : "Payment") : e.amount < 0 ? "Refund" : "Fees";
  return (
    <div><dt>{t(what)} {e.number !== null && <bdi dir="ltr" className="num">#{e.number}</bdi>} {e.method && e.method !== "adjust" && <>({t(e.method)})</>}
      <small><bdi dir="ltr">{when.full(e.at)}</bdi>, <bdi>{e.staffName}</bdi>{e.note && <>. <bdi>{e.note}</bdi></>}</small></dt>
      <dd>{e.method && e.method !== "adjust" && e.amount < 0 ? <button type="button" className="link" onClick={onReceipt} aria-label={`${t("Receipt")} ${e.number ?? ""}`}><Money value={e.amount} /></button> : <Money value={e.amount} />}</dd></div>
  );
}

/** Says which months an amount will settle while it is being typed, with the same rule the server uses. */
function MoneyDialog({ family, way, onClose, onDone }: { family: Family; way: "pay" | "adjust" | "back"; onClose: () => void; onDone: (id: string) => void }) {
  const { t } = useLang();
  const toast = useToast();
  const money = useMoney();
  const names = useNames();
  const id = useRef(newId());
  const [typed, setTyped] = useState("");
  const shift = useLoad<{ shift: Shift | null }>("/shift");
  const amount = parseDecimal(typed, 2) ?? 0;
  const after = way === "pay" && amount > 0 ? paymentCover([...family.entries, { id: "new", kind: "payment", month: "", amount: -amount }], "new") : undefined;
  return (
    <Dialog title={t(way === "pay" ? "Take payment" : way === "adjust" ? "Correct balance" : "Pay back their advance")} onClose={onClose}>
      <p className="due"><span>{t(family.balance < 0 ? "Paid ahead" : "To pay")}</span> <Money value={Math.abs(family.balance)} /></p>
      {way !== "adjust" && shift.data?.shift === null && <p className="notice">{t("Your drawer is closed, so you can't take cash.")} <a className="link" href="#drawer">{t("Open the drawer")}</a></p>}
      <Form submit={t(way === "pay" ? "Take payment" : "Save")} className={way === "pay" ? "paying" : ""} onSubmit={async (data) => {
        const n = readMoney(data, "amount");
        if (n <= 0) throw new Error("Enter an amount like 1250 or 1250.50");
        const less = way === "pay" || (way === "adjust" && data.get("way") === "less");
        try {
          await api("POST", `/families/${family.id}/payments`, { id: id.current, method: way === "adjust" ? "adjust" : data.get("method"), amount: less ? n : -n, note: data.get("note") });
        } catch (e) {
          if (e instanceof ApiError && e.code === "already_saved") id.current = newId();
          throw e;
        }
        toast(t("Saved {amount}", { amount: money(n) }));
        onDone(id.current);
      }}>
        {way === "adjust" && <fieldset className="choices"><legend>{t("What is wrong")}</legend>
          <label><input type="radio" name="way" value="more" defaultChecked />{t("They owe more")}</label><label><input type="radio" name="way" value="less" />{t("They owe less")}</label></fieldset>}
        <Field label={t("Amount")} name="amount" inputMode="decimal" required autoFocus dir="ltr" value={typed} onChange={(e) => setTyped(e.target.value)} />
        {way === "pay" && family.balance > 0 && <button type="button" className="link" onClick={() => setTyped(formatDecimal(family.balance, 2).replaceAll(",", ""))}>{t("All of it: {amount}", { amount: money(family.balance) })}</button>}
        {after && <div className="covers" role="status">
          {after.covers.map((c) => <p key={`${c.month} ${c.kind}`}><span>{c.kind === "other" && <>{t("Other")}, </>}{names.month(c.month)}</span>
            <span><Money value={c.paid} /> {c.open > 0 ? <small>{t("{amount} still open", { amount: money(c.open) })}</small> : <span className="tag paid">{t("Paid")}</span>}</span></p>)}
          {after.balance < 0 && <p><span>{t("In advance")}</span><Money value={-after.balance} /></p>}</div>}
        {way !== "adjust" && <PaidBy methods={["cash", "bank", "wallet", "card"]} />}
        <Field label={t(way === "adjust" ? "Reason" : "Note")} name="note" required={way === "adjust"} maxLength={200} hint={way === "pay" ? t("Such as the bank slip number.") : undefined} />
      </Form>
    </Dialog>
  );
}

function ReceiptDialog({ family, id, print, onClose }: { family: Family; id: string; print: ReturnType<typeof usePaper>["print"]; onClose: () => void }) {
  const { t } = useLang();
  const { settings } = useSettings();
  const money = useMoney();
  const names = useNames();
  const when = useWhen();
  const toast = useToast();
  const printer = usePrinter();
  const entry = family.entries.find((e) => e.id === id)!;
  const { covers, balance } = paymentCover(family.entries, id);
  const rows: TicketRow[] = [
    { center: settings.shopName, big: true }, ...[settings.address, settings.phone].filter(Boolean).map((center) => ({ center })),
    { center: t("Fee receipt"), bold: true }, { start: `#${entry.number ?? ""}`, end: when.full(entry.at) },
    { start: family.name, bold: true }, { start: family.children.filter((c) => !c.left).map((c) => `${c.name}${c.section ? ` (${c.section})` : ""}`).join(", ") }, "rule",
    ...covers.map((c) => ({ start: `${c.kind === "other" ? `${t("Other")}, ` : ""}${names.month(c.month)}${c.open > 0 ? ` (${t("part")})` : ""}`, end: money(c.paid) })),
    ...(balance < 0 ? [{ start: t("In advance"), end: money(-balance) }] : []),
    "rule", { start: t("Received"), end: money(-entry.amount), big: true }, { start: t("Paying by"), end: t(entry.method!) },
    ...(balance > 0 ? [{ start: t("Still to pay"), end: money(balance), bold: true }] : []), ...(entry.note ? [{ start: entry.note }] : []),
    "rule", { center: t("Received by {name}", { name: entry.staffName }) }, ...(settings.receiptFooter ? [{ center: settings.receiptFooter }] : []),
  ];
  return (
    <Dialog title={t("Fee receipt")} onClose={onClose}>
      <Ticket rows={rows} />
      <button type="button" className="primary" autoFocus onClick={() => (printer.ready ? printer.print(rows).catch((e: Error) => toast(t(e.message))) : print(<Ticket rows={rows} />, "receipt"))}>{t("Print receipt")}</button>
    </Dialog>
  );
}

function FamilyDialog({ family: was, onClose, onSaved }: { family: Family; onClose: () => void; onSaved: () => void }) {
  const { t } = useLang();
  return (
    <Dialog title={t("Edit family")} onClose={onClose}>
      <Form submit={t("Save")} onSubmit={async (data) => {
        const changes = Object.fromEntries((["name", "phone", "address", "note"] as const).filter((k) => data.get(k) !== was[k]).map((k) => [k, data.get(k)]));
        if (Object.keys(changes).length > 0) await api("PATCH", `/families/${was.id}`, changes);
        onSaved();
      }}>
        <Field label={t("Guardian's name")} name="name" defaultValue={was.name} required maxLength={120} autoFocus />
        <Field label={t("Guardian's phone")} name="phone" type="tel" defaultValue={was.phone} maxLength={40} dir="ltr" />
        <Field label={t("Address")} name="address" defaultValue={was.address} maxLength={200} />
        <Field label={t("Note")} name="note" defaultValue={was.note} maxLength={500} />
      </Form>
    </Dialog>
  );
}

// ---- Who is late

function LateFamilies({ onOpen }: { onOpen: (id: string) => void }) {
  const { t } = useLang();
  const names = useNames();
  const money = useMoney();
  const copy = useCopy();
  const { settings } = useSettings();
  const [classId, setClassId] = useState("");
  const late = useLoad<Defaulter[]>("/defaulters");
  const sections = useLoad<Section[]>("/sections");
  const classes = [...new Map(sections.data?.map((s) => [s.classId, s.className]))];
  return (
    <Loaded from={late}>{(all) => {
      if (all.length === 0) return <p className="quiet">{t("Nobody is late.")}</p>;
      const rows = all.filter((d) => !classId || d.children.some((c) => c.classId === classId && !c.left));
      const months = (d: Defaulter) => d.months.map(names.month).join(", ");
      return <>
        <div className="title"><p className="due"><span>{t("Late families: {n}", { n: rows.length })}</span> <Money value={rows.reduce((n, d) => n + d.amount, 0)} /></p>
          <select className="short-select" aria-label={t("Class")} value={classId} onChange={(e) => setClassId(e.target.value)}><option value="">{t("All classes")}</option>{classes.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></div>
        <div className="scroll"><table className="ledger rows">
          <thead><tr><th>{t("Guardian")}</th><th>{t("Children")}</th><th>{t("Phone")}</th><th>{t("Months")}</th><th className="end">{t("Late amount")}</th><th>{t("Reminder")}</th></tr></thead>
          <tbody>{rows.map((d) => (
            <tr key={d.id}><td><button type="button" className="link" onClick={() => onOpen(d.id)}><bdi>{d.name}</bdi></button></td><td><Children of={d.children} /></td><td><bdi dir="ltr" className="num">{d.phone}</bdi></td>
              <td><strong className="num">{d.months.length}</strong><small>{months(d)}</small></td><td className="end"><Money value={d.amount} /></td>
              <td><button type="button" aria-label={t("Copy a message for {name}", { name: d.name })} onClick={() => copy(t("Dear {name}, the school fees for {months} are not paid yet: {amount}. Please pay them at the school office. If you have already paid, please show us the slip. {school}",
                { name: d.name, months: months(d), amount: money(d.amount), school: settings.shopName }))}>{t("Copy message")}</button></td></tr>
          ))}</tbody>
        </table></div>
        <p className="hint">{t("Copy the message, then paste it into WhatsApp yourself. This app sends nothing.")}</p>
      </>;
    }}</Loaded>
  );
}

// ---- A month's fees for everyone

/** Creates on one press what was just shown. The server works it out again, and refuses if anything has changed. */
function useRun(path: string, reload: () => Promise<void>) {
  const { t } = useLang();
  const toast = useToast();
  const money = useMoney();
  const id = useRef(newId());
  return async (body: { month: string; expectedTotal: number; heads?: string[]; also?: string[] }) => {
    try {
      const { bills, total } = await api<{ bills: number; total: number }>("POST", path, { id: id.current, ...body });
      id.current = newId();
      toast(t("Bills created: {n}, {amount}", { n: bills, amount: money(total) }));
    } catch (e) {
      // After no clear answer the same id is kept, so pressing again can't create anything twice.
      if (e instanceof ApiError && e.status === 409) id.current = newId();
      throw e;
    } finally { await reload(); }
  };
}

function CreateFees() {
  const { t } = useLang();
  const { today } = useWhen();
  const names = useNames();
  const [month, setMonth] = useState(() => today().slice(0, 7));
  const [asked, setAsked] = useState<string[]>([]);
  /** What wouldn't be charged by itself, but someone ticked. */
  const [also, setAlso] = useState<FeePlan["skipped"]>([]);
  // Both are for one time only: next month nobody expects last month's exam fee to be ticked still.
  const clear = () => { setAsked([]); setAlso([]); };
  const heads = useLoad<Head[]>("/fee-heads");
  const plan = useLoad<FeePlan>(`/fees/plan?month=${month}&heads=${asked.join(",")}&also=${encodeURIComponent(also.map((s) => s.key).join(","))}`);
  const run = useRun("/fees", plan.reload);
  return (
    <div className="panel">
      <MonthPicker month={month} onChange={(m) => { clear(); setMonth(m); }} />
      <Loaded from={heads}>{(all) => { const extra = all.filter((h) => h.kind === "asked" && h.active); return extra.length > 0 && <fieldset className="choices"><legend>{t("Add to this month")}</legend>{extra.map((h) => <label key={h.id}>
        <input type="checkbox" checked={asked.includes(h.id)} onChange={(e) => setAsked(e.target.checked ? [...asked, h.id] : asked.filter((x) => x !== h.id))} /><bdi>{h.name}</bdi></label>)}</fieldset>; }}</Loaded>
      <Loaded from={plan}>{(p) => { const skipped = [...also, ...p.skipped.filter((s) => !s.key || !also.some((a) => a.key === s.key))]; return <>
        {p.bills.length === 0 ? <p className="quiet">{t("Every fee for {month} has been created.", { month: names.month(month) })}</p> : <>
          <dl className="ledger facts">
            <div><dt>{t("Students")}</dt><dd className="num">{p.students}</dd></div>
            {p.heads.map((h) => <div key={h.name}><dt><bdi>{h.name}</bdi><small>{t("Students: {n}", { n: h.students })}</small></dt><dd><Money value={h.amount} /></dd></div>)}
            <div><dt>{t("Discounts")}</dt><dd><Money value={-p.discount} /></dd></div><div className="grand"><dt>{t("To create")}</dt><dd><Money value={p.total} /></dd></div></dl>
          <Form key={month} submit={t("Create bills for {month} ({n})", { n: p.bills.length, month: names.month(month) })} onSubmit={async () => {
            if (!plan.fresh) return;
            await run({ month, heads: asked, also: also.map((s) => s.key!), expectedTotal: p.total });
            clear();
          }}><p className="hint">{t("One bill for each family. Pressing again, or someone else pressing too, never charges a student twice.")}</p></Form>
        </>}
        {skipped.length > 0 && <div className="notice long-list" tabIndex={0} role="region" aria-label={t("Not charged: {n}", { n: p.skipped.length })}><p><strong>{t("Not charged: {n}", { n: p.skipped.length })}</strong></p>
          <ul>{skipped.map((s) => <li key={s.key ?? s.number}><span><bdi>{s.name}</bdi> <bdi dir="ltr" className="num">({s.number})</bdi>: {t(s.why, { day: s.day ? day(s.day) : "", head: s.head ?? "" })}</span>
            {s.key && <label className="check"><input type="checkbox" checked={also.some((a) => a.key === s.key)} aria-label={`${t("Charge anyway")} ${s.name} ${s.head ?? ""}`.trim()}
              onChange={(e) => setAlso(e.target.checked ? [...also, s] : also.filter((a) => a.key !== s.key))} />{t("Charge anyway")}</label>}</li>)}</ul></div>}
        {p.bills.length > 0 && <div className="scroll" tabIndex={0} role="region" aria-label={t("Fees")}><table className="ledger rows">
          <thead><tr><th>{t("Guardian")}</th><th>{t("Children")}</th><th className="end">{t("Fees")}</th><th className="end">{t("Discounts")}</th><th className="end">{t("To pay")}</th></tr></thead>
          <tbody>{p.bills.slice(0, 200).map((b) => <tr key={b.familyId}><td><bdi>{b.guardian}</bdi></td>
            <td>{b.students.map((s, i) => <span key={i}>{i > 0 && ", "}<bdi>{s.name}</bdi> <small><bdi>{s.section}</bdi></small></span>)}</td>
            <td className="end"><Money value={b.students.reduce((n, s) => n + s.gross, 0)} /></td><td className="end"><Money value={-b.students.reduce((n, s) => n + s.discount, 0)} /></td>
            <td className="end"><Money value={b.total} /></td></tr>)}</tbody>
        </table></div>}
        {p.bills.length > 200 && <p className="quiet">{t("Showing the first {n}. All of them will be created.", { n: 200 })}</p>}
      </>; }}</Loaded>
    </div>
  );
}

function LateFees() {
  const { t } = useLang();
  const { today } = useWhen();
  const [month, setMonth] = useState(() => today().slice(0, 7));
  const plan = useLoad<LatePlan>(`/fees/late?month=${month}`);
  const run = useRun("/fees/late", plan.reload);
  return (
    <div className="panel">
      <MonthPicker month={month} onChange={setMonth} />
      <Loaded from={plan}>{(p) => p.fee === 0 ? <p className="quiet">{t("This school charges no late fee. The owner can set one in Settings.")}</p> : <>
        <p>{t("Due on")} <Day at={p.due} />. {t("Late fee")}: <Money value={p.fee} /></p>
        {p.families.length === 0 ? <p className="quiet">{t(today() <= p.due ? "Nobody is late yet: the due date has not passed." : "Nobody is late for this month, or they already have a late fee.")}</p> : <>
          <Form key={month} submit={t("Add a late fee to these families ({n})", { n: p.families.length })} onSubmit={async () => { if (plan.fresh) await run({ month, expectedTotal: p.total }); }}>
            <p className="hint">{t("Each family gets it once for this month. It is never added by itself.")}</p></Form>
          <div className="scroll" tabIndex={0} role="region" aria-label={t("Late fee")}><table className="ledger rows"><thead><tr><th>{t("Guardian")}</th><th className="end">{t("Owed for this month")}</th></tr></thead>
            <tbody>{p.families.map((f) => <tr key={f.id}><td><bdi>{f.name}</bdi></td><td className="end"><Money value={f.owed} /></td></tr>)}</tbody></table></div></>}
      </>}</Loaded>
    </div>
  );
}
