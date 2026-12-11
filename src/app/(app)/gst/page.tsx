import { requireSession } from "@/server/auth";
import { can } from "@/server/core";
import { currentPeriod } from "@/server/period";
import { gstBreakdowns, gstTotals } from "@/server/reports";
import { listTaxRates } from "@/server/admin";
import { listParties } from "@/server/invoices";
import { PageHeader, Tabs } from "@/components/ui";
import { FilterBar } from "@/components/filter-bar";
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
  let parties: { value: string; label: string }[] = [];
  if (tab === "rates") body = <TaxRates rates={rates} canManage={can(s.role, "tax.manage")} />;
  else if (tab === "reports") body = <GstReports period={{ from: period.from, to: period.to }} rates={rates} />;
  else {
    const [totals, breakdowns, list] = await Promise.all([gstTotals(s.db, s.orgId, f), gstBreakdowns(s.db, s.orgId, f), listParties(s.db, s.orgId)]);
    parties = list.map((p) => ({ value: p.id, label: p.name }));
    body = <GstOverview totals={totals} breakdowns={breakdowns} />;
  }
  return (
    <div className="space-y-4">
      <PageHeader title="GST" description={tab === "overview" ? `${period.fy.label} · ${fmt(period.from)} – ${fmt(period.to)} · counted on invoice date` : "Tax rates, automatic calculation and tax reporting"} />
      <Tabs
        active={tab}
        tabs={tabs}
        actions={tab === "overview" ? (
          <FilterBar
            filters={[
              { key: "from", label: "From", kind: "date" },
              { key: "to", label: "To", kind: "date" },
              { key: "type", label: "Type", options: [{ value: "sales", label: "Sales" }, { value: "purchase", label: "Purchases" }] },
              { key: "party", label: "Party", options: parties },
              { key: "rate", label: "Rate", options: [...new Set((rates as { name: string }[]).map((r) => r.name))].map((n) => ({ value: n, label: n })) },
            ]}
          />
        ) : undefined}
      />
      {body}
    </div>
  );
}

const fmt = (iso: string) => new Date(iso + "T00:00:00Z").toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
