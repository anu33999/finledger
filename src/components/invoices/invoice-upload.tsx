"use client";

import * as React from "react";
import Link from "next/link";
import { AnimatePresence, motion } from "motion/react";
import { AlertTriangle, CheckCircle2, Copy, FileUp, Loader2, Plus, Trash2, UploadCloud, XCircle } from "lucide-react";
import { cn } from "@/lib/cn";
import { D, formatINR, inputAmount } from "@/lib/money";
import { apiFetch } from "@/lib/client";
import { calculateInvoice, type TaxCategory } from "@/lib/tax";
import { todayISO } from "@/lib/status";
import { Badge, Button, Card, CardHeader, Confidence, EmptyState, Field, Input, Select, useToast } from "../ui";
import { fmtDate } from "../accounts/accounts-view";

type F = { value: string | null; confidence: number };
type Cand = {
  fields: Record<string, F>;
  lines: { name: string; hsnSac: string | null; quantity: string; unit: string | null; unitPrice: string; discount: string; taxPercent: string | null; confidence: number }[];
  suggestedType: "sales" | "purchase" | null;
  typeConfidence: number;
  method: string;
  warnings: string[];
  duplicateOf?: { kind: "duplicate" | "conflict"; invoiceId: string; number: string; differences: string[] } | null;
};
type Result = { fileName: string; outcome: "pending_review" | "duplicate" | "failed"; uploadId?: string; message: string; existingInvoiceId?: string; candidates?: Cand[] };
type Rate = { id: string; name: string; percentage: string; category: string };
type Hist = { id: string; fileName: string; outcome: string; message: string | null; relatedInvoiceId: string | null; invoiceType?: "sales" | "purchase" | null; createdAt: string; extracted: { candidates?: Cand[]; confirmed?: { index: number }[] } | null };

const ACCEPT = ".pdf,.jpg,.jpeg,.png,.csv,.xlsx";

/** `bills` = the Bills section: wording says bills and every file is saved as a purchase (vendor) bill. */
export function InvoiceUpload({ rates, bills }: { rates: Rate[]; bills?: boolean }) {
  const toast = useToast();
  const [drag, setDrag] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [results, setResults] = React.useState<Result[]>([]);
  const [files, setFiles] = React.useState<Record<string, string>>({});
  const [history, setHistory] = React.useState<Hist[] | null>(null);
  const input = React.useRef<HTMLInputElement>(null);
  // In Bills, list only uploads that became (or are waiting to become) bills; sales invoice uploads stay in Invoices.
  const isBill = (h: Hist) => h.invoiceType ? h.invoiceType === "purchase" : h.outcome === "pending_review" ? (h.extracted?.candidates ?? []).some((c) => c.suggestedType !== "sales") : false;
  const loadHistory = React.useCallback(() => apiFetch<Hist[]>("/api/invoices/upload").then((rows) => setHistory(bills ? rows.filter(isBill) : rows)).catch(() => setHistory([])),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [bills]);
  React.useEffect(() => { loadHistory(); }, [loadHistory]);

  const send = async (list: FileList | File[]) => {
    const arr = Array.from(list);
    if (!arr.length) return;
    setBusy(true);
    const fd = new FormData();
    arr.forEach((f) => fd.append("files", f));
    setFiles((x) => ({ ...x, ...Object.fromEntries(arr.map((f) => [f.name.replace(/[^\w.\- ()]/g, "_"), URL.createObjectURL(f)])) }));
    try {
      const r = await apiFetch<{ results: Result[] }>("/api/invoices/upload", { method: "POST", body: fd });
      const results = bills ? r.results.map((x) => ({ ...x, candidates: x.candidates?.map((c) => ({ ...c, suggestedType: "purchase" as const })) })) : r.results;
      setResults((x) => [...results, ...x]);
      const dups = r.results.filter((x) => x.outcome === "duplicate").length;
      const failed = r.results.filter((x) => x.outcome === "failed").length;
      toast({ tone: failed ? "warning" : "success", title: `${r.results.length} file${r.results.length > 1 ? "s" : ""} processed`, body: [dups && `${dups} duplicate skipped`, failed && `${failed} failed`].filter(Boolean).join(" · ") || "Review the extracted details below." });
      loadHistory();
    } catch (e) {
      toast({ tone: "error", title: "Upload failed", body: (e as Error).message });
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  };

  const pendingFromHistory = (history ?? []).filter((h) => h.outcome === "pending_review" && !results.some((r) => r.uploadId === h.id));

  return (
    <div className="space-y-5">
      <motion.div
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); send(e.dataTransfer.files); }}
        animate={{ scale: drag ? 1.005 : 1 }}
        className={cn("relative flex flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 py-10 text-center transition-colors", drag ? "border-brand bg-brand-50/60" : "border-line bg-surface")}
      >
        {busy ? <Loader2 className="size-8 animate-spin text-brand" /> : <UploadCloud className={cn("size-8", drag ? "text-brand" : "text-faint")} />}
        <div className="mt-3 text-[14px] font-medium">{busy ? "Reading files…" : bills ? "Drop bills here" : "Drop invoices here"}</div>
        <div className="mt-1 text-[12.5px] text-muted">PDF, JPG, PNG, CSV or XLSX · several files at once · originals are kept</div>
        <Button variant="secondary" className="mt-4" onClick={() => input.current?.click()} disabled={busy}><FileUp className="size-4" /> Choose files</Button>
        <input ref={input} type="file" multiple accept={ACCEPT} className="hidden" onChange={(e) => e.target.files && send(e.target.files)} />
        <div className="mt-4 max-w-xl text-[11.5px] text-faint">
          Nothing is saved until you confirm. Each file is checked against earlier uploads (file fingerprint), invoice number, party, date and amount, so the same {bills ? "bill" : "invoice"} cannot be recorded twice.
        </div>
      </motion.div>

      <AnimatePresence initial={false}>
        {results.map((r, i) => (
          <motion.div key={`${r.fileName}-${r.uploadId ?? i}`} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
            <ResultCard r={r} rates={rates} preview={files[r.fileName]} onDone={loadHistory} />
          </motion.div>
        ))}
        {pendingFromHistory.map((h) => (
          <motion.div key={h.id} initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
            <ResultCard r={{ fileName: h.fileName, outcome: "pending_review", uploadId: h.id, message: "Waiting for review", candidates: h.extracted?.candidates ?? [] }} confirmedIdx={(h.extracted?.confirmed ?? []).map((c) => c.index)} rates={rates} onDone={loadHistory} />
          </motion.div>
        ))}
      </AnimatePresence>

      <Card>
        <CardHeader title="Upload history" description="Every file and what happened to it" />
        {history === null ? (
          <div className="space-y-2 px-5 pb-5">{[0, 1, 2].map((i) => <div key={i} className="skeleton h-9 rounded-lg" />)}</div>
        ) : history.length === 0 ? (
          <EmptyState icon={FileUp} title="No uploads yet" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead className="border-y border-line bg-canvas text-left text-[11.5px] text-muted"><tr><th className="px-5 py-2 font-medium">File</th><th className="px-3 py-2 font-medium">Result</th><th className="px-3 py-2 font-medium">Details</th><th className="px-5 py-2 font-medium">Uploaded</th></tr></thead>
              <tbody className="divide-y divide-line-soft">
                {history.map((h) => (
                  <tr key={h.id}>
                    <td className="max-w-[260px] truncate px-5 py-2.5 font-medium">{h.fileName}</td>
                    <td className="px-3 py-2.5"><OutcomeBadge o={h.outcome} /></td>
                    <td className="px-3 py-2.5 text-muted">{h.message}{h.relatedInvoiceId && <> · <Link className="text-brand hover:underline" href={`/invoices/${h.relatedInvoiceId}`}>Open invoice</Link></>}</td>
                    <td className="px-5 py-2.5 whitespace-nowrap text-muted">{new Date(h.createdAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

function OutcomeBadge({ o }: { o: string }) {
  const m: Record<string, [string, "success" | "warn" | "danger" | "info" | "neutral"]> = { success: ["Saved", "success"], duplicate: ["Duplicate skipped", "warn"], conflict: ["Conflict – review", "danger"], failed: ["Failed", "danger"], pending_review: ["Needs review", "info"] };
  const [l, tone] = m[o] ?? [o, "neutral"];
  return <Badge tone={tone}>{l}</Badge>;
}

function ResultCard({ r, rates, preview, onDone, confirmedIdx = [] }: { r: Result; rates: Rate[]; preview?: string; onDone: () => void; confirmedIdx?: number[] }) {
  const toast = useToast();
  const [discarded, setDiscarded] = React.useState(false);
  if (discarded) return null;
  if (r.outcome !== "pending_review")
    return (
      <Card className={cn("flex items-start gap-3 p-4", r.outcome === "failed" ? "border-danger/30" : "border-pending/30")}>
        {r.outcome === "failed" ? <XCircle className="mt-0.5 size-5 text-danger" /> : <Copy className="mt-0.5 size-5 text-pending" />}
        <div className="text-[13px]">
          <div className="font-medium">{r.fileName}</div>
          <div className="text-muted">{r.message}</div>
          {r.existingInvoiceId && <Link href={`/invoices/${r.existingInvoiceId}`} className="mt-1 inline-block text-brand hover:underline">Open existing invoice</Link>}
        </div>
      </Card>
    );
  const isPdf = preview && r.fileName.toLowerCase().endsWith(".pdf");
  const isImg = preview && /\.(png|jpe?g)$/i.test(r.fileName);
  return (
    <Card>
      <CardHeader
        title={r.fileName}
        description={r.message}
        action={<Button size="sm" variant="ghost" onClick={async () => { await apiFetch(`/api/invoices/upload/${r.uploadId}`, { method: "POST", json: { action: "discard" } }); setDiscarded(true); toast({ tone: "info", title: "Upload discarded" }); onDone(); }}><Trash2 className="size-3.5" /> Discard</Button>}
      />
      <div className={cn("grid gap-4 px-5 pb-5", (isPdf || isImg) && "lg:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]")}>
        {(isPdf || isImg) && (
          <div className="overflow-hidden rounded-xl bg-line-soft">
            {isPdf ? <iframe src={preview} title={`Original ${r.fileName}`} className="h-[560px] w-full" /> : <img src={preview} alt={`Original ${r.fileName}`} className="max-h-[560px] w-full object-contain" />}
          </div>
        )}
        <div className="space-y-4">
          {(r.candidates ?? []).map((c, i) => <CandidateForm key={i} c={c} index={i} uploadId={r.uploadId!} rates={rates} done={confirmedIdx.includes(i)} onDone={onDone} />)}
        </div>
      </div>
    </Card>
  );
}

type LineState = { name: string; hsnSac: string; quantity: string; unit: string; unitPrice: string; discount: string; taxRateId: string; extractedPct: string | null };

function CandidateForm({ c, index, uploadId, rates, done, onDone }: { c: Cand; index: number; uploadId: string; rates: Rate[]; done: boolean; onDone: () => void }) {
  const toast = useToast();
  const v = (k: string) => c.fields[k]?.value ?? "";
  const rateFor = (pct: string | null) => (pct === null ? "" : rates.find((r) => D(r.percentage).eq(D(pct)))?.id ?? "");
  const headerPct = v("taxPercent") || (v("taxableAmount") && v("taxAmount") && Number(v("taxableAmount")) ? D(v("taxAmount")).div(v("taxableAmount")).times(100).toDecimalPlaces(2).toString() : null);
  const initialLines: LineState[] = c.lines.length
    ? c.lines.map((l) => ({ name: l.name, hsnSac: l.hsnSac ?? "", quantity: l.quantity, unit: l.unit ?? "", unitPrice: l.unitPrice, discount: l.discount || "0", taxRateId: rateFor(l.taxPercent ?? headerPct), extractedPct: l.taxPercent ?? headerPct }))
    : [{ name: "As per uploaded invoice", hsnSac: "", quantity: "1", unit: "", unitPrice: v("taxableAmount"), discount: "0", taxRateId: rateFor(headerPct), extractedPct: headerPct }];
  const [type, setType] = React.useState<"sales" | "purchase">(c.suggestedType ?? "purchase");
  const [f, setF] = React.useState({
    number: v("invoiceNumber"), issueDate: v("invoiceDate") || "", dueDate: v("dueDate") || "", currency: v("currency") || "INR", poNumber: v("poNumber"),
    partyName: type === "sales" ? v("customerName") : v("supplierName"), partyGstin: type === "sales" ? v("customerGstin") : v("supplierGstin"),
  });
  const [lines, setLines] = React.useState<LineState[]>(initialLines);
  const [state, setState] = React.useState<{ busy: boolean; result?: { outcome: string; invoiceId: string; message: string }; error?: string }>({ busy: false });
  const switchType = (t: "sales" | "purchase") => { setType(t); setF((x) => ({ ...x, partyName: t === "sales" ? v("customerName") : v("supplierName"), partyGstin: t === "sales" ? v("customerGstin") : v("supplierGstin") })); };

  const calc = React.useMemo(() => {
    try {
      return calculateInvoice({
        lines: lines.filter((l) => l.taxRateId).map((l) => { const r = rates.find((x) => x.id === l.taxRateId)!; return { name: l.name, quantity: inputAmount(l.quantity), unitPrice: inputAmount(l.unitPrice), discount: inputAmount(l.discount), rate: { id: r.id, name: r.name, percent: r.percentage, category: r.category as TaxCategory } }; }),
        pricingMode: "exclusive", supplyType: "intra_state", roundOffTotal: false,
      });
    } catch { return null; }
  }, [lines, rates]);
  const extractedTotal = v("totalAmount");
  const totalMismatch = extractedTotal && calc && D(extractedTotal).minus(calc.grandTotal).abs().gt(1);
  const unmatchedRate = lines.find((l) => !l.taxRateId && l.extractedPct);

  const confirm = async () => {
    if (!f.number.trim()) return setState({ busy: false, error: "Invoice number is required" });
    if (!f.partyName.trim()) return setState({ busy: false, error: `${type === "sales" ? "Customer" : "Vendor"} name is required` });
    if (!f.issueDate) return setState({ busy: false, error: "Invoice date is required" });
    if (lines.some((l) => !l.taxRateId)) return setState({ busy: false, error: "Choose a GST rate for every line" });
    setState({ busy: true });
    try {
      const res = await apiFetch<{ outcome: string; invoiceId: string; message: string }>(`/api/invoices/upload/${uploadId}`, {
        method: "POST",
        json: {
          action: "confirm",
          candidateIndex: index,
          party: { name: f.partyName, gstin: f.partyGstin || null },
          invoice: { type, number: f.number, issueDate: f.issueDate, dueDate: f.dueDate && f.dueDate >= f.issueDate ? f.dueDate : f.issueDate, currency: f.currency || "INR", poNumber: f.poNumber || null, pricingMode: "exclusive", lines: lines.map(({ extractedPct: _x, ...l }) => ({ ...l, quantity: l.quantity || "1", discount: l.discount || "0" })) },
        },
      });
      setState({ busy: false, result: res });
      toast({ tone: res.outcome === "success" ? "success" : "warning", title: res.outcome === "success" ? `Invoice ${f.number} saved` : res.outcome === "duplicate" ? "Duplicate – nothing changed" : "Conflict – nothing overwritten", body: res.message });
      onDone();
    } catch (e) { setState({ busy: false, error: (e as Error).message }); }
  };

  if (done || state.result)
    return (
      <div className={cn("flex items-start gap-3 rounded-xl border p-3 text-[13px]", state.result?.outcome === "conflict" ? "border-danger/30 bg-danger-bg" : state.result?.outcome === "duplicate" ? "border-pending/30 bg-pending-bg" : "border-paid/30 bg-paid-bg")}>
        {state.result?.outcome === "conflict" ? <AlertTriangle className="size-4 text-danger" /> : state.result?.outcome === "duplicate" ? <Copy className="size-4 text-pending" /> : <CheckCircle2 className="size-4 text-paid" />}
        <div>
          <div className="font-medium">{f.number || `Invoice ${index + 1}`}</div>
          <div className="text-ink-2">{state.result?.message ?? "Already saved"}</div>
          {state.result && <Link href={`/invoices/${state.result.invoiceId}`} className="text-brand hover:underline">Open invoice</Link>}
        </div>
      </div>
    );

  return (
    <div className="rounded-2xl border border-line p-4">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <span className="text-[13px] font-semibold">Extracted invoice {index + 1}</span>
        <Badge>{c.method === "ai" ? "AI extraction" : c.method === "table" ? "Spreadsheet" : c.method === "ocr" ? "OCR" : c.method === "none" ? "No text found" : "Text layer"}</Badge>
        <span className="ml-auto flex items-center gap-1 text-[12px] text-muted">Type
          <Select value={type} onChange={(e) => switchType(e.target.value as "sales" | "purchase")} className="h-7 w-auto text-[12px]"><option value="purchase">Purchase (from vendor)</option><option value="sales">Sales (to customer)</option></Select>
          {c.suggestedType && <Confidence value={c.typeConfidence} />}
        </span>
      </div>
      {c.warnings.map((w) => <div key={w} className="mb-2 flex gap-2 rounded-xl bg-pending-bg px-3 py-2 text-[12.5px] text-ink-2"><AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-pending" />{w}</div>)}
      {c.duplicateOf && (
        <div className={cn("mb-3 rounded-xl px-3 py-2 text-[12.5px]", c.duplicateOf.kind === "duplicate" ? "bg-pending-bg" : "bg-danger-bg")}>
          <span className="font-medium">{c.duplicateOf.kind === "duplicate" ? "Already recorded:" : "Conflicts with existing invoice:"}</span> {c.duplicateOf.number}
          {c.duplicateOf.differences.length > 0 && <> ({c.duplicateOf.differences.join("; ")})</>}. Confirming will not overwrite it. <Link href={`/invoices/${c.duplicateOf.invoiceId}`} className="text-brand hover:underline">Open existing</Link>
        </div>
      )}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Field label="Invoice number" required hint={<Confidence value={c.fields.invoiceNumber?.confidence ?? 0} />}><Input value={f.number} onChange={(e) => setF({ ...f, number: e.target.value })} invalid={!f.number} /></Field>
        <Field label="Invoice date" required hint={<Confidence value={c.fields.invoiceDate?.confidence ?? 0} />}><Input type="date" value={f.issueDate} onChange={(e) => setF({ ...f, issueDate: e.target.value })} max={todayISO()} invalid={!f.issueDate} /></Field>
        <Field label="Due date" hint={<Confidence value={c.fields.dueDate?.confidence ?? 0} />}><Input type="date" value={f.dueDate} onChange={(e) => setF({ ...f, dueDate: e.target.value })} /></Field>
        <Field label={type === "sales" ? "Customer" : "Vendor"} required hint={<Confidence value={c.fields[type === "sales" ? "customerName" : "supplierName"]?.confidence ?? 0} />}><Input value={f.partyName} onChange={(e) => setF({ ...f, partyName: e.target.value })} invalid={!f.partyName} /></Field>
        <Field label="GSTIN" hint={<Confidence value={c.fields[type === "sales" ? "customerGstin" : "supplierGstin"]?.confidence ?? 0} />}><Input value={f.partyGstin} onChange={(e) => setF({ ...f, partyGstin: e.target.value.toUpperCase() })} maxLength={15} /></Field>
        <Field label="Currency"><Input value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value.toUpperCase() })} maxLength={3} /></Field>
      </div>

      <div className="mt-4 overflow-x-auto rounded-xl border border-line">
        <table className="w-full text-[12.5px]">
          <thead className="bg-canvas text-left text-[11px] text-muted"><tr><th className="px-3 py-1.5 font-medium">Item</th><th className="px-2 py-1.5 font-medium">HSN/SAC</th><th className="px-2 py-1.5 text-right font-medium">Qty</th><th className="px-2 py-1.5 text-right font-medium">Unit price</th><th className="px-2 py-1.5 font-medium">GST rate</th><th className="w-8" /></tr></thead>
          <tbody className="divide-y divide-line-soft">
            {lines.map((l, i) => {
              const up = (p: Partial<LineState>) => setLines((x) => x.map((y, j) => (j === i ? { ...y, ...p } : y)));
              return (
                <tr key={i}>
                  <td className="px-2 py-1.5"><Input className="h-8" value={l.name} onChange={(e) => up({ name: e.target.value })} /></td>
                  <td className="px-1 py-1.5"><Input className="h-8 w-24" value={l.hsnSac} onChange={(e) => up({ hsnSac: e.target.value })} /></td>
                  <td className="px-1 py-1.5"><Input className="h-8 w-20 text-right" value={l.quantity} onChange={(e) => up({ quantity: e.target.value })} /></td>
                  <td className="px-1 py-1.5"><Input className="h-8 w-28 text-right" value={l.unitPrice} onChange={(e) => up({ unitPrice: e.target.value })} /></td>
                  <td className="px-1 py-1.5">
                    <Select className={cn("h-8", !l.taxRateId && "border-danger")} value={l.taxRateId} onChange={(e) => up({ taxRateId: e.target.value })}>
                      <option value="">{l.extractedPct ? `${l.extractedPct}% – choose rate` : "Choose rate"}</option>
                      {rates.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                    </Select>
                  </td>
                  <td className="pr-2"><button className="text-faint hover:text-danger disabled:opacity-30" disabled={lines.length === 1} onClick={() => setLines((x) => x.filter((_, j) => j !== i))} aria-label="Remove line"><Trash2 className="size-3.5" /></button></td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <button className="flex w-full items-center gap-1.5 border-t border-line-soft px-3 py-2 text-[12.5px] text-brand hover:bg-canvas" onClick={() => setLines((x) => [...x, { name: "", hsnSac: "", quantity: "1", unit: "", unitPrice: "", discount: "0", taxRateId: rates[0]?.id ?? "", extractedPct: null }])}><Plus className="size-3.5" /> Add line</button>
      </div>
      {unmatchedRate && <div className="mt-2 text-[12px] text-pending">The document shows {unmatchedRate.extractedPct}% GST, which is not one of your configured rates. Pick the correct rate or add it under GST → Rates. Nothing is assumed.</div>}

      <div className="mt-3 grid gap-2 rounded-xl bg-canvas p-3 text-[12.5px] sm:grid-cols-3">
        <Cmp l="Taxable" doc={v("taxableAmount")} calc={calc?.taxableTotal} conf={c.fields.taxableAmount?.confidence} />
        <Cmp l="GST" doc={v("taxAmount")} calc={calc?.taxTotal} conf={c.fields.taxAmount?.confidence} />
        <Cmp l="Total" doc={extractedTotal} calc={calc?.grandTotal} conf={c.fields.totalAmount?.confidence} />
      </div>
      {totalMismatch && <div className="mt-2 text-[12px] text-danger">The calculated total differs from the document by {formatINR(D(extractedTotal).minus(calc!.grandTotal).abs())}. Check quantities, prices and the GST rate before saving.</div>}
      {state.error && <div className="mt-3 rounded-xl bg-danger-bg px-3 py-2 text-[12.5px] text-danger">{state.error}</div>}
      <div className="mt-4 flex justify-end">
        <Button variant="primary" loading={state.busy} onClick={confirm}>Confirm and save invoice</Button>
      </div>
      <p className="mt-2 text-right text-[11.5px] text-faint">Saved as a finalised invoice with the original file attached. Dates shown as {f.issueDate ? fmtDate(f.issueDate) : "—"}.</p>
    </div>
  );
}

function Cmp({ l, doc, calc, conf }: { l: string; doc: string; calc?: string; conf?: number }) {
  const same = doc && calc && D(doc).minus(calc).abs().lte(1);
  return (
    <div>
      <div className="text-muted">{l}</div>
      <div className="tnum font-medium">{formatINR(calc ?? 0)} <span className="font-normal text-faint">calculated</span></div>
      <div className={cn("tnum text-[11.5px]", !doc ? "text-faint" : same ? "text-paid" : "text-pending")}>{doc ? `${formatINR(doc)} on document` : "Not found on document"} {conf ? `· ${Math.round(conf * 100)}%` : ""}</div>
    </div>
  );
}
