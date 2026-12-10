import { one, type SP } from "@/lib/page";
import { requireSession } from "@/server/auth";
import { currentPeriod } from "@/server/period";
import { accountsCharts, accountsSummary } from "@/server/reports";
import { listParties } from "@/server/invoices";
import { listBankAccounts } from "@/server/bank";
import { AccountsView } from "@/components/accounts/accounts-view";

export const metadata = { title: "Accounts" };

export default async function AccountsPage({ searchParams }: { searchParams: SP }) {
  const s = await requireSession();
  const raw = await searchParams;
  const sp = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, one(v)])) as Record<string, string | undefined>;
  const period = await currentPeriod({ from: sp.from, to: sp.to });
  const f = { from: period.from, to: period.to, partyId: sp.party || undefined, type: (sp.type as "sales" | "purchase") || undefined, bankAccountId: sp.bank || undefined };
  const [summary, charts, parties, banks] = await Promise.all([accountsSummary(s.db, s.orgId, f), accountsCharts(s.db, s.orgId, f), listParties(s.db, s.orgId), listBankAccounts(s.db, s.orgId)]);
  return (
    <AccountsView
      tab={sp.tab ?? "overview"}
      period={{ from: period.from, to: period.to, label: period.fy.label }}
      filters={f}
      summary={summary}
      charts={charts}
      parties={parties.map((p) => ({ value: p.id, label: p.name }))}
      banks={banks.map((b) => ({ value: b.id, label: `${b.nickname} ••${b.accountLast4}` }))}
    />
  );
}
