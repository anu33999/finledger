import { requireSession } from "@/server/auth";
import { can } from "@/server/core";
import { currentPeriod } from "@/server/period";
import { editorData } from "@/server/page-data";
import { ButtonLink, PageHeader, Tabs } from "@/components/ui";
import { InvoiceViewer, type ViewerInvoice } from "@/components/invoices/invoice-viewer";
import { formatINR } from "@/lib/money";
import { Plus, Upload } from "lucide-react";
import { InvoiceList } from "@/components/invoices/invoice-list";
import { InvoiceEditor } from "@/components/invoices/invoice-editor";
import { InvoiceUpload } from "@/components/invoices/invoice-upload";
import { RecentInvoices } from "@/components/invoices/recent-invoices";
import { getInvoice, listInvoices } from "@/server/invoices";
import { one, type SP } from "@/lib/page";

export const metadata = { title: "Invoices" };

export default async function InvoicesPage({ searchParams }: { searchParams: SP }) {
  const s = await requireSession();
  const sp = await searchParams;
  const tab = one(sp.tab) ?? "all";
  const period = await currentPeriod();
  const data = await editorData(s);
  const write = can(s.role, "invoice.write");
  const recent = tab === "create" && write ? (await listInvoices(s.db, s.orgId, { sort: "created", pageSize: 8 })) : null;
  const viewer = tab === "view" ? await viewerData(s, one(sp.id)) : null;
  return (
    <div className="space-y-5">
      <PageHeader title="Invoices" description="Create, upload and track sales and purchase invoices" />
      <Tabs
        active={tab}
        tabs={[{ id: "all", label: "Invoice history", href: "/invoices" }, { id: "view", label: "View invoice", href: "/invoices?tab=view" }]}
        actions={write && (
          <>
            <ButtonLink href="/invoices?tab=create" variant={tab === "create" ? "primary" : "secondary"}><Plus className="size-4" /> Create invoice</ButtonLink>
            <ButtonLink href="/invoices?tab=upload" variant={tab === "upload" ? "primary" : "secondary"}><Upload className="size-4" /> Upload invoices</ButtonLink>
          </>
        )}
      />
      {tab === "create" && write ? (
        <>
          <InvoiceEditor data={data} layout="template" />
          {recent && <RecentInvoices rows={JSON.parse(JSON.stringify(recent.rows))} total={recent.total} />}
        </>
      ) : viewer ? <InvoiceViewer options={viewer.options} invoice={viewer.invoice} data={JSON.parse(JSON.stringify(data))} />
      : tab === "upload" && write ? <InvoiceUpload rates={data.rates.filter((r) => r.active)} /> : <InvoiceList parties={data.parties} fy={{ from: period.from, to: period.to }} canWrite={write} />}
    </div>
  );
}

const STATE_LABEL: Record<string, string> = { draft: "Draft", pending: "Pending", partially_paid: "Part paid", paid: "Paid", cancelled: "Cancelled" };

/** Dropdown of every invoice (newest first) and the chosen one, shaped for the invoice template. */
async function viewerData(s: Awaited<ReturnType<typeof requireSession>>, id?: string) {
  const list = await listInvoices(s.db, s.orgId, { sort: "created", pageSize: 500 });
  const options = list.rows.map((r) => ({
    id: r.id,
    group: r.type === "sales" ? "Sales invoices" : "Purchase invoices",
    label: `${r.number ?? "Draft"} — ${r.partyName} · ${formatINR(r.grandTotal)} · ${STATE_LABEL[r.payment] ?? r.payment}`,
  }));
  const pick = id && options.some((o) => o.id === id) ? id : options[0]?.id;
  if (!pick) return { options, invoice: null };
  const d = await getInvoice(s, pick);
  const i = d.invoice;
  const invoice: ViewerInvoice = {
    id: i.id,
    state: i.state,
    supplyType: i.supplyType as ViewerInvoice["supplyType"],
    party: { id: d.party.id, kind: d.party.kind, name: d.party.name, gstin: d.party.gstin, state: d.party.state, country: d.party.country, billingAddress: d.party.billingAddress ?? "", email: d.party.email },
    f: {
      type: i.type, number: i.number ?? "Draft", partyId: i.partyId, issueDate: i.issueDate, dueDate: i.dueDate, poNumber: i.poNumber ?? "", reference: i.reference ?? "", paymentTerms: i.paymentTerms ?? "",
      notes: i.notes ?? "", terms: i.terms ?? "", pricingMode: i.pricingMode, placeOfSupply: i.placeOfSupply ?? "", additionalCharges: i.additionalCharges, additionalChargesLabel: i.additionalChargesLabel ?? "",
      lines: d.items.map((l) => ({ key: l.id, name: l.name, description: l.description ?? "", hsnSac: l.hsnSac ?? "", quantity: String(Number(l.quantity)), unit: l.unit ?? "", unitPrice: l.unitPrice, discount: l.discount, taxRateId: l.taxRateId ?? "" })),
    },
    calc: {
      lines: d.items.map((l) => ({ gross: l.taxableAmount, discount: l.discount, taxableAmount: l.taxableAmount, taxAmount: l.taxAmount, cgst: "0", sgst: "0", utgst: "0", igst: "0", total: l.total })),
      subtotal: i.subtotal, discountTotal: i.discountTotal, taxableTotal: i.taxableTotal, taxTotal: i.taxTotal, cgstTotal: i.cgstTotal, sgstTotal: i.sgstTotal, utgstTotal: i.utgstTotal, igstTotal: i.igstTotal,
      additionalCharges: i.additionalCharges, roundOff: i.roundOff, grandTotal: i.grandTotal, amountPaid: "0", outstanding: "0",
      byRate: d.taxDetails.map((t) => ({ name: t.taxRateName, percent: t.taxRatePercent, category: t.taxCategory, taxableAmount: t.taxableAmount, cgst: t.cgst, sgst: t.sgst, utgst: t.utgst, igst: t.igst, taxAmount: t.taxAmount })),
    },
  };
  return { options, invoice: JSON.parse(JSON.stringify(invoice)) as ViewerInvoice };
}
