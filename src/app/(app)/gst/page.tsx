import { requireSession } from "@/server/auth";
import { can } from "@/server/core";
import { currentPeriod } from "@/server/period";
import { gstBreakdowns, gstTotals } from "@/server/reports";
import { listTaxRates } from "@/server/admin";
import { listParties } from "@/server/invoices";
import { PageHeader, Tabs } from "@/components/ui";
import { GstOverview, GstReports, TaxRates } from "@/components/gst/gst-view";
import { one, type SP } from "@/lib/page";

export const metadata = { title: "GST" };

export default async function GstPage({ searchParams }: { searchParams: SP }) {
  const s = await requireSession();
  const sp = await searchParams;
  const tab = one(sp.tab) ?? "overview";
  const period = await currentPeriod({ from: one(sp.from), to: one(sp.to) });
  const f = { from: period.from, to: period.to, partyId: one(sp.party), type: one(sp.type) as "sales" | "purchase" | undefined, rate: one(sp.rate) };
  const rates = JSON.parse(JSON.stringify(await listTaxRates(s)));
  const tabs = [
    { id: "overview", label: "Overview", href: "/gst" },
    { id: "rates", label: "Tax rates", href: "/gst?tab=rates" },
    { id: "reports", label: "Reports", href: "/gst?tab=reports" },
  ];
  let body: React.ReactNode;
  if (tab === "rates") body = <TaxRates rates={rates} canManage={can(s.role, "tax.manage")} />;
  else if (tab === "reports") body = <GstReports period={{ from: period.from, to: period.to }} rates={rates} />;
  else {
    const [totals, breakdowns, parties] = await Promise.all([gstTotals(s.db, s.orgId, f), gstBreakdowns(s.db, s.orgId, f), listParties(s.db, s.orgId)]);
    body = <GstOverview totals={totals} breakdowns={breakdowns} period={{ from: period.from, to: period.to, label: period.fy.label }} parties={parties.map((p) => ({ value: p.id, label: p.name }))} rates={rates} />;
  }
  return (
    <div className="space-y-5">
      <PageHeader title="GST" description="Tax rates, automatic calculation and tax reporting" />
      <Tabs active={tab} tabs={tabs} />
      {body}
    </div>
  );
}
