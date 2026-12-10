import { requireSession } from "@/server/auth";
import { can } from "@/server/core";
import { INDIAN_BANKS, listBankAccounts, listStatements } from "@/server/bank";
import { ButtonLink, PageHeader, Tabs } from "@/components/ui";
import { Plus, Upload } from "lucide-react";
import { BankAccounts, AddBankForm } from "@/components/bank/accounts";
import { StatementUpload } from "@/components/bank/statement-upload";
import { TransactionsView } from "@/components/bank/transactions";
import { BankCalendar } from "@/components/bank/bank-calendar";
import { one, type SP } from "@/lib/page";

export const metadata = { title: "Bank" };

export default async function BankPage({ searchParams }: { searchParams: SP }) {
  const s = await requireSession();
  const sp = await searchParams;
  const tab = one(sp.tab) ?? "accounts";
  const [banks, statements] = await Promise.all([listBankAccounts(s.db, s.orgId), listStatements(s.db, s.orgId)]);
  const write = can(s.role, "bank.write");
  const reconcile = can(s.role, "reconcile");
  const plain = JSON.parse(JSON.stringify(banks));
  const opts = banks.map((b) => ({ id: b.id, label: `${b.nickname} ${b.masked}` }));
  const open = banks.reduce((a, b) => a + b.unreconciled, 0);
  return (
    <div className="space-y-5">
      <PageHeader title="Bank" description="Bank accounts, statements and reconciliation" />
      <Tabs
        active={tab}
        tabs={[
          { id: "accounts", label: "Bank accounts", count: banks.length, href: "/bank" },
          { id: "calendar", label: "Calendar", href: "/bank?tab=calendar" },
          { id: "transactions", label: "Transactions", href: "/bank?tab=transactions" },
          { id: "reconciliation", label: "Reconciliation", count: open || undefined, href: "/bank?tab=reconciliation" },
        ]}
        actions={write && (
          <>
            <ButtonLink href="/bank?tab=add" variant={tab === "add" ? "primary" : "secondary"}><Plus className="size-4" /> Add bank</ButtonLink>
            <ButtonLink href="/bank?tab=upload" variant={tab === "upload" ? "primary" : "secondary"}><Upload className="size-4" /> Upload statement</ButtonLink>
          </>
        )}
      />
      {tab === "accounts" && <BankAccounts banks={plain} statements={JSON.parse(JSON.stringify(statements))} canWrite={write} />}
      {tab === "add" && write && <AddBankForm banks={INDIAN_BANKS} />}
      {tab === "upload" && write && <StatementUpload banks={opts} />}
      {tab === "calendar" && <BankCalendar banks={opts} />}
      {tab === "transactions" && <TransactionsView banks={opts} mode="all" canReconcile={reconcile} />}
      {tab === "reconciliation" && <TransactionsView banks={opts} mode="open" canReconcile={reconcile} />}
    </div>
  );
}
