import Link from "next/link";
import { and, count, eq } from "drizzle-orm";
import { Plus, Receipt, Upload } from "lucide-react";
import * as t from "@/db/schema";
import { requireSession } from "@/server/auth";
import { can } from "@/server/core";
import { currentPeriod } from "@/server/period";
import { editorData } from "@/server/page-data";
import { Tabs } from "@/components/ui";
import { InvoiceList } from "@/components/invoices/invoice-list";
import { InvoiceEditor } from "@/components/invoices/invoice-editor";
import { InvoiceUpload } from "@/components/invoices/invoice-upload";
import { one, type SP } from "@/lib/page";

export const metadata = { title: "Bills" };

/** Vendor bills (purchase invoices): view them all, upload new ones, or type one in. */
export default async function BillsPage({ searchParams }: { searchParams: SP }) {
  const s = await requireSession();
  const sp = await searchParams;
  const tab = one(sp.tab) ?? "all";
  const period = await currentPeriod();
  const data = await editorData(s);
  const write = can(s.role, "invoice.write");
  // Payments that went out with nothing matched yet: each one probably needs a bill.
  const [{ n: unbilled }] = await s.db
    .select({ n: count() })
    .from(t.bankTransactions)
    .where(and(eq(t.bankTransactions.orgId, s.orgId), eq(t.bankTransactions.direction, "debit"), eq(t.bankTransactions.reconStatus, "unreconciled")));

  return (
    <div className="space-y-4">
      <Tabs
        active={tab}
        tabs={[
          { id: "all", label: "All bills", href: "/bills" },
          ...(write ? [{ id: "add", label: "Add bill", href: "/bills?tab=add", end: true, icon: <Plus /> }, { id: "upload", label: "Upload bills", href: "/bills?tab=upload", end: true, icon: <Upload /> }] : []),
        ]}
      />
      {tab === "all" && unbilled > 0 && (
        <Link href="/bank?tab=transactions&dir=debit&status=unreconciled" className="flex items-center gap-3 rounded-2xl bg-surface px-4 py-3 text-[13px] shadow-[var(--shadow-card)] hover:bg-line-soft">
          <Receipt className="size-4 text-purchase" />
          <span><span className="font-medium">{unbilled} payment{unbilled > 1 ? "s" : ""} made without a bill.</span> <span className="text-muted">Open one and use Add bill, or mark it Not business.</span></span>
          <span className="ml-auto text-brand">View payments →</span>
        </Link>
      )}
      {tab === "add" && write ? (
        <InvoiceEditor data={data} initial={{ type: "purchase" }} layout="template" lockType />
      ) : tab === "upload" && write ? (
        <InvoiceUpload rates={data.rates.filter((r) => r.active)} bills />
      ) : (
        <InvoiceList parties={data.parties.filter((p) => p.kind !== "customer")} fy={{ from: period.from, to: period.to }} canWrite={write} only="purchase" />
      )}
    </div>
  );
}
