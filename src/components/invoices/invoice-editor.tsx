"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { AnimatePresence, motion, Reorder, useDragControls } from "motion/react";
import { ArrowDown, ArrowUp, Check, Copy, Eye, GripVertical, Lock, Plus, Printer, Trash2 } from "lucide-react";
import { cn } from "@/lib/cn";
import { formatINR } from "@/lib/money";
import { apiFetch } from "@/lib/client";
import { calculateInvoice, INDIAN_STATES, isUTForGST, supplyTypeFor, type InvoiceCalcResult, type TaxCategory } from "@/lib/tax";
import { todayISO } from "@/lib/status";
import type { EditorData } from "@/server/page-data";
import { Button, Card, Dialog, Field, Input, Select, Switch, Textarea, useToast, Segmented } from "../ui";
import { LetterheadButton, LetterheadPaper } from "./letterhead";
import { PartyDialog, type PartyLite } from "./party-dialog";
import { fmtDate } from "../accounts/accounts-view";

// Amounts may be typed as "1,500", "₹ 1500" or "1500." while typing; all mean the same number.
const cleanAmt = (v: string) => (v ?? "").replace(/[,\s₹]/g, "");
const isAmt = (v: string) => /^\d*\.?\d*$/.test(cleanAmt(v)) && /\d/.test(cleanAmt(v));
const amt = (v: string) => (isAmt(v) ? cleanAmt(v).replace(/\.$/, "") : "0");
const badAmt = (v: string) => cleanAmt(v) !== "" && !isAmt(v);

export type Line = { key: string; name: string; description: string; hsnSac: string; quantity: string; unit: string; unitPrice: string; discount: string; taxRateId: string };
export type EditorInitial = {
  type: "sales" | "purchase"; number: string; partyId: string; sellerProfileId?: string; issueDate: string; dueDate: string; poNumber: string; reference: string; paymentTerms: string;
  notes: string; terms: string; pricingMode: "exclusive" | "inclusive"; placeOfSupply: string; additionalCharges: string; additionalChargesLabel: string; lines: Line[];
};

const k = () => Math.random().toString(36).slice(2, 10);
const addDays = (iso: string, n: number) => { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
/** The business issuing this invoice: the picked profile for sales, otherwise the main business. */
export const sellerOf = (data: EditorData, f: Pick<EditorInitial, "type" | "sellerProfileId">) =>
  (f.type === "sales" && f.sellerProfileId ? data.sellers.find((x) => x.id === f.sellerProfileId) : null) ?? data.profile;

const SUPPLY_LABEL = { intra_state: "CGST + SGST", intra_ut: "CGST + UTGST", inter_state: "IGST", export: "Export (IGST)" } as const;

/** `lockType` hides the Sales / Purchase switch (the Bills section always makes purchase bills). */
export function InvoiceEditor({ data, initial, mode = "create", invoiceId, revisionOf, layout = "form", hideCancel, lockType }: { data: EditorData; initial?: Partial<EditorInitial>; mode?: "create" | "edit" | "revise"; invoiceId?: string; revisionOf?: string; layout?: "form" | "template"; hideCancel?: boolean; lockType?: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const activeRates = data.rates.filter((r) => r.active || initial?.lines?.some((l) => l.taxRateId === r.id));
  const defaultRate = activeRates.find((r) => Number(r.percentage) === 10)?.id ?? activeRates[0]?.id ?? "";
  const blank = (): Line => ({ key: k(), name: "", description: "", hsnSac: "", quantity: "1", unit: "", unitPrice: "", discount: "", taxRateId: defaultRate });
  const today = todayISO();
  const [f, setF] = React.useState<EditorInitial>({
    type: "sales", number: "", partyId: "", issueDate: today, dueDate: addDays(today, 15), poNumber: "", reference: "", paymentTerms: "Net 15",
    notes: "", terms: data.profile.defaultTerms, pricingMode: "exclusive", placeOfSupply: "", additionalCharges: "0", additionalChargesLabel: "",
    lines: [blank()], ...initial,
  });
  // Sales numbers come from the sequence; an existing draft shows the number it already has.
  const customNumber = mode !== "create" && !!initial?.number;
  const cur = sellerOf(data, f);
  const [parties, setParties] = React.useState<PartyLite[]>(data.parties);
  const [partyOpen, setPartyOpen] = React.useState(false);
  const [justAdded, setJustAdded] = React.useState<string | null>(null);
  const [adding, setAdding] = React.useState(false);
  const [partyText, setPartyText] = React.useState(() => data.parties.find((p) => p.id === initial?.partyId)?.name ?? "");
  const [preview, setPreview] = React.useState(false);
  const [confirm, setConfirm] = React.useState(false);
  const [reason, setReason] = React.useState("");
  const [busy, setBusy] = React.useState<null | "draft" | "final">(null);
  const [errors, setErrors] = React.useState<string | null>(null);

  const set = <K extends keyof EditorInitial>(key: K, v: EditorInitial[K]) => setF((x) => ({ ...x, [key]: v }));
  const setLine = (i: number, patch: Partial<Line>) => setF((x) => ({ ...x, lines: x.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) }));
  const move = (i: number, d: -1 | 1) => setF((x) => { const ls = [...x.lines]; const j = i + d; if (j < 0 || j >= ls.length) return x; [ls[i], ls[j]] = [ls[j], ls[i]]; return { ...x, lines: ls }; });

  const partyKind = f.type === "sales" ? "customer" : "vendor";
  const partyOptions = parties.filter((p) => p.kind === "both" || p.kind === partyKind);
  const typedName = partyText.trim();
  // A typed name that matches no saved party becomes a new customer/vendor, saved together with the invoice.
  const newPartyName = !f.partyId && typedName ? typedName : "";
  const party: PartyLite | undefined = parties.find((p) => p.id === f.partyId) ?? (newPartyName ? { id: "", kind: partyKind, name: newPartyName, gstin: null, state: f.placeOfSupply || cur.state, country: "India", billingAddress: "", email: null } : undefined);
  const pickParty = (text: string, picked?: PartyLite) => {
    setPartyText(picked ? picked.name : text);
    const match = picked ?? partyOptions.find((p) => p.name.trim().toLowerCase() === text.trim().toLowerCase());
    setF((x) => (x.partyId === (match?.id ?? "") ? x : { ...x, partyId: match?.id ?? "", placeOfSupply: "" }));
  };
  const place = f.placeOfSupply || party?.state || cur.state;
  const supplyType = supplyTypeFor({ supplierState: f.type === "sales" ? cur.state : party?.state ?? "", placeOfSupply: place, placeIsUT: isUTForGST(place), country: f.type === "sales" ? party?.country : "India" });

  const calc: InvoiceCalcResult | null = React.useMemo(() => {
    try {
      const lines = f.lines.filter((l) => l.taxRateId).map((l) => {
        const r = data.rates.find((x) => x.id === l.taxRateId)!;
        return { name: l.name, quantity: amt(l.quantity), unitPrice: amt(l.unitPrice), discount: amt(l.discount), rate: { id: r.id, name: r.name, percent: r.percentage, category: r.category as TaxCategory } };
      });
      return calculateInvoice({ lines, pricingMode: f.pricingMode, supplyType, additionalCharges: amt(f.additionalCharges), rounding: data.settings.taxRounding, roundOffTotal: f.type === "sales" ? data.settings.roundOffTotal : false });
    } catch { return null; }
  }, [f.lines, f.pricingMode, f.additionalCharges, f.type, supplyType, data.rates, data.settings]);

  const payload = () => ({
    type: f.type,
    number: f.type === "purchase" ? f.number : null,
    partyId: f.partyId || null,
    sellerProfileId: f.type === "sales" ? f.sellerProfileId || null : null,
    newParty: !f.partyId && newPartyName ? { kind: partyKind, name: newPartyName, state: f.placeOfSupply || cur.state, country: "India" } : null,
    issueDate: f.issueDate,
    dueDate: f.dueDate,
    poNumber: f.poNumber,
    reference: f.reference,
    paymentTerms: f.paymentTerms,
    notes: f.notes,
    terms: f.terms,
    pricingMode: f.pricingMode,
    placeOfSupply: f.placeOfSupply,
    additionalCharges: amt(f.additionalCharges),
    additionalChargesLabel: f.additionalChargesLabel,
    lines: f.lines.map(({ key: _k, ...l }) => ({ ...l, quantity: amt(l.quantity), unitPrice: amt(l.unitPrice), discount: amt(l.discount) })),
  });

  const validate = () => {
    if (!f.partyId && !newPartyName) return f.type === "sales" ? "Choose a customer or type a customer name" : "Choose a vendor or type a vendor name";
    if (f.type === "purchase" && !f.number.trim()) return "Enter the vendor's invoice number";
    if (f.dueDate < f.issueDate) return "Due date cannot be before the issue date";
    const badNum = f.lines.findIndex((l) => badAmt(l.quantity) || badAmt(l.unitPrice) || badAmt(l.discount));
    if (badNum >= 0) return `Line ${badNum + 1}: quantity, price and discount must be numbers (for example 1500 or 1,500.50)`;
    const bad = f.lines.findIndex((l) => !l.name.trim() || !l.taxRateId || !(Number(amt(l.quantity)) > 0) || !isAmt(l.unitPrice));
    if (bad >= 0) return `Line ${bad + 1}: add an item name, quantity, price and GST rate`;
    const over = f.lines.findIndex((l) => Number(amt(l.discount)) > Number(amt(l.quantity)) * Number(amt(l.unitPrice)));
    if (over >= 0) return `Line ${over + 1}: discount is larger than the line amount`;
    if (badAmt(f.additionalCharges)) return "Additional charges must be a number";
    if (calc && Number(calc.grandTotal) < 0) return "Invoice total cannot be negative";
    return null;
  };

  const submit = async (finalise: boolean) => {
    const v = validate();
    setErrors(v);
    if (v) return;
    setBusy(finalise ? "final" : "draft");
    try {
      let id: string;
      if (mode === "revise" && revisionOf) {
        id = (await apiFetch<{ id: string }>(`/api/invoices/${revisionOf}/actions`, { method: "POST", json: { action: "revise", invoice: payload(), reason } })).id;
      } else if (mode === "edit" && invoiceId) {
        id = (await apiFetch<{ id: string }>(`/api/invoices/${invoiceId}`, { method: "PATCH", json: { invoice: payload(), finalise } })).id;
      } else {
        id = (await apiFetch<{ id: string }>("/api/invoices", { method: "POST", json: { invoice: payload(), finalise } })).id;
      }
      toast({ tone: "success", title: mode === "revise" ? "Revision saved" : finalise ? "Invoice finalised" : "Draft saved", body: [newPartyName ? `New ${partyKind} ${newPartyName} added.` : "", finalise ? "Ledger, receivables and GST were updated." : ""].filter(Boolean).join(" ") || undefined });
      router.push(`/invoices/${id}`);
      router.refresh();
    } catch (e) {
      setErrors((e as Error).message);
      setBusy(null);
      setConfirm(false);
    }
  };

  const showMissing = !!errors;
  const rateOptions = (sel: string) => (
    <>
      <option value="">GST rate</option>
      {data.rates.filter((r) => r.active || r.id === sel).map((r) => <option key={r.id} value={r.id}>{r.name}{!r.active ? " (inactive)" : ""}</option>)}
    </>
  );

  const partyAdded = (p: PartyLite) => {
    setParties((x) => [...x.filter((y) => y.id !== p.id), p].sort((a, b) => a.name.localeCompare(b.name)));
    setPartyText(p.name);
    setF((x) => ({ ...x, partyId: p.id, placeOfSupply: "" }));
    setJustAdded(p.id);
    toast({ tone: "success", title: `${partyKind === "customer" ? "Customer" : "Vendor"} added`, body: `${p.name} was saved to your ${partyKind}s and selected on this invoice.` });
  };
  const quickAdd = async () => {
    if (!newPartyName || adding) return;
    setAdding(true);
    try {
      partyAdded(await apiFetch<PartyLite>("/api/parties", { method: "POST", json: { kind: partyKind, name: newPartyName, state: f.placeOfSupply || cur.state, country: "India" } }));
    } catch (e) {
      toast({ tone: "error", title: `Could not add ${partyKind}`, body: (e as Error).message });
    } finally { setAdding(false); }
  };

  const dialogs = (
    <>
      <PartyDialog open={partyOpen} onClose={() => setPartyOpen(false)} kind={partyKind} initialName={newPartyName} onCreated={partyAdded} />
      <Dialog open={preview} onClose={() => setPreview(false)} title="Invoice preview" wide footer={<><Button variant="ghost" onClick={() => window.print()}><Printer className="size-4" /> Print</Button><Button variant="secondary" onClick={() => setPreview(false)}>Close</Button></>}>
        <div className="print-area"><InvoicePaper f={f} calc={calc} data={data} party={party} supplyType={supplyType} customNumber={customNumber} /></div>
      </Dialog>
      <Dialog
        open={confirm}
        onClose={() => setConfirm(false)}
        title={mode === "revise" ? "Save revision?" : "Finalise this invoice?"}
        description={mode === "revise" ? "A revision record is kept and the accounting entries are reposted." : "A number is assigned, the ledger and GST reports are updated, and later changes need a revision or credit note."}
        footer={<><Button variant="ghost" onClick={() => setConfirm(false)}>Cancel</Button><Button variant="primary" loading={busy === "final"} disabled={mode === "revise" && !reason.trim()} onClick={() => submit(true)}>{mode === "revise" ? "Save revision" : "Finalise"}</Button></>}
      >
        <div className="rounded-xl bg-line-soft p-3 text-[13px]">
          <Row l="Taxable value" v={calc?.taxableTotal} />
          <Row l="GST" v={calc?.taxTotal} />
          <Row l="Total" v={calc?.grandTotal} bold />
        </div>
        {mode === "revise" && <Field label="Reason for revision" required className="mt-3"><Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>}
      </Dialog>
    </>
  );

  if (layout === "template") {
    const p = cur;
    const tf = "w-full rounded-lg border border-dashed border-line bg-canvas/40 px-2 py-1.5 text-[13px] outline-none transition-colors placeholder:text-faint hover:border-muted focus:border-solid focus:border-ink-2 focus:bg-white";
    const bad = (on: boolean) => (on ? "border-solid border-danger/70 bg-danger-bg" : "");
    const terms = [["Due on receipt", 0], ["Net 15", 15], ["Net 30", 30], ["Net 45", 45], ["Net 60", 60]] as const;
    const seller = f.type === "sales" ? { name: p.companyName, addr: p.address, gstin: p.gstin } : null;
    return (
      <div className="mx-auto max-w-[1000px] space-y-3">
        {mode === "revise" && (
          <div className="rounded-2xl border border-pending/30 bg-pending-bg px-4 py-3 text-[13px] text-ink-2">
            You are revising a finalised invoice. The original stays in the revision history; its journal is reversed and a new one posted.
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px] text-muted">
          {mode === "create" && !lockType ? (
            <div className="flex">
              <Segmented value={f.type} onChange={(t) => { setPartyText(""); setF((x) => ({ ...x, type: t, partyId: "", number: "" })); }} options={[{ value: "sales", label: "Sales invoice" }, { value: "purchase", label: "Purchase invoice" }]} />
            </div>
          ) : <span>Click any dashed box to edit it. Totals update as you type.</span>}
          {mode === "create" && !lockType && <span className="hidden md:inline">Click any dashed box to edit it. Totals update as you type.</span>}
          <div className="flex items-center gap-3">
          {f.type === "sales" && <SellerPicker data={data} value={f.sellerProfileId ?? ""} onChange={(id) => setF((x) => {
            const next = sellerOf(data, { type: "sales", sellerProfileId: id });
            // Swap in the new business's default terms unless the user already wrote their own.
            const terms = x.terms === sellerOf(data, x).defaultTerms ? next.defaultTerms : x.terms;
            return { ...x, sellerProfileId: id, terms };
          })} />}
          {f.type === "sales" && <LetterheadButton letterhead={p.letterhead} canEdit={data.canSetLetterhead} sellerId={p.id} />}
          <label className="flex items-center gap-2">Prices
            <select value={f.pricingMode} onChange={(e) => set("pricingMode", e.target.value as "exclusive" | "inclusive")} className="rounded-lg border border-line bg-surface px-2 py-1 text-[12.5px] text-ink-2">
              <option value="exclusive">exclude GST</option>
              <option value="inclusive">include GST</option>
            </select>
          </label>
          </div>
        </div>

        <LetterheadPaper lh={f.type === "sales" ? p.letterhead : null} className="bento-rise rounded-[22px] bg-white shadow-[var(--shadow-card)]" pad="p-6 sm:p-9">
          {/* Header */}
          <div className="flex flex-wrap items-start justify-between gap-6 border-b border-line pb-6">
            <div className="max-w-[340px]">
              {seller && p.letterhead ? (
                seller.gstin ? <div className="text-[12.5px] text-muted">GSTIN <span className="font-medium text-ink-2">{seller.gstin}</span></div> : null
              ) : seller ? (
                <>
                  {p.logoDataUrl ? <img src={p.logoDataUrl} alt="" className="mb-2 h-9 w-auto" /> : null}
                  <div className="text-[17px] font-semibold text-ink">{seller.name}</div>
                  <div className="mt-0.5 whitespace-pre-line text-[12.5px] text-muted">{seller.addr}</div>
                  {seller.gstin && <div className="text-[12.5px] text-muted">GSTIN {seller.gstin}</div>}
                </>
              ) : (
                <div className="text-[12.5px] text-muted">Purchase invoice received by <span className="font-medium text-ink-2">{p.companyName}</span></div>
              )}
            </div>
            <div className="w-full max-w-[330px] space-y-1.5">
              <div className="mb-2 text-right text-[22px] font-semibold tracking-tight text-ink">{f.type === "sales" ? "TAX INVOICE" : "PURCHASE INVOICE"}</div>
              <TRow label={f.type === "sales" ? "Invoice no." : "Vendor inv. no."}>
                {f.type === "sales" ? (
                  <div className="flex items-center justify-end gap-2 rounded-lg border border-line bg-canvas px-2 py-1.5 text-[13px]" title="Generated automatically from your numbering sequence. Each number is used once.">
                    <Lock className="size-3.5 text-faint" />
                    <span className="font-semibold text-ink">{mode === "create" ? cur.nextNumber : f.number || cur.nextNumber}</span>
                    <span className="rounded bg-line-soft px-1.5 py-px text-[10.5px] font-medium text-muted">AUTO</span>
                  </div>
                ) : (
                  <input value={f.number} onChange={(e) => set("number", e.target.value)} placeholder="As printed by the vendor" aria-label="Vendor invoice number" className={cn(tf, "text-right font-medium", bad(!!errors && !f.number.trim()))} />
                )}
              </TRow>
              {f.type === "sales" && mode === "create" && <div className="pl-[104px] text-right text-[11px] text-faint">Assigned when you save; unique for every invoice</div>}
              <TRow label="Issue date"><input type="date" value={f.issueDate} onChange={(e) => set("issueDate", e.target.value)} aria-label="Issue date" className={cn(tf, "text-right")} /></TRow>
              <TRow label="Terms">
                <select value={terms.some(([t]) => t === f.paymentTerms) ? f.paymentTerms : ""} onChange={(e) => { const t = terms.find(([x]) => x === e.target.value); if (t) setF((x) => ({ ...x, paymentTerms: t[0], dueDate: addDays(x.issueDate, t[1]) })); }} aria-label="Payment terms" className={cn(tf, "text-right")}>
                  <option value="">{f.paymentTerms && !terms.some(([t]) => t === f.paymentTerms) ? f.paymentTerms : "Custom"}</option>
                  {terms.map(([t]) => <option key={t} value={t}>{t}</option>)}
                </select>
              </TRow>
              <TRow label="Due date"><input type="date" value={f.dueDate} onChange={(e) => set("dueDate", e.target.value)} aria-label="Due date" className={cn(tf, "text-right", bad(f.dueDate < f.issueDate))} /></TRow>
              <TRow label="PO no."><input value={f.poNumber} onChange={(e) => set("poNumber", e.target.value)} placeholder="Optional" aria-label="PO number" className={cn(tf, "text-right")} /></TRow>
              <TRow label="Reference"><input value={f.reference} onChange={(e) => set("reference", e.target.value)} placeholder="Optional" aria-label="Reference" className={cn(tf, "text-right")} /></TRow>
            </div>
          </div>

          {/* Bill to / place of supply */}
          <div className="grid gap-5 border-b border-line py-6 sm:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            <div>
              <div className="mb-1.5 text-[11px] font-semibold tracking-wider text-faint uppercase">{f.type === "sales" ? "Bill to" : "Vendor"}</div>
              <PartyPicker text={partyText} options={partyOptions} selectedId={f.partyId} kind={partyKind} onChange={pickParty} />
              <div className="mt-1.5 text-[12.5px] text-muted">
                {newPartyName ? (
                  <div className="flex flex-wrap items-center gap-2 rounded-xl border border-pending/30 bg-pending-bg px-3 py-2 text-[12.5px] text-ink-2">
                    <span className="min-w-0 flex-1">&ldquo;<span className="font-medium">{newPartyName}</span>&rdquo; is not in your {partyKind}s yet.</span>
                    <Button variant="primary" loading={adding} onClick={quickAdd}><Plus className="size-3.5" /> Add {partyKind}</Button>
                    <Button variant="secondary" onClick={() => setPartyOpen(true)}>Add with GSTIN &amp; address</Button>
                  </div>
                ) : party ? (
                  <>
                    {justAdded === party.id && (
                      <div role="status" className="mb-1.5 inline-flex items-center gap-1.5 rounded-full bg-paid-bg px-2.5 py-1 text-[12px] font-medium text-paid">
                        <Check className="size-3.5" /> {party.name} added to your {partyKind}s
                      </div>
                    )}
                    {party.billingAddress && <div className="whitespace-pre-line">{party.billingAddress}</div>}
                    {party.gstin && <div>GSTIN {party.gstin}</div>}
                  </>
                ) : (
                  <button type="button" className="text-brand hover:underline" onClick={() => setPartyOpen(true)}>+ Add a new {partyKind}</button>
                )}
              </div>
            </div>
            <div>
              <div className="mb-1.5 text-[11px] font-semibold tracking-wider text-faint uppercase">Place of supply</div>
              <select value={f.placeOfSupply} onChange={(e) => set("placeOfSupply", e.target.value)} aria-label="Place of supply" className={tf}>
                <option value="">{party?.state ? `${party.state} (default)` : `${cur.state} (default)`}</option>
                {INDIAN_STATES.map((st) => <option key={st.name}>{st.name}</option>)}
              </select>
              <div className="mt-1.5 inline-flex rounded-full bg-canvas px-2.5 py-0.5 text-[12px] font-medium text-ink-2">{SUPPLY_LABEL[supplyType]}</div>
            </div>
          </div>

          {/* Line items */}
          <div className="-mx-2 overflow-x-auto px-2 pt-5">
            <table className="w-full min-w-[860px] text-[13px]">
              <thead>
                <tr className="border-b-2 border-ink text-left text-[11px] font-semibold tracking-wider text-ink-2 uppercase">
                  <th className="w-8 py-2">#</th>
                  <th className="py-2">Item / description</th>
                  <th className="w-[96px] py-2 pr-2">HSN/SAC</th>
                  <th className="w-[76px] py-2 pr-4 text-right">Qty</th>
                  <th className="w-[72px] py-2 pr-2">Unit</th>
                  <th className="w-[108px] py-2 pr-4 text-right">Rate (₹)</th>
                  <th className="w-[92px] py-2 pr-4 text-right">Disc. (₹)</th>
                  <th className="w-[112px] py-2 pr-2">GST</th>
                  <th className="w-[112px] py-2 text-right">Amount</th>
                  <th className="w-8" />
                </tr>
              </thead>
              <tbody>
                {f.lines.map((l, i) => {
                  const lc = calc?.lines[i];
                  const miss = showMissing;
                  return (
                    <tr key={l.key} className="border-b border-line-soft align-top">
                      <td className="py-2.5 pt-4 text-muted">{i + 1}</td>
                      <td className="space-y-1 py-2 pr-2">
                        <input value={l.name} onChange={(e) => setLine(i, { name: e.target.value })} placeholder="Item name" aria-label={`Item ${i + 1} name`} className={cn(tf, "font-medium", bad(miss && !l.name.trim()))} />
                        <input value={l.description} onChange={(e) => setLine(i, { description: e.target.value })} placeholder="Description (optional)" aria-label={`Item ${i + 1} description`} className={cn(tf, "py-1 text-[12px]")} />
                      </td>
                      <td className="py-2 pr-2"><input value={l.hsnSac} onChange={(e) => setLine(i, { hsnSac: e.target.value })} placeholder="—" aria-label={`Item ${i + 1} HSN/SAC`} className={tf} /></td>
                      <td className="py-2 pr-2"><input value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} inputMode="decimal" aria-label={`Item ${i + 1} quantity`} className={cn(tf, "tnum text-right", bad(badAmt(l.quantity) || (miss && !(Number(amt(l.quantity)) > 0))))} /></td>
                      <td className="py-2 pr-2"><input value={l.unit} onChange={(e) => setLine(i, { unit: e.target.value })} placeholder="pcs" aria-label={`Item ${i + 1} unit`} className={tf} /></td>
                      <td className="py-2 pr-2"><input value={l.unitPrice} onChange={(e) => setLine(i, { unitPrice: e.target.value })} inputMode="decimal" placeholder="0.00" aria-label={`Item ${i + 1} rate`} className={cn(tf, "tnum text-right", bad(badAmt(l.unitPrice) || (miss && !isAmt(l.unitPrice))))} /></td>
                      <td className="py-2 pr-2"><input value={l.discount} onChange={(e) => setLine(i, { discount: e.target.value })} inputMode="decimal" placeholder="0.00" aria-label={`Item ${i + 1} discount`} className={cn(tf, "tnum text-right", bad(badAmt(l.discount)))} /></td>
                      <td className="py-2 pr-2"><select value={l.taxRateId} onChange={(e) => setLine(i, { taxRateId: e.target.value })} aria-label={`Item ${i + 1} GST rate`} className={cn(tf, bad(miss && !l.taxRateId))}>{rateOptions(l.taxRateId)}</select></td>
                      <td className="tnum py-2.5 pt-4 text-right font-medium">{formatINR(lc?.total ?? 0)}{lc && Number(lc.taxAmount) > 0 && <div className="text-[11px] font-normal text-faint">incl. GST {formatINR(lc.taxAmount)}</div>}</td>
                      <td className="py-2 pl-1 pt-3">
                        <button type="button" onClick={() => setF((x) => ({ ...x, lines: x.lines.filter((_, j) => j !== i) }))} disabled={f.lines.length === 1} aria-label={`Remove item ${i + 1}`} title="Remove row" className="grid size-7 place-items-center rounded-lg text-faint hover:bg-danger-bg hover:text-danger disabled:opacity-25">
                          <Trash2 className="size-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <button type="button" onClick={() => set("lines", [...f.lines, { ...blank(), taxRateId: f.lines[f.lines.length - 1]?.taxRateId ?? "" }])} className="mt-3 inline-flex items-center gap-1.5 rounded-xl border border-dashed border-line px-3 py-2 text-[13px] font-medium text-ink-2 hover:border-ink-2 hover:bg-canvas">
            <Plus className="size-4" /> Add row
          </button>

          {/* Notes and totals */}
          <div className="mt-6 grid gap-8 border-t border-line pt-6 md:grid-cols-[minmax(0,1fr)_340px]">
            <div className="space-y-4">
              <div>
                <div className="mb-1.5 text-[11px] font-semibold tracking-wider text-faint uppercase">Notes</div>
                <textarea rows={3} value={f.notes} onChange={(e) => set("notes", e.target.value)} placeholder="Shown on the invoice (optional)" aria-label="Notes" className={tf} />
              </div>
              <div>
                <div className="mb-1.5 text-[11px] font-semibold tracking-wider text-faint uppercase">Terms and conditions</div>
                <textarea rows={3} value={f.terms} onChange={(e) => set("terms", e.target.value)} aria-label="Terms and conditions" className={tf} />
              </div>
              {f.type === "sales" && p.bankDetails && (
                <div>
                  <div className="mb-1 text-[11px] font-semibold tracking-wider text-faint uppercase">Bank details</div>
                  <div className="whitespace-pre-line text-[12.5px] text-muted">{p.bankDetails}</div>
                </div>
              )}
            </div>
            <div className="space-y-1.5 text-[13px]">
              <TSum l="Subtotal" v={calc?.subtotal} />
              {Number(calc?.discountTotal) > 0 && <TSum l="Discount" v={`-${calc?.discountTotal}`} />}
              <TSum l="Taxable value" v={calc?.taxableTotal} />
              {Number(calc?.cgstTotal) > 0 && <TSum l="CGST" v={calc?.cgstTotal} />}
              {Number(calc?.sgstTotal) > 0 && <TSum l="SGST" v={calc?.sgstTotal} />}
              {Number(calc?.utgstTotal) > 0 && <TSum l="UTGST" v={calc?.utgstTotal} />}
              {Number(calc?.igstTotal) > 0 && <TSum l="IGST" v={calc?.igstTotal} />}
              <div className="flex items-center gap-2 pt-1">
                <input value={f.additionalChargesLabel} onChange={(e) => set("additionalChargesLabel", e.target.value)} placeholder="Other charges (e.g. Shipping)" aria-label="Additional charges description" className={cn(tf, "min-w-0 flex-1 py-1 text-[12.5px]")} />
                <input value={f.additionalCharges === "0" ? "" : f.additionalCharges} onChange={(e) => set("additionalCharges", e.target.value)} inputMode="decimal" placeholder="0.00" aria-label="Additional charges amount" className={cn(tf, "tnum w-28 py-1 text-right", bad(badAmt(f.additionalCharges)))} />
              </div>
              {calc && Number(calc.roundOff) !== 0 && <TSum l="Round off" v={calc.roundOff} />}
              <div className="mt-2 flex items-baseline justify-between rounded-xl bg-hero px-4 py-3 text-white">
                <span className="text-[13px] font-medium">Total</span>
                <span className="tnum text-[20px] font-semibold">{formatINR(calc?.grandTotal ?? "0")}</span>
              </div>
            </div>
          </div>
        </LetterheadPaper>

        <AnimatePresence>
          {errors && <motion.div initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="rounded-xl bg-danger-bg px-4 py-2.5 text-[13px] text-danger" role="alert">{errors}</motion.div>}
        </AnimatePresence>
        <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-end gap-2 border-t border-line bg-canvas/90 py-3 backdrop-blur">
          <div className="mr-auto text-[13px] text-muted" aria-live="polite">Total <span className="tnum text-[15px] font-semibold text-ink">{formatINR(calc?.grandTotal ?? "0")}</span></div>
          {invoiceId && !hideCancel && <Button variant="ghost" onClick={() => router.push(`/invoices/${invoiceId}`)}>Cancel</Button>}
          {mode === "revise" ? (
            <Button variant="primary" onClick={() => { const v = validate(); setErrors(v); if (!v) setConfirm(true); }}>Save revision</Button>
          ) : (
            <>
              <Button variant="secondary" loading={busy === "draft"} disabled={!!busy} onClick={() => submit(false)}>Save draft</Button>
              <Button variant="primary" disabled={!!busy} onClick={() => { const v = validate(); setErrors(v); if (!v) setConfirm(true); }}>Finalise invoice</Button>
            </>
          )}
        </div>
        {dialogs}
      </div>
    );
  }

  return (
    <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_440px]">
      <div className="space-y-4">
        {mode === "revise" && (
          <div className="rounded-2xl border border-pending/30 bg-pending-bg px-4 py-3 text-[13px] text-ink-2">
            You are revising a finalised invoice. The original stays in the revision history; its journal is reversed and a new one posted. Payments already applied stay linked.
          </div>
        )}
        <Card className="p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className={cn("flex", lockType && "hidden")}>
              <Segmented disabled={mode !== "create"} value={f.type} onChange={(t) => { setPartyText(""); setF((x) => ({ ...x, type: t, partyId: "", number: "" })); }} options={[{ value: "sales", label: "Sales invoice" }, { value: "purchase", label: "Purchase invoice" }]} />
            </div>
            <div className="flex items-center gap-2 text-[12.5px] text-muted">
              Prices are
              <div className="flex">
                <Segmented size="sm" value={f.pricingMode as "exclusive" | "inclusive"} onChange={(m) => set("pricingMode", m)} options={[{ value: "exclusive", label: "GST exclusive" }, { value: "inclusive", label: "GST inclusive" }]} />
              </div>
            </div>
          </div>

          <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field label={f.type === "sales" ? "Customer" : "Vendor"} required className="lg:col-span-2">
              <div className="flex gap-2">
                <PartyPicker text={partyText} options={partyOptions} selectedId={f.partyId} kind={partyKind} onChange={pickParty} />
                <Button variant="secondary" onClick={() => setPartyOpen(true)} title={`Add a ${partyKind} with GSTIN and address`}><Plus className="size-4" /> New</Button>
              </div>
              {newPartyName ? (
                <span className="mt-1 block text-[12px] text-muted">
                  New {partyKind} <span className="font-medium text-ink-2">{newPartyName}</span> will be saved with this invoice.{" "}
                  <button type="button" className="text-brand hover:underline" onClick={(e) => { e.preventDefault(); setPartyOpen(true); }}>Add GSTIN and address</button>
                </span>
              ) : party?.gstin ? (
                <span className="mt-1 block text-[12px] text-muted">GSTIN {party.gstin}{party.state ? ` · ${party.state}` : ""}</span>
              ) : null}
            </Field>
            <Field label="Invoice number" required={f.type === "purchase"} hint={f.type === "sales" ? "Generated automatically; each number is used once" : "As printed on the vendor's invoice"}>
              {f.type === "sales" ? (
                <div className="flex h-9 items-center gap-2 rounded-xl bg-line-soft px-3 text-[13px]">
                  <Lock className="size-3.5 text-faint" />
                  <span className="font-semibold text-ink">{mode === "create" ? cur.nextNumber : f.number || cur.nextNumber}</span>
                  <span className="ml-auto rounded bg-line-soft px-1.5 py-px text-[10.5px] font-medium text-muted">AUTO</span>
                </div>
              ) : (
                <Input value={f.number} onChange={(e) => set("number", e.target.value)} placeholder="e.g. VS/24-25/118" />
              )}
            </Field>
            <Field label="Issue date" required><Input type="date" value={f.issueDate} onChange={(e) => set("issueDate", e.target.value)} /></Field>
            <Field label="Due date" required hint={<span className="flex gap-2">{[0, 15, 30, 45].map((n) => <button key={n} className="text-brand hover:underline" onClick={() => setF((x) => ({ ...x, dueDate: addDays(x.issueDate, n), paymentTerms: n ? `Net ${n}` : "Due on receipt" }))}>{n ? `Net ${n}` : "On receipt"}</button>)}</span>}>
              <Input type="date" value={f.dueDate} onChange={(e) => set("dueDate", e.target.value)} />
            </Field>
            <Field label="Place of supply" hint={`${SUPPLY_LABEL[supplyType]}${!f.placeOfSupply && newPartyName ? " · your state by default; change it if the customer is elsewhere" : !f.placeOfSupply && party?.state ? " · from party's state" : ""}`}>
              <Select value={f.placeOfSupply} onChange={(e) => set("placeOfSupply", e.target.value)}>
                <option value="">{party?.state ? `${party.state} (default)` : "Same as party state"}</option>
                {INDIAN_STATES.map((s) => <option key={s.name}>{s.name}</option>)}
              </Select>
            </Field>
            <Field label="PO number"><Input value={f.poNumber} onChange={(e) => set("poNumber", e.target.value)} /></Field>
            <Field label="Reference"><Input value={f.reference} onChange={(e) => set("reference", e.target.value)} /></Field>
            <Field label="Payment terms"><Input value={f.paymentTerms} onChange={(e) => set("paymentTerms", e.target.value)} /></Field>
          </div>
        </Card>

        <Card className="@container">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-3.5">
            <div>
              <div className="text-[14px] font-semibold">Line items</div>
              <div className="text-[12px] text-muted">{f.pricingMode === "inclusive" ? "Unit prices include GST" : "Unit prices exclude GST; GST is added on top"}</div>
            </div>
            <div className="text-[12px] text-muted">{f.lines.length} {f.lines.length === 1 ? "item" : "items"}</div>
          </div>
          <Reorder.Group axis="y" values={f.lines} onReorder={(ls) => set("lines", ls)} className="divide-y divide-line">
            <AnimatePresence initial={false}>
              {f.lines.map((l, i) => {
                const lc = calc?.lines[i];
                const priceMissing = cleanAmt(l.unitPrice) === "";
                const started = !!(l.name.trim() || priceMissing === false);
                return (
                  <LineItem key={l.key} value={l}>
                    {(startDrag) => (
                      <div className="px-4 py-4 @lg:px-5">
                        <div className="flex items-start gap-2">
                          <button type="button" onPointerDown={startDrag} className="mt-2 grid size-6 shrink-0 cursor-grab touch-none place-items-center rounded text-faint hover:bg-line-soft hover:text-muted active:cursor-grabbing" aria-label={`Drag to reorder item ${i + 1}`} title="Drag to reorder">
                            <GripVertical className="size-4" />
                          </button>
                          <div className="min-w-0 flex-1 space-y-3">
                            <div className="grid gap-3 @2xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
                              <LineField label={`Item ${i + 1}`} required>
                                <Input value={l.name} onChange={(e) => setLine(i, { name: e.target.value })} placeholder="Product or service name" />
                              </LineField>
                              <LineField label="Description">
                                <Input value={l.description} onChange={(e) => setLine(i, { description: e.target.value })} placeholder="Optional" />
                              </LineField>
                            </div>
                            <div className="grid grid-cols-2 gap-3 @md:grid-cols-3 @3xl:grid-cols-6">
                              <LineField label="Quantity" required>
                                <Input value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} inputMode="decimal" placeholder="1" className="tnum text-right" invalid={badAmt(l.quantity)} />
                              </LineField>
                              <LineField label="Unit">
                                <Input value={l.unit} onChange={(e) => setLine(i, { unit: e.target.value })} placeholder="pcs, hrs, kg" />
                              </LineField>
                              <LineField label={`Unit price (₹)`} required>
                                <Input value={l.unitPrice} onChange={(e) => setLine(i, { unitPrice: e.target.value })} inputMode="decimal" placeholder="0.00" className="tnum text-right" invalid={badAmt(l.unitPrice) || (started && priceMissing && showMissing)} />
                              </LineField>
                              <LineField label="Discount (₹)">
                                <Input value={l.discount} onChange={(e) => setLine(i, { discount: e.target.value })} inputMode="decimal" placeholder="0.00" className="tnum text-right" invalid={badAmt(l.discount)} title="Amount taken off this line before GST" />
                              </LineField>
                              <LineField label="GST rate" required>
                                <Select value={l.taxRateId} onChange={(e) => setLine(i, { taxRateId: e.target.value })}>{rateOptions(l.taxRateId)}</Select>
                              </LineField>
                              <LineField label="HSN / SAC">
                                <Input value={l.hsnSac} onChange={(e) => setLine(i, { hsnSac: e.target.value })} placeholder="Optional" />
                              </LineField>
                            </div>
                            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-canvas px-3 py-2">
                              {priceMissing ? (
                                <span className={cn("text-[12.5px]", started ? "text-pending" : "text-muted")}>Enter a unit price to calculate this line</span>
                              ) : lc ? (
                                <span className="flex flex-wrap gap-x-4 gap-y-0.5 text-[12.5px] text-muted">
                                  <span>Taxable <span className="tnum text-ink-2">{formatINR(lc.taxableAmount)}</span></span>
                                  <span>GST <span className="tnum text-ink-2">{formatINR(lc.taxAmount)}</span></span>
                                  <span>Line total <span className="tnum font-semibold text-ink">{formatINR(lc.total)}</span></span>
                                </span>
                              ) : (
                                <span className="text-[12.5px] text-muted">Choose a GST rate to calculate this line</span>
                              )}
                              <span className="flex">
                                <IconBtn label="Move up" onClick={() => move(i, -1)} disabled={i === 0}><ArrowUp className="size-3.5" /></IconBtn>
                                <IconBtn label="Move down" onClick={() => move(i, 1)} disabled={i === f.lines.length - 1}><ArrowDown className="size-3.5" /></IconBtn>
                                <IconBtn label="Duplicate line" onClick={() => setF((x) => ({ ...x, lines: [...x.lines.slice(0, i + 1), { ...l, key: k() }, ...x.lines.slice(i + 1)] }))}><Copy className="size-3.5" /></IconBtn>
                                <IconBtn label="Remove line" onClick={() => setF((x) => ({ ...x, lines: x.lines.filter((_, j) => j !== i) }))} disabled={f.lines.length === 1}><Trash2 className="size-3.5" /></IconBtn>
                              </span>
                            </div>
                          </div>
                        </div>
                      </div>
                    )}
                  </LineItem>
                );
              })}
            </AnimatePresence>
          </Reorder.Group>
          <div className="border-t border-line px-5 py-4">
            <Button variant="secondary" onClick={() => set("lines", [...f.lines, blank()])}><Plus className="size-4" /> Add another item</Button>
          </div>
          <div className="grid gap-5 border-t border-line px-5 py-4 @2xl:grid-cols-2">
            <div>
              <div className="mb-1.5 text-[12.5px] font-medium text-ink-2">Additional charges</div>
              <div className="flex gap-2">
                <Input value={f.additionalChargesLabel} onChange={(e) => set("additionalChargesLabel", e.target.value)} placeholder="e.g. Shipping" aria-label="Additional charges description" className="min-w-0 flex-1" />
                <Input value={f.additionalCharges} onChange={(e) => set("additionalCharges", e.target.value)} inputMode="decimal" placeholder="0.00" className="tnum w-32 text-right" invalid={badAmt(f.additionalCharges)} aria-label="Additional charges amount (₹)" />
              </div>
              <div className="mt-1 text-[12px] text-muted">Not taxed. Added after GST.</div>
            </div>
            <div className="space-y-1 text-[13px] @2xl:pl-6">
              <SumRow l="Taxable value" v={calc?.taxableTotal} />
              <SumRow l="GST" v={calc?.taxTotal} />
              {calc && Number(calc.additionalCharges) !== 0 && <SumRow l={f.additionalChargesLabel || "Additional charges"} v={calc.additionalCharges} />}
              {calc && Number(calc.roundOff) !== 0 && <SumRow l="Round off" v={calc.roundOff} />}
              <div className="flex items-baseline justify-between border-t border-line pt-2 text-[15px] font-semibold"><span>Total</span><span className="tnum">{formatINR(calc?.grandTotal ?? "0")}</span></div>
            </div>
          </div>
        </Card>

        <Card className="grid gap-4 p-5 sm:grid-cols-2">
          <Field label="Notes" hint="Shown on the invoice"><Textarea rows={3} value={f.notes} onChange={(e) => set("notes", e.target.value)} /></Field>
          <Field label="Terms and conditions"><Textarea rows={3} value={f.terms} onChange={(e) => set("terms", e.target.value)} /></Field>
        </Card>

        <AnimatePresence>
          {errors && (
            <motion.div initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="rounded-xl bg-danger-bg px-4 py-2.5 text-[13px] text-danger" role="alert">{errors}</motion.div>
          )}
        </AnimatePresence>
        <div className="sticky bottom-0 z-10 -mx-1 flex flex-wrap items-center justify-end gap-2 border-t border-line bg-canvas/90 px-1 py-3 backdrop-blur">
          <div className="mr-auto text-[13px] text-muted" aria-live="polite">
            Total <span className="tnum text-[15px] font-semibold text-ink">{formatINR(calc?.grandTotal ?? "0")}</span>
            <span className="ml-2 hidden sm:inline">incl. GST <span className="tnum">{formatINR(calc?.taxTotal ?? "0")}</span></span>
          </div>
          <Button variant="ghost" onClick={() => setPreview(true)}><Eye className="size-4" /> Preview</Button>
          {mode === "revise" ? (
            <Button variant="primary" onClick={() => { const v = validate(); setErrors(v); if (!v) setConfirm(true); }}>Save revision</Button>
          ) : (
            <>
              <Button variant="secondary" loading={busy === "draft"} disabled={!!busy} onClick={() => submit(false)}>Save draft</Button>
              <Button variant="primary" disabled={!!busy} onClick={() => { const v = validate(); setErrors(v); if (!v) setConfirm(true); }}>Finalise invoice</Button>
            </>
          )}
        </div>
      </div>

      <div className="xl:sticky xl:top-20 xl:self-start">
        <div className="mb-2 flex items-center justify-between text-[12px] text-muted">
          <span>Live preview</span>
          <span>{SUPPLY_LABEL[supplyType]}</span>
        </div>
        <InvoicePaper f={f} calc={calc} data={data} party={party} supplyType={supplyType} customNumber={customNumber} compact />
      </div>

      {dialogs}
    </div>
  );
}

/** One reorderable line; dragging starts only from the grip, so selecting text in a field never moves the row. */
/** Type to search saved customers/vendors, or type any new name. */
function PartyPicker({ text, options, selectedId, kind, onChange }: { text: string; options: PartyLite[]; selectedId: string; kind: string; onChange: (text: string, picked?: PartyLite) => void }) {
  const [open, setOpen] = React.useState(false);
  const [active, setActive] = React.useState(0);
  const q = text.trim().toLowerCase();
  const matches = (q && !selectedId ? options.filter((p) => p.name.toLowerCase().includes(q) || (p.gstin ?? "").toLowerCase().includes(q)) : options).slice(0, 8);
  const exact = options.some((p) => p.name.trim().toLowerCase() === q);
  const items: { party?: PartyLite; label: string }[] = [...matches.map((p) => ({ party: p, label: p.name })), ...(q && !exact ? [{ label: `Use "${text.trim()}" as a new ${kind}` }] : [])];
  const choose = (i: number) => { const it = items[i]; if (!it) return; onChange(it.party ? it.party.name : text.trim(), it.party); setOpen(false); };
  return (
    <div className="relative min-w-0 flex-1">
      <Input
        value={text}
        placeholder={`Search or type a ${kind} name`}
        aria-label={kind === "customer" ? "Customer" : "Vendor"}
        role="combobox"
        aria-expanded={open}
        autoComplete="off"
        onFocus={() => { setOpen(true); setActive(0); }}
        onBlur={() => setOpen(false)}
        onChange={(e) => { onChange(e.target.value); setOpen(true); setActive(0); }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); setActive((a) => Math.min(a + 1, items.length - 1)); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
          else if (e.key === "Enter" && open && items.length) { e.preventDefault(); choose(active); }
          else if (e.key === "Escape") setOpen(false);
        }}
      />
      {open && items.length > 0 && (
        <div role="listbox" className="absolute top-full left-0 z-20 mt-1 max-h-72 w-full min-w-[300px] overflow-auto rounded-xl bg-surface py-1 shadow-[var(--shadow-pop)]">
          {items.map((it, i) => (
            <button
              key={it.party?.id ?? "new"}
              type="button"
              role="option"
              aria-selected={i === active}
              onMouseDown={(e) => { e.preventDefault(); choose(i); }}
              onMouseEnter={() => setActive(i)}
              className={cn("flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-[13px]", i === active && "bg-line-soft", !it.party && "border-t border-line text-brand")}
            >
              {it.party ? <span className="truncate">{it.label}</span> : <span className="flex items-start gap-1.5"><Plus className="mt-0.5 size-3.5 shrink-0" />{it.label}</span>}
              {it.party?.gstin && <span className="shrink-0 text-[11.5px] text-faint">{it.party.gstin}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function LineItem<T>({ value, children }: { value: T; children: (startDrag: (e: React.PointerEvent) => void) => React.ReactNode }) {
  const controls = useDragControls();
  return (
    <Reorder.Item value={value} dragListener={false} dragControls={controls} initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} transition={{ duration: 0.18 }} className="bg-surface">
      {children((e) => controls.start(e))}
    </Reorder.Item>
  );
}
function LineField({ label, required, children }: { label: string; required?: boolean; children: React.ReactNode }) {
  return (
    <label className="block min-w-0">
      <span className="mb-1 block text-[12px] font-medium text-muted">{label}{required && <span className="text-danger"> *</span>}</span>
      {children}
    </label>
  );
}
function TRow({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="grid grid-cols-[96px_minmax(0,1fr)] items-center gap-2"><span className="text-right text-[12px] text-muted">{label}</span>{children}</label>;
}
function TSum({ l, v }: { l: string; v?: string }) {
  return <div className="flex justify-between gap-4"><span className="text-muted">{l}</span><span className="tnum text-ink-2">{formatINR(v ?? "0")}</span></div>;
}
function SumRow({ l, v }: { l: string; v?: string }) {
  return <div className="flex justify-between text-muted"><span>{l}</span><span className="tnum text-ink-2">{formatINR(v ?? "0")}</span></div>;
}
function IconBtn({ children, label, ...p }: React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return <button type="button" aria-label={label} title={label} className="grid size-7 place-items-center rounded-lg text-muted transition-colors hover:bg-line-soft hover:text-ink disabled:opacity-30" {...p}>{children}</button>;
}
function Row({ l, v, bold }: { l: string; v?: string; bold?: boolean }) {
  return <div className={cn("flex justify-between py-0.5", bold && "border-t border-line pt-1.5 font-semibold")}><span className="text-muted">{l}</span><span className="tnum">{formatINR(v ?? "0")}</span></div>;
}

export function InvoicePaper({ f, calc, data, party, supplyType, customNumber, compact }: { f: EditorInitial; calc: InvoiceCalcResult | null; data: EditorData; party?: PartyLite; supplyType: keyof typeof SUPPLY_LABEL; customNumber: boolean; compact?: boolean }) {
  const p = sellerOf(data, f);
  const seller = f.type === "sales" ? { name: p.companyName, addr: p.address, gstin: p.gstin, state: p.state } : { name: party?.name ?? "Vendor", addr: party?.billingAddress ?? "", gstin: party?.gstin, state: party?.state };
  const buyer = f.type === "sales" ? { name: party?.name ?? "Customer", addr: party?.billingAddress ?? "", gstin: party?.gstin, state: party?.state } : { name: p.companyName, addr: p.address, gstin: p.gstin, state: p.state };
  const number = f.type === "sales" && !customNumber ? p.nextNumber : f.number || "—";
  const lh = f.type === "sales" ? p.letterhead : null;
  return (
    <LetterheadPaper lh={lh} className={cn("rounded-[22px] bg-white shadow-[var(--shadow-card)]", compact ? "text-[11.5px]" : "text-[12.5px]")} pad={compact ? "p-5" : "p-8"}>
      <div className="flex items-start justify-between gap-4">
        <div>
          {lh ? (
            seller.gstin && <div className="text-muted">GSTIN <span className="font-medium text-ink-2">{seller.gstin}</span></div>
          ) : (
            <>
              {f.type === "sales" && p.logoDataUrl ? <img src={p.logoDataUrl} alt="" className="mb-2 h-8 w-auto" /> : null}
              <div className="text-[14px] font-semibold text-ink">{seller.name}</div>
              <div className="whitespace-pre-line text-muted">{seller.addr}</div>
              {seller.gstin && <div className="text-muted">GSTIN {seller.gstin}</div>}
            </>
          )}
        </div>
        <div className="text-right">
          <div className="text-[15px] font-semibold tracking-tight">{f.type === "sales" ? "Tax invoice" : "Purchase invoice"}</div>
          <div className="text-muted">No. <span className="font-medium text-ink">{number}</span></div>
          <div className="text-muted">Issued {fmtDate(f.issueDate)}</div>
          <div className="text-muted">Due {fmtDate(f.dueDate)}</div>
        </div>
      </div>
      <div className="mt-4 grid grid-cols-2 gap-4 rounded-xl bg-canvas p-3">
        <div>
          <div className="text-[10.5px] tracking-wide text-faint uppercase">Bill to</div>
          <div className="font-medium text-ink">{buyer.name}</div>
          <div className="whitespace-pre-line text-muted">{buyer.addr}</div>
          {buyer.gstin && <div className="text-muted">GSTIN {buyer.gstin}</div>}
        </div>
        <div className="text-right">
          <div className="text-[10.5px] tracking-wide text-faint uppercase">Place of supply</div>
          <div className="text-ink-2">{f.placeOfSupply || party?.state || p.state || "—"}</div>
          <div className="mt-1 text-muted">{SUPPLY_LABEL[supplyType]}</div>
          {f.poNumber && <div className="text-muted">PO {f.poNumber}</div>}
        </div>
      </div>
      <table className="mt-4 w-full">
        <thead className="border-b border-line text-left text-[10.5px] tracking-wide text-faint uppercase">
          <tr><th className="py-1.5 font-medium">Item</th><th className="py-1.5 text-right font-medium">Qty</th><th className="py-1.5 text-right font-medium">Rate</th><th className="py-1.5 text-right font-medium">GST</th><th className="py-1.5 text-right font-medium">Amount</th></tr>
        </thead>
        <tbody className="divide-y divide-line-soft">
          {f.lines.map((l, i) => (
            <tr key={l.key}>
              <td className="py-1.5 pr-2"><div className="text-ink">{l.name || <span className="text-faint">Item {i + 1}</span>}</div>{l.hsnSac && <div className="text-faint">HSN/SAC {l.hsnSac}</div>}</td>
              <td className="tnum py-1.5 text-right">{amt(l.quantity)} {l.unit}</td>
              <td className="tnum py-1.5 text-right">{formatINR(amt(l.unitPrice))}</td>
              <td className="py-1.5 text-right text-muted">{data.rates.find((r) => r.id === l.taxRateId)?.name ?? "—"}</td>
              <td className="tnum py-1.5 text-right">{formatINR(calc?.lines[i]?.total ?? 0)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-3 ml-auto w-full max-w-[260px] space-y-1">
        <Row l="Subtotal" v={calc?.subtotal} />
        {Number(calc?.discountTotal) > 0 && <Row l="Discount" v={`-${calc?.discountTotal}`} />}
        <Row l="Taxable value" v={calc?.taxableTotal} />
        {Number(calc?.cgstTotal) > 0 && <Row l="CGST" v={calc?.cgstTotal} />}
        {Number(calc?.sgstTotal) > 0 && <Row l="SGST" v={calc?.sgstTotal} />}
        {Number(calc?.utgstTotal) > 0 && <Row l="UTGST" v={calc?.utgstTotal} />}
        {Number(calc?.igstTotal) > 0 && <Row l="IGST" v={calc?.igstTotal} />}
        {Number(calc?.additionalCharges) > 0 && <Row l={f.additionalChargesLabel || "Additional charges"} v={calc?.additionalCharges} />}
        {Number(calc?.roundOff) !== 0 && calc && <Row l="Round off" v={calc.roundOff} />}
        <motion.div key={calc?.grandTotal} initial={{ opacity: 0.6 }} animate={{ opacity: 1 }} transition={{ duration: 0.2 }}><Row l="Total" v={calc?.grandTotal} bold /></motion.div>
      </div>
      {calc && calc.byRate.length > 0 && !compact && (
        <table className="mt-4 w-full text-[11px]">
          <thead className="border-b border-line text-left text-faint"><tr><th className="py-1 font-medium">GST rate</th><th className="py-1 text-right font-medium">Taxable</th><th className="py-1 text-right font-medium">CGST</th><th className="py-1 text-right font-medium">SGST/UTGST</th><th className="py-1 text-right font-medium">IGST</th></tr></thead>
          <tbody>{calc.byRate.map((b) => <tr key={b.name}><td className="py-1">{b.name}</td><td className="tnum py-1 text-right">{formatINR(b.taxableAmount)}</td><td className="tnum py-1 text-right">{formatINR(b.cgst)}</td><td className="tnum py-1 text-right">{formatINR(String(Number(b.sgst) + Number(b.utgst)))}</td><td className="tnum py-1 text-right">{formatINR(b.igst)}</td></tr>)}</tbody>
        </table>
      )}
      {(f.notes || f.terms || (f.type === "sales" && p.bankDetails)) && (
        <div className="mt-4 grid gap-3 border-t border-line pt-3 text-muted sm:grid-cols-2">
          {f.type === "sales" && p.bankDetails && <div><div className="text-[10.5px] tracking-wide text-faint uppercase">Bank details</div><div className="whitespace-pre-line">{p.bankDetails}</div></div>}
          {f.notes && <div><div className="text-[10.5px] tracking-wide text-faint uppercase">Notes</div><div className="whitespace-pre-line">{f.notes}</div></div>}
          {f.terms && <div className="sm:col-span-2"><div className="text-[10.5px] tracking-wide text-faint uppercase">Terms</div><div className="whitespace-pre-line">{f.terms}</div></div>}
        </div>
      )}
    </LetterheadPaper>
  );
}

/** Which of the saved businesses issues this sales invoice. Hidden until a second business profile exists. */
function SellerPicker({ data, value, onChange }: { data: EditorData; value: string; onChange: (id: string) => void }) {
  const options = data.sellers.filter((x) => !x.archived || (x.id ?? "") === value);
  if (options.length < 2) {
    return data.canSetLetterhead ? <a href="/settings?biz=new" className="hidden text-[12.5px] font-medium text-muted underline-offset-2 hover:text-ink hover:underline lg:inline">+ Add business</a> : null;
  }
  return (
    <label className="flex items-center gap-2">From
      <select value={value} onChange={(e) => onChange(e.target.value)} className="max-w-[200px] truncate rounded-lg border border-line bg-surface px-2 py-1 text-[12.5px] font-medium text-ink-2" aria-label="Business issuing this invoice">
        {options.map((x) => <option key={x.id ?? "main"} value={x.id ?? ""}>{x.companyName}{x.id ? "" : " (main)"}</option>)}
      </select>
    </label>
  );
}
