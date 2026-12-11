"use client";

import * as React from "react";
import { motion } from "motion/react";
import Link from "next/link";
import { ArrowDownLeft, ArrowUpRight, ChevronLeft, ChevronRight, Maximize2 } from "lucide-react";
import { cn } from "@/lib/cn";
import { D, formatINR } from "@/lib/money";
import { apiFetch, qs } from "@/lib/client";
import { todayISO } from "@/lib/status";
import { Button, Card, StatusBadge, Segmented } from "../ui";

type Txn = { id: string; bankNickname: string; txnDate: string; description: string; direction: "credit" | "debit"; amount: string; reconStatus: "unreconciled" | "partial" | "reconciled" | "excluded"; utr: string | null; reference: string | null };
type Decimal = ReturnType<typeof D>;
type Day = { credit: Decimal; debit: Decimal; txns: Txn[] };
type View = "day" | "week" | "month" | "year";

const VIEWS: { id: View; label: string }[] = [
  { id: "day", label: "Daily" },
  { id: "week", label: "Weekly" },
  { id: "month", label: "Monthly" },
  { id: "year", label: "Yearly" },
];
const WEEK = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const WEEK_LONG = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// All date maths on ISO "yyyy-mm-dd" strings in UTC, so time zones never shift a day.
const pad = (n: number) => String(n).padStart(2, "0");
const toDate = (iso: string) => new Date(iso + "T00:00:00Z");
const toISO = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (iso: string, n: number) => { const d = toDate(iso); d.setUTCDate(d.getUTCDate() + n); return toISO(d); };
const addMonths = (iso: string, n: number) => { const [y, m] = iso.split("-").map(Number); return `${new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7)}-01`; };
const daysIn = (ym: string) => { const [y, m] = ym.split("-").map(Number); return new Date(Date.UTC(y, m, 0)).getUTCDate(); };
const weekday = (iso: string) => (toDate(iso).getUTCDay() + 6) % 7; // Monday = 0
const weekStart = (iso: string) => addDays(iso, -weekday(iso));
const fmt = (iso: string, o: Intl.DateTimeFormatOptions) => toDate(iso).toLocaleDateString("en-IN", { ...o, timeZone: "UTC" });

function rangeFor(view: View, cursor: string) {
  if (view === "day") return { from: cursor, to: cursor };
  if (view === "week") { const s = weekStart(cursor); return { from: s, to: addDays(s, 6) }; }
  if (view === "month") { const s = cursor.slice(0, 8) + "01"; return { from: s, to: `${cursor.slice(0, 8)}${pad(daysIn(cursor))}` }; }
  const y = cursor.slice(0, 4);
  return { from: `${y}-01-01`, to: `${y}-12-31` };
}
function shift(view: View, cursor: string, n: number) {
  if (view === "day") return addDays(cursor, n);
  if (view === "week") return addDays(cursor, 7 * n);
  if (view === "month") return addMonths(cursor.slice(0, 8) + "01", n);
  return `${Number(cursor.slice(0, 4)) + n}-01-01`;
}
function titleFor(view: View, cursor: string, compact?: boolean) {
  if (view === "day") return fmt(cursor, { weekday: compact ? "short" : "long", day: "numeric", month: "long", year: "numeric" });
  if (view === "week") {
    const { from, to } = rangeFor("week", cursor);
    const sameMonth = from.slice(0, 7) === to.slice(0, 7);
    return `${fmt(from, sameMonth ? { day: "numeric" } : { day: "numeric", month: "short" })} – ${fmt(to, { day: "numeric", month: "short", year: "numeric" })}`;
  }
  if (view === "month") return fmt(cursor, { month: "long", year: "numeric" });
  return cursor.slice(0, 4);
}
const monthCells = (first: string) => {
  const cells: (string | null)[] = [...Array(weekday(first)).fill(null), ...Array.from({ length: daysIn(first) }, (_, i) => `${first.slice(0, 8)}${pad(i + 1)}`)];
  while (cells.length % 7) cells.push(null);
  return cells;
};

/** Fetches every transaction in the range; a year can need more than one page. */
async function fetchRange(from: string, to: string, bank: string) {
  const out: Txn[] = [];
  for (let page = 1; page <= 20; page++) {
    const r = await apiFetch<{ rows: Txn[]; total: number }>(`/api/bank/transactions${qs({ from, to, bank: bank || undefined, pageSize: 500, page })}`);
    out.push(...r.rows);
    if (r.rows.length < 500 || out.length >= r.total) break;
  }
  return out;
}

const signed = (v: Decimal) => `${v.gt(0) ? "+" : v.lt(0) ? "−" : ""}${formatINR(v.abs())}`;
const netTone = (v: Decimal) => (v.gt(0) ? "text-paid" : v.lt(0) ? "text-danger" : "text-ink");

/** Calendar of bank-statement transactions by day, week, month or year: money in green, money out red. */
export function BankCalendar({ banks, compact, bankId }: { banks: { id: string; label: string }[]; compact?: boolean; /** When set, the parent picks the account and the calendar hides its own menu. */ bankId?: string }) {
  const today = todayISO();
  const [view, setView] = React.useState<View>("month");
  const [cursor, setCursor] = React.useState(today);
  const [ownBank, setBank] = React.useState("");
  const bank = bankId ?? ownBank;
  const [rows, setRows] = React.useState<Txn[] | null>(null);
  const [selected, setSelected] = React.useState<string | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  const [retry, setRetry] = React.useState(0);

  const { from, to } = rangeFor(view, cursor);
  React.useEffect(() => {
    let live = true;
    setRows(null); setErr(null);
    fetchRange(from, to, bank)
      .then((r) => live && setRows(r))
      .catch((e) => live && setErr(/fetch/i.test((e as Error).message) ? "Could not reach FinLedger. Check the app is running, then try again." : (e as Error).message));
    return () => { live = false; };
  }, [from, to, bank, retry]);

  // The first time, if this month is empty, open on the latest date that has activity.
  const jumped = React.useRef(false);
  React.useEffect(() => {
    if (jumped.current || rows === null) return;
    jumped.current = true;
    if (rows.length === 0) apiFetch<{ rows: Txn[] }>(`/api/bank/transactions${qs({ pageSize: 1 })}`).then((r) => { if (r.rows[0]) setCursor(r.rows[0].txnDate); }).catch(() => {});
  }, [rows]);

  const byDay = React.useMemo(() => {
    const m = new Map<string, Day>();
    for (const t of rows ?? []) {
      const d = m.get(t.txnDate) ?? { credit: D(0), debit: D(0), txns: [] };
      if (t.direction === "credit") d.credit = d.credit.plus(t.amount); else d.debit = d.debit.plus(t.amount);
      d.txns.push(t);
      m.set(t.txnDate, d);
    }
    return m;
  }, [rows]);
  const totals = React.useMemo(() => [...byDay.values()].reduce((a, d) => ({ credit: a.credit.plus(d.credit), debit: a.debit.plus(d.debit), n: a.n + d.txns.length }), { credit: D(0), debit: D(0), n: 0 }), [byDay]);
  const net = totals.credit.minus(totals.debit);

  const go = (v: View, c: string) => { setView(v); setCursor(c); setSelected(null); };
  const nav = (n: number) => { setCursor(shift(view, cursor, n)); setSelected(null); };
  const sel = view === "day" ? byDay.get(cursor) : selected ? byDay.get(selected) : undefined;
  const selDate = view === "day" ? cursor : selected;
  const loading = rows === null && !err;
  const period = { day: "day", week: "week", month: "month", year: "year" }[view];

  // ------------------------------------------------------------------ pieces shared by both sizes
  const header = (
    <div className={cn("flex flex-wrap items-center gap-2 border-b border-line", compact ? "px-4 py-3" : "px-5 py-3.5")}>
      <div className="flex items-center gap-1">
        <button type="button" onClick={() => nav(-1)} className="grid size-8 place-items-center rounded-lg text-muted hover:bg-line-soft hover:text-ink" aria-label={`Previous ${period}`}><ChevronLeft className="size-4" /></button>
        <div className={cn("text-center font-semibold", compact ? "min-w-[170px] text-[15px]" : "min-w-[210px] text-[15px]")}>{titleFor(view, cursor, compact)}</div>
        <button type="button" onClick={() => nav(1)} className="grid size-8 place-items-center rounded-lg text-muted hover:bg-line-soft hover:text-ink" aria-label={`Next ${period}`}><ChevronRight className="size-4" /></button>
      </div>
      <button type="button" onClick={() => go(view, today)} className="rounded-full bg-line-soft px-3.5 py-1.5 text-[12.5px] font-semibold text-ink transition-transform hover:-translate-y-px hover:bg-line active:scale-95">Today</button>
      <div className="ml-auto flex flex-wrap items-center gap-2">
        <Segmented size="sm" value={view} onChange={(v) => { setView(v); setSelected(null); }} options={VIEWS.map((v) => ({ value: v.id, label: v.label }))} />
        {bankId === undefined && <select value={bank} onChange={(e) => { setBank(e.target.value); setSelected(null); }} aria-label="Bank account" className="h-8 rounded-full border-0 bg-line-soft px-3 text-[12.5px] font-medium text-ink">
          <option value="">All accounts</option>
          {banks.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
        </select>}
        {compact && <Link href="/bank?tab=calendar" className="grid size-7 place-items-center rounded-lg text-muted hover:bg-line-soft hover:text-ink" title="Open full calendar" aria-label="Open full calendar"><Maximize2 className="size-3.5" /></Link>}
      </div>
    </div>
  );

  const summary = (
    <div className="grid grid-cols-3 divide-x divide-line border-b border-line text-[12px]">
      <div className={compact ? "px-4 py-2.5" : "px-5 py-3"}><div className="text-muted">Money in</div><div className="tnum text-[17px] font-semibold text-paid">+{formatINR(totals.credit)}</div></div>
      <div className={compact ? "px-4 py-2.5" : "px-5 py-3"}><div className="text-muted">Money out</div><div className="tnum text-[17px] font-semibold text-danger">−{formatINR(totals.debit)}</div></div>
      <div className={compact ? "px-4 py-2.5" : "px-5 py-3"}><div className="text-muted">Net for the {period} · {totals.n} {totals.n === 1 ? "transaction" : "transactions"}</div><div className={cn("tnum text-[17px] font-semibold", netTone(net))}>{signed(net)}</div></div>
    </div>
  );

  const pills = (d: Day | undefined, size: "sm" | "md" = "md") => (
    <>
      {d && d.credit.gt(0) && <span className={cn("tnum truncate rounded bg-paid font-semibold text-white", size === "sm" ? "px-1 py-0.5 text-[10.5px]" : "px-1.5 py-0.5 text-[11px]")}>+{formatINR(d.credit, { compact: true })}</span>}
      {d && d.debit.gt(0) && <span className={cn("tnum truncate rounded bg-danger font-semibold text-white", size === "sm" ? "px-1 py-0.5 text-[10.5px]" : "px-1.5 py-0.5 text-[11px]")}>−{formatINR(d.debit, { compact: true })}</span>}
    </>
  );
  const dayTint = (d: Day | undefined) => (d ? (d.credit.gte(d.debit) ? "bg-paid-bg hover:brightness-95" : "bg-danger-bg hover:brightness-95") : "bg-surface hover:bg-canvas");
  const dayNum = (iso: string, cls = "text-[12.5px]") => <span className={cn(cls, "font-medium", iso === today ? "grid size-6 place-items-center rounded-full bg-ink text-white" : "text-ink-2")}>{Number(iso.slice(8))}</span>;

  const txnList = (txns: Txn[], big?: boolean) => (
    <ul className="divide-y divide-line-soft">
      {txns.map((t) => (
        <li key={t.id} className={cn("flex items-center gap-3 text-[13px]", big ? "px-5 py-3" : "px-4 py-2.5", t.direction === "credit" ? "bg-paid-bg/50" : "bg-danger-bg/50")}>
          <span className={cn("grid shrink-0 place-items-center rounded-full text-white", big ? "size-7" : "size-5", t.direction === "credit" ? "bg-paid" : "bg-danger")}>{t.direction === "credit" ? <ArrowDownLeft className={big ? "size-4" : "size-3"} /> : <ArrowUpRight className={big ? "size-4" : "size-3"} />}</span>
          <div className="min-w-0 flex-1">
            <div className="truncate" title={t.description}>{t.description}</div>
            {big && <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11.5px] text-muted">{t.bankNickname}{t.utr && <span className="font-mono">· {t.utr}</span>}<StatusBadge status={t.reconStatus} /></div>}
          </div>
          <span className={cn("tnum shrink-0 font-semibold", t.direction === "credit" ? "text-paid" : "text-danger")}>{t.direction === "credit" ? "+" : "−"}{formatINR(t.amount)}</span>
        </li>
      ))}
    </ul>
  );

  // ------------------------------------------------------------------ views
  let body: React.ReactNode;
  if (err) {
    body = <div className="flex items-center gap-3 p-5 text-[13px] text-danger">{err}<Button variant="secondary" onClick={() => setRetry((n) => n + 1)}>Try again</Button></div>;
  } else if (view === "day") {
    const d = byDay.get(cursor);
    body = (
      <div className={cn("min-h-[300px]", loading && "animate-pulse opacity-60")}>
        {d ? txnList(d.txns, true) : <div className="grid min-h-[300px] place-items-center px-5 text-center text-[13px] text-faint">{loading ? "Loading…" : "No statement transactions on this day."}</div>}
      </div>
    );
  } else if (view === "week") {
    const s = weekStart(cursor);
    const days = Array.from({ length: 7 }, (_, i) => addDays(s, i));
    body = (
      <div className={cn("grid grid-cols-7 gap-px bg-line-soft", loading && "animate-pulse opacity-60")}>
        {days.map((iso, i) => {
          const d = byDay.get(iso);
          const isSel = selected === iso;
          return (
            <button key={iso} type="button" onClick={() => setSelected(isSel ? null : iso)} className={cn("flex min-h-[300px] flex-col items-stretch gap-1.5 p-2 text-left transition-colors", dayTint(d), isSel && "ring-2 ring-ink ring-inset")} aria-label={`${iso}${d ? `: ${d.txns.length} transactions` : ""}`}>
              <div className="flex items-center justify-between gap-1">
                <span className="text-[11.5px] font-medium text-muted">{compact ? WEEK[i] : WEEK_LONG[i]}</span>
                {dayNum(iso)}
              </div>
              {pills(d)}
              {d && (
                <div className="mt-1 space-y-1">
                  {d.txns.slice(0, 4).map((t) => (
                    <div key={t.id} className="rounded bg-white/70 px-1.5 py-1 text-[11px] leading-tight">
                      <div className="truncate text-ink-2" title={t.description}>{t.description}</div>
                      <div className={cn("tnum font-semibold", t.direction === "credit" ? "text-paid" : "text-danger")}>{t.direction === "credit" ? "+" : "−"}{formatINR(t.amount, { compact: true })}</div>
                    </div>
                  ))}
                  {d.txns.length > 4 && <div className="text-[10.5px] text-muted">+{d.txns.length - 4} more</div>}
                </div>
              )}
            </button>
          );
        })}
      </div>
    );
  } else if (view === "month") {
    const cells = monthCells(cursor.slice(0, 8) + "01");
    const h = compact ? "min-h-[84px]" : "min-h-[96px]";
    body = (
      <>
        <div className="grid grid-cols-7 bg-canvas text-center text-[12px] font-medium text-muted">
          {(compact ? WEEK_LONG : WEEK).map((w) => <div key={w} className="py-2">{w}</div>)}
        </div>
        <div className={cn("grid grid-cols-7 gap-px bg-line-soft", loading && "animate-pulse opacity-60")}>
          {cells.map((iso, i) => {
            if (!iso) return <div key={`x${i}`} className={cn(h, "bg-canvas/60")} />;
            const d = byDay.get(iso);
            const isSel = selected === iso;
            return (
              <button key={iso} type="button" onClick={() => setSelected(isSel ? null : iso)} onDoubleClick={() => go("day", iso)} aria-label={`${iso}${d ? `: ${d.txns.length} transactions` : ""}`}
                className={cn("flex flex-col items-stretch gap-1 p-1.5 text-left transition-colors sm:p-2", h, dayTint(d), isSel && "ring-2 ring-ink ring-inset")}>
                {dayNum(iso)}
                {pills(d)}
                {d && d.txns.length > 1 && !compact && <span className="mt-auto text-[10.5px] text-muted">{d.txns.length} txns</span>}
              </button>
            );
          })}
        </div>
      </>
    );
  } else {
    const year = cursor.slice(0, 4);
    body = (
      <div className={cn("grid gap-3 p-3 sm:grid-cols-2 lg:grid-cols-3", !compact && "xl:grid-cols-4", loading && "animate-pulse opacity-60")}>
        {MONTHS.map((name, mi) => {
          const first = `${year}-${pad(mi + 1)}-01`;
          const cells = monthCells(first);
          let cr = D(0), dr = D(0);
          for (const iso of cells) { const d = iso && byDay.get(iso); if (d) { cr = cr.plus(d.credit); dr = dr.plus(d.debit); } }
          const mNet = cr.minus(dr);
          const has = cr.gt(0) || dr.gt(0);
          return (
            <div key={name} className={cn("rounded-xl border p-2.5", has ? (mNet.gte(0) ? "border-paid/25 bg-paid-bg/40" : "border-danger/25 bg-danger-bg/40") : "border-line bg-surface")}>
              <button type="button" onClick={() => go("month", first)} className="flex w-full items-baseline justify-between gap-2 text-left hover:underline" title={`Open ${name} ${year}`}>
                <span className="text-[13px] font-semibold">{fmt(first, { month: "long" })}</span>
                <span className={cn("tnum text-[12px] font-semibold", has ? netTone(mNet) : "text-faint")}>{has ? signed(mNet) : "—"}</span>
              </button>
              <div className="mb-1.5 flex gap-2 text-[10.5px]">
                <span className="tnum text-paid">+{formatINR(cr, { compact: true })}</span>
                <span className="tnum text-danger">−{formatINR(dr, { compact: true })}</span>
              </div>
              <div className="grid grid-cols-7 gap-0.5">
                {WEEK.map((w) => <div key={w} className="text-center text-[9px] text-faint">{w[0]}</div>)}
                {cells.map((iso, i) => {
                  if (!iso) return <div key={`x${i}`} />;
                  const d = byDay.get(iso);
                  return (
                    <button key={iso} type="button" onClick={() => setSelected(selected === iso ? null : iso)} onDoubleClick={() => go("day", iso)}
                      title={d ? `${fmt(iso, { day: "numeric", month: "short" })}: +${formatINR(d.credit)} / −${formatINR(d.debit)}` : fmt(iso, { day: "numeric", month: "short" })}
                      className={cn("grid aspect-square place-items-center rounded-[3px] text-[9.5px]",
                        d ? (d.credit.gte(d.debit) ? "bg-paid font-semibold text-white" : "bg-danger font-semibold text-white") : "bg-line-soft text-faint hover:bg-line",
                        iso === today && "ring-2 ring-ink", selected === iso && "ring-2 ring-ink ring-offset-1")}>
                      {Number(iso.slice(8))}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    );
  }

  const legend = (
    <div className="flex flex-wrap items-center gap-3 border-t border-line px-4 py-2 text-[11.5px] text-muted">
      <span className="inline-flex items-center gap-1"><span className="size-2 rounded-sm bg-paid" /> Money in</span>
      <span className="inline-flex items-center gap-1"><span className="size-2 rounded-sm bg-danger" /> Money out</span>
      <span className="ml-auto">{view === "day" ? "Use the arrows to move a day at a time" : view === "year" ? "Click a month name to open it; double-click a day for its detail" : "Click a day for details; double-click to open it"}</span>
    </div>
  );

  // ------------------------------------------------------------------ layout
  if (compact) {
    return (
      <Card className="overflow-hidden">
        {header}
        {summary}
        <motion.div key={`${view}-${cursor}`} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}>{body}</motion.div>
        {view !== "day" && sel && selDate ? (
          <div className="max-h-[320px] overflow-auto border-t border-line">
            <div className="flex items-center justify-between bg-canvas px-4 py-1.5 text-[11.5px] font-medium text-muted">
              {fmt(selDate, { weekday: "short", day: "numeric", month: "short" })}
              <button type="button" onClick={() => go("day", selDate)} className="text-brand hover:underline">Open day</button>
            </div>
            {txnList(sel.txns)}
          </div>
        ) : legend}
      </Card>
    );
  }

  // In Daily view the side panel sums the day by account and status, so the layout matches the other views.
  const dayAccounts = (() => {
    const m = new Map<string, { credit: Decimal; debit: Decimal; n: number }>();
    for (const t of sel?.txns ?? []) {
      const a = m.get(t.bankNickname) ?? { credit: D(0), debit: D(0), n: 0 };
      if (t.direction === "credit") a.credit = a.credit.plus(t.amount); else a.debit = a.debit.plus(t.amount);
      a.n++;
      m.set(t.bankNickname, a);
    }
    return [...m.entries()];
  })();
  const open = (sel?.txns ?? []).filter((t) => t.reconStatus === "unreconciled" || t.reconStatus === "partial").length;

  return (
    <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
      <Card className="overflow-hidden">
        {header}
        {summary}
        <motion.div key={`${view}-${cursor}`} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}>{body}</motion.div>
        {legend}
      </Card>
      <Card className="self-start xl:sticky xl:top-20">
        <div className="flex items-start justify-between gap-2 border-b border-line px-5 py-3.5">
          <div>
            <div className="text-[14px] font-semibold">{view === "day" ? "Day summary" : selDate ? fmt(selDate, { weekday: "long", day: "numeric", month: "long" }) : "Pick a day"}</div>
            <div className="text-[12px] text-muted">{selDate ? (sel ? `${sel.txns.length} ${sel.txns.length === 1 ? "transaction" : "transactions"}` : "No transactions on this day") : "Click a date to see its transactions"}</div>
          </div>
          {selDate && view !== "day" && <Button variant="ghost" onClick={() => go("day", selDate)}>Open day</Button>}
        </div>
        {view === "day" ? (
          sel ? (
            <div className="divide-y divide-line-soft text-[13px]">
              <div className="px-5 py-3">
                <div className="mb-2 text-[11px] font-semibold tracking-wider text-faint uppercase">By account</div>
                <ul className="space-y-2">
                  {dayAccounts.map(([name, a]) => (
                    <li key={name} className="flex items-center justify-between gap-3">
                      <span className="min-w-0 truncate">{name} <span className="text-[11.5px] text-muted">· {a.n}</span></span>
                      <span className="tnum shrink-0 text-[12.5px]">
                        {a.credit.gt(0) && <span className="font-semibold text-paid">+{formatINR(a.credit)}</span>}
                        {a.credit.gt(0) && a.debit.gt(0) && <span className="text-faint"> / </span>}
                        {a.debit.gt(0) && <span className="font-semibold text-danger">−{formatINR(a.debit)}</span>}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
              <div className="flex items-center justify-between px-5 py-3">
                <span className="text-muted">Still to reconcile</span>
                <span className={cn("font-semibold", open ? "text-pending" : "text-paid")}>{open ? `${open} of ${sel.txns.length}` : "None"}</span>
              </div>
              <div className="flex justify-between px-5 py-3 text-[12.5px]"><span className="text-muted">Day net</span><span className={cn("tnum font-semibold", netTone(sel.credit.minus(sel.debit)))}>{signed(sel.credit.minus(sel.debit))}</span></div>
              {open > 0 && <div className="px-5 py-3"><Link href="/bank?tab=reconciliation" className="text-[12.5px] font-medium text-brand hover:underline">Go to reconciliation →</Link></div>}
            </div>
          ) : <div className="px-5 py-8 text-center text-[13px] text-faint">{loading ? "Loading…" : "Nothing came in or went out on this day."}</div>
        ) : sel ? (
          <>
            {txnList(sel.txns, true)}
            <div className="flex justify-between border-t border-line px-5 py-3 text-[12.5px]"><span className="text-muted">Day net</span><span className={cn("tnum font-semibold", netTone(sel.credit.minus(sel.debit)))}>{signed(sel.credit.minus(sel.debit))}</span></div>
          </>
        ) : <div className="px-5 py-8 text-center text-[13px] text-faint">{rows && rows.length === 0 ? `No statement transactions this ${period}.` : "Green days had more money in; red days had more going out."}</div>}
      </Card>
    </div>
  );
}
