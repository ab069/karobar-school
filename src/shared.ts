import { mulDiv, priceCart, QTY } from "karobar-core/shared";

// ---- What the server sends

export interface Year { id: string; name: string; starts: string }
export interface Grade { name: string; /** The lowest whole percent that earns it. */ from: number }
export interface School {
  daysOff: number[]; grades: Grade[]; years: Year[]; today: string;
  /** Only sent to staff who work with fees. */
  dueDay?: number; lateFee?: number; bankDetails?: string;
}
export interface Section {
  id: string; name: string; classId: string; className: string; /** Such as "Class 5 B". */ title: string;
  teacherId: string | null; teacher: string | null; students: number; active: boolean;
}
export interface Subject { id: string; name: string; total: number; pass: number; active: boolean }
export const headKinds = ["everyone", "chosen", "once", "asked"] as const;
export type HeadKind = (typeof headKinds)[number];
export interface Head { id: string; name: string; kind: HeadKind; active: boolean }
export interface SchoolClass {
  id: string; name: string; position: number; active: boolean; subjects: Subject[];
  fees: { headId: string; amount: number }[];
  sections: (Section & { teaching: { subjectId: string; teacherId: string; teacher: string }[]; /** Everyone in it has a place in the newest school year. */ moved: boolean })[];
}

export interface Discount { kind: "rupees" | "percent"; /** Paisa, or thousandths of a percent. */ value: number; reason: string }
export interface StudentRow {
  id: string; number: string; name: string; sex: "boy" | "girl"; section: string | null; guardian: string; phone: string; leftOn: string | null;
}
export interface Student extends StudentRow {
  familyId: string; address: string; born: string; admittedOn: string; leftReason: string; healthNote: string; collectors: string;
  sectionId: string | null; heads: string[]; discount: Discount | null;
  history: { year: string; section: string }[]; family: { id: string; name: string; section: string | null }[];
}
/** What a class teacher may know about a student. */
export interface TeachersStudent { id: string; number: string; name: string; guardian: string; phone: string; healthNote: string; collectors: string }

export const attendanceMarks = ["present", "absent", "late", "leave"] as const;
export type AttendanceMark = (typeof attendanceMarks)[number];
export interface AttendanceSheet {
  section: string; day: string; version: number; markedBy: string | null; markedAt: string | null;
  /** Why it can't be marked, if it can't. */
  closed: string | null; students: { id: string; number: string; name: string; healthNote: string; /** Null until someone marks them. */ mark: AttendanceMark | null }[];
}
export interface AttendanceMonth {
  section: string; teacher: string | null; month: string; days: { day: string; off: string | null; marked: boolean }[];
  students: { id: string; number: string; name: string; /** By day, "2026-07-01". */ marks: Record<string, AttendanceMark> }[];
}

export interface FamilyRow { id: string; name: string; phone: string; balance: number; children: Child[] }
export interface Child { id: string; name: string; number: string; section: string | null; classId: string | null; left: boolean }
export interface ChargeRow { month: string; saleId: string; student: string; section: string; head: string; gross: number; discount: number; reason: string }
export interface Family extends FamilyRow { address: string; note: string; entries: Entry[]; charges: ChargeRow[] }
export interface Defaulter { id: string; name: string; phone: string; children: Child[]; months: string[]; amount: number }
export interface PlannedBill { familyId: string; guardian: string; total: number; students: { name: string; section: string; gross: number; discount: number; amount: number }[] }
export interface FeePlan {
  bills: PlannedBill[]; students: number; gross: number; discount: number; total: number;
  /** Which fees go to how many students, before discounts. */
  heads: { name: string; students: number; amount: number }[];
  /** What would not be charged, and why. Something with a `key` is charged if a person asks for it with that key. */
  skipped: { key?: string; name: string; number: string; why: string; day?: string; head?: string }[];
}
export interface LatePlan { families: { id: string; name: string; owed: number }[]; fee: number; total: number; due: string }
export interface Slip {
  familyId: string; guardian: string; numbers: number[]; month: string; due: string; lateFee: number;
  children: { name: string; number: string; section: string }[];
  lines: { student: string; head: string; gross: number; discount: number }[];
  /** Late fees and anything else added to this month, less refunds. */
  other: number; earlier: number; paid: number; total: number;
  /** The section a family's one slip is printed with, when that isn't the one asked for. */
  printedWith: string | null;
}
export interface FeeReport {
  heads: { name: string; gross: number; discount: number }[]; late: number; refunds: number; corrections: number;
  discounts: { reason: string; amount: number }[]; /** Those beyond the largest twenty. */ otherDiscounts: number; collected: { method: string; amount: number }[];
}

export interface SheetSummary { subjectId: string; subject: string; teacher: string | null; entered: number }
export interface ExamSection { id: string; title: string; students: number; locked: boolean; /** May see everyone's results. */ results: boolean; sheets: SheetSummary[] }
export interface Exam { id: string; name: string; year: string; starts: string; ends: string }
export interface MarkSheet {
  exam: string; section: string; subject: string; total: number; pass: number; locked: boolean;
  /** `marks` is null for someone absent, and undefined for someone not entered yet. */
  students: { id: string; number: string; name: string; marks?: number | null }[];
}
export interface Paper { subjectId: string; name: string; total: number; pass: number }
export interface Results {
  exam: Exam; section: string; teacher: string | null; locked: boolean; papers: Paper[]; grades: Grade[];
  students: (Ranked & { number: string; name: string; guardian: string; /** Days at school, out of days marked. */ came: number; days: number })[];
}
export interface TeachersDay {
  sections: { id: string; title: string; students: number; marked: boolean; off: string | null }[];
  sheets: { examId: string; exam: string; sectionId: string; section: string; subjectId: string; subject: string; entered: number; students: number }[];
}
export interface OfficeDay {
  collected: { method: string; amount: number }[]; late: { families: number; amount: number };
  off: string | null; unmarked: { id: string; title: string; teacher: string | null }[];
}

// ---- Fees

/** Nobody gets less time than this to pay a bill, however late in the month it was made. */
const GRACE_DAYS = 3;
/** The last day to pay a bill for a month that was `made` on a day. It is late from the next day. */
export function dueDate(month: string, dueDay: number, made: string): string {
  const [usual, soonest] = [`${month}-${String(dueDay).padStart(2, "0")}`, new Date(Date.parse(made) + GRACE_DAYS * 86_400_000).toISOString().slice(0, 10)];
  return usual > soonest ? usual : soonest;
}

/**
 * What one student is charged for some heads. A discount is for the regular fee only, never for admission,
 * exams or transport. A percent is rounded to a whole rupee. `given` is what this month's
 * earlier bills already took off, so a discount in rupees can't be given twice.
 */
export function studentFees<H extends { kind: HeadKind; amount: number }>(heads: H[], discount: Pick<Discount, "kind" | "value"> | null, given = 0): (H & { discount: number })[] {
  const regular = heads.filter((h) => h.kind === "everyone");
  const whole = regular.reduce((n, h) => n + h.amount, 0);
  const off = !discount ? 0 : Math.min(whole, discount.kind === "rupees" ? Math.max(0, discount.value - given) : mulDiv(whole, discount.value, 10_000_000) * 100);
  const shares = priceCart(regular.map((h) => ({ price: h.amount, qty: QTY, taxRate: 0 })), off, true).lines;
  return heads.map((h) => ({ ...h, discount: h.kind === "everyone" ? shares[regular.indexOf(h)]!.discount : 0 }));
}

/** One line of a family's account, oldest first. */
export interface Entry {
  id: string; at: string;
  /** "fees" belongs to a school month. "other" is anything else that raised what they owe. A "payment" below zero is money in. */
  kind: "fees" | "other" | "payment";
  month: string;
  /** What it adds to what they owe, so payments and refunds are below zero. */
  amount: number;
  /** The last day to pay, for a month's fees. Anything without one is due at once. */
  due?: string | null;
  method: string | null; note: string; number: number | null; staffName: string;
}
export interface Due { month: string; kind: "fees" | "other"; charged: number; paid: number; open: number; /** How much of it has to be paid by which day. */ by: Record<string, number> }

/**
 * Which months a family's payments have settled: the oldest first, and within a month whatever was owed besides fees first.
 * A refund lowers its own month. `balance` is always the sum of the entries, which is what the core says they owe.
 */
export function settle(entries: Pick<Entry, "kind" | "month" | "amount" | "due">[]): { dues: Due[]; owed: number; advance: number; balance: number } {
  const dues = new Map<string, Due>();
  let money = 0;
  for (const { kind, month, amount, due: day } of entries) {
    if (kind === "payment") { money -= amount; continue; }
    const key = `${month} ${kind === "other" ? 0 : 1}`;
    const due = dues.get(key) ?? { month, kind, charged: 0, paid: 0, open: 0, by: {} };
    due.charged += amount;
    if (day) due.by[day] = (due.by[day] ?? 0) + amount;
    dues.set(key, due);
  }
  const inOrder = [...dues].toSorted(([a], [b]) => (a < b ? -1 : 1)).map(([, due]) => due);
  // More refunded than charged is money in hand. More paid back than was ever paid is owed.
  for (const due of inOrder) if (due.charged < 0) { money -= due.charged; due.charged = 0; }
  if (money < 0) {
    inOrder.unshift({ month: inOrder[0]?.month ?? entries[0]!.month, kind: "other", charged: -money, paid: 0, open: 0, by: {} });
    money = 0;
  }
  for (const due of inOrder) {
    due.paid = Math.min(money, due.charged);
    due.open = due.charged - due.paid;
    money -= due.paid;
  }
  const owed = inOrder.reduce((n, d) => n + d.open, 0);
  return { dues: inOrder.filter((d) => d.charged > 0), owed, advance: money, balance: owed - money };
}

/** What is past its due date. What isn't due yet is the last to be paid, so `open` is only the late part. */
export const overdue = (dues: Due[], today: string): Due[] => dues.flatMap((d) => {
  const notYet = Object.entries(d.by).reduce((n, [day, amount]) => (day >= today ? n + amount : n), 0);
  const open = d.open - Math.max(0, notYet);
  return open > 0 ? { ...d, open } : [];
});

/** What one payment went towards, and what was owed after it. Entries must be in the order they happened. */
export function paymentCover(entries: Pick<Entry, "id" | "kind" | "month" | "amount" | "due">[], id: string) {
  const at = entries.findIndex((e) => e.id === id);
  const before = settle(entries.slice(0, at));
  const after = settle(entries.slice(0, at + 1));
  const wasPaid = new Map(before.dues.map((d) => [`${d.month} ${d.kind}`, d.paid]));
  const covers = after.dues.map((d) => ({ month: d.month, kind: d.kind, paid: d.paid - (wasPaid.get(`${d.month} ${d.kind}`) ?? 0), open: d.open }))
    .filter((d) => d.paid > 0);
  return { covers, balance: after.balance };
}

// ---- Exams

/** Marks are whole tenths, so 17.5 is 175. */
export const MARK_SCALE = 1;
export interface Ranked {
  id: string;
  /** By subject: tenths of a mark, or null when absent. A subject not entered yet is missing. */
  marks: Record<string, number | null>;
  /** From the papers the student sat. */
  obtained: number; total: number;
  /** Hundredths of a percent, rounded down so it never shows a grade that wasn't reached. Null when no paper was sat. */
  percent: number | null;
  grade: string; outcome: "pass" | "fail" | "absent" | "unfinished";
  /** Only for students who sat every paper. Those with the same marks share a place, and the next place is skipped. */
  position: number | null;
}

/**
 * Totals, percent, grade and place for one section. Being absent is not a zero: the paper is left out of the total,
 * but someone who missed one has no place, because their total can't be compared.
 */
export function rank(papers: Pick<Paper, "subjectId" | "total" | "pass">[], students: { id: string; marks: Record<string, number | null> }[], grades: Grade[]): Ranked[] {
  const steps = grades.toSorted((a, b) => b.from - a.from);
  const worked = students.map(({ id, marks }) => {
    const sat = papers.flatMap((p) => { const got = marks[p.subjectId]; return typeof got === "number" ? { ...p, got } : []; });
    const obtained = sat.reduce((n, p) => n + p.got, 0);
    const total = sat.reduce((n, p) => n + p.total, 0);
    const percent = total === 0 ? null : Math.floor((obtained * 10_000) / total);
    const outcome: Ranked["outcome"] = papers.some((p) => marks[p.subjectId] === undefined) ? "unfinished"
      : sat.some((p) => p.got < p.pass) ? "fail" : sat.length < papers.length ? "absent" : "pass";
    return { id, marks, obtained, total, percent, outcome, everything: papers.length > 0 && sat.length === papers.length,
      grade: percent === null ? "" : steps.find((g) => percent >= g.from * 100)?.name ?? "" };
  });
  return worked.map(({ everything, ...s }) => ({
    ...s, position: everything ? 1 + worked.filter((o) => o.everything && o.obtained > s.obtained).length : null,
  }));
}
