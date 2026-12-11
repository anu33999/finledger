"use client";

import { useRouter } from "next/navigation";
import { Download, ExternalLink, FilePen, Printer } from "lucide-react";
import type { InvoiceCalcResult } from "@/lib/tax";
import type { EditorData } from "@/server/page-data";
import { Button, ButtonLink, Card, EmptyState, Select } from "../ui";
import { InvoicePaper, sellerOf, type EditorInitial } from "./invoice-editor";
import { LetterheadButton } from "./letterhead";
import type { PartyLite } from "./party-dialog";
import { FileText } from "lucide-react";

export type ViewerInvoice = { id: string; state: string; f: EditorInitial; calc: InvoiceCalcResult; party: PartyLite; supplyType: "intra_state" | "intra_ut" | "inter_state" | "export" };

/** "View invoice": pick an invoice number from the dropdown and see only that invoice. */
export function InvoiceViewer({ options, invoice, data }: { options: { id: string; label: string; group: string }[]; invoice: ViewerInvoice | null; data: EditorData }) {
  const router = useRouter();
  const groups = [...new Set(options.map((o) => o.group))];
  return (
    <div className="mx-auto max-w-[860px] space-y-4">
      <Card className="flex flex-wrap items-center gap-3 p-3">
        <label className="flex min-w-0 flex-1 items-center gap-2.5">
          <span className="shrink-0 pl-1 text-[13px] font-medium text-ink-2">Invoice</span>
          <Select value={invoice?.id ?? ""} onChange={(e) => router.push(`/invoices?tab=view&id=${e.target.value}`, { scroll: false })} className="min-w-0 flex-1" aria-label="Choose an invoice to view">
            {!invoice && <option value="">Choose an invoice…</option>}
            {groups.map((g) => (
              <optgroup key={g} label={g}>
                {options.filter((o) => o.group === g).map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
              </optgroup>
            ))}
          </Select>
        </label>
        {(() => { const sp = invoice ? sellerOf(data, invoice.f) : data.profile; return <LetterheadButton letterhead={sp.letterhead} canEdit={data.canSetLetterhead} sellerId={sp.id} />; })()}
        {invoice && (
          <div className="flex flex-wrap gap-2">
            {invoice.state === "draft" && <ButtonLink href={`/invoices/${invoice.id}/edit`}><FilePen className="size-4" /> Edit</ButtonLink>}
            {invoice.state !== "draft" && <ButtonLink href={`/api/invoices/${invoice.id}/pdf`}><Download className="size-4" /> PDF</ButtonLink>}
            <Button variant="secondary" onClick={() => window.print()}><Printer className="size-4" /> Print</Button>
            <ButtonLink href={`/invoices/${invoice.id}`} variant="ghost"><ExternalLink className="size-4" /> Payments & history</ButtonLink>
          </div>
        )}
      </Card>
      {invoice ? (
        <div className="print-area">
          <InvoicePaper f={invoice.f} calc={invoice.calc} data={data} party={invoice.party} supplyType={invoice.supplyType} customNumber />
        </div>
      ) : (
        <Card><EmptyState icon={FileText} title="No invoice chosen" body="Pick an invoice number above to see it here." /></Card>
      )}
    </div>
  );
}
