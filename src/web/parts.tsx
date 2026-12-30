import { api, edited, useLang, useLoad, useSettings, useToast, type TicketRow } from "karobar-core/ui";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { School } from "../shared.ts";

const date = (day: string) => new Date(`${day.slice(0, 10)}T00:00:00Z`);
const short = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", dateStyle: "medium" });
/** A whole day, such as 5 Jul 2026. */
export const day = (at: string) => short.format(date(at));
export const Day = ({ at }: { at: string }) => <bdi dir="ltr" className="num">{day(at)}</bdi>;

export const moveDay = (from: string, by: number) => new Date(date(from).getTime() + by * 86_400_000).toISOString().slice(0, 10);
export function moveMonth(month: string, by: number): string {
  const at = date(`${month}-01`);
  at.setUTCMonth(at.getUTCMonth() + by);
  return at.toISOString().slice(0, 7);
}
/** Names a month or a weekday in the language on screen. */
export function useNames() {
  const { lang } = useLang();
  return useMemo(() => {
    const as = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(lang === "ur" ? "ur-PK-u-nu-latn" : "en-GB", { timeZone: "UTC", ...options });
    const [month, weekday, letter] = [as({ month: "long", year: "numeric" }), as({ weekday: "long" }), as({ weekday: lang === "ur" ? "long" : "narrow" })];
    return {
      month: (m: string) => month.format(date(`${m}-01`)), weekday: (d: string) => weekday.format(date(d)), letter: (d: string) => letter.format(date(d)),
      /** 0 is Sunday. */
      weekdayNo: (n: number) => weekday.format(new Date(Date.UTC(2023, 0, 1 + n))),
    };
  }, [lang]);
}

export const useSchool = () => useLoad<School>("/school");

export function MonthPicker({ month, onChange }: { month: string; onChange: (month: string) => void }) {
  const { t } = useLang();
  const names = useNames();
  return (
    <div className="stepper" role="group" aria-label={t("Month")}>
      <button type="button" aria-label={t("Earlier month")} onClick={() => onChange(moveMonth(month, -1))}><Arrow back /></button>
      <strong aria-live="polite">{names.month(month)}</strong>
      <button type="button" aria-label={t("Later month")} onClick={() => onChange(moveMonth(month, 1))}><Arrow /></button>
    </div>
  );
}
/** Points the way the page reads, so it turns around in Urdu. */
export const Arrow = ({ back }: { back?: boolean }) => (
  <svg className={back ? "arrow back" : "arrow"} viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M9 5l7 7-7 7" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
);

/** One of a few views of a page. */
export function Tabs<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: readonly (readonly [T, string])[]; onChange: (value: T) => void }) {
  return (
    <div className="chips" role="group" aria-label={label}>
      {options.map(([id, text]) => <button key={id} type="button" aria-pressed={id === value} onClick={() => onChange(id)}>{text}</button>)}
    </div>
  );
}

/** A page opened from a list, with the way back to it. */
export function Opened({ title, onBack, children, actions, wide }: { title: ReactNode; onBack: () => void; children: ReactNode; actions?: ReactNode; wide?: boolean }) {
  const { t } = useLang();
  return (
    <section className={wide ? "wide" : ""}>
      <div className="title">
        <div className="opened"><button type="button" className="link" onClick={onBack}>{t("Back")}</button><h1>{title}</h1></div>
        {actions && <div className="actions">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

/** Paper for the browser to print: only what was asked for last, at its own size. */
export function usePaper() {
  const [sheet, setSheet] = useState<{ node: ReactNode; size: "receipt" | "a4" | "a4-wide" }>();
  useEffect(() => {
    if (!sheet) return;
    let live = true;
    // A name may be in Urdu on an English page, and the browser prints boxes when the letters are still on their way.
    void Promise.allSettled([400, 700].map((weight) => document.fonts.load(`${weight} 16px "Noto Nastaliq Urdu"`, "ابج"))).then(() => { if (live) window.print(); });
    return () => { live = false; };
  }, [sheet]);
  return {
    print: useCallback((node: ReactNode, size: "receipt" | "a4" | "a4-wide") => setSheet({ node, size }), []),
    paper: sheet && createPortal(<div className={`print-only ${sheet.size}`} aria-hidden="true">{sheet.node}</div>, document.body),
  };
}

export function SchoolHead({ children }: { children?: ReactNode }) {
  const { settings } = useSettings();
  return (
    <header className="school-head">
      <h2><bdi>{settings.shopName}</bdi></h2>
      {(settings.address || settings.phone) && <p><bdi>{settings.address}</bdi>{settings.address && settings.phone && " · "}<bdi dir="ltr">{settings.phone}</bdi></p>}
      {children}
    </header>
  );
}

/** The same rows the receipt printer gets, for the browser to print. */
export function Ticket({ rows }: { rows: TicketRow[] }) {
  return (
    <div className="ticket">{rows.map((r, i) => r === "rule" ? <hr key={i} />
      : <p key={i} className={`${r.big ? "big" : ""} ${r.bold ? "bold" : ""} ${r.center === undefined ? "" : "middle"}`}><bdi>{r.center ?? r.start}</bdi>{r.end && <bdi>{r.end}</bdi>}</p>)}</div>
  );
}

/** Saves only what was changed on a form that was opened with `was`, so it can't undo what a colleague did meanwhile. */
export async function saveChanges(path: string, was: object, now: object): Promise<void> {
  const before = was as Record<string, unknown>;
  // Two lists are never the same one, so those are compared by what is in them.
  const changes = Object.entries(edited(was, now)).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(before[key]));
  if (changes.length > 0) await api("PATCH", path, Object.fromEntries(changes));
}

export function useCopy() {
  const { t } = useLang();
  const toast = useToast();
  return async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // The clipboard is missing on plain http, which is how most schools' own networks work.
      const box = Object.assign(document.createElement("textarea"), { value: text });
      document.body.append(box);
      box.select();
      const copied = document.execCommand("copy");
      box.remove();
      if (!copied) { toast(t("Could not copy")); return; }
    }
    toast(t("Copied"));
  };
}
