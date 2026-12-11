"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { AnimatePresence, motion } from "motion/react";
import { ArrowDownLeft, ArrowLeftRight, ArrowUpRight, Ban, CheckCircle2, FileText, Landmark, Search, Sparkles, Undo2, Upload } from "lucide-react";
import { cn } from "@/lib/cn";
import { D, formatINR, parseAmount } from "@/lib/money";
import { apiFetch, qs } from "@/lib/client";
import { CATEGORY_LABEL } from "@/lib/bank-labels";
import { Badge, Button, Card, EmptyState, Field, Input, Select, Sheet, StatusBadge, Textarea, useToast } from "../ui";
import { DataTable, type Col } from "../data-table";
import { FilterBar } from "../filter-bar";
import { fmtDate } from "../accounts/accounts-view";

type Txn = { id: string; bankAccountId: string; bankNickname: string; txnDate: string; valueDate: string | null; description: string; reference: string | null; utr: string | null; chequeNumber: string | null; direction: "credit" | "debit"; amount: string; runningBalance: string | null; category: string; reconStatus: "unreconciled" | "partial" | "reconciled" | "excluded"; reconciled: string; remaining: string };

export function TransactionsView({ banks, mode, canReconcile }: { banks: { id: string; label: string }[]; mode: "all" | "open"; canReconcile: boolean }) {
  const sp = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const [data, setData] = React.useState<{ rows: Txn[]; total: number } | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  const [q, setQ] = React.useState(sp.get("q") ?? "");
  const [open, setOpen] = React.useState<string | null>(sp.get("txn"));
  const [reload, setReload] = React.useState(0);
  const toast = useToast();
  const page = Number(sp.get("page") ?? 1);
  const status = mode === "open" ? sp.get("status") ?? "open" : sp.get("status") ?? undefined;
  const setParam = React.useCallback((o: Record<string, string | undefined>) => {
    const p = new URLSearchParams(sp.toString());
    for (const [k, v] of Object.entries(o)) v ? p.set(k, v) : p.delete(k);
    router.replace(`${path}?${p.toString()}`, { scroll: false });
  }, [sp, router, path]);
  React.useEffect(() => { const h = setTimeout(() => { if ((sp.get("q") ?? "") !== q) setParam({ q: q || undefined, page: undefined }); }, 250); return () => clearTimeout(h); }, [q, sp, setParam]);
  const filters = { bank: sp.get("bank") ?? undefined, direction: sp.get("dir") ?? undefined, status, from: sp.get("from") ?? undefined, to: sp.get("to") ?? undefined, q: sp.get("q") ?? undefined };
  const key = sp.toString();
  React.useEffect(() => {
    setErr(null);
    apiFetch<{ rows: Txn[]; total: number }>(`/api/bank/transactions${qs({ ...filters, page, pageSize: 50 })}`).then(setData).catch((e) => setErr(e.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, reload, mode]);

  const cols: Col<Txn>[] = [
    { id: "date", header: "Date", cell: (r) => <span className="whitespace-nowrap">{fmtDate(r.txnDate)}</span> },
    { id: "bank", header: "Account", hideable: true, cell: (r) => <span className="text-muted whitespace-nowrap">{r.bankNickname}</span> },
    { id: "desc", header: "Description", cell: (r) => <div className="flex max-w-[400px] items-start gap-2"><span className={cn("mt-0.5 grid size-6 shrink-0 place-items-center rounded-full", r.direction === "credit" ? "bg-paid text-white" : "bg-danger text-white")} title={r.direction === "credit" ? "Money in" : "Money out"}>{r.direction === "credit" ? <ArrowDownLeft className="size-3.5" /> : <ArrowUpRight className="size-3.5" />}</span><div className="min-w-0"><div className="truncate" title={r.description}>{r.description}</div>{(r.utr || r.reference || r.chequeNumber) && <div className="truncate font-mono text-[11px] text-faint">{r.utr ?? r.reference ?? `Chq ${r.chequeNumber}`}</div>}</div></div> },
    { id: "cat", header: "Category", hideable: true, cell: (r) => <span className="whitespace-nowrap rounded-lg bg-white/80 px-2 py-0.5 text-[12px] text-ink-2 ring-1 ring-line">{CATEGORY_LABEL[r.category] ?? r.category}</span> },
    { id: "debit", header: "Debit", align: "right", cell: (r) => (r.direction === "debit" ? <span className="tnum whitespace-nowrap font-semibold text-danger">−{formatINR(r.amount)}</span> : "") },
    { id: "credit", header: "Credit", align: "right", cell: (r) => (r.direction === "credit" ? <span className="tnum whitespace-nowrap font-semibold text-paid">+{formatINR(r.amount)}</span> : "") },
    { id: "bal", header: "Balance", align: "right", hideable: true, defaultHidden: mode === "open", cell: (r) => <span className="tnum text-muted">{r.runningBalance ? formatINR(r.runningBalance) : "—"}</span> },
    { id: "status", header: "Reconciliation", cell: (r) => <span className="flex items-center gap-1.5"><StatusBadge status={r.reconStatus} />{r.reconStatus === "partial" && <span className="tnum text-[11.5px] text-muted">{formatINR(r.remaining)} left</span>}</span> },
  ];

  return (
    <>
      {mode === "open" && (
        <div className="mb-4 flex flex-wrap items-center gap-3 rounded-2xl bg-surface px-4 py-3 text-[12.5px] text-muted shadow-[var(--shadow-card)]">
          <Sparkles className="size-4 text-brand" />
          Matches are scored on invoice number, party name, amount, reference history and date. Only near-certain matches are applied automatically; amount alone is never enough.
        </div>
      )}
      <Card>
        <DataTable
          columns={cols}
          rows={data?.rows ?? []}
          rowId={(r) => r.id}
          loading={!data && !err}
          error={err}
          onRowClick={(r) => { setOpen(r.id); }}
          selectable={canReconcile}
          bulkActions={(sel, clear) => {
            const mark = sel.filter((r) => r.reconStatus === "unreconciled");
            const undo = sel.filter((r) => r.reconStatus === "excluded");
            const go = async (ids: string[], on: boolean) => {
              try {
                const res = await apiFetch<{ changed: number }>("/api/bank/transactions/not-business", { method: "POST", json: { ids, on } });
                toast({ tone: "success", title: on ? `${res.changed} marked not business` : `${res.changed} moved back to unreconciled` });
                clear();
                setReload((x) => x + 1);
              } catch (e) { toast({ tone: "error", title: "Could not update", body: (e as Error).message }); }
            };
            return (
              <>
                {mark.length > 0 && <Button size="sm" variant="secondary" onClick={() => go(mark.map((r) => r.id), true)}><Ban className="size-3.5" />Not business ({mark.length})</Button>}
                {undo.length > 0 && <Button size="sm" variant="ghost" onClick={() => go(undo.map((r) => r.id), false)}><Undo2 className="size-3.5" />Undo not business ({undo.length})</Button>}
                {!mark.length && !undo.length && <span className="text-[12px] text-muted">Only unreconciled lines can be marked not business</span>}
              </>
            );
          }}
          rowClassName={(r) => cn(r.direction === "credit" ? "bg-paid-bg/70 hover:bg-paid-bg shadow-[inset_4px_0_0_var(--color-paid)]" : "bg-danger-bg/80 hover:bg-danger-bg shadow-[inset_4px_0_0_var(--color-danger)]", r.id === open && "outline-2 -outline-offset-2 outline-ink")}
          search={{ value: q, onChange: setQ, placeholder: "Narration, UTR, reference or amount" }}
          filters={
            <FilterBar
              keep={["tab"]}
              filters={[
                { key: "bank", label: "Account", options: banks.map((b) => ({ value: b.id, label: b.label })) },
                { key: "dir", label: "Direction", options: [{ value: "credit", label: "Credits" }, { value: "debit", label: "Debits" }] },
                ...(mode === "all" ? [{ key: "status", label: "Status", options: [{ value: "unreconciled", label: "Unreconciled" }, { value: "partial", label: "Partially reconciled" }, { value: "reconciled", label: "Reconciled" }, { value: "excluded", label: "Not business" }, { value: "open", label: "Open (unreconciled + partial)" }] }] : []),
                { key: "from", label: "From", kind: "date" as const },
                { key: "to", label: "To", kind: "date" as const },
              ]}
            />
          }
          pagination={{ page, pageSize: 50, total: data?.total ?? 0, onPage: (p) => setParam({ page: String(p) }) }}
          exportHref={(format) => `/api/export${qs({ report: mode === "open" ? "reconciliation" : "bank-transactions", format, ...filters })}`}
          maxHeight="68vh"
          empty={mode === "open" ? <EmptyState icon={CheckCircle2} title="Everything is reconciled" body="New statement lines that need attention will appear here." /> : <EmptyState icon={Landmark} title="No transactions" body="Upload a bank statement to see transactions." action={<Link href="/bank?tab=upload" className="text-[13px] text-brand hover:underline">Upload statement</Link>} />}
        />
      </Card>
      <ReconSheet id={open} onClose={() => setOpen(null)} banks={banks} canReconcile={canReconcile} onChanged={() => setReload((x) => x + 1)} />
    </>
  );
}

type Candidate = { kind: "invoices" | "payment" | "transfer"; score: number; confidence: "high" | "medium" | "low"; reasons: string[]; partyId?: string | null; partyName?: string | null; invoices?: { id: string; number: string; outstanding: string; allocate: string; dueDate: string }[]; paymentId?: string; transferRecordId?: string; amount: string; deterministic: boolean };
type Rec = { id: string; kind: string; amount: string; method: string; confidence: number | null; status: string; createdAt: string; details: Record<string, unknown> | null; paymentId: string | null; reversalReason: string | null };
type Detail = { txn: Txn; remaining: string; candidates: Candidate[]; records: Rec[] };
type OpenInv = { id: string; number: string | null; partyId: string; partyName: string; outstanding: string; dueDate: string; type: string };

function ReconSheet({ id, onClose, banks, canReconcile, onChanged }: { id: string | null; onClose: () => void; banks: { id: string; label: string }[]; canReconcile: boolean; onChanged: () => void }) {
  const toast = useToast();
  const [d, setD] = React.useState<Detail | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [tab, setTab] = React.useState<"suggested" | "manual" | "bill" | "other">("suggested");
  const load = React.useCallback(() => {
    if (!id) return;
    setD(null);
    setErr(null);
    apiFetch<Detail>(`/api/bank/transactions/${id}`).then((r) => { setD(r); setTab(r.candidates.length ? "suggested" : "manual"); }).catch((e) => setErr(e.message));
  }, [id]);
  React.useEffect(load, [load]);
  const run = async (label: string, body: Record<string, unknown>) => {
    setBusy(label);
    try {
      await apiFetch(`/api/bank/transactions/${id}`, { method: "POST", json: body });
      toast({ tone: "success", title: body.mode === "bill" ? "Bill saved and matched" : "Reconciled", body: body.mode === "bill" ? "The bill is in Invoices → Purchase, marked paid by this payment." : body.mode === "post" ? "Ledger entries were posted and the bank line is matched." : "Invoice status, receivables, ledger and bank balance were updated together." });
      onChanged();
      load();
    } catch (e) { toast({ tone: "error", title: "Could not reconcile", body: (e as Error).message }); } finally { setBusy(null); }
  };
  const t = d?.txn;
  const credit = t?.direction === "credit";
  const remaining = D(d?.remaining ?? 0);
  return (
    <Sheet open={!!id} onClose={onClose} title={t ? <span className={cn("tnum", credit ? "text-paid" : "text-danger")}>{credit ? "+" : "−"}{formatINR(t.amount)}</span> : "Transaction"} subtitle={t ? `${fmtDate(t.txnDate)} · ${t.bankNickname}` : undefined}>
      {err && <div className="rounded-xl bg-danger-bg px-3 py-2 text-[13px] text-danger">{err}</div>}
      {!d && !err && <div className="space-y-3">{[0, 1, 2].map((i) => <div key={i} className="skeleton h-16 rounded-xl" />)}</div>}
      {d && t && (
        <div className="space-y-5">
          <div className="rounded-2xl bg-line-soft p-4 text-[13px]">
            <div className="break-words text-ink">{t.description}</div>
            <dl className="mt-3 grid grid-cols-2 gap-y-1 text-[12.5px]">
              <dt className="text-muted">Reference / UTR</dt><dd className="font-mono">{t.utr ?? t.reference ?? t.chequeNumber ?? "—"}</dd>
              <dt className="text-muted">Category</dt><dd>{CATEGORY_LABEL[t.category] ?? t.category}</dd>
              <dt className="text-muted">Status</dt><dd><StatusBadge status={t.reconStatus} /></dd>
              <dt className="text-muted">Left to reconcile</dt><dd className="tnum font-medium">{formatINR(d.remaining)}</dd>
            </dl>
          </div>

          {d.records.length > 0 && (
            <div>
              <div className="mb-2 text-[12px] font-medium text-muted uppercase">Reconciliation history</div>
              <div className="space-y-2">
                {d.records.map((r) => <RecordRow key={r.id} r={r} canReconcile={canReconcile} onDone={() => { onChanged(); load(); }} />)}
              </div>
            </div>
          )}

          {canReconcile && remaining.gt(0) && t.reconStatus !== "excluded" && (
            <div>
              <div className="mb-3 flex gap-1 rounded-xl bg-canvas p-1 text-[12.5px]">
                {([["suggested", `Suggested (${d.candidates.length})`], ["manual", credit ? "Match invoices" : "Match bills"], ...(credit ? [] : [["bill", "Add bill"] as const]), ["other", "Other"]] as const).map(([k, l]) => (
                  <button key={k} onClick={() => setTab(k)} className={cn("flex-1 rounded-lg px-2 py-1.5", tab === k ? "bg-surface font-medium shadow-sm" : "text-muted")}>{l}</button>
                ))}
              </div>
              <AnimatePresence mode="wait">
                <motion.div key={tab} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.15 }}>
                  {tab === "suggested" && (
                    d.candidates.length === 0 ? <div className="rounded-xl border border-dashed border-line p-6 text-center text-[13px] text-muted">No confident matches. Use manual matching instead.</div> : (
                      <div className="space-y-2.5">
                        {d.candidates.map((c, i) => (
                          <div key={i} className="rounded-2xl border border-line p-3.5">
                            <div className="flex items-start justify-between gap-2">
                              <div>
                                <div className="text-[13.5px] font-medium">{c.kind === "transfer" ? "Internal transfer" : c.kind === "payment" ? `Recorded payment · ${c.partyName ?? ""}` : c.partyName}</div>
                                {c.invoices && <div className="mt-0.5 text-[12.5px] text-muted">{c.invoices.map((iv) => `${iv.number} (${formatINR(iv.allocate)} of ${formatINR(iv.outstanding)})`).join(", ")}</div>}
                              </div>
                              <ScorePill c={c} />
                            </div>
                            <ul className="mt-2 space-y-0.5 text-[12px] text-muted">{c.reasons.map((r) => <li key={r}>· {r}</li>)}</ul>
                            <div className="mt-3 flex justify-end">
                              <Button size="sm" variant={c.confidence === "high" ? "primary" : "secondary"} loading={busy === `c${i}`} onClick={() =>
                                c.kind === "invoices"
                                  ? run(`c${i}`, { mode: "invoices", input: { allocations: c.invoices!.map((iv) => ({ invoiceId: iv.id, amount: iv.allocate })), partyId: c.partyId, advanceAmount: remaining.minus(c.amount).gt(0) && c.invoices!.length === 1 ? remaining.minus(c.amount).toFixed(2) : "0", confidence: c.score, method: "manual" } })
                                  : c.kind === "payment" ? run(`c${i}`, { mode: "link", paymentId: c.paymentId })
                                  : run(`c${i}`, { mode: "post", kind: "internal_transfer", transferRecordId: c.transferRecordId })
                              }>{c.confidence === "high" ? "Confirm match" : "Accept"}</Button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )
                  )}
                  {tab === "manual" && <ManualMatch txn={t} remaining={d.remaining} busy={busy === "manual"} onSubmit={(input) => run("manual", { mode: "invoices", input })} />}
                  {tab === "bill" && !credit && <AddBill txn={t} remaining={d.remaining} busy={busy === "bill"} onSubmit={(bill) => run("bill", { mode: "bill", bill })} />}
                  {tab === "other" && <OtherPosting txn={t} banks={banks} busy={busy} onSubmit={(label, body) => run(label, { mode: "post", ...body })} />}
                </motion.div>
              </AnimatePresence>
            </div>
          )}
          {canReconcile && (t.reconStatus === "unreconciled" || t.reconStatus === "excluded") && (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-line px-3 py-2.5 text-[12.5px]">
              <span className="text-muted">{t.reconStatus === "excluded" ? "Marked not business. It stays in the bank balance but is left out of business totals." : "Personal spend or own savings? Take it out of reconciliation and business totals."}</span>
              <Button size="sm" variant={t.reconStatus === "excluded" ? "ghost" : "secondary"} loading={busy === "nb"}onClick={async () => {
                setBusy("nb");
                try {
                  const on = t.reconStatus !== "excluded";
                  await apiFetch("/api/bank/transactions/not-business", { method: "POST", json: { ids: [t.id], on } });
                  toast({ tone: "success", title: on ? "Marked not business" : "Moved back to unreconciled" });
                  onChanged();
                  load();
                } catch (e) { toast({ tone: "error", title: "Could not update", body: (e as Error).message }); } finally { setBusy(null); }
              }}>{t.reconStatus === "excluded" ? <><Undo2 className="size-3.5" />Undo</> : <><Ban className="size-3.5" />Not business</>}</Button>
            </div>
          )}
          {remaining.lte(0) && t.reconStatus !== "excluded" && <div className="flex items-center gap-2 rounded-xl bg-paid-bg px-3 py-2.5 text-[13px] text-paid"><CheckCircle2 className="size-4" /> Fully reconciled</div>}
        </div>
      )}
    </Sheet>
  );
}

function ScorePill({ c }: { c: Candidate }) {
  const tone = c.confidence === "high" ? "success" : c.confidence === "medium" ? "warn" : "neutral";
  return <Badge tone={tone}>{c.confidence === "high" ? "High" : c.confidence === "medium" ? "Medium" : "Low"} · {c.score}</Badge>;
}

function RecordRow({ r, canReconcile, onDone }: { r: Rec; canReconcile: boolean; onDone: () => void }) {
  const toast = useToast();
  const [undo, setUndo] = React.useState(false);
  const [reason, setReason] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const label: Record<string, string> = { invoice_payment: "Applied to invoices", linked_payment: "Linked to recorded payment", bank_charge: "Bank charges", interest: "Interest income", other_income: "Other income", other_expense: "Other expense", internal_transfer: "Internal transfer", advance: "Unapplied credit" };
  const n = (r.details?.allocations as unknown[] | undefined)?.length ?? 0;
  const nums = n ? `${n} invoice${n > 1 ? "s" : ""}` : "";
  return (
    <div className={cn("rounded-xl border border-line p-3 text-[12.5px]", r.status !== "active" && "opacity-60")}>
      <div className="flex items-center justify-between">
        <span className="font-medium">{label[r.kind] ?? r.kind}{nums ? ` · ${nums}` : ""}</span>
        <span className="tnum font-medium">{formatINR(r.amount)}</span>
      </div>
      <div className="mt-0.5 text-muted">{r.method === "auto" ? "Automatic" : "Manual"}{r.confidence ? ` · score ${r.confidence}` : ""} · {new Date(r.createdAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}{r.status !== "active" && ` · reversed: ${r.reversalReason}`}</div>
      {canReconcile && r.status === "active" && !undo && <button onClick={() => setUndo(true)} className="mt-1.5 inline-flex items-center gap-1 text-[12px] text-danger hover:underline"><Undo2 className="size-3" /> Unreconcile</button>}
      {undo && (
        <div className="mt-2 space-y-2">
          <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why is this match being undone?" autoFocus />
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setUndo(false)}>Back</Button>
            <Button size="sm" variant="danger" disabled={!reason.trim()} loading={busy} onClick={async () => {
              setBusy(true);
              try { await apiFetch(`/api/reconciliations/${r.id}`, { method: "POST", json: { reason } }); toast({ tone: "success", title: "Unreconciled", body: "Payments and allocations were reversed with mirror entries." }); onDone(); }
              catch (e) { toast({ tone: "error", title: "Could not unreconcile", body: (e as Error).message }); } finally { setBusy(false); }
            }}>Unreconcile</Button>
          </div>
        </div>
      )}
    </div>
  );
}

function ManualMatch({ txn, remaining, busy, onSubmit }: { txn: Txn; remaining: string; busy: boolean; onSubmit: (input: { allocations: { invoiceId: string; amount: string }[]; partyId: string | null; advanceAmount: string; method: "manual" }) => void }) {
  const [q, setQ] = React.useState("");
  const [invs, setInvs] = React.useState<OpenInv[] | null>(null);
  const [alloc, setAlloc] = React.useState<Record<string, string>>({});
  const [parties, setParties] = React.useState<{ id: string; name: string; kind: string }[]>([]);
  const [advParty, setAdvParty] = React.useState("");
  const type = txn.direction === "credit" ? "sales" : "purchase";
  React.useEffect(() => {
    const h = setTimeout(() => apiFetch<{ rows: OpenInv[] }>(`/api/invoices${qs({ type, status: "open", q, pageSize: 50, sort: "dueDate", dir: "asc" })}`).then((r) => setInvs(r.rows)).catch(() => setInvs([])), 200);
    return () => clearTimeout(h);
  }, [q, type]);
  React.useEffect(() => { apiFetch<{ id: string; name: string; kind: string }[]>("/api/parties").then(setParties).catch(() => {}); }, []);
  const badInput = Object.values(alloc).some((v) => v.trim() !== "" && !parseAmount(v));
  const selected = Object.entries(alloc).map(([id, v]) => [id, parseAmount(v) ?? D(0)] as const).filter(([, v]) => v.gt(0));
  const total = selected.reduce((a, [, v]) => a.plus(v), D(0));
  const left = D(remaining).minus(total);
  const chosen = (invs ?? []).filter((i) => alloc[i.id]);
  const partyIds = [...new Set(chosen.map((i) => i.partyId))];
  const multiParty = partyIds.length > 1;
  const partyId = partyIds[0] ?? (advParty || null);
  const overAlloc = selected.some(([id, v]) => { const i = invs?.find((x) => x.id === id); return i ? v.gt(i.outstanding) : false; });
  const invalid = badInput || left.lt(0) || multiParty || overAlloc || (total.eq(0) && !advParty);
  return (
    <div className="space-y-3">
      <div className="relative"><Search className="absolute top-2.5 left-3 size-3.5 text-faint" /><Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search open ${type === "sales" ? "invoices" : "bills"} by number, party or amount`} className="pl-8" /></div>
      <div className="max-h-[300px] divide-y divide-line-soft overflow-y-auto rounded-xl border border-line">
        {invs === null && <div className="p-4 text-[13px] text-muted">Loading…</div>}
        {invs?.length === 0 && <div className="p-4 text-[13px] text-muted">No open {type === "sales" ? "sales invoices" : "purchase invoices"} found.</div>}
        {invs?.map((i) => {
          const on = alloc[i.id] !== undefined;
          return (
            <label key={i.id} className={cn("flex cursor-pointer items-center gap-3 px-3 py-2 text-[12.5px]", on && "bg-brand-50/50")}>
              <input type="checkbox" checked={on} onChange={(e) => setAlloc((a) => { const n = { ...a }; if (e.target.checked) { const l = left.gt(0) ? left : D(0); n[i.id] = (l.lt(i.outstanding) ? l : D(i.outstanding)).toFixed(2); } else delete n[i.id]; return n; })} className="accent-[var(--color-brand)]" />
              <span className="min-w-0 flex-1"><span className="font-medium">{i.number}</span> · {i.partyName}<span className="block text-faint">Due {fmtDate(i.dueDate)} · {formatINR(i.outstanding)} open</span></span>
              {on && <Input value={alloc[i.id]} onChange={(e) => setAlloc((a) => ({ ...a, [i.id]: e.target.value }))} onClick={(e) => e.preventDefault()} className="h-8 w-28 text-right" inputMode="decimal" aria-label={`Amount for ${i.number}`} />}
            </label>
          );
        })}
      </div>
      {!chosen.length && (
        <Field label="Or keep the whole amount as an advance from" hint="Recorded as unapplied credit you can apply to future invoices">
          <Select value={advParty} onChange={(e) => setAdvParty(e.target.value)}>
            <option value="">Select party</option>
            {parties.filter((p) => p.kind === "both" || p.kind === (type === "sales" ? "customer" : "vendor")).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </Field>
      )}
      <div className="space-y-1 rounded-xl bg-canvas p-3 text-[12.5px]">
        <div className="flex justify-between"><span className="text-muted">Bank amount left</span><span className="tnum">{formatINR(remaining)}</span></div>
        <div className="flex justify-between"><span className="text-muted">Allocated</span><span className="tnum">{formatINR(total)}</span></div>
        <div className={cn("flex justify-between border-t border-line pt-1 font-medium", left.lt(0) && "text-danger")}><span>{left.gt(0) ? (partyId ? "Kept as unapplied credit" : "Remains unreconciled") : left.lt(0) ? "Over-allocated" : "Remaining"}</span><span className="tnum">{formatINR(left.abs())}</span></div>
      </div>
      {multiParty && <div className="text-[12px] text-danger">One bank line can only be matched to invoices of a single party.</div>}
      {overAlloc && <div className="text-[12px] text-danger">An amount is larger than that invoice's outstanding balance.</div>}
      <Button variant="primary" className="w-full" disabled={invalid} loading={busy} onClick={() => onSubmit({ allocations: selected.map(([invoiceId, amount]) => ({ invoiceId, amount: amount.toFixed(2) })), partyId, advanceAmount: partyId && left.gt(0) ? left.toFixed(2) : "0", method: "manual" })}>
        Reconcile {formatINR(partyId && left.gt(0) ? remaining : total)}
      </Button>
    </div>
  );
}

type Bill = { uploadId: string | null; vendorName: string; vendorGstin: string; number: string; issueDate: string; amount: string; taxRateId: string; description: string };

/** Record the vendor's bill for a payment made: upload the bill to fill the form, or type it in. */
function AddBill({ txn, remaining, busy, onSubmit }: { txn: Txn; remaining: string; busy: boolean; onSubmit: (bill: Bill) => void }) {
  const toast = useToast();
  const [rates, setRates] = React.useState<{ id: string; name: string; percentage: string }[]>([]);
  const [b, setB] = React.useState<Bill>({ uploadId: null, vendorName: "", vendorGstin: "", number: "", issueDate: txn.txnDate, amount: D(remaining).toFixed(2), taxRateId: "", description: "" });
  const [file, setFile] = React.useState<string | null>(null);
  const [reading, setReading] = React.useState(false);
  const input = React.useRef<HTMLInputElement>(null);
  React.useEffect(() => {
    apiFetch<{ id: string; name: string; percentage: string }[]>(`/api/tax-rates?active=1&on=${txn.txnDate}`).then((r) => {
      setRates(r);
      // Default to no GST until the bill says otherwise.
      setB((x) => (x.taxRateId ? x : { ...x, taxRateId: (r.find((t) => Number(t.percentage) === 0) ?? r[0])?.id ?? "" }));
    }).catch(() => {});
  }, [txn.txnDate]);
  const set = (k: keyof Bill) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setB((x) => ({ ...x, [k]: e.target.value }));

  const upload = async (f: File) => {
    setReading(true);
    setFile(f.name);
    try {
      const fd = new FormData();
      fd.append("files", f);
      const res = await fetch("/api/invoices/upload", { method: "POST", body: fd });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || "Upload failed");
      const r = body.results?.[0];
      if (r?.outcome === "duplicate") throw new Error(r.message);
      if (r?.outcome === "failed") throw new Error(r.message);
      const v = r?.candidates?.[0]?.fields ?? {};
      const val = (k: string) => (v[k]?.value as string | null) ?? "";
      const pct = Number(val("taxPercent"));
      const rate = rates.find((t) => Number(t.percentage) === pct);
      setB((x) => ({
        ...x,
        uploadId: r?.uploadId ?? null,
        vendorName: val("supplierName") || x.vendorName,
        vendorGstin: val("supplierGstin") || x.vendorGstin,
        number: val("invoiceNumber") || x.number,
        issueDate: val("invoiceDate") || x.issueDate,
        amount: parseAmount(val("totalAmount"))?.toFixed(2) ?? x.amount,
        taxRateId: rate?.id ?? x.taxRateId,
      }));
      toast({ tone: "success", title: "Bill read", body: "Check the details below before saving." });
    } catch (e) {
      setFile(null);
      toast({ tone: "error", title: "Could not read the bill", body: (e as Error).message });
    } finally { setReading(false); }
  };

  const amt = parseAmount(b.amount);
  const invalid = !b.vendorName.trim() || !b.number.trim() || !b.issueDate || !amt || amt.lte(0) || !b.taxRateId;
  return (
    <div className="space-y-3">
      <button type="button" onClick={() => input.current?.click()} disabled={reading} className="flex w-full items-center gap-3 rounded-xl border border-dashed border-line px-3 py-3 text-left text-[12.5px] hover:border-brand hover:bg-brand-50/40">
        <span className="grid size-8 place-items-center rounded-lg bg-brand-50 text-brand">{file ? <FileText className="size-4" /> : <Upload className="size-4" />}</span>
        <span className="min-w-0 flex-1">
          <span className="block font-medium">{reading ? "Reading the bill…" : file ? file : "Upload bill"}</span>
          <span className="block text-muted">{file ? "Attached. Details filled in from the bill; click to replace." : "PDF or photo. Vendor, number, date and amount are filled in for you."}</span>
        </span>
        <input ref={input} type="file" accept=".pdf,.png,.jpg,.jpeg" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = ""; }} />
      </button>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Vendor" required><Input value={b.vendorName} onChange={set("vendorName")} placeholder="Who you paid" /></Field>
        <Field label="Vendor GSTIN"><Input value={b.vendorGstin} onChange={set("vendorGstin")} placeholder="Optional" className="uppercase" /></Field>
        <Field label="Bill number" required><Input value={b.number} onChange={set("number")} placeholder="As printed on the bill" /></Field>
        <Field label="Bill date" required><Input type="date" value={b.issueDate} onChange={set("issueDate")} /></Field>
        <Field label="Amount (incl. GST)" required hint={`Payment: ${formatINR(txn.amount)}`}><Input value={b.amount} onChange={set("amount")} inputMode="decimal" className="text-right" /></Field>
        <Field label="GST rate" required><Select value={b.taxRateId} onChange={set("taxRateId")}>{rates.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</Select></Field>
      </div>
      <Field label="What it was for"><Input value={b.description} onChange={set("description")} placeholder="e.g. Office rent, December" /></Field>
      <div className="flex justify-end"><Button loading={busy} disabled={invalid || reading} onClick={() => onSubmit({ ...b, amount: amt!.toFixed(2) })}>Save bill and match</Button></div>
    </div>
  );
}

function OtherPosting({ txn, banks, busy, onSubmit }: { txn: Txn; banks: { id: string; label: string }[]; busy: string | null; onSubmit: (label: string, body: Record<string, unknown>) => void }) {
  const [counter, setCounter] = React.useState("");
  const [note, setNote] = React.useState("");
  const credit = txn.direction === "credit";
  const options = credit ? [["interest", "Interest received"], ["other_income", "Other income"]] : [["bank_charge", "Bank charges"], ["other_expense", "Other expense"]];
  return (
    <div className="space-y-4">
      <Field label="Note (optional)"><Input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      <div className="grid gap-2 sm:grid-cols-2">
        {options.map(([k, l]) => <Button key={k} variant="secondary" loading={busy === k} onClick={() => onSubmit(k, { kind: k, note })}>Post as {l.toLowerCase()}</Button>)}
      </div>
      <div className="rounded-2xl border border-line p-3.5">
        <div className="flex items-center gap-2 text-[13px] font-medium"><ArrowLeftRight className="size-4 text-muted" /> Transfer between own accounts</div>
        <p className="mt-1 text-[12px] text-muted">Moves money between your bank accounts. It is not income or expense and is excluded from cash-flow totals. The other leg is matched when that account&apos;s statement is imported.</p>
        <div className="mt-3 flex gap-2">
          <Select value={counter} onChange={(e) => setCounter(e.target.value)} className="flex-1"><option value="">{credit ? "Transferred from…" : "Transferred to…"}</option>{banks.filter((b) => b.id !== txn.bankAccountId).map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}</Select>
          <Button variant="secondary" disabled={!counter} loading={busy === "transfer"} onClick={() => onSubmit("transfer", { kind: "internal_transfer", counterBankAccountId: counter, note })}>Record transfer</Button>
        </div>
      </div>
    </div>
  );
}
