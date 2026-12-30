import { can, type Branch, type Me } from "karobar-core/shared";
import { DayRange, Loaded, Money, Select, useDayRange, useLang, useLoad } from "karobar-core/ui";
import { useState } from "react";
import type { FeeReport } from "../shared.ts";

export function ReportsPage({ me }: { me: Me }) {
  const { t } = useLang();
  const [range, setRange] = useDayRange();
  const [branch, setBranch] = useState("");
  const all = can(me, "branches.all");
  const report = useLoad<FeeReport>(`/fees/report?from=${range.from}&to=${range.to}${branch && `&branch=${branch}`}`);
  return (
    <section>
      <div className="title"><h1>{t("Reports")}</h1><div className="range">{all && <BranchFilter value={branch} onChange={setBranch} />}<DayRange range={range} onChange={setRange} /></div></div>
      <Loaded from={report}>{(r) => {
        const [gross, discount, collected] = [r.heads.reduce((n, h) => n + h.gross, 0), r.heads.reduce((n, h) => n + h.discount, 0), r.collected.reduce((n, c) => n + c.amount, 0)];
        const Row = ({ label, value }: { label: string; value: number }) => <div><dt>{label}</dt><dd><Money value={value} /></dd></div>;
        return (
          <div className="report">
            <div><h2>{t("Fees charged")}</h2><dl className="ledger facts">
              {r.heads.map((h) => <div key={h.name}><dt><bdi>{h.name}</bdi></dt><dd><Money value={h.gross} /></dd></div>)}
              <Row label={t("Late fee")} value={r.late} /><Row label={t("Discounts")} value={-discount} /><Row label={t("Refunds")} value={-r.refunds} />
              <div className="grand"><dt>{t("Total")}</dt><dd><Money value={gross - discount + r.late - r.refunds} /></dd></div></dl></div>
            <div><h2>{t("Money collected")}</h2><dl className="ledger facts">
              {r.collected.map((c) => <Row key={c.method} label={t(c.method)} value={c.amount} />)}
              <div className="grand"><dt>{t("Total")}</dt><dd><Money value={collected} /></dd></div></dl>
              {r.corrections !== 0 && <p className="hint">{t("Balances were also corrected by")} <Money value={-r.corrections} /></p>}</div>
            {r.discounts.length > 0 && <div><h2>{t("Why discounts were given")}</h2><dl className="ledger facts">{r.discounts.map((d) => <div key={d.reason}><dt><bdi>{d.reason}</bdi></dt><dd><Money value={d.amount} /></dd></div>)}
              {r.otherDiscounts > 0 && <Row label={t("Other reasons")} value={r.otherDiscounts} />}</dl></div>}
          </div>
        );
      }}</Loaded>
      <p className="hint">{t("Fees count on the day they were created, and money on the day it was received, so the two rarely match.")}</p>
    </section>
  );
}

function BranchFilter({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const { t } = useLang();
  const branches = useLoad<Branch[]>("/branches");
  if (!branches.data || branches.data.length < 2) return null;
  return <Select label={t("Branch")} value={value} onChange={(e) => onChange(e.target.value)} options={[["", t("All branches")], ...branches.data.map((b) => [b.id, b.name] as const)]} />;
}
