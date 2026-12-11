"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { motion } from "motion/react";
import { Download, Info, Lock, Pencil, Plus } from "lucide-react";
import { cn } from "@/lib/cn";
import { formatINR } from "@/lib/money";
import { apiFetch, qs } from "@/lib/client";
import { todayISO } from "@/lib/status";
import { AnimatedAmount, Badge, Button, Card, CardHeader, Dialog, Field, Input, Select, Stagger, staggerItem, Switch, Textarea, useToast } from "../ui";
import { Bars, C } from "../accounts/charts";
import { fmtDate } from "../accounts/accounts-view";

type Totals = { taxableSales: string; taxablePurchases: string; outputTax: string; inputTax: string; eligibleItc: string; netLiability: string; exemptSales: string; exemptPurchases: string; outputSplit: { cgst: string; sgst: string; igst: string }; inputSplit: { cgst: string; sgst: string; igst: string }; creditNoteTax: string };
type Group = { key: string; salesTaxable: string; salesTax: string; purchaseTaxable: string; purchaseTax: string };
type Breakdowns = { byRate: Group[]; byParty: Group[]; monthly: { month: string; output: string; input: string }[] };
type Rate = { id: string; name: string; percentage: string; category: "standard" | "zero_rated" | "exempt" | "non_taxable"; description: string; jurisdiction: string; effectiveFrom: string; effectiveTo: string | null; active: boolean; usedBy: number; updatedAt: string };

const CATEGORY = { standard: "Standard", zero_rated: "Zero-rated", exempt: "Exempt", non_taxable: "Non-taxable" } as const;

export function GstOverview({ totals, breakdowns }: { totals: Totals; breakdowns: Breakdowns }) {
  const net = Number(totals.netLiability);
  const out = Number(totals.outputTax), itc = Number(totals.eligibleItc);
  const outPct = out + itc > 0 ? (out / (out + itc)) * 100 : 50;
  const cards: { l: string; v: string; sub?: string; tone: string; bg: string }[] = [
    { l: "Output GST", v: totals.outputTax, sub: "Collected on sales", bg: "bg-[#ede8fd]", tone: "text-[#6d28d9]" },
    { l: "Input GST", v: totals.inputTax, sub: `On purchases of ${formatINR(totals.taxablePurchases, { compact: true })}`, bg: "bg-[#fde3ef]", tone: "text-purchase" },
    { l: "Eligible input credit", v: totals.eligibleItc, sub: "From GST-registered vendors", bg: "bg-[#dcf2e3]", tone: "text-paid" },
    { l: "Taxable sales", v: totals.taxableSales, sub: Number(totals.exemptSales) ? `Plus ${formatINR(totals.exemptSales, { compact: true })} zero-rated / exempt` : "No exempt sales", bg: "bg-[#e4e7ff]", tone: "text-sales" },
  ];
  return (
    <div className="space-y-4">
      <Stagger className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <motion.div variants={staggerItem} className="col-span-2 xl:row-span-2">
          <div className="tile-lift flex h-full flex-col rounded-[22px] bg-hero p-5 text-white">
            <div className="text-[13px] font-medium text-white/70">{net < 0 ? "GST credit carried forward" : "Net GST to pay"}</div>
            <AnimatedAmount value={String(Math.abs(net).toFixed(2))} className="mt-1.5 block text-[38px] leading-none font-bold tracking-[-0.04em] text-[#bbf7d0]" />
            <div className="mt-1.5 text-[12.5px] text-white/60">Output GST minus eligible input credit{Number(totals.creditNoteTax) ? ` · credit notes ${formatINR(totals.creditNoteTax, { compact: true })}` : ""}</div>
            <div className="mt-auto pt-5">
              <div className="flex h-2 overflow-hidden rounded-full bg-white/15">
                <motion.span className="h-full rounded-full bg-[#c4b5fd]" initial={{ width: 0 }} animate={{ width: `${outPct}%` }} transition={{ duration: 1.1, ease: [0.16, 1, 0.3, 1], delay: 0.2 }} />
                <motion.span className="ml-1 h-full rounded-full bg-[#86efac]" initial={{ width: 0 }} animate={{ width: `calc(${100 - outPct}% - 4px)` }} transition={{ duration: 1.1, ease: [0.16, 1, 0.3, 1], delay: 0.35 }} />
              </div>
              <div className="mt-2 flex justify-between text-[12.5px] font-medium">
                <span className="text-[#ddd6fe]">Output {formatINR(totals.outputTax, { compact: true })}</span>
                <span className="text-[#bbf7d0]">Credit {formatINR(totals.eligibleItc, { compact: true })}</span>
              </div>
            </div>
          </div>
        </motion.div>
        {cards.map((c) => (
          <motion.div key={c.l} variants={staggerItem}>
            <div className={cn("tile-lift h-full rounded-[20px] px-4 py-3.5", c.bg)}>
              <div className="text-[12.5px] font-medium text-ink-2">{c.l}</div>
              <AnimatedAmount value={c.v} className={cn("mt-1 block text-[21px] leading-tight font-bold tracking-[-0.03em]", c.tone)} />
              {c.sub && <div className="mt-0.5 truncate text-[11.5px] text-muted">{c.sub}</div>}
            </div>
          </motion.div>
        ))}
      </Stagger>
      <div className="grid gap-3 lg:grid-cols-6">
        <Card className="lg:col-span-4">
          <CardHeader title="Output vs input GST" description="By month" />
          <div className="px-3 pb-3"><Bars height={210} data={breakdowns.monthly} x="month" series={[{ key: "output", name: "Output GST", color: C.gst }, { key: "input", name: "Input GST", color: C.gstSoft }]} /></div>
        </Card>
        <Card className="lg:col-span-2">
          <CardHeader title="Tax components" />
          <table className="w-full text-[13px]">
            <thead className="border-y border-line-soft bg-canvas/60 text-left text-[11.5px] text-muted"><tr><th className="px-5 py-2 font-medium" /><th className="px-3 py-2 text-right font-medium">Output</th><th className="px-5 py-2 text-right font-medium">Input</th></tr></thead>
            <tbody className="divide-y divide-line-soft">
              {(["cgst", "sgst", "igst"] as const).map((k) => (
                <tr key={k}><td className="px-5 py-2.5 font-medium">{k === "sgst" ? "SGST / UTGST" : k.toUpperCase()}</td><td className="tnum px-3 py-2.5 text-right">{formatINR(totals.outputSplit[k])}</td><td className="tnum px-5 py-2.5 text-right">{formatINR(totals.inputSplit[k])}</td></tr>
              ))}
            </tbody>
          </table>
          <div className="flex gap-2 px-5 py-3.5 text-[12px] text-muted"><Info className="mt-0.5 size-3.5 shrink-0" /> Within a state, GST splits equally into CGST and SGST (UTGST in union territories). Between states it is IGST.</div>
        </Card>
        <div className="lg:col-span-2"><GroupTable compact title="By tax rate" rows={breakdowns.byRate} /></div>
        <div className="lg:col-span-4"><GroupTable title="By customer / vendor" rows={breakdowns.byParty.slice(0, 15)} /></div>
      </div>
      <p className="text-[12px] text-faint">These are management summaries from your invoices. They are not a GST return and are not formatted for filing. Have figures reviewed by your tax adviser before filing.</p>
    </div>
  );
}

function GroupTable({ title, rows, compact }: { title: string; rows: Group[]; compact?: boolean }) {
  return (
    <Card className="h-full">
      <CardHeader title={title} />
      {rows.length === 0 ? <div className="px-5 pb-5 text-[13px] text-muted">No finalised invoices in this period.</div> : (
        <div className="overflow-x-auto">
          <table className="w-full text-[12.5px]">
            <thead className="border-y border-line-soft bg-canvas/60 text-left text-[11px] text-muted"><tr><th className="px-5 py-2 font-medium" />{!compact && <th className="px-2 py-2 text-right font-medium">Sales taxable</th>}<th className="px-2 py-2 text-right font-medium">Output GST</th>{!compact && <th className="px-2 py-2 text-right font-medium">Purchase taxable</th>}<th className="px-5 py-2 text-right font-medium">Input GST</th></tr></thead>
            <tbody className="divide-y divide-line-soft">
              {rows.map((r) => <tr key={r.key}><td className="max-w-[220px] truncate px-5 py-2 font-medium" title={r.key}>{r.key}</td>{!compact && <td className="tnum px-2 py-2 text-right">{formatINR(r.salesTaxable)}</td>}<td className="tnum px-2 py-2 text-right">{formatINR(r.salesTax)}</td>{!compact && <td className="tnum px-2 py-2 text-right">{formatINR(r.purchaseTaxable)}</td>}<td className="tnum px-5 py-2 text-right">{formatINR(r.purchaseTax)}</td></tr>)}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

export function TaxRates({ rates, canManage }: { rates: Rate[]; canManage: boolean }) {
  const [edit, setEdit] = React.useState<Rate | "new" | null>(null);
  const today = todayISO();
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-surface px-4 py-3 text-[12.5px] text-muted shadow-[var(--shadow-card)]">
        <span className="flex items-center gap-2"><Info className="size-4 text-partial" /> Rates are your own configuration. The defaults (0%, 10%, 15%) are placeholders, not statutory Indian GST slabs. Set the rates that apply to your business.</span>
        {canManage && <Button variant="primary" onClick={() => setEdit("new")}><Plus className="size-4" /> Add rate</Button>}
      </div>
      <Card>
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead className="border-b border-line bg-canvas text-left text-[11.5px] text-muted"><tr><th className="px-5 py-2.5 font-medium">Name</th><th className="px-3 py-2.5 text-right font-medium">Rate</th><th className="px-3 py-2.5 font-medium">Category</th><th className="px-3 py-2.5 font-medium">Effective</th><th className="px-3 py-2.5 font-medium">Status</th><th className="px-3 py-2.5 text-right font-medium">Used by</th><th className="px-3 py-2.5 font-medium">Last change</th><th className="px-5 py-2.5" /></tr></thead>
            <tbody className="divide-y divide-line-soft">
              {rates.map((r) => {
                const live = r.active && r.effectiveFrom <= today && (!r.effectiveTo || r.effectiveTo >= today);
                return (
                  <tr key={r.id}>
                    <td className="px-5 py-3"><div className="font-medium">{r.name}</div>{r.description && <div className="text-[12px] text-muted">{r.description}</div>}</td>
                    <td className="tnum px-3 py-3 text-right font-medium">{Number(r.percentage)}%</td>
                    <td className="px-3 py-3"><Badge>{CATEGORY[r.category]}</Badge></td>
                    <td className="px-3 py-3 whitespace-nowrap text-muted">{fmtDate(r.effectiveFrom)} – {r.effectiveTo ? fmtDate(r.effectiveTo) : "open"}</td>
                    <td className="px-3 py-3">{live ? <Badge tone="success">Active</Badge> : r.active && r.effectiveFrom > today ? <Badge tone="info">Scheduled</Badge> : <Badge>Inactive</Badge>}</td>
                    <td className="tnum px-3 py-3 text-right">{r.usedBy ? <span className="inline-flex items-center gap-1">{r.usedBy} <Lock className="size-3 text-faint" aria-label="Percentage locked" /></span> : "—"}</td>
                    <td className="px-3 py-3 text-muted">{new Date(r.updatedAt).toLocaleDateString("en-IN")}</td>
                    <td className="px-5 py-3 text-right">{canManage && <Button size="sm" variant="ghost" onClick={() => setEdit(r)}><Pencil className="size-3.5" /> Edit</Button>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>
      <p className="text-[12px] text-faint">Finalised invoices store the rate they used. Editing or ending a rate never changes them. A rate used by finalised invoices keeps its percentage; end it and add a new one for changes.</p>
      <RateDialog rate={edit} onClose={() => setEdit(null)} />
    </div>
  );
}

function RateDialog({ rate, onClose }: { rate: Rate | "new" | null; onClose: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const isNew = rate === "new";
  const blank = { name: "", percentage: "", category: "standard", description: "", jurisdiction: "India", effectiveFrom: todayISO(), effectiveTo: "", active: true };
  const [f, setF] = React.useState(blank);
  const [reason, setReason] = React.useState("");
  const [err, setErr] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => {
    setErr(null); setReason("");
    if (rate && rate !== "new") setF({ name: rate.name, percentage: String(Number(rate.percentage)), category: rate.category, description: rate.description, jurisdiction: rate.jurisdiction, effectiveFrom: rate.effectiveFrom, effectiveTo: rate.effectiveTo ?? "", active: rate.active });
    else setF(blank);
  }, [rate]); // eslint-disable-line react-hooks/exhaustive-deps
  const locked = rate && rate !== "new" && rate.usedBy > 0;
  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      if (isNew) await apiFetch("/api/tax-rates", { method: "POST", json: f });
      else await apiFetch(`/api/tax-rates/${(rate as Rate).id}`, { method: "PATCH", json: { rate: f, reason } });
      toast({ tone: "success", title: isNew ? "Rate added" : "Rate updated", body: "Existing finalised invoices are unchanged." });
      onClose();
      router.refresh();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <Dialog open={!!rate} onClose={onClose} title={isNew ? "Add tax rate" : `Edit ${(rate as Rate | null)?.name ?? ""}`} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={!isNew && !reason.trim()} onClick={save}>Save</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name" required><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. GST 18%" /></Field>
        <Field label="Percentage" required hint={locked ? "Locked: used by finalised invoices" : undefined}><Input value={f.percentage} onChange={(e) => setF({ ...f, percentage: e.target.value })} inputMode="decimal" disabled={!!locked} /></Field>
        <Field label="Category"><Select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} disabled={!!locked}>{Object.entries(CATEGORY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
        <Field label="Jurisdiction"><Input value={f.jurisdiction} onChange={(e) => setF({ ...f, jurisdiction: e.target.value })} /></Field>
        <Field label="Effective from" required><Input type="date" value={f.effectiveFrom} onChange={(e) => setF({ ...f, effectiveFrom: e.target.value })} /></Field>
        <Field label="Effective to" hint="Leave empty for no end date"><Input type="date" value={f.effectiveTo} onChange={(e) => setF({ ...f, effectiveTo: e.target.value })} /></Field>
        <Field label="Description" className="sm:col-span-2"><Input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
        <div className="sm:col-span-2"><Switch checked={f.active} onChange={(v) => setF({ ...f, active: v })} label="Available for new invoices" /></div>
        {!isNew && <Field label="Reason for change" required className="sm:col-span-2"><Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>}
      </div>
      {err && <div className="mt-3 rounded-xl bg-danger-bg px-3 py-2 text-[13px] text-danger">{err}</div>}
    </Dialog>
  );
}

const REPORTS = [
  { id: "gst-sales", title: "Sales register", body: "Each sales invoice by rate with CGST, SGST/UTGST and IGST" },
  { id: "gst-purchase", title: "Purchase register", body: "Each purchase invoice by rate with input tax" },
  { id: "gst-liability", title: "GST liability summary", body: "Output tax, eligible input credit, credit notes and net position" },
  { id: "gst-itc", title: "Input tax credit", body: "Input GST from registered vendors, by vendor" },
  { id: "gst-rates", title: "Rate-wise summary", body: "Taxable value and tax for each configured rate" },
  { id: "invoices", title: "Invoice register", body: "All invoices with payment status and outstanding" },
];

export function GstReports({ period, rates }: { period: { from: string; to: string }; rates: Rate[] }) {
  const [from, setFrom] = React.useState(period.from);
  const [to, setTo] = React.useState(period.to);
  const [rate, setRate] = React.useState("");
  return (
    <div className="space-y-4">
      <Card className="flex flex-wrap items-end gap-3 p-4">
        <Field label="From"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="To"><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        <Field label="Rate"><Select value={rate} onChange={(e) => setRate(e.target.value)}><option value="">All rates</option>{[...new Set(rates.map((r) => r.name))].map((n) => <option key={n}>{n}</option>)}</Select></Field>
      </Card>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {REPORTS.map((r) => (
          <Card key={r.id} className="flex flex-col p-5">
            <div className="text-[14px] font-semibold">{r.title}</div>
            <div className="mt-1 flex-1 text-[12.5px] text-muted">{r.body}</div>
            <div className="mt-4 flex gap-2">
              {(["pdf", "xlsx", "csv"] as const).map((fmt) => (
                <a key={fmt} href={`/api/export${qs({ report: r.id, format: fmt, from, to, rate })}`} className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-line px-2.5 text-[12.5px] text-ink-2 transition-colors hover:bg-canvas">
                  <Download className="size-3.5" /> {fmt === "xlsx" ? "Excel" : fmt.toUpperCase()}
                </a>
              ))}
            </div>
          </Card>
        ))}
      </div>
      <p className="text-[12px] text-faint">Reports are labelled as management reports. They are not GSTR-1/GSTR-3B files and should be checked by a qualified professional before any filing.</p>
    </div>
  );
}
