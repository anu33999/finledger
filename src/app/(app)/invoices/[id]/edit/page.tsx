import { notFound, redirect } from "next/navigation";
import { requireSession } from "@/server/auth";
import { getInvoice } from "@/server/invoices";
import { editorInitial } from "@/server/editor-initial";
import { editorData } from "@/server/page-data";
import { PageHeader } from "@/components/ui";
import { InvoiceEditor } from "@/components/invoices/invoice-editor";
import { one, type SP } from "@/lib/page";

export const metadata = { title: "Edit invoice" };

export default async function EditInvoicePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  const s = await requireSession();
  const { id } = await params;
  const revise = one((await searchParams).revise) === "1";
  const d = await getInvoice(s, id).catch(() => null);
  if (!d) notFound();
  if (d.invoice.state === "cancelled") redirect(`/invoices/${id}`);
  if (d.invoice.state === "finalised" && !revise) redirect(`/invoices/${id}`);
  const data = await editorData(s);
  const i = d.invoice;
  const initial = editorInitial(d);
  return (
    <div className="space-y-5">
      <PageHeader title={revise ? `Revise ${i.number}` : i.number ? `Edit ${i.number}` : "Edit draft"} description={revise ? "Creates a new revision. The previous version is kept." : "Drafts can be changed freely until finalised."} />
      <InvoiceEditor data={data} initial={initial} mode={revise ? "revise" : "edit"} layout="template" invoiceId={id} revisionOf={revise ? id : undefined} />
    </div>
  );
}
