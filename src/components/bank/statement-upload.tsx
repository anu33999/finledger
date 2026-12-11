"use client";

import * as React from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { AnimatePresence, motion } from "motion/react";
import { AlertTriangle, CheckCircle2, FileSpreadsheet, KeyRound, Loader2, UploadCloud, XCircle } from "lucide-react";
import { cn } from "@/lib/cn";
import { formatINR } from "@/lib/money";
import { apiFetch } from "@/lib/client";
import { CATEGORY_LABEL } from "@/lib/bank-labels";
import { Badge, Button, Card, CardHeader, Checkbox, Field, Input, Select, SuccessCheck, useToast } from "../ui";
import { fmtDate } from "../accounts/accounts-view";

type Row = { row: number; txnDate: string; description: string; reference: string | null; utr: string | null; chequeNumber: string | null; direction: "credit" | "debit"; amount: string; runningBalance: string | null; category: string; state: "new" | "duplicate" | "review"; note?: string };
type Preview = { rows: Row[]; errors: { row: number; raw: string; error: string }[]; checks: { label: string; ok: boolean; detail: string }[]; openingBalance: string | null; closingBalance: string | null; periodFrom: string | null; periodTo: string | null; summary: { detected: number; new: number; duplicate: number; review: number; failed: number; credits: string; debits: string } };
type Staged =
  | { status: "duplicate"; statementId: string; message: string }
  | { status: "needs_password"; message: string }
  | { status: "needs_mapping"; statementId: string; headerRow: number; header: string[]; sample: string[][]; guess: null }
  | { status: "preview"; statementId: string; preview: Preview };
type Done = { already: boolean; counts: { detected: number; imported: number; duplicate: number; review: number; failed: number }; auto: { reconciled: number; suggested: number } };

const ROLES = [["ignore", "Ignore"], ["date", "Transaction date"], ["valueDate", "Value date"], ["description", "Description / narration"], ["reference", "Reference / UTR / cheque"], ["debit", "Debit (withdrawal)"], ["credit", "Credit (deposit)"], ["amount", "Amount (signed or with Dr/Cr)"], ["drcr", "Dr / Cr indicator"], ["balance", "Running balance"]] as const;

export function StatementUpload({ banks }: { banks: { id: string; label: string }[] }) {
  const sp = useSearchParams();
  const toast = useToast();
  const [bank, setBank] = React.useState(sp.get("bank") ?? banks[0]?.id ?? "");
  const [file, setFile] = React.useState<File | null>(null);
  const [password, setPassword] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [staged, setStaged] = React.useState<Staged | null>(null);
  const [mapping, setMapping] = React.useState<string[]>([]);
  const [include, setInclude] = React.useState<number[]>([]);
  const [done, setDone] = React.useState<Done | null>(null);
  const [drag, setDrag] = React.useState(false);
  const inputRef = React.useRef<HTMLInputElement>(null);

  if (!banks.length) return <Card className="p-6 text-[13px] text-muted">Add a bank account first. <Link href="/bank?tab=add" className="text-brand hover:underline">Add bank</Link></Card>;

  const reset = () => { setFile(null); setStaged(null); setDone(null); setError(null); setPassword(""); setInclude([]); if (inputRef.current) inputRef.current.value = ""; };
  const upload = async (f = file, pw = password) => {
    if (!f) return;
    setBusy(true);
    setError(null);
    const fd = new FormData();
    fd.append("file", f);
    fd.append("bankAccountId", bank);
    if (pw) fd.append("password", pw);
    try {
      const r = await apiFetch<Staged>("/api/bank/statements", { method: "POST", body: fd });
      setStaged(r);
      if (r.status === "needs_mapping") setMapping(r.header.map(() => "ignore"));
      if (r.status === "preview") setPassword("");
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const applyMap = async () => {
    if (staged?.status !== "needs_mapping") return;
    setBusy(true);
    setError(null);
    try { setStaged(await apiFetch<Staged>(`/api/bank/statements/${staged.statementId}`, { method: "POST", json: { action: "map", mapping: { headerRow: staged.headerRow, columns: mapping } } })); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const doImport = async () => {
    if (staged?.status !== "preview") return;
    setBusy(true);
    try {
      const r = await apiFetch<Done>(`/api/bank/statements/${staged.statementId}`, { method: "POST", json: { action: "import", includeReviewRows: include } });
      setDone(r);
      toast({ tone: "success", title: `${r.counts.imported} transactions imported`, body: r.auto.reconciled ? `${r.auto.reconciled} reconciled automatically.` : undefined });
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const discard = async () => {
    if (staged && "statementId" in staged && staged.status !== "duplicate") await apiFetch(`/api/bank/statements/${staged.statementId}`, { method: "POST", json: { action: "discard" } }).catch(() => {});
    reset();
  };

  if (done)
    return (
      <Card className="mx-auto max-w-2xl p-8 text-center">
        <div className="mx-auto w-fit"><SuccessCheck /></div>
        <div className="mt-3 text-[17px] font-semibold">{done.already ? "Statement was already imported" : "Statement imported"}</div>
        <div className="mx-auto mt-5 grid max-w-lg grid-cols-2 gap-3 text-left sm:grid-cols-3">
          <Count l="Detected" v={done.counts.detected} />
          <Count l="Imported" v={done.counts.imported} tone="text-paid" />
          <Count l="Duplicates skipped" v={done.counts.duplicate} />
          <Count l="Left for review" v={done.counts.review} tone={done.counts.review ? "text-pending" : undefined} />
          <Count l="Failed rows" v={done.counts.failed} tone={done.counts.failed ? "text-danger" : undefined} />
          <Count l="Auto-reconciled" v={done.auto.reconciled} tone="text-brand" />
        </div>
        {done.auto.suggested > 0 && <div className="mt-4 text-[13px] text-muted">{done.auto.suggested} transactions have suggested matches waiting for your confirmation.</div>}
        <div className="mt-6 flex justify-center gap-2">
          <Button variant="secondary" onClick={reset}>Upload another</Button>
          <Link href={`/bank?tab=reconciliation&bank=${bank}`} className="inline-flex h-9 items-center rounded-xl bg-brand px-3.5 text-[13px] font-medium text-white hover:bg-brand-600">Go to reconciliation</Link>
        </div>
      </Card>
    );

  return (
    <div className="space-y-5">
      {!staged || staged.status === "needs_password" || staged.status === "duplicate" ? (
        <Card className="p-6">
          <div className="grid gap-4 sm:grid-cols-[260px_1fr]">
            <Field label="Bank account" required><Select value={bank} onChange={(e) => setBank(e.target.value)}>{banks.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}</Select></Field>
            <div
              onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
              onDragLeave={() => setDrag(false)}
              onDrop={(e) => { e.preventDefault(); setDrag(false); const f = e.dataTransfer.files[0]; if (f) { setFile(f); setStaged(null); upload(f, ""); } }}
              className={cn("flex flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 py-8 text-center transition-colors", drag ? "border-brand bg-brand-50/60" : "border-line")}
            >
              {busy ? <Loader2 className="size-7 animate-spin text-brand" /> : <UploadCloud className="size-7 text-faint" />}
              <div className="mt-2 text-[13.5px] font-medium">{file ? file.name : "Drop a bank statement"}</div>
              <div className="mt-1 text-[12px] text-muted">PDF (including password-protected or scanned), Excel (XLS, XLSX), CSV, TXT or a photo</div>
              <Button variant="secondary" className="mt-3" disabled={busy} onClick={() => inputRef.current?.click()}>Choose file</Button>
              <input ref={inputRef} type="file" accept=".pdf,.csv,.xls,.xlsx,.ods,.txt,.tsv,.png,.jpg,.jpeg" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) { setFile(f); setStaged(null); upload(f, ""); } }} />
            </div>
          </div>
          {staged?.status === "needs_password" && (
            <motion.div initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} className="mt-4 flex flex-wrap items-end gap-3 rounded-xl bg-line-soft p-4">
              <KeyRound className="mb-2 size-4 text-muted" />
              <Field label={staged.message} className="min-w-[260px] flex-1"><Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus autoComplete="off" onKeyDown={(e) => e.key === "Enter" && upload()} /></Field>
              <Button variant="primary" loading={busy} onClick={() => upload()}>Unlock</Button>
            </motion.div>
          )}
          {staged?.status === "duplicate" && <div className="mt-4 flex gap-2 rounded-xl bg-pending-bg px-4 py-3 text-[13px]"><AlertTriangle className="size-4 text-pending" />{staged.message}</div>}
          {error && <div className="mt-4 flex gap-2 rounded-xl bg-danger-bg px-4 py-3 text-[13px] text-danger"><XCircle className="size-4" />{error}</div>}
        </Card>
      ) : null}

      {staged?.status === "needs_mapping" && (
        <Card>
          <CardHeader title="Match the columns" description="The columns could not be recognised automatically. Tell us what each column holds." action={<Button variant="ghost" onClick={discard}>Cancel</Button>} />
          <div className="overflow-x-auto px-5 pb-5">
            <table className="w-full text-[12.5px]">
              <thead>
                <tr>{staged.header.map((h, i) => (
                  <th key={i} className="min-w-[150px] p-1 text-left align-bottom">
                    <div className="mb-1 truncate text-[11.5px] font-medium text-muted">{h || `Column ${i + 1}`}</div>
                    <Select value={mapping[i]} onChange={(e) => setMapping((m) => m.map((x, j) => (j === i ? e.target.value : x)))} className="h-8 text-[12px]">{ROLES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select>
                  </th>
                ))}</tr>
              </thead>
              <tbody className="divide-y divide-line-soft">
                {staged.sample.map((r, i) => <tr key={i}>{staged.header.map((_, j) => <td key={j} className="max-w-[200px] truncate p-1.5 text-ink-2">{r[j]}</td>)}</tr>)}
              </tbody>
            </table>
            {error && <div className="mt-3 rounded-xl bg-danger-bg px-3 py-2 text-[13px] text-danger">{error}</div>}
            <div className="mt-4 flex justify-end"><Button variant="primary" loading={busy} onClick={applyMap}>Apply mapping</Button></div>
          </div>
        </Card>
      )}

      {staged?.status === "preview" && (
        <PreviewPanel p={staged.preview} include={include} setInclude={setInclude} busy={busy} onImport={doImport} onDiscard={discard} error={error} fileName={file?.name} />
      )}
    </div>
  );
}

function Count({ l, v, tone }: { l: string; v: number; tone?: string }) {
  return <div className="rounded-xl bg-line-soft px-3 py-2"><div className="text-[11.5px] text-muted">{l}</div><div className={cn("tnum text-[18px] font-semibold", tone)}>{v}</div></div>;
}

function PreviewPanel({ p, include, setInclude, busy, onImport, onDiscard, error, fileName }: { p: Preview; include: number[]; setInclude: React.Dispatch<React.SetStateAction<number[]>>; busy: boolean; onImport: () => void; onDiscard: () => void; error: string | null; fileName?: string }) {
  const [filter, setFilter] = React.useState<"all" | "new" | "duplicate" | "review">("all");
  const rows = p.rows.filter((r) => filter === "all" || r.state === filter);
  const toImport = p.summary.new + include.length;
  return (
    <Card>
      <CardHeader title={`Preview${fileName ? ` · ${fileName}` : ""}`} description={p.periodFrom ? `${fmtDate(p.periodFrom)} – ${fmtDate(p.periodTo)}` : "Review before importing. Nothing has been saved yet."} />
      <div className="grid gap-3 px-5 sm:grid-cols-3 lg:grid-cols-6">
        <Count l="Detected" v={p.summary.detected} />
        <Count l="New" v={p.summary.new} tone="text-paid" />
        <Count l="Already imported" v={p.summary.duplicate} />
        <Count l="Need review" v={p.summary.review} tone={p.summary.review ? "text-pending" : undefined} />
        <Count l="Could not read" v={p.summary.failed} tone={p.summary.failed ? "text-danger" : undefined} />
        <div className="rounded-xl bg-line-soft px-3 py-2 text-[12px]"><div className="text-muted">Credits / debits</div><div className="tnum font-medium text-paid">{formatINR(p.summary.credits, { compact: true })}</div><div className="tnum font-medium text-danger">{formatINR(p.summary.debits, { compact: true })}</div></div>
      </div>
      <div className="mt-4 space-y-1.5 px-5">
        {/* Only problems are shown; passing checks stay out of the way. */}
        {p.checks.filter((c) => !c.ok).map((c) => (
          <div key={c.label} className={cn("flex items-center gap-2 rounded-xl px-3 py-2 text-[12.5px]", c.ok ? "bg-paid-bg" : "bg-danger-bg")}>
            {c.ok ? <CheckCircle2 className="size-4 text-paid" /> : <AlertTriangle className="size-4 text-danger" />}
            <span className="font-medium">{c.label}</span><span className="text-muted">{c.detail}</span>
          </div>
        ))}
        {p.errors.length > 0 && (
          <details className="rounded-xl bg-danger-bg px-3 py-2 text-[12.5px]">
            <summary className="cursor-pointer font-medium text-danger">{p.errors.length} row{p.errors.length > 1 ? "s" : ""} could not be read</summary>
            <ul className="mt-1 space-y-0.5">{p.errors.slice(0, 50).map((e) => <li key={e.row} className="text-ink-2">Row {e.row}: {e.error} <span className="font-mono text-faint">{e.raw.slice(0, 80)}</span></li>)}</ul>
          </details>
        )}
      </div>
      <div className="mt-4 flex gap-1 border-b border-line px-5">
        {(["all", "new", "duplicate", "review"] as const).map((k) => (
          <button key={k} onClick={() => setFilter(k)} className={cn("-mb-px border-b-2 px-3 py-2 text-[12.5px]", filter === k ? "border-brand font-medium text-ink" : "border-transparent text-muted")}>{k === "all" ? "All" : k === "new" ? "New" : k === "duplicate" ? "Duplicates" : "Review"}</button>
        ))}
      </div>
      <div className="max-h-[480px] overflow-auto">
        <table className="w-full text-[12.5px]">
          <thead className="sticky top-0 bg-canvas text-left text-[11px] text-muted"><tr><th className="px-5 py-2 font-medium">Date</th><th className="px-3 py-2 font-medium">Description</th><th className="px-3 py-2 font-medium">Reference</th><th className="px-3 py-2 font-medium">Category</th><th className="px-3 py-2 text-right font-medium">Debit</th><th className="px-3 py-2 text-right font-medium">Credit</th><th className="px-3 py-2 text-right font-medium">Balance</th><th className="px-5 py-2 font-medium">Status</th></tr></thead>
          <tbody className="divide-y divide-line-soft">
            <AnimatePresence initial={false}>
              {rows.map((r) => (
                <motion.tr key={`${r.row}-${r.txnDate}-${r.amount}`} initial={{ opacity: 0 }} animate={{ opacity: 1 }} className={cn(r.direction === "credit" ? "bg-paid-bg/70 shadow-[inset_4px_0_0_var(--color-paid)]" : "bg-danger-bg/80 shadow-[inset_4px_0_0_var(--color-danger)]", r.state === "duplicate" && "text-faint opacity-60")}>
                  <td className="px-5 py-2 whitespace-nowrap">{fmtDate(r.txnDate)}</td>
                  <td className="max-w-[320px] truncate px-3 py-2" title={r.description}>{r.description}</td>
                  <td className="px-3 py-2 font-mono text-[11.5px]">{r.utr ?? r.reference ?? r.chequeNumber ?? "—"}</td>
                  <td className="px-3 py-2"><Badge>{CATEGORY_LABEL[r.category] ?? r.category}</Badge></td>
                  <td className="tnum px-3 py-2 text-right font-medium text-danger">{r.direction === "debit" ? `−${formatINR(r.amount)}` : ""}</td>
                  <td className="tnum px-3 py-2 text-right font-medium text-paid">{r.direction === "credit" ? `+${formatINR(r.amount)}` : ""}</td>
                  <td className="tnum px-3 py-2 text-right text-muted">{r.runningBalance ? formatINR(r.runningBalance) : "—"}</td>
                  <td className="px-5 py-2">
                    {r.state === "new" && <Badge tone="success">New</Badge>}
                    {r.state === "duplicate" && <Badge>Duplicate – skip</Badge>}
                    {r.state === "review" && <Checkbox checked={include.includes(r.row)} onChange={(v) => setInclude((x) => (v ? [...x, r.row] : x.filter((y) => y !== r.row)))} label={<span className="text-[12px] text-pending" title={r.note}>Import anyway</span>} />}
                  </td>
                </motion.tr>
              ))}
            </AnimatePresence>
          </tbody>
        </table>
        {rows.length === 0 && <div className="flex items-center justify-center gap-2 py-10 text-[13px] text-muted"><FileSpreadsheet className="size-4" /> No rows in this view</div>}
      </div>
      {error && <div className="mx-5 mt-3 rounded-xl bg-danger-bg px-3 py-2 text-[13px] text-danger">{error}</div>}
      <div className="flex items-center justify-between gap-3 border-t border-line px-5 py-3">
        <span className="text-[12.5px] text-muted">{p.summary.review > 0 ? "Rows marked for review are skipped unless you tick them." : "Duplicates are always skipped; existing transactions are never changed."}</span>
        <div className="flex gap-2"><Button variant="ghost" onClick={onDiscard}>Discard</Button><Button variant="primary" loading={busy} disabled={toImport === 0} onClick={onImport}>Import {toImport} transaction{toImport === 1 ? "" : "s"}</Button></div>
      </div>
    </Card>
  );
}
