import { notFound } from "next/navigation";
import { requireSession } from "@/server/auth";
import { can } from "@/server/core";
import { getInvoice, unappliedPayments } from "@/server/invoices";
import { listAudit } from "@/server/admin";
import { editorData } from "@/server/page-data";
import { InvoiceDetail } from "@/components/invoices/invoice-detail";
import { InvoiceEditor } from "@/components/invoices/invoice-editor";
import { editorInitial } from "@/server/editor-initial";

export const metadata = { title: "Invoice" };

export default async function InvoicePage({ params }: { params: Promise<{ id: string }> }) {
  const s = await requireSession();
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const d = await getInvoice(s, id).catch(() => null);
  if (!d) notFound();
  const [credits, history, data] = await Promise.all([
    unappliedPayments(s.db, s.orgId, d.invoice.partyId),
    listAudit(s, { entityType: "invoice", entityId: id }),
    editorData(s),
  ]);
  const perms = { write: can(s.role, "invoice.write"), finalise: can(s.role, "invoice.finalise"), cancel: can(s.role, "invoice.cancel"), pay: can(s.role, "payment.write") };
  return <InvoiceDetail d={JSON.parse(JSON.stringify(d))} credits={JSON.parse(JSON.stringify(credits))} history={JSON.parse(JSON.stringify(history))} banks={data.banks} perms={perms} draftEditor={d.invoice.state === "draft" && perms.write ? <InvoiceEditor data={JSON.parse(JSON.stringify(data))} initial={JSON.parse(JSON.stringify(editorInitial(d)))} mode="edit" layout="template" invoiceId={id} hideCancel /> : undefined} />;
}
