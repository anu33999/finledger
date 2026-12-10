"use client";

import * as React from "react";
import Link from "next/link";
import { motion } from "motion/react";
import { AlertTriangle, ArrowDownLeft, ArrowUpRight, Banknote, CircleDollarSign, Clock, FileText, Landmark, Percent, Receipt, Scale, Wallet } from "lucide-react";
import { cn } from "@/lib/cn";
import { formatINR } from "@/lib/money";
import { apiFetch, qs } from "@/lib/client";
import { AnimatedAmount, Badge, ButtonLink, Card, CardHeader, PageHeader, Stagger, staggerItem, Tabs, TypeBadge } from "../ui";
import { DataTable, type Col } from "../data-table";
import { FilterBar } from "../filter-bar";
import { Bars, C, Donut, Lines } from "./charts";

type Summary = Record<string, string | number>;
interface Charts {
  monthly: Record<string, string>[];
  distribution: { name: string; count: number; amount: string }[];
  arAgeing: { bucket: string; amount: string }[];
  apAgeing: { bucket: string; amount: string }[];
  bankBalances: { name: string; balance: string }[];
}
type Opt = { value: string; label: string };

const METHOD_LABEL: Record<string, string> = { bank_transfer: "Bank transfer", upi: "UPI", cheque: "Cheque", cash: "Cash", card: "Card", other: "Other" };
type CardKind = "total" | "sales" | "purchase" | "in" | "out" | "pending" | "partial" | "overdue" | "gst";
/** Sales indigo, purchases pink, money in green, money out red, waiting amber, part-paid blue, late orange, tax violet. */
const CARD_STYLE: Record<CardKind, { box: string; icon: string; value: string }> = {
  total: { box: "bg-surface", icon: "bg-ink text-white", value: "text-ink" },
  sales: { box: "bg-[#e4e7ff]", icon: "bg-sales text-white", value: "text-sales" },
  purchase: { box: "bg-[#fde3ef]", icon: "bg-purchase text-white", value: "text-purchase" },
  in: { box: "bg-[#dcf2e3]", icon: "bg-paid text-white", value: "text-paid" },
  out: { box: "bg-[#fbe1dd]", icon: "bg-danger text-white", value: "text-danger" },
  pending: { box: "bg-[#fbefd2]", icon: "bg-[#b7791f] text-white", value: "text-[#8a5f05]" },
  partial: { box: "bg-[#e0ecfd]", icon: "bg-partial text-white", value: "text-partial" },
  overdue: { box: "bg-[#fde6d6]", icon: "bg-overdue text-white", value: "text-overdue" },
  gst: { box: "bg-[#ede8fd]", icon: "bg-[#7c3aed] text-white", value: "text-[#6d28d9]" },
};
/** Grid spans for the bento layout (4 columns on wide screens). */
const SPAN: Record<string, string> = { "Total invoiced": "sm:col-span-2", "Bank credits": "sm:col-span-2", "Bank debits": "sm:col-span-2" };
const ORDER = ["Received", "Paid out", "Pending receivables", "Pending payables", "Total invoiced", "Sales invoices", "Purchase invoices", "Partially paid", "Overdue", "GST collected", "GST paid", "Bank credits", "Bank debits"];

export function AccountsView({ tab, period, filters, summary, charts, parties, banks }: { tab: string; period: { from: string; to: string; label: string }; filters: { from: string; to: string; partyId?: string; type?: string; bankAccountId?: string }; summary: Summary; charts: Charts; parties: Opt[]; banks: Opt[] }) {
  const base = { from: filters.from, to: filters.to };
  const inv = (o: Record<string, string>) => `/invoices${qs({ ...base, ...o })}`;
  const keep = qs({ tab, from: filters.from === period.from ? undefined : filters.from, to: filters.to === period.to ? undefined : filters.to }).slice(1);

  const net = Number(summary.netCashFlow) < 0 ? "out" : "in";
  const cards: { label: string; value: string; sub?: string; href: string; icon: React.ElementType; kind: CardKind }[] = [
    { label: "Total invoiced", value: String(summary.totalInvoiced), sub: `${nInv(Number(summary.salesCount) + Number(summary.purchaseCount))} (finalised)`, href: inv({}), icon: FileText, kind: "total" },
    { label: "Sales invoices", value: String(summary.salesTotal), sub: nInv(summary.salesCount), href: inv({ type: "sales" }), icon: ArrowUpRight, kind: "sales" },
    { label: "Purchase invoices", value: String(summary.purchaseTotal), sub: nInv(summary.purchaseCount), href: inv({ type: "purchase" }), icon: ArrowDownLeft, kind: "purchase" },
    { label: "Received", value: String(summary.received), sub: "Customer payments", href: `/bank?tab=transactions&dir=credit`, icon: Wallet, kind: "in" },
    { label: "Paid out", value: String(summary.paid), sub: "Vendor payments", href: `/bank?tab=transactions&dir=debit`, icon: Banknote, kind: "out" },
    { label: "Pending receivables", value: String(summary.pendingReceivables), sub: "Open sales balance", href: inv({ type: "sales", status: "open" }), icon: Clock, kind: "pending" },
    { label: "Pending payables", value: String(summary.pendingPayables), sub: "Open purchase balance", href: inv({ type: "purchase", status: "open" }), icon: Clock, kind: "pending" },
    { label: "Partially paid", value: String(summary.partiallyPaidOutstanding), sub: `${nInv(summary.partiallyPaidCount)} outstanding`, href: inv({ status: "partially_paid" }), icon: CircleDollarSign, kind: "partial" },
    { label: "Overdue", value: String(summary.overdueAmount), sub: `${nInv(summary.overdueCount)} past due`, href: inv({ status: "overdue" }), icon: AlertTriangle, kind: "overdue" },
    { label: "Bank credits", value: String(summary.credited), sub: "Excludes own-account transfers", href: `/bank?tab=transactions&dir=credit`, icon: Landmark, kind: "in" },
    { label: "Bank debits", value: String(summary.debited), sub: "Excludes own-account transfers", href: `/bank?tab=transactions&dir=debit`, icon: Landmark, kind: "out" },
    { label: "Net cash flow", value: String(summary.netCashFlow), sub: "Credits minus debits", href: `/bank?tab=transactions`, icon: Scale, kind: net },
    { label: "GST collected", value: String(summary.gstCollected), sub: "Output tax on sales", href: `/gst`, icon: Percent, kind: "gst" },
    { label: "GST paid", value: String(summary.gstPaid), sub: "Input tax on purchases", href: `/gst`, icon: Receipt, kind: "gst" },
  ];

  const distColors = [C.paid, C.amber, C.blue, C.red];
  const distTotal = charts.distribution.reduce((a, d) => a + d.count, 0);

  return (
    <div className="space-y-6">
      <PageHeader title="Accounts overview" description={`${period.label} · ${fmtDate(filters.from)} – ${fmtDate(filters.to)}`} actions={<ButtonLink href="/invoices?tab=create" variant="primary">+ Create invoice</ButtonLink>} />
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <Tabs active={tab} tabs={[{ id: "overview", label: "Overview", href: `/accounts${qs({ ...pick(filters), tab: undefined })}` }, { id: "ledger", label: "Ledger", href: `/accounts${qs({ ...pick(filters), tab: "ledger" })}` }, { id: "journal", label: "Journal & trial balance", href: `/accounts${qs({ ...pick(filters), tab: "journal" })}` }]} />
        <FilterBar
          keep={keep ? keep.split("&").map((x) => x.split("=")[0]) : ["tab"]}
          filters={[
            { key: "from", label: "From", kind: "date" },
            { key: "to", label: "To", kind: "date" },
            { key: "type", label: "Type", options: [{ value: "sales", label: "Sales" }, { value: "purchase", label: "Purchase" }] },
            { key: "party", label: "Party", options: parties },
            { key: "bank", label: "Bank", options: banks },
          ]}
        />
      </div>

      {tab === "overview" && (
        <>
          <Stagger className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-4">
            {(() => {
              const netV = Number(summary.netCashFlow);
              const cr = Number(summary.credited), dr = Number(summary.debited);
              const inPct = cr + dr > 0 ? (cr / (cr + dr)) * 100 : 50;
              return (
                <motion.div variants={staggerItem} className="sm:col-span-2 xl:row-span-2">
                  <Link href="/bank?tab=transactions" className="tile-lift flex h-full min-h-[200px] flex-col rounded-[22px] bg-brand p-6 text-white">
                    <div className="flex items-center justify-between text-[13.5px] font-medium text-white/60">
                      Net cash flow
                      <span className="grid size-9 place-items-center rounded-full bg-white/10"><Scale className="size-4" /></span>
                    </div>
                    <AnimatedAmount value={String(summary.netCashFlow)} className={cn("mt-3 block text-[44px] leading-none font-bold tracking-[-0.04em]", netV < 0 ? "text-[#fca5a5]" : "text-[#86efac]")} />
                    <div className="mt-2 text-[13px] text-white/55">Bank credits minus debits for {period.label}</div>
                    <div className="mt-auto pt-6">
                      <div className="flex h-2.5 overflow-hidden rounded-full bg-white/10">
                        <motion.span className="h-full rounded-full bg-[#4ade80]" initial={{ width: 0 }} animate={{ width: `${inPct}%` }} transition={{ duration: 1.1, ease: [0.16, 1, 0.3, 1], delay: 0.2 }} />
                        <motion.span className="ml-1 h-full rounded-full bg-[#f87171]" initial={{ width: 0 }} animate={{ width: `calc(${100 - inPct}% - 4px)` }} transition={{ duration: 1.1, ease: [0.16, 1, 0.3, 1], delay: 0.35 }} />
                      </div>
                      <div className="mt-2.5 flex justify-between text-[12.5px]">
                        <span className="text-[#86efac]">In {formatINR(summary.credited, { compact: true })}</span>
                        <span className="text-[#fca5a5]">Out {formatINR(summary.debited, { compact: true })}</span>
                      </div>
                    </div>
                  </Link>
                </motion.div>
              );
            })()}
            {ORDER.map((name) => cards.find((c) => c.label === name)!).map((c) => (
              <motion.div key={c.label} variants={staggerItem} className={SPAN[c.label]}>
                <Link href={c.href} className={cn("tile-lift group flex h-full flex-col rounded-[22px] p-5", CARD_STYLE[c.kind].box)}>
                  <div className="flex items-center justify-between gap-2 text-[13px] font-medium text-ink-2">
                    {c.label}
                    <span className={cn("grid size-8 shrink-0 place-items-center rounded-full transition-transform duration-300 group-hover:rotate-[-8deg] group-hover:scale-110", CARD_STYLE[c.kind].icon)}><c.icon className="size-4" /></span>
                  </div>
                  <AnimatedAmount value={c.value} className={cn("mt-2 block text-[26px] leading-tight font-bold tracking-[-0.03em]", CARD_STYLE[c.kind].value)} />
                  {c.sub && <div className="mt-1 text-[12.5px] text-muted">{c.sub}</div>}
                </Link>
              </motion.div>
            ))}
          </Stagger>

          <div className="grid gap-4 lg:grid-cols-3">
            <Card className="lg:col-span-2">
              <CardHeader title="Cash flow" description="Bank credits and debits by month" />
              <div className="px-3 pb-3"><Bars data={charts.monthly} x="month" series={[{ key: "credit", name: "Credits (money in)", color: C.paid }, { key: "debit", name: "Debits (money out)", color: C.red }]} /></div>
            </Card>
            <Card>
              <CardHeader title="Payment status" description="Finalised invoices in period" />
              <div className="px-5 pb-5">
                <Donut data={charts.distribution.map((d) => ({ name: d.name, value: d.count, sub: `${d.count} · ${formatINR(d.amount, { compact: true })}` }))} colors={distColors} centre={{ label: "Invoices", value: String(distTotal) }} />
              </div>
            </Card>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader title="Revenue vs expenses" description="Taxable value of sales and purchase invoices" />
              <div className="px-3 pb-3"><Lines data={charts.monthly} x="month" series={[{ key: "revenue", name: "Revenue", color: C.paid }, { key: "expense", name: "Expenses", color: C.red }]} /></div>
            </Card>
            <Card>
              <CardHeader title="Net cash flow" description="Credits minus debits each month" />
              <div className="px-3 pb-3"><Lines area data={charts.monthly} x="month" series={[{ key: "net", name: "Net", color: C.blue }]} /></div>
            </Card>
            <Card>
              <CardHeader title="Outstanding at month end" description="Receivables and payables still open" />
              <div className="px-3 pb-3"><Lines data={charts.monthly} x="month" series={[{ key: "receivable", name: "Receivable (sales)", color: C.sales }, { key: "payable", name: "Payable (purchases)", color: C.purchase }]} /></div>
            </Card>
            <Card>
              <CardHeader title="Ageing" description="Outstanding by days past due" action={<ButtonLink href={`/api/export${qs({ report: "receivables", format: "xlsx", ...base })}`} variant="ghost" className="h-7 text-[12px]">Export</ButtonLink>} />
              <div className="px-3 pb-3">
                <Bars data={charts.arAgeing.map((a, i) => ({ bucket: a.bucket, ar: a.amount, ap: charts.apAgeing[i].amount }))} x="bucket" series={[{ key: "ar", name: "Receivables", color: C.sales }, { key: "ap", name: "Payables", color: C.purchase }]} />
              </div>
            </Card>
          </div>

          <Card>
            <CardHeader title="Bank balances" description={`Opening balance plus imported transactions up to ${fmtDate(filters.to)}`} action={<ButtonLink href="/bank" variant="ghost" className="h-7 text-[12px]">Manage banks</ButtonLink>} />
            {charts.bankBalances.length ? (
              <div className="grid gap-3 px-5 pb-5 sm:grid-cols-2 lg:grid-cols-4">
                {charts.bankBalances.map((b) => (
                  <div key={b.name} className="rounded-lg border border-line-soft bg-canvas px-4 py-3">
                    <div className="text-[12px] text-muted">{b.name}</div>
                    <div className={cn("tnum mt-1 text-[17px] font-semibold", Number(b.balance) < 0 && "text-overdue")}>{formatINR(b.balance)}</div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="px-5 pb-5 text-[13px] text-muted">No bank accounts yet. <Link href="/bank?tab=add" className="text-brand hover:underline">Add one</Link> to track balances.</div>
            )}
          </Card>

          <RecentInvoices base={base} />
        </>
      )}
      {tab === "ledger" && <LedgerTab filters={filters} />}
      {tab === "journal" && <JournalTab filters={filters} />}
    </div>
  );
}

const pick = (f: { from: string; to: string; partyId?: string; type?: string; bankAccountId?: string }) => ({ party: f.partyId, type: f.type, bank: f.bankAccountId });
export const fmtDate = (d?: string | null) => (d ? new Date(d + "T00:00:00").toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—");

type InvRow = { id: string; number: string | null; partyName: string; issueDate: string; dueDate: string; grandTotal: string; outstanding: string; payment: "draft" | "pending" | "partially_paid" | "paid" | "cancelled"; overdue: boolean; disputed: boolean; daysOverdue: number; type: string };

function RecentInvoices({ base }: { base: { from: string; to: string } }) {
  const [rows, setRows] = React.useState<InvRow[] | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  React.useEffect(() => {
    apiFetch<{ rows: InvRow[] }>(`/api/invoices${qs({ pageSize: 6, sort: "issueDate", dir: "desc" })}`).then((r) => setRows(r.rows)).catch((e) => setErr(e.message));
  }, [base.from, base.to]);
  const { StatusCell } = useStatusCell();
  const cols: Col<InvRow>[] = [
    { id: "number", header: "Invoice", cell: (r) => <Link href={`/invoices/${r.id}`} className="font-medium text-ink hover:text-brand">{r.number ?? "Draft"}</Link> },
    { id: "party", header: "Customer / vendor", cell: (r) => <span className="text-ink-2">{r.partyName}</span> },
    { id: "type", header: "Type", cell: (r) => <TypeBadge type={r.type} /> },
    { id: "issue", header: "Date", cell: (r) => fmtDate(r.issueDate) },
    { id: "total", header: "Amount", align: "right", cell: (r) => <span className="tnum font-medium">{formatINR(r.grandTotal)}</span> },
    { id: "status", header: "Status", cell: (r) => <StatusCell r={r} /> },
  ];
  return (
    <Card>
      <CardHeader title="Recent invoices" action={<ButtonLink href="/invoices" variant="ghost" className="h-7 text-[12px]">View all</ButtonLink>} />
      <DataTable columns={cols} rows={rows ?? []} loading={!rows && !err} error={err} rowId={(r) => r.id} empty={<span>No invoices yet.</span>} />
    </Card>
  );
}

import { InvoiceStatusCell } from "../ui";
function useStatusCell() {
  return { StatusCell: ({ r }: { r: InvRow }) => <InvoiceStatusCell payment={r.payment} overdue={r.overdue} disputed={r.disputed} daysOverdue={r.daysOverdue} /> };
}

const nInv = (n: number | string) => `${n} invoice${Number(n) === 1 ? "" : "s"}`;

type LedgerRow = { id: string; date: string; partyName: string | null; invoiceId: string | null; invoiceNumber: string | null; description: string; category: string; debit: string; credit: string; method: string | null; bankAccount: string | null; bankReference: string | null; balance: string; reconciliation: string };

function LedgerTab({ filters }: { filters: { from: string; to: string; partyId?: string } }) {
  const [account, setAccount] = React.useState<"AR" | "AP">("AR");
  const [rows, setRows] = React.useState<LedgerRow[] | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  const [q, setQ] = React.useState("");
  React.useEffect(() => {
    setRows(null);
    apiFetch<LedgerRow[]>(`/api/reports/accounts${qs({ view: "ledger", account, from: filters.from, to: filters.to, party: filters.partyId })}`).then(setRows).catch((e) => setErr(e.message));
  }, [account, filters.from, filters.to, filters.partyId]);
  const shown = (rows ?? []).filter((r) => !q || [r.partyName, r.invoiceNumber, r.description, r.bankReference].some((x) => x?.toLowerCase().includes(q.toLowerCase())));
  const cols: Col<LedgerRow>[] = [
    { id: "date", header: "Date", cell: (r) => <span className="whitespace-nowrap">{fmtDate(r.date)}</span> },
    { id: "party", header: account === "AR" ? "Customer" : "Vendor", cell: (r) => <span className="whitespace-nowrap font-medium">{r.partyName ?? "—"}</span> },
    { id: "invoice", header: "Invoice", cell: (r) => (r.invoiceId ? <Link className="whitespace-nowrap font-medium text-ink hover:underline" href={`/invoices/${r.invoiceId}`}>{r.invoiceNumber}</Link> : "—") },
    { id: "desc", header: "Description", cell: (r) => <span className="block max-w-[240px] truncate text-ink-2" title={r.description}>{r.description}</span> },
    { id: "cat", header: "Category", cell: (r) => <Badge tone={r.category === "Reversal" ? "warn" : "neutral"} className="whitespace-nowrap bg-white/80 ring-1 ring-line">{r.category}</Badge> },
    { id: "debit", header: "Debit", align: "right", cell: (r) => (Number(r.debit) ? <span className="tnum whitespace-nowrap font-semibold text-danger">{formatINR(r.debit)}</span> : "") },
    { id: "credit", header: "Credit", align: "right", cell: (r) => (Number(r.credit) ? <span className="tnum whitespace-nowrap font-semibold text-paid">{formatINR(r.credit)}</span> : "") },
    { id: "method", header: "Method", hideable: true, cell: (r) => <span className="whitespace-nowrap">{r.method ? METHOD_LABEL[r.method] ?? r.method : "—"}</span> },
    { id: "bank", header: "Bank", hideable: true, cell: (r) => <span className="whitespace-nowrap">{r.bankAccount ?? "—"}</span> },
    { id: "ref", header: "Bank ref", hideable: true, defaultHidden: true, cell: (r) => <span className="font-mono text-[12px]">{r.bankReference ?? "—"}</span> },
    { id: "balance", header: "Balance", align: "right", cell: (r) => <span className="tnum whitespace-nowrap font-medium">{formatINR(r.balance)}</span> },
    { id: "recon", header: "Reconciliation", hideable: true, cell: (r) => (r.reconciliation === "Reconciled" ? <Badge tone="success">Reconciled</Badge> : r.reconciliation === "—" ? <span className="text-faint">—</span> : <Badge tone="warn">{r.reconciliation}</Badge>) },
  ];
  return (
    <Card>
      <CardHeader
        title={account === "AR" ? "Receivables ledger" : "Payables ledger"}
        description="Accounting debit/credit from double-entry journals. A customer receipt credits receivables; it is not the bank statement direction."
        action={
          <div className="flex rounded-lg border border-line p-0.5 text-[12.5px]">
            {(["AR", "AP"] as const).map((a) => (
              <button key={a} onClick={() => setAccount(a)} className={cn("rounded-md px-2.5 py-1", account === a ? "bg-brand-50 font-medium text-brand" : "text-muted")}>{a === "AR" ? "Receivables" : "Payables"}</button>
            ))}
          </div>
        }
      />
      <DataTable
        columns={cols}
        rows={shown}
        rowId={(r) => r.id}
        rowClassName={(r) => (Number(r.credit) ? "bg-paid-bg/70 shadow-[inset_4px_0_0_var(--color-paid)]" : Number(r.debit) ? "bg-danger-bg/70 shadow-[inset_4px_0_0_var(--color-danger)]" : undefined)}
        loading={!rows && !err}
        error={err}
        search={{ value: q, onChange: setQ, placeholder: "Search party, invoice, reference" }}
        exportHref={(format) => `/api/export${qs({ report: "ledger", account, format, from: filters.from, to: filters.to, party: filters.partyId })}`}
        empty={<span>No ledger entries in this period.</span>}
        maxHeight="65vh"
      />
    </Card>
  );
}

type Entry = { id: string; date: string; memo: string; sourceType: string; reversesId: string | null; balanced: boolean; lines: { code: string; account: string; debit: string; credit: string }[] };
type Trial = { rows: { id: string; code: string; name: string; type: string; debit: string; credit: string; balance: string }[]; totalDebit: string; totalCredit: string; balanced: boolean };

function JournalTab({ filters }: { filters: { from: string; to: string } }) {
  const [entries, setEntries] = React.useState<Entry[] | null>(null);
  const [trial, setTrial] = React.useState<Trial | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  React.useEffect(() => {
    apiFetch<Entry[]>(`/api/reports/accounts${qs({ view: "journal", from: filters.from, to: filters.to })}`).then(setEntries).catch((e) => setErr(e.message));
    apiFetch<Trial>(`/api/reports/accounts?view=trial`).then(setTrial).catch((e) => setErr(e.message));
  }, [filters.from, filters.to]);
  return (
    <div className="grid gap-4 xl:grid-cols-[1fr_420px]">
      <Card>
        <CardHeader title="Journal" description="Every posting is balanced. Corrections are posted as reversing entries; nothing is overwritten." />
        {err && <div className="px-5 pb-5 text-[13px] text-danger">{err}</div>}
        {!entries && !err && <div className="space-y-2 px-5 pb-5">{Array.from({ length: 5 }).map((_, i) => <div key={i} className="skeleton h-14 rounded-lg" />)}</div>}
        {entries?.length === 0 && <div className="px-5 pb-6 text-[13px] text-muted">No journal entries in this period.</div>}
        <div className="max-h-[70vh] divide-y divide-line-soft overflow-y-auto">
          {entries?.map((e) => (
            <div key={e.id} className="px-5 py-3">
              <div className="flex items-center gap-2 text-[12.5px]">
                <span className="tnum text-muted">{fmtDate(e.date)}</span>
                <span className="font-medium text-ink">{e.memo}</span>
                {e.reversesId && <Badge tone="warn">Reversal</Badge>}
                {!e.balanced && <Badge tone="danger">Unbalanced</Badge>}
              </div>
              <table className="mt-1.5 w-full text-[12.5px]">
                <tbody>
                  {e.lines.map((l, i) => (
                    <tr key={i} className="text-ink-2">
                      <td className={cn("py-0.5", Number(l.credit) && "pl-6")}>{l.code} · {l.account}</td>
                      <td className="tnum w-32 text-right">{Number(l.debit) ? formatINR(l.debit) : ""}</td>
                      <td className="tnum w-32 text-right">{Number(l.credit) ? formatINR(l.credit) : ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        </div>
      </Card>
      <Card className="self-start">
        <CardHeader title="Trial balance" description="All periods, from posted journals" action={trial && <Badge tone={trial.balanced ? "success" : "danger"}>{trial.balanced ? "Balanced" : "Out of balance"}</Badge>} />
        <table className="w-full text-[12.5px]">
          <thead className="border-y border-line bg-canvas text-left text-[11.5px] text-muted">
            <tr><th className="px-5 py-2 font-medium">Account</th><th className="px-3 py-2 text-right font-medium">Debit</th><th className="px-5 py-2 text-right font-medium">Credit</th></tr>
          </thead>
          <tbody className="divide-y divide-line-soft">
            {trial?.rows.filter((r) => Number(r.debit) || Number(r.credit)).map((r) => (
              <tr key={r.id}><td className="px-5 py-1.5">{r.code} · {r.name}</td><td className="tnum px-3 py-1.5 text-right">{Number(r.debit) ? formatINR(r.debit) : ""}</td><td className="tnum px-5 py-1.5 text-right">{Number(r.credit) ? formatINR(r.credit) : ""}</td></tr>
            ))}
          </tbody>
          {trial && (
            <tfoot className="border-t border-line font-semibold">
              <tr><td className="px-5 py-2">Total</td><td className="tnum px-3 py-2 text-right">{formatINR(trial.totalDebit)}</td><td className="tnum px-5 py-2 text-right">{formatINR(trial.totalCredit)}</td></tr>
            </tfoot>
          )}
        </table>
      </Card>
    </div>
  );
}
