"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Ban, Copy, Download, FilePen, FileText, Flag, History, Paperclip, Printer, ReceiptText, Undo2, Wallet } from "lucide-react";
import { cn } from "@/lib/cn";
import { D, formatINR, parseAmount } from "@/lib/money";
import { apiFetch } from "@/lib/client";
import { todayISO, type PaymentStatus } from "@/lib/status";
import { motion } from "motion/react";
import { AnimatedAmount, Badge, Button, ButtonLink, Card, CardHeader, Dialog, Field, Input, InvoiceStatusCell, Select, Stagger, staggerItem, StatusBadge, Textarea, useToast } from "../ui";
import { fmtDate } from "../accounts/accounts-view";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Detail = {
  invoice: any; party: any; items: any[]; taxDetails: any[]; documents: any[]; revisions: any[]; creditNotes: any[];
  allocations: { id: string; amount: string; allocatedOn: string; status: string; paymentId: string | null; creditNoteId: string | null; method: string | null; reference: string | null; paymentDate: string | null; bankTransactionId: string | null; creditNoteNumber: string | null }[];
  status: { payment: PaymentStatus; overdue: boolean; disputed: boolean; outstanding: string; daysOverdue: number };
  amountPaid: string; amountCredited: string;
};
type Credit = { id: string; direction: string; paymentDate: string; amount: string; reference: string | null; allocated: string; unapplied: string };
type Audit = { id: string; action: string; reason: string | null; createdAt: string; user: string | null };

const METHODS = [["bank_transfer", "Bank transfer / NEFT / RTGS / IMPS"], ["upi", "UPI"], ["cheque", "Cheque"], ["cash", "Cash"], ["card", "Card"], ["other", "Other"]] as const;
const ACTION_LABEL: Record<string, string> = {
  "invoice.create": "Created", "invoice.update": "Draft edited", "invoice.finalise": "Finalised", "invoice.cancel": "Cancelled", "invoice.revise": "Revised", "invoice.dispute": "Marked disputed",
  "invoice.undispute": "Dispute cleared", "invoice.duplicate": "Duplicated", "invoice.upload_confirm": "Created from upload", "payment.allocate": "Payment applied", "payment.reverse": "Payment reversed", "credit_note.create": "Credit note issued",
};

export function InvoiceDetail({ d, credits, history, banks, perms, draftEditor }: { d: Detail; credits: Credit[]; history: Audit[]; banks: { id: string; label: string }[]; perms: { write: boolean; finalise: boolean; cancel: boolean; pay: boolean }; draftEditor?: React.ReactNode }) {
  const router = useRouter();
  const toast = useToast();
  const i = d.invoice;
  const [dialog, setDialog] = React.useState<null | "pay" | "credit" | "cancel" | "dispute" | "reverse">(null);
  const [reverseId, setReverseId] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const isDraft = i.state === "draft";
  const isFinal = i.state === "finalised";
  const outstanding = D(d.status.outstanding);
  const sales = i.type === "sales";
  const applicable = credits.filter((c) => c.direction === (sales ? "received" : "made") && D(c.unapplied ?? D(c.amount).minus(c.allocated)).gt(0));

  const act = async (body: Record<string, unknown>, ok: string) => {
    setBusy(true);
    try {
      const r = await apiFetch<{ id?: string }>(`/api/invoices/${i.id}/actions`, { method: "POST", json: body });
      toast({ tone: "success", title: ok });
      setDialog(null);
      if (body.action === "duplicate" && r.id) router.push(`/invoices/${r.id}/edit`);
      else router.refresh();
    } catch (e) {
      toast({ tone: "error", title: "Could not complete", body: (e as Error).message });
    } finally { setBusy(false); }
  };
  const openDoc = async (id: string) => {
    try { const r = await apiFetch<{ url: string }>(`/api/documents/${id}`); window.open(r.url, "_blank", "noopener"); } catch (e) { toast({ tone: "error", title: "Could not open file", body: (e as Error).message }); }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link href="/invoices" className="mb-2 inline-flex items-center gap-1 text-[12.5px] text-muted hover:text-ink"><ArrowLeft className="size-3.5" /> Invoices</Link>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-[22px] font-semibold tracking-tight">{i.number ?? "Draft invoice"}</h1>
            <InvoiceStatusCell payment={d.status.payment} overdue={d.status.overdue} disputed={d.status.disputed} daysOverdue={d.status.daysOverdue} />
            {i.revision > 1 && <Badge>Revision {i.revision}</Badge>}
            {i.source === "uploaded" && <Badge tone="info">Uploaded</Badge>}
          </div>
          <div className="mt-1 text-[13px] text-muted">{sales ? "Sales invoice to" : "Purchase invoice from"} <span className="font-medium text-ink-2">{d.party.name}</span> · issued {fmtDate(i.issueDate)} · due {fmtDate(i.dueDate)}</div>
        </div>
        <div className="flex flex-wrap gap-2">
          {isDraft && perms.write && !draftEditor && <ButtonLink href={`/invoices/${i.id}/edit`}><FilePen className="size-4" /> Edit invoice</ButtonLink>}
          {isDraft && perms.finalise && !draftEditor && <Button variant="primary" loading={busy} onClick={() => act({ action: "finalise" }, "Invoice finalised")}>Finalise</Button>}
          {isFinal && perms.pay && outstanding.gt(0) && <Button variant="primary" onClick={() => setDialog("pay")}><Wallet className="size-4" /> Record payment</Button>}
          {!isDraft && <ButtonLink href={`/api/invoices/${i.id}/pdf`}><Download className="size-4" /> PDF</ButtonLink>}
          {!isDraft && <Button variant="secondary" onClick={() => { const w = window.open(`/api/invoices/${i.id}/pdf?inline=1`, "_blank"); w?.addEventListener("load", () => w.print()); }}><Printer className="size-4" /> Print</Button>}
          <MoreMenu>
            {perms.write && <MenuItem icon={Copy} onClick={() => act({ action: "duplicate" }, "Copied to a new draft")}>Duplicate as draft</MenuItem>}
            {isFinal && perms.finalise && <MenuItem icon={FilePen} onClick={() => router.push(`/invoices/${i.id}/edit?revise=1`)}>Revise invoice</MenuItem>}
            {isFinal && perms.finalise && outstanding.gt(0) && <MenuItem icon={ReceiptText} onClick={() => setDialog("credit")}>Issue credit note</MenuItem>}
            {isFinal && perms.write && <MenuItem icon={Flag} onClick={() => setDialog("dispute")}>{i.disputed ? "Clear dispute" : "Mark as disputed"}</MenuItem>}
            {(isFinal || isDraft) && perms.cancel && <MenuItem icon={Ban} danger onClick={() => setDialog("cancel")}>Cancel invoice</MenuItem>}
          </MoreMenu>
        </div>
      </div>

      {i.state === "cancelled" && <div className="rounded-2xl border border-danger/20 bg-danger-bg px-4 py-3 text-[13px] text-ink-2"><span className="font-medium text-danger">Cancelled</span> on {fmtDate(String(i.cancelledAt).slice(0, 10))}: {i.cancelReason}. Its journal entries were reversed; the record is kept for audit.</div>}

      {draftEditor ?? (<>
      <Stagger className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Invoice total" value={i.grandTotal} dark />
        <Stat label="GST" value={i.taxTotal} sub={`Taxable ${formatINR(i.taxableTotal)}`} bg="bg-[#ede8fd]" tone="text-[#6d28d9]" />
        <Stat label={sales ? "Received" : "Paid"} value={d.amountPaid} sub={D(d.amountCredited).gt(0) ? `+ ${formatINR(d.amountCredited)} credited` : undefined} bg="bg-[#dcf2e3]" tone="text-paid" />
        <Stat label="Outstanding" value={d.status.outstanding} bg={d.status.overdue ? "bg-[#fde6d6]" : outstanding.gt(0) ? "bg-[#fbefd2]" : "bg-surface"} tone={d.status.overdue ? "text-overdue" : outstanding.gt(0) ? "text-[#8a5f05]" : "text-faint"} />
      </Stagger>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
        <div className="space-y-5">
          <Card>
            <CardHeader title="Line items" description={`${i.pricingMode === "inclusive" ? "Prices include GST" : "Prices exclude GST"} · ${i.supplyType === "inter_state" || i.supplyType === "export" ? "IGST" : i.supplyType === "intra_ut" ? "CGST + UTGST" : "CGST + SGST"} · place of supply ${i.placeOfSupply || "—"}`} />
            <div className="overflow-x-auto">
              <table className="w-full text-[13px]">
                <thead className="border-y border-line bg-canvas text-left text-[11.5px] text-muted">
                  <tr><th className="px-5 py-2 font-medium">Item</th><th className="px-3 py-2 text-right font-medium">Qty</th><th className="px-3 py-2 text-right font-medium">Unit price</th><th className="px-3 py-2 text-right font-medium">Taxable</th><th className="px-3 py-2 font-medium">GST</th><th className="px-3 py-2 text-right font-medium">Tax</th><th className="px-5 py-2 text-right font-medium">Total</th></tr>
                </thead>
                <tbody className="divide-y divide-line-soft">
                  {d.items.map((l) => (
                    <tr key={l.id}>
                      <td className="px-5 py-2.5"><div className="font-medium">{l.name}</div>{(l.description || l.hsnSac) && <div className="text-[12px] text-muted">{[l.hsnSac && `HSN/SAC ${l.hsnSac}`, l.description].filter(Boolean).join(" · ")}</div>}</td>
                      <td className="tnum px-3 py-2.5 text-right">{Number(l.quantity)} {l.unit}</td>
                      <td className="tnum px-3 py-2.5 text-right">{formatINR(l.unitPrice)}</td>
                      <td className="tnum px-3 py-2.5 text-right">{formatINR(l.taxableAmount)}</td>
                      <td className="px-3 py-2.5 text-muted">{l.taxRateName}</td>
                      <td className="tnum px-3 py-2.5 text-right">{formatINR(l.taxAmount)}</td>
                      <td className="tnum px-5 py-2.5 text-right font-medium">{formatINR(l.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="ml-auto max-w-sm space-y-1 px-5 py-4 text-[13px]">
              <Line l="Subtotal" v={i.subtotal} />
              {D(i.discountTotal).gt(0) && <Line l="Discount" v={`-${i.discountTotal}`} />}
              <Line l="Taxable value" v={i.taxableTotal} />
              {D(i.cgstTotal).gt(0) && <Line l="CGST" v={i.cgstTotal} />}
              {D(i.sgstTotal).gt(0) && <Line l="SGST" v={i.sgstTotal} />}
              {D(i.utgstTotal).gt(0) && <Line l="UTGST" v={i.utgstTotal} />}
              {D(i.igstTotal).gt(0) && <Line l="IGST" v={i.igstTotal} />}
              {D(i.additionalCharges).gt(0) && <Line l={i.additionalChargesLabel || "Additional charges"} v={i.additionalCharges} />}
              {!D(i.roundOff).eq(0) && <Line l="Round off" v={i.roundOff} />}
              <Line l="Total" v={i.grandTotal} bold />
            </div>
          </Card>

          {d.taxDetails.length > 0 && (
            <Card>
              <CardHeader title="GST breakdown" description="Fixed when the invoice was finalised. Later rate changes do not alter it." />
              <table className="w-full text-[13px]">
                <thead className="border-y border-line bg-canvas text-left text-[11.5px] text-muted"><tr><th className="px-5 py-2 font-medium">Rate</th><th className="px-3 py-2 text-right font-medium">Taxable</th><th className="px-3 py-2 text-right font-medium">CGST</th><th className="px-3 py-2 text-right font-medium">SGST / UTGST</th><th className="px-3 py-2 text-right font-medium">IGST</th><th className="px-5 py-2 text-right font-medium">Total tax</th></tr></thead>
                <tbody className="divide-y divide-line-soft">
                  {d.taxDetails.map((t) => (
                    <tr key={t.id}><td className="px-5 py-2">{t.taxRateName}</td><td className="tnum px-3 py-2 text-right">{formatINR(t.taxableAmount)}</td><td className="tnum px-3 py-2 text-right">{formatINR(t.cgst)}</td><td className="tnum px-3 py-2 text-right">{formatINR(D(t.sgst).plus(t.utgst))}</td><td className="tnum px-3 py-2 text-right">{formatINR(t.igst)}</td><td className="tnum px-5 py-2 text-right font-medium">{formatINR(t.taxAmount)}</td></tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )}

          <Card>
            <CardHeader title="Payments and credits" description="Every allocation against this invoice. Reversals stay visible." />
            {d.allocations.length === 0 ? (
              <div className="px-5 pb-5 text-[13px] text-muted">Nothing applied yet.</div>
            ) : (
              <table className="w-full text-[13px]">
                <thead className="border-y border-line bg-canvas text-left text-[11.5px] text-muted"><tr><th className="px-5 py-2 font-medium">Date</th><th className="px-3 py-2 font-medium">Source</th><th className="px-3 py-2 font-medium">Reference</th><th className="px-3 py-2 font-medium">Bank match</th><th className="px-3 py-2 text-right font-medium">Amount</th><th className="px-5 py-2" /></tr></thead>
                <tbody className="divide-y divide-line-soft">
                  {d.allocations.map((a) => (
                    <tr key={a.id} className={cn(a.status !== "active" && "text-faint line-through decoration-faint/60")}>
                      <td className="px-5 py-2.5 whitespace-nowrap">{fmtDate(a.allocatedOn)}</td>
                      <td className="px-3 py-2.5">{a.creditNoteId ? `Credit note ${a.creditNoteNumber}` : METHODS.find((m) => m[0] === a.method)?.[1] ?? "Payment"}</td>
                      <td className="px-3 py-2.5 font-mono text-[12px]">{a.reference ?? "—"}</td>
                      <td className="px-3 py-2.5">{a.creditNoteId ? "—" : a.bankTransactionId ? <StatusBadge status="reconciled" /> : <StatusBadge status="unreconciled" label="Not matched" />}</td>
                      <td className="tnum px-3 py-2.5 text-right font-medium">{formatINR(a.amount)}</td>
                      <td className="px-5 py-2.5 text-right">
                        {a.status === "active" && a.paymentId && perms.pay ? <Button size="sm" variant="ghost" onClick={() => { setReverseId(a.paymentId); setDialog("reverse"); }}><Undo2 className="size-3.5" /> Reverse</Button> : a.status !== "active" ? <span className="text-[11.5px] no-underline">Reversed</span> : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {isFinal && perms.pay && applicable.length > 0 && outstanding.gt(0) && (
              <div className="border-t border-line px-5 py-3">
                <div className="mb-2 text-[12.5px] font-medium">Unapplied {sales ? "receipts" : "payments"} from {d.party.name}</div>
                {applicable.map((c) => {
                  const avail = D(c.amount).minus(c.allocated);
                  const amt = avail.lt(outstanding) ? avail : outstanding;
                  return (
                    <div key={c.id} className="flex items-center justify-between py-1 text-[13px]">
                      <span>{fmtDate(c.paymentDate)} · {c.reference ?? "No reference"} · <span className="tnum">{formatINR(avail)}</span> available</span>
                      <Button size="sm" variant="secondary" loading={busy} onClick={async () => {
                        setBusy(true);
                        try { await apiFetch(`/api/payments/${c.id}`, { method: "POST", json: { action: "apply", invoiceId: i.id, amount: amt.toFixed(2) } }); toast({ tone: "success", title: `Applied ${formatINR(amt)}` }); router.refresh(); }
                        catch (e) { toast({ tone: "error", title: "Could not apply", body: (e as Error).message }); } finally { setBusy(false); }
                      }}>Apply {formatINR(amt)}</Button>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        </div>

        <div className="space-y-5">
          <Card className="p-5 text-[13px]">
            <div className="text-[11px] tracking-wide text-faint uppercase">{sales ? "Customer" : "Vendor"}</div>
            <div className="mt-1 font-medium">{d.party.name}</div>
            {d.party.gstin && <div className="text-muted">GSTIN {d.party.gstin}</div>}
            {d.party.billingAddress && <div className="mt-1 whitespace-pre-line text-muted">{d.party.billingAddress}</div>}
            {d.party.email && <div className="text-muted">{d.party.email}</div>}
            <Link href={`/invoices?party=${d.party.id}`} className="mt-2 inline-block text-brand hover:underline">All invoices for this party</Link>
            <dl className="mt-4 grid grid-cols-2 gap-y-1.5 border-t border-line pt-3">
              <dt className="text-muted">PO number</dt><dd>{i.poNumber ?? "—"}</dd>
              <dt className="text-muted">Reference</dt><dd>{i.reference ?? "—"}</dd>
              <dt className="text-muted">Payment terms</dt><dd>{i.paymentTerms ?? "—"}</dd>
              <dt className="text-muted">Currency</dt><dd>{i.currency}</dd>
            </dl>
            {(i.notes || i.terms) && <div className="mt-3 border-t border-line pt-3 whitespace-pre-line text-muted">{[i.notes, i.terms].filter(Boolean).join("\n\n")}</div>}
          </Card>

          {d.creditNotes.length > 0 && (
            <Card>
              <CardHeader title="Credit notes" />
              <ul className="divide-y divide-line-soft px-5 pb-3 text-[13px]">
                {d.creditNotes.map((c) => <li key={c.id} className="flex justify-between py-2"><span><span className="font-medium">{c.number}</span> · {fmtDate(c.issueDate)}<div className="text-[12px] text-muted">{c.reason}</div></span><span className="tnum">{formatINR(c.total)}</span></li>)}
              </ul>
            </Card>
          )}

          <Card>
            <CardHeader title="Documents" />
            {d.documents.length === 0 ? <div className="px-5 pb-4 text-[13px] text-muted">No files attached.</div> : (
              <ul className="px-3 pb-3">
                {d.documents.map((doc) => (
                  <li key={doc.id}><button onClick={() => openDoc(doc.id)} className="flex w-full items-center gap-2 rounded-xl px-2 py-2 text-left text-[13px] hover:bg-canvas"><Paperclip className="size-3.5 text-muted" /><span className="truncate">{doc.fileName}</span><span className="ml-auto text-[11.5px] text-faint">{Math.ceil(doc.sizeBytes / 1024)} KB</span></button></li>
                ))}
              </ul>
            )}
          </Card>

          {d.revisions.length > 0 && (
            <Card>
              <CardHeader title="Revisions" />
              <ul className="px-5 pb-4 text-[13px]">{d.revisions.map((r) => <li key={r.id} className="py-1"><span className="font-medium">Revision {r.revision}</span> · {new Date(r.createdAt).toLocaleDateString("en-IN")}<div className="text-[12px] text-muted">{r.reason}</div></li>)}</ul>
            </Card>
          )}

          <Card>
            <CardHeader title="Activity" action={<History className="size-4 text-faint" />} />
            <ol className="relative px-5 pb-4">
              {history.map((h) => (
                <li key={h.id} className="relative border-l border-line pb-3 pl-4 text-[12.5px] last:pb-0">
                  <span className="absolute top-1 -left-[4.5px] size-2 rounded-full bg-line" />
                  <div className="font-medium text-ink-2">{ACTION_LABEL[h.action] ?? h.action}</div>
                  <div className="text-faint">{h.user ?? "System"} · {new Date(h.createdAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}</div>
                  {h.reason && <div className="text-muted">{h.reason}</div>}
                </li>
              ))}
              {history.length === 0 && <li className="text-[13px] text-muted">No activity recorded.</li>}
            </ol>
          </Card>
        </div>
      </div>
      </>)}

      <PaymentDialog open={dialog === "pay"} onClose={() => setDialog(null)} invoice={i} outstanding={d.status.outstanding} banks={banks} onDone={() => { setDialog(null); router.refresh(); }} />
      <ReasonDialog open={dialog === "cancel"} onClose={() => setDialog(null)} title="Cancel invoice" description={isFinal ? "The invoice is kept for audit and its journal entries are reversed. Invoices with applied payments must have those reversed first." : "The draft is marked cancelled."} confirm="Cancel invoice" danger busy={busy} onConfirm={(reason) => act({ action: "cancel", reason }, "Invoice cancelled")} />
      <ReasonDialog open={dialog === "dispute"} onClose={() => setDialog(null)} title={i.disputed ? "Clear dispute" : "Mark as disputed"} description="Disputed invoices stay in receivables but are flagged and excluded from auto-reconciliation." confirm={i.disputed ? "Clear dispute" : "Mark disputed"} busy={busy} onConfirm={(reason) => act({ action: i.disputed ? "undispute" : "dispute", reason }, i.disputed ? "Dispute cleared" : "Marked as disputed")} />
      <ReasonDialog open={dialog === "reverse"} onClose={() => setDialog(null)} title="Reverse payment" description="The payment and all its allocations are reversed with mirror journal entries. Any bank match is released." confirm="Reverse payment" danger busy={busy} onConfirm={async (reason) => {
        setBusy(true);
        try { await apiFetch(`/api/payments/${reverseId}`, { method: "POST", json: { action: "reverse", reason } }); toast({ tone: "success", title: "Payment reversed" }); setDialog(null); router.refresh(); }
        catch (e) { toast({ tone: "error", title: "Could not reverse", body: (e as Error).message }); } finally { setBusy(false); }
      }} />
      <CreditNoteDialog open={dialog === "credit"} onClose={() => setDialog(null)} max={d.status.outstanding} busy={busy} onConfirm={(amount, reason) => act({ action: "credit_note", amount, reason }, "Credit note issued")} />
    </div>
  );
}

function Stat({ label, value, sub, tone, bg, dark }: { label: string; value: string; sub?: string; tone?: string; bg?: string; dark?: boolean }) {
  return (
    <motion.div variants={staggerItem} className={cn("tile-lift rounded-[22px] p-5", dark ? "bg-brand" : bg ?? "bg-surface")}>
      <div className={cn("text-[13px] font-medium", dark ? "text-white/60" : "text-ink-2")}>{label}</div>
      <AnimatedAmount value={value} className={cn("mt-2 block text-[26px] leading-tight font-bold tracking-[-0.03em]", dark ? "text-[#86efac]" : tone)} />
      {sub && <div className={cn("mt-1 text-[12.5px]", dark ? "text-white/50" : "text-muted")}>{sub}</div>}
    </motion.div>
  );
}
function Line({ l, v, bold }: { l: string; v: string; bold?: boolean }) {
  return <div className={cn("flex justify-between", bold && "border-t border-line pt-2 text-[14px] font-semibold")}><span className={bold ? "" : "text-muted"}>{l}</span><span className="tnum">{formatINR(v)}</span></div>;
}

function MoreMenu({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const h = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, []);
  const items = React.Children.toArray(children).filter(Boolean);
  if (!items.length) return null;
  return (
    <div className="relative" ref={ref}>
      <Button variant="secondary" onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open}>More</Button>
      {open && <div role="menu" className="absolute right-0 z-20 mt-1.5 w-56 rounded-2xl bg-surface p-1.5 shadow-[var(--shadow-pop)]" onClick={() => setOpen(false)}>{items}</div>}
    </div>
  );
}
function MenuItem({ icon: Icon, children, onClick, danger }: { icon: React.ElementType; children: React.ReactNode; onClick: () => void; danger?: boolean }) {
  return <button role="menuitem" onClick={onClick} className={cn("flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-[13px] hover:bg-canvas", danger ? "text-danger" : "text-ink-2")}><Icon className="size-4 opacity-70" />{children}</button>;
}

function ReasonDialog({ open, onClose, title, description, confirm, onConfirm, danger, busy }: { open: boolean; onClose: () => void; title: string; description: string; confirm: string; onConfirm: (reason: string) => void; danger?: boolean; busy?: boolean }) {
  const [reason, setReason] = React.useState("");
  React.useEffect(() => { if (open) setReason(""); }, [open]);
  return (
    <Dialog open={open} onClose={onClose} title={title} description={description} footer={<><Button variant="ghost" onClick={onClose}>Back</Button><Button variant={danger ? "danger" : "primary"} disabled={!reason.trim()} loading={busy} onClick={() => onConfirm(reason)}>{confirm}</Button></>}>
      <Field label="Reason" required><Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus /></Field>
    </Dialog>
  );
}

function CreditNoteDialog({ open, onClose, max, onConfirm, busy }: { open: boolean; onClose: () => void; max: string; onConfirm: (amount: string, reason: string) => void; busy?: boolean }) {
  const [amount, setAmount] = React.useState(max);
  const [reason, setReason] = React.useState("");
  React.useEffect(() => { if (open) { setAmount(max); setReason(""); } }, [open, max]);
  const parsed = parseAmount(amount);
  const over = !!parsed && parsed.gt(max);
  const bad = !parsed || !parsed.gt(0) || over;
  return (
    <Dialog open={open} onClose={onClose} title="Issue credit note" description="The credit note reduces the amount due, reverses the matching share of GST in reports, and is applied to this invoice. The original invoice tax is not edited." footer={<><Button variant="ghost" onClick={onClose}>Back</Button><Button variant="primary" disabled={bad || !reason.trim()} loading={busy} onClick={() => parsed && onConfirm(parsed.toFixed(2), reason)}>Issue credit note</Button></>}>
      <div className="space-y-3">
        <Field label="Amount including GST" hint={`Up to ${formatINR(max)} outstanding`} error={amount.trim() && !parsed ? "Enter a number, for example 1500 or 1,500.50" : over ? "More than the outstanding amount" : null}><Input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" /></Field>
        <Field label="Reason" required><Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </div>
    </Dialog>
  );
}

function PaymentDialog({ open, onClose, invoice, outstanding, banks, onDone }: { open: boolean; onClose: () => void; invoice: any; outstanding: string; banks: { id: string; label: string }[]; onDone: () => void }) {
  const toast = useToast();
  const [f, setF] = React.useState({ amount: outstanding, paymentDate: todayISO(), method: "bank_transfer", bankAccountId: banks[0]?.id ?? "", reference: "", notes: "" });
  const [err, setErr] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const key = React.useRef("");
  React.useEffect(() => { if (open) { setF((x) => ({ ...x, amount: outstanding, reference: "", notes: "" })); setErr(null); key.current = crypto.randomUUID(); } }, [open, outstanding]);
  const amt = parseAmount(f.amount)?.toDecimalPlaces(2) ?? D(0);
  const applied = amt.gt(outstanding) ? D(outstanding) : amt;
  const excess = amt.minus(applied);
  const after = D(outstanding).minus(applied);
  const save = async () => {
    if (!amt.gt(0)) return setErr("Enter an amount greater than zero");
    setBusy(true);
    setErr(null);
    try {
      await apiFetch(`/api/invoices/${invoice.id}/actions`, {
        method: "POST",
        headers: { "Idempotency-Key": key.current },
        json: { action: "payment", payment: { direction: invoice.type === "sales" ? "received" : "made", partyId: invoice.partyId, paymentDate: f.paymentDate, amount: amt.toFixed(2), method: f.method, bankAccountId: f.bankAccountId || null, reference: f.reference, notes: f.notes, allocations: [{ invoiceId: invoice.id, amount: applied.toFixed(2) }] } },
      });
      toast({ tone: "success", title: `Payment of ${formatINR(amt)} recorded`, body: excess.gt(0) ? `${formatINR(excess)} kept as unapplied credit.` : after.eq(0) ? "Invoice is now paid." : `Outstanding is now ${formatINR(after)}.` });
      onDone();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <Dialog open={open} onClose={onClose} title={invoice.type === "sales" ? "Record payment received" : "Record payment made"} description={`Invoice ${invoice.number} · ${formatINR(outstanding)} outstanding`} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} onClick={save}>Record payment</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Amount" required><Input value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} inputMode="decimal" autoFocus /></Field>
        <Field label="Payment date" required><Input type="date" value={f.paymentDate} onChange={(e) => setF({ ...f, paymentDate: e.target.value })} max={todayISO()} /></Field>
        <Field label="Method"><Select value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}>{METHODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>
        <Field label="Bank account"><Select value={f.bankAccountId} onChange={(e) => setF({ ...f, bankAccountId: e.target.value })}><option value="">Not linked to a bank</option>{banks.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}</Select></Field>
        <Field label="Reference / UTR" className="sm:col-span-2"><Input value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} placeholder="Helps match the bank statement line later" /></Field>
        <Field label="Notes" className="sm:col-span-2"><Input value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
      </div>
      <div className="mt-4 space-y-1 rounded-xl bg-canvas p-3 text-[13px]">
        <div className="flex justify-between"><span className="text-muted">Applied to this invoice</span><span className="tnum">{formatINR(applied)}</span></div>
        {excess.gt(0) && <div className="flex justify-between text-partial"><span>Excess kept as unapplied credit</span><span className="tnum">{formatINR(excess)}</span></div>}
        <div className="flex justify-between border-t border-line pt-1 font-medium"><span>Outstanding after</span><span className="tnum">{formatINR(after)}</span></div>
      </div>
      {err && <div className="mt-3 rounded-xl bg-danger-bg px-3 py-2 text-[13px] text-danger">{err}</div>}
    </Dialog>
  );
}
