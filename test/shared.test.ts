import { describe, expect, it } from "vitest";
import { dueDate, type Entry, type Grade, overdue, paymentCover, rank, settle, studentFees } from "../src/shared.ts";

const fee = (month: string, amount: number) => ({ id: month, kind: "fees" as const, month, amount });
const paid = (amount: number, id = "p") => ({ id, kind: "payment" as const, month: "2026-01", amount: -amount });
const open = (entries: Pick<Entry, "kind" | "month" | "amount">[]) => Object.fromEntries(settle(entries).dues.map((d) => [`${d.month}${d.kind === "other" ? " other" : ""}`, d.open]));

describe("settling months", () => {
  it("pays the oldest month first, however the entries arrive", () => {
    expect(open([fee("2026-08", 500), paid(700), fee("2026-07", 500)])).toEqual({ "2026-07": 0, "2026-08": 300 });
    expect(open([fee("2026-07", 500), paid(200), paid(100)])).toEqual({ "2026-07": 200 });
  });

  it("keeps an advance for the months to come", () => {
    expect(settle([fee("2026-07", 500), paid(1_200)])).toMatchObject({ owed: 0, advance: 700, balance: -700 });
    expect(open([fee("2026-07", 500), paid(1_200), fee("2026-08", 500), fee("2026-09", 500)])).toEqual({ "2026-07": 0, "2026-08": 0, "2026-09": 300 });
  });

  it("puts what was owed from before in front of its month, and a refund on the month it was for", () => {
    expect(open([fee("2026-07", 500), { kind: "other", month: "2026-07", amount: 900 }, paid(1_000)])).toEqual({ "2026-07 other": 0, "2026-07": 400 });
    // August was refunded in part. July is still open, so the refund must not pay it.
    expect(open([fee("2026-07", 500), fee("2026-08", 500), fee("2026-08", -200)])).toEqual({ "2026-07": 500, "2026-08": 300 });
    expect(settle([fee("2026-07", 500), paid(500), fee("2026-07", -500)])).toMatchObject({ dues: [], advance: 500, balance: -500 });
  });

  it("always adds up to the balance, for any history", () => {
    let seed = 7;
    const random = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
    for (let round = 0; round < 500; round++) {
      const entries = Array.from({ length: 1 + random(12) }, () => ({
        kind: (["fees", "fees", "other", "payment"] as const)[random(4)]!, month: `2026-0${1 + random(9)}`, amount: random(2_001) - 1_000,
      }));
      const { dues, owed, advance, balance } = settle(entries);
      expect(balance).toBe(entries.reduce((n, e) => n + e.amount, 0));
      expect(dues.reduce((n, d) => n + d.open, 0) - advance).toBe(balance);
      expect(owed === 0 || advance === 0).toBe(true);
      expect(dues.every((d) => d.open >= 0 && d.paid >= 0 && d.open + d.paid === d.charged)).toBe(true);
    }
  });

  it("says what one payment went towards", () => {
    const entries = [fee("2026-07", 500), paid(200, "a"), fee("2026-08", 500), paid(600, "b"), fee("2026-09", 500)];
    expect(paymentCover(entries, "a")).toEqual({ covers: [{ month: "2026-07", kind: "fees", paid: 200, open: 300 }], balance: 300 });
    expect(paymentCover(entries, "b")).toEqual({ covers: [{ month: "2026-07", kind: "fees", paid: 300, open: 0 }, { month: "2026-08", kind: "fees", paid: 300, open: 200 }], balance: 200 });
  });

  it("is due on the school's day, but never sooner than three days after the bill", () => {
    expect(dueDate("2026-08", 5, "2026-08-01")).toBe("2026-08-05");
    expect(dueDate("2026-08", 5, "2026-07-20")).toBe("2026-08-05");
    expect(dueDate("2026-08", 5, "2026-08-04")).toBe("2026-08-07");
    expect(dueDate("2026-08", 5, "2026-08-30")).toBe("2026-09-02");
  });

  it("counts a month as late from the day after it is due", () => {
    const { dues } = settle([{ ...fee("2026-07", 500), due: "2026-07-05" }, { ...fee("2026-08", 500), due: "2026-08-05" }]);
    expect(overdue(dues, "2026-08-05").map((d) => d.month)).toEqual(["2026-07"]);
    expect(overdue(dues, "2026-08-06").map((d) => d.month)).toEqual(["2026-07", "2026-08"]);
  });

  it("counts only the part of a month that is due, and pays that part first", () => {
    const month = [{ ...fee("2026-08", 500), due: "2026-08-05" }, { ...fee("2026-08", 200), due: "2026-08-23" }];
    const late = (day: string, money: number) => overdue(settle([...month, paid(money)]).dues, day).map((d) => d.open);
    expect([late("2026-08-10", 0), late("2026-08-10", 400), late("2026-08-10", 500), late("2026-08-24", 500)]).toEqual([[500], [100], [], [200]]);
    // A late fee has no date of its own, and a refunded bill is no longer waited for.
    expect(overdue(settle([...month, fee("2026-08", 50)]).dues, "2026-08-10")[0]!.open).toBe(550);
    expect(overdue(settle([...month, { ...fee("2026-08", -200), due: "2026-08-23" }]).dues, "2026-08-10")[0]!.open).toBe(500);
  });
});

describe("one student's fees", () => {
  const heads = [{ kind: "everyone" as const, amount: 499_900 }, { kind: "everyone" as const, amount: 50_000 }, { kind: "chosen" as const, amount: 200_000 }];
  const off = (...args: Parameters<typeof studentFees> extends [unknown, ...infer R] ? R : never) => studentFees(heads, ...args).map((h) => h.discount);

  it("takes a discount off the regular fee only, and loses no paisa sharing it out", () => {
    const [a, b, transport] = off({ kind: "rupees", value: 100_001 });
    expect([a! + b!, transport]).toEqual([100_001, 0]);
    expect(off({ kind: "rupees", value: 9_000_000 })).toEqual([499_900, 50_000, 0]);
    expect(off(null)).toEqual([0, 0, 0]);
  });

  it("rounds a percent to a whole rupee", () => {
    // A third of Rs 5,499 is Rs 1,832.8167.
    const [a, b] = off({ kind: "percent", value: 33_330 });
    expect(a! + b!).toBe(183_300);
    expect(off({ kind: "percent", value: 100_000 })).toEqual([499_900, 50_000, 0]);
  });

  it("gives a discount in rupees once a month, even if the month is billed in two parts", () => {
    expect(off({ kind: "rupees", value: 100_000 }, 100_000)).toEqual([0, 0, 0]);
    const [a, b] = off({ kind: "rupees", value: 100_000 }, 60_000);
    expect(a! + b!).toBe(40_000);
  });
});

describe("results", () => {
  const papers = [{ subjectId: "maths", total: 1_000, pass: 330 }, { subjectId: "urdu", total: 500, pass: 165 }];
  const grades: Grade[] = [{ name: "F", from: 0 }, { name: "A", from: 80 }, { name: "B", from: 60 }];
  const results = (...rows: [string, number | null | undefined, number | null | undefined][]) => Object.fromEntries(rank(papers,
    rows.map(([id, maths, urdu]) => ({ id, marks: { ...(maths === undefined ? {} : { maths }), ...(urdu === undefined ? {} : { urdu }) } })), grades).map((r) => [r.id, r]));

  it("shares a place between equal marks, and skips the next one", () => {
    const r = results(["a", 900, 400], ["b", 850, 450], ["c", 500, 400], ["d", 950, 450]);
    expect(["a", "b", "c", "d"].map((id) => r[id]!.position)).toEqual([2, 2, 4, 1]);
  });

  it("does not count an absence as zero, but gives no place for it", () => {
    const r = results(["here", 600, 300], ["away", 900, null], ["nowhere", null, null], ["zero", 0, 300]);
    expect(r.away).toMatchObject({ obtained: 900, total: 1_000, percent: 9_000, grade: "A", outcome: "absent", position: null });
    expect(r.nowhere).toMatchObject({ percent: null, grade: "", outcome: "absent", position: null });
    expect(r.zero).toMatchObject({ obtained: 300, total: 1_500, percent: 2_000, outcome: "fail", position: 2 });
    expect(r.here!.position).toBe(1);
  });

  it("never rounds up to a grade that was not reached", () => {
    const r = results(["just", 800, 400], ["almost", 799, 400]);
    expect(r.just).toMatchObject({ percent: 8_000, grade: "A" });
    expect(r.almost).toMatchObject({ percent: 7_993, grade: "B" });
  });

  it("fails a student below the pass mark in one paper, and waits for missing marks", () => {
    const r = results(["fails", 990, 164], ["passes", 330, 165], ["waiting", 900, undefined], ["both", null, 100]);
    expect(["fails", "passes", "waiting", "both"].map((id) => r[id]!.outcome)).toEqual(["fail", "pass", "unfinished", "fail"]);
    expect(r.waiting!.position).toBeNull();
    expect(rank([], [{ id: "x", marks: {} }], grades)[0]).toMatchObject({ position: null, percent: null });
  });
});
