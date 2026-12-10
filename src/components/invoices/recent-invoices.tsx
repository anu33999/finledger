import Link from "next/link";
import { formatINR } from "@/lib/money";
import type { PaymentStatus } from "@/lib/status";
import { Card, CardHeader, InvoiceStatusCell, TypeBadge } from "../ui";

type Row = {
  id: string;
  number: string;
  type: "sales" | "purchase";
  partyName: string;
  issueDate: string;
  grandTotal: string;
  outstanding: string;
  payment: PaymentStatus;
  overdue: boolean;
  disputed: boolean;
  daysOverdue?: number;
};

const fmt = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });

/** The latest invoices created or uploaded, newest first, so a saved invoice is always easy to find again. */
export function RecentInvoices({ rows, total }: { rows: Row[]; total: number }) {
  return (
    <Card>
      <CardHeader
        title="Invoice history"
        description="Newest first. Every invoice you save, draft or final, is kept here."
        action={<Link href="/invoices" className="text-[13px] font-medium text-brand hover:underline">View all {total}</Link>}
      />
      {rows.length === 0 ? (
        <div className="px-5 pb-5 text-[13px] text-muted">No invoices yet. The first one you save appears here.</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead className="border-y border-line bg-canvas text-left text-muted">
              <tr>
                <th className="px-5 py-2 font-medium whitespace-nowrap">Invoice</th>
                <th className="px-3 py-2 font-medium whitespace-nowrap">Customer / vendor</th>
                <th className="px-3 py-2 font-medium whitespace-nowrap">Issued</th>
                <th className="px-3 py-2 text-right font-medium whitespace-nowrap">Total</th>
                <th className="px-3 py-2 text-right font-medium whitespace-nowrap">Outstanding</th>
                <th className="px-5 py-2 font-medium whitespace-nowrap">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line-soft">
              {rows.map((r) => (
                <tr key={r.id} className="hover:bg-canvas">
                  <td className="px-5 py-2.5 whitespace-nowrap">
                    <Link href={`/invoices/${r.id}`} className="font-medium text-ink hover:underline">{r.number}</Link>
                    <TypeBadge type={r.type} className="ml-2" />
                  </td>
                  <td className="max-w-[220px] truncate px-3 py-2.5">{r.partyName}</td>
                  <td className="px-3 py-2.5 whitespace-nowrap text-muted">{fmt(r.issueDate)}</td>
                  <td className="tnum px-3 py-2.5 text-right whitespace-nowrap">{formatINR(r.grandTotal)}</td>
                  <td className="tnum px-3 py-2.5 text-right whitespace-nowrap">{formatINR(r.outstanding)}</td>
                  <td className="px-5 py-2.5"><InvoiceStatusCell payment={r.payment} overdue={r.overdue} disputed={r.disputed} daysOverdue={r.daysOverdue} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
