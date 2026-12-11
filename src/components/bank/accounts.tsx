"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { motion } from "motion/react";
import { Eye, EyeOff, Landmark, Plus, Upload } from "lucide-react";
import { cn } from "@/lib/cn";
import { D, formatINR } from "@/lib/money";
import { apiFetch } from "@/lib/client";
import { todayISO } from "@/lib/status";
import { Badge, Button, ButtonLink, Card, CardHeader, EmptyState, Field, Input, Select, useToast } from "../ui";
import { fmtDate } from "../accounts/accounts-view";
import { BankCalendar } from "./bank-calendar";
import { accountNumberError, findBank, GENERIC_LENGTH, ifscError, lengthText } from "@/lib/banks";

type Bank = { id: string; bankName: string; holderName: string; nickname: string; masked: string; ifsc: string; branch: string; accountType: string; currency: string; openingBalance: string; openingBalanceDate: string; totalCredits: string; totalDebits: string; balance: string; unreconciled: number; txnCount: number; lastTxnDate: string | null; lastStatementAt: string | null };
type Stmt = { id: string; bankAccountId: string; fileName: string; status: string; periodFrom: string | null; periodTo: string | null; importedCount: number; duplicateCount: number; reviewCount: number; failedCount: number; detectedCount: number; importedAt: string | null; validation: { ok?: boolean; checks?: { label: string; ok: boolean; detail: string }[] } | null };

export function BankAccounts({ banks, statements, canWrite, initialBank }: { banks: Bank[]; statements: Stmt[]; canWrite: boolean; initialBank?: string }) {
  if (!banks.length)
    return <Card><EmptyState icon={Landmark} title="No bank accounts yet" body="Add the accounts you receive and pay from. Statements, balances and reconciliation are tracked per account." action={canWrite && <ButtonLink href="/bank?tab=add" variant="primary"><Plus className="size-4" /> Add bank account</ButtonLink>} /></Card>;
  return <BankAccountsBody banks={banks} statements={statements} canWrite={canWrite} initialBank={initialBank} />;
}

function BankAccountsBody({ banks, statements, canWrite, initialBank }: { banks: Bank[]; statements: Stmt[]; canWrite: boolean; initialBank?: string }) {
  // One account at a time keeps the left column the same height however many banks are added.
  const [pick, setPick] = React.useState(banks.some((b) => b.id === initialBank) ? initialBank! : banks[0]?.id ?? "");
  const current = banks.find((b) => b.id === pick);
  const total = (current ? [current] : banks).reduce((n, b) => n.plus(b.balance), D(0));
  const stmts = pick ? statements.filter((x) => x.bankAccountId === pick) : statements;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2.5">
          <span className="text-[13px] font-medium text-ink-2">Bank</span>
          <Select value={pick} onChange={(e) => setPick(e.target.value)} className="min-w-[260px]" aria-label="Choose a bank account">
            {banks.map((b) => <option key={b.id} value={b.id}>{b.nickname} · {b.bankName} {b.masked}</option>)}
            {banks.length > 1 && <option value="">All banks ({banks.length}): summary</option>}
          </Select>
        </label>
        <div className="ml-auto text-right leading-tight">
          <div className="text-[11.5px] text-muted">{pick ? "Balance" : `Total across ${banks.length} accounts`}</div>
          <div className={cn("tnum text-[18px] font-semibold", total.isNegative() && "text-overdue")}>{formatINR(total.toFixed(2))}</div>
        </div>
      </div>
      <div className="grid gap-4 lg:grid-cols-[340px_minmax(0,1fr)]">
        <div className="flex min-h-0 flex-col gap-3">
          <motion.div key={pick || "all"} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ type: "spring", stiffness: 320, damping: 30 }}>
            {current ? <BankCard b={current} canWrite={canWrite} /> : null}
          </motion.div>
          {/* The list takes whatever height is left beside the calendar and scrolls, so more banks never stretch the page. */}
          {(banks.length > 1 || !current) && (
            <div className={cn("relative min-h-[150px]", current ? "flex-1" : "flex-1 lg:min-h-[420px]")}>
              <div className="lg:absolute lg:inset-0">
                <BanksSummary banks={current ? banks.filter((b) => b.id !== current.id) : banks} title={current ? "Other accounts" : `All ${banks.length} accounts`} onPick={setPick} />
              </div>
            </div>
          )}
        </div>
        <BankCalendar compact bankId={pick} banks={banks.map((b) => ({ id: b.id, label: `${b.nickname} ${b.masked}` }))} />
      </div>
      <Card>
        <CardHeader title="Imported statements" description="Statement-level duplicates are blocked; overlapping periods only add new transactions." />
        {stmts.length === 0 ? <div className="px-5 pb-5 text-[13px] text-muted">No statements imported yet.</div> : (
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead className="border-y border-line bg-canvas text-left text-[11.5px] text-muted"><tr><th className="px-5 py-2 font-medium">File</th><th className="px-3 py-2 font-medium">Account</th><th className="px-3 py-2 font-medium">Period</th><th className="px-3 py-2 text-right font-medium">Detected</th><th className="px-3 py-2 text-right font-medium">Imported</th><th className="px-3 py-2 text-right font-medium">Duplicates</th><th className="px-3 py-2 text-right font-medium">Review / failed</th><th className="px-3 py-2 font-medium">Balance check</th><th className="px-5 py-2 font-medium">Status</th></tr></thead>
              <tbody className="divide-y divide-line-soft">
                {stmts.map((s) => (
                  <tr key={s.id}>
                    <td className="max-w-[220px] truncate px-5 py-2.5 font-medium">{s.fileName}</td>
                    <td className="px-3 py-2.5">{banks.find((b) => b.id === s.bankAccountId)?.nickname ?? "—"}</td>
                    <td className="px-3 py-2.5 whitespace-nowrap">{s.periodFrom ? `${fmtDate(s.periodFrom)} – ${fmtDate(s.periodTo)}` : "—"}</td>
                    <td className="tnum px-3 py-2.5 text-right">{s.detectedCount}</td>
                    <td className="tnum px-3 py-2.5 text-right">{s.importedCount}</td>
                    <td className="tnum px-3 py-2.5 text-right">{s.duplicateCount}</td>
                    <td className="tnum px-3 py-2.5 text-right">{s.reviewCount} / {s.failedCount}</td>
                    <td className="px-3 py-2.5">{s.validation?.checks?.length ? (s.validation.checks.every((c) => c.ok) ? <Badge tone="success">Balanced</Badge> : <Badge tone="danger" >Mismatch</Badge>) : <span className="text-faint">—</span>}</td>
                    <td className="px-5 py-2.5"><Badge tone={s.status === "imported" ? "success" : s.status === "preview" ? "info" : "neutral"}>{s.status === "preview" ? "Awaiting import" : s.status[0].toUpperCase() + s.status.slice(1)}</Badge></td>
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

/** "All banks": one short row per account, so the column stays compact. Clicking a row opens that account. */
function BanksSummary({ banks, onPick, title }: { banks: Bank[]; onPick: (id: string) => void; title: string }) {
  return (
    <Card className="flex h-full flex-col p-2">
      <div className="px-3 pt-2 pb-1 text-[12px] font-medium text-muted">{title}</div>
      <div className="max-h-[320px] min-h-0 flex-1 overflow-y-auto lg:max-h-none">
        {banks.map((b) => (
          <button key={b.id} type="button" onClick={() => onPick(b.id)} className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors hover:bg-canvas">
            <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-brand-50 text-brand"><Landmark className="size-3.5" /></span>
            <span className="min-w-0 flex-1 leading-tight">
              <span className="block truncate text-[13px] font-semibold">{b.nickname}</span>
              <span className="block truncate text-[11.5px] text-muted">{b.bankName} {b.masked}{b.unreconciled > 0 ? ` · ${b.unreconciled} to reconcile` : ""}</span>
            </span>
            <span className={cn("tnum text-[13px] font-semibold", Number(b.balance) < 0 && "text-overdue")}>{formatINR(b.balance)}</span>
          </button>
        ))}
      </div>
    </Card>
  );
}

function BankCard({ b, canWrite }: { b: Bank; canWrite: boolean }) {
  const toast = useToast();
  const [full, setFull] = React.useState<string | null>(null);
  const reveal = async () => {
    if (full) return setFull(null);
    try { const r = await apiFetch<{ accountNumber: string }>(`/api/bank/accounts?reveal=${b.id}`); setFull(r.accountNumber); setTimeout(() => setFull(null), 20000); }
    catch (e) { toast({ tone: "error", title: "Not allowed", body: (e as Error).message }); }
  };
  return (
    <Card className="group p-4 transition-shadow hover:shadow-[var(--shadow-pop)]">
      <div className="flex items-start justify-between">
        <div className="flex items-center gap-3">
          <div className="grid size-9 place-items-center rounded-xl bg-brand-50 text-brand"><Landmark className="size-4" /></div>
          <div>
            <div className="text-[14px] font-semibold">{b.nickname}</div>
            <div className="text-[12px] text-muted">{b.bankName} · {b.accountType.replace("_", " ")}</div>
          </div>
        </div>
        {b.unreconciled > 0 ? <Link href={`/bank?tab=reconciliation&bank=${b.id}`}><Badge tone="warn">{b.unreconciled} to reconcile</Badge></Link> : b.txnCount > 0 ? <span title="Every transaction in this account is matched to an invoice, payment, charge or transfer, so the bank and your books agree."><Badge tone="success">All reconciled</Badge></span> : null}
      </div>
      <div className="mt-3 flex items-center gap-2 font-mono text-[12.5px] text-ink-2">
        {full ?? b.masked}
        {canWrite && <button onClick={reveal} className="text-faint hover:text-ink" aria-label={full ? "Hide account number" : "Show full account number"}>{full ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}</button>}
        <span className="ml-auto font-sans text-[12px] text-muted">IFSC {b.ifsc}</span>
      </div>
      <div className="mt-3 text-[12px] text-muted">Current balance</div>
      <div className={cn("tnum text-[21px] font-semibold tracking-tight", Number(b.balance) < 0 && "text-overdue")}>{formatINR(b.balance)}</div>
      <div className="mt-2.5 grid grid-cols-2 gap-x-3 gap-y-1.5 border-t border-line pt-2.5 text-[12px]">
        <div><div className="text-muted">Credits</div><div className="tnum font-medium text-paid">{formatINR(b.totalCredits)}</div></div>
        <div><div className="text-muted">Debits</div><div className="tnum font-medium text-danger">{formatINR(b.totalDebits)}</div></div>
        <div><div className="text-muted">Opening</div><div className="tnum">{formatINR(b.openingBalance)}</div><div className="text-[11px] text-faint">on {fmtDate(b.openingBalanceDate)}</div></div>
        <div><div className="text-muted">Last statement</div><div>{b.lastStatementAt ? new Date(b.lastStatementAt).toLocaleDateString("en-IN") : "None"}</div></div>
      </div>
      <div className="mt-3 flex gap-2">
        <ButtonLink href={`/bank?tab=transactions&bank=${b.id}`} className="h-8 flex-1 justify-center text-[13px]">Transactions</ButtonLink>
        {canWrite && <ButtonLink href={`/bank?tab=upload&bank=${b.id}`} className="h-8 flex-1 justify-center text-[13px]"><Upload className="size-4" /> Statement</ButtonLink>}
      </div>
    </Card>
  );
}

export function AddBankForm({ banks }: { banks: string[] }) {
  const router = useRouter();
  const toast = useToast();
  const [f, setF] = React.useState({ bankName: banks[0], customBank: "", holderName: "", nickname: "", accountNumber: "", confirm: "", ifsc: findBank(banks[0]) ? `${findBank(banks[0])!.code}0` : "", branch: "", accountType: "current", currency: "INR", openingBalance: "0", openingBalanceDate: todayISO() });
  const [err, setErr] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [touched, setTouched] = React.useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  const custom = f.bankName.startsWith("Other");
  const bankLabel = custom ? f.customBank : f.bankName;
  const info = custom ? undefined : findBank(f.bankName);
  const maxLen = info ? Math.max(...info.lengths) : GENERIC_LENGTH.max;
  const mismatch = f.confirm && f.confirm !== f.accountNumber;
  // Show errors once the field looks finished, so people aren't told off mid-typing.
  const ifscErr = f.ifsc.length >= 11 || (f.ifsc.length >= 4 && info && !f.ifsc.startsWith(info.code.slice(0, f.ifsc.length))) ? ifscError(bankLabel, f.ifsc) : null;
  const acctErr = f.accountNumber && (f.accountNumber.length >= maxLen || touched) ? accountNumberError(bankLabel, f.accountNumber) : null;
  const pickBank = (name: string) => {
    const next = findBank(name);
    const prev = findBank(f.bankName);
    // Start the IFSC with the bank's code if it's empty or still shows the previous bank's code.
    // Swap in the new bank's code. For a custom bank, clear what was only the previous bank's code ("SBIN0").
    const onlyPrevCode = prev && f.ifsc.startsWith(prev.code);
    const ifsc = next ? (!f.ifsc || onlyPrevCode ? `${next.code}0` : f.ifsc) : onlyPrevCode && f.ifsc.length <= 5 ? "" : f.ifsc;
    const maxN = next ? Math.max(...next.lengths) : GENERIC_LENGTH.max;
    setF({ ...f, bankName: name, ifsc, accountNumber: f.accountNumber.slice(0, maxN), confirm: f.confirm.slice(0, maxN) });
  };
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (mismatch) return setErr("Account numbers do not match");
    const pre = ifscError(bankLabel, f.ifsc) ?? accountNumberError(bankLabel, f.accountNumber);
    if (pre) { setTouched(true); return setErr(pre); }
    setBusy(true);
    setErr(null);
    try {
      const row = await apiFetch<{ id?: string }>("/api/bank/accounts", { method: "POST", json: { ...f, bankName: custom ? f.customBank : f.bankName, nickname: f.nickname || `${custom ? f.customBank : f.bankName} ${f.accountNumber.slice(-4)}` } });
      toast({ tone: "success", title: "Bank account added", body: "An opening balance entry was posted to the ledger." });
      // Open the accounts tab on the bank just added.
      router.push(row?.id ? `/bank?bank=${row.id}` : "/bank");
      router.refresh();
    } catch (e) { setErr((e as Error).message); setBusy(false); }
  };
  return (
    <form onSubmit={save}>
      <Card className="max-w-3xl p-6">
        <div className="mb-5 rounded-xl bg-canvas px-4 py-3 text-[12.5px] text-muted">FinLedger never asks for net-banking usernames, passwords, PINs or OTPs. Transactions come only from statements you upload. Account numbers are encrypted and shown masked.</div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Bank" required><Select value={f.bankName} onChange={(e) => pickBank(e.target.value)}>{banks.map((b) => <option key={b}>{b}</option>)}</Select></Field>
          {custom ? <Field label="Bank name" required><Input value={f.customBank} onChange={set("customBank")} required /></Field> : <Field label="Branch"><Input value={f.branch} onChange={set("branch")} /></Field>}
          <Field label="Account holder name" required><Input value={f.holderName} onChange={set("holderName")} required /></Field>
          <Field label="Nickname" hint="Shown across the app, e.g. “HDFC Current”"><Input value={f.nickname} onChange={set("nickname")} /></Field>
          <Field label="Account number" required error={acctErr} hint={acctErr ? undefined : info ? `${info.name}: ${lengthText(info)}` : `${GENERIC_LENGTH.min}–${GENERIC_LENGTH.max} digits`}>
            <Input value={f.accountNumber} onChange={(e) => setF({ ...f, accountNumber: e.target.value.replace(/\D/g, "").slice(0, maxLen) })} onBlur={() => setTouched(true)} maxLength={maxLen} inputMode="numeric" autoComplete="off" required aria-invalid={!!acctErr} />
          </Field>
          <Field label="Confirm account number" required error={mismatch ? "Does not match" : null}><Input value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value.replace(/\D/g, "").slice(0, maxLen) })} maxLength={maxLen} inputMode="numeric" autoComplete="off" onPaste={(e) => e.preventDefault()} required /></Field>
          <Field label="IFSC code" required error={ifscErr} hint={ifscErr ? undefined : info ? `${info.name} codes start with ${info.code}0` : "11 characters, e.g. ABCD0123456"}>
            <Input value={f.ifsc} onChange={(e) => setF({ ...f, ifsc: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "") })} maxLength={11} required className="uppercase" aria-invalid={!!ifscErr} />
          </Field>
          {custom && <Field label="Branch"><Input value={f.branch} onChange={set("branch")} /></Field>}
          <Field label="Account type"><Select value={f.accountType} onChange={set("accountType")}><option value="current">Current</option><option value="savings">Savings</option><option value="overdraft">Overdraft</option><option value="cash_credit">Cash credit</option><option value="other">Other</option></Select></Field>
          <Field label="Currency"><Input value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value.toUpperCase() })} maxLength={3} /></Field>
          <Field label="Opening balance" hint="Negative for overdraft"><Input value={f.openingBalance} onChange={set("openingBalance")} inputMode="decimal" /></Field>
          <Field label="Opening balance date"><Input type="date" value={f.openingBalanceDate} onChange={set("openingBalanceDate")} /></Field>
        </div>
        {err && <div className="mt-4 rounded-xl bg-danger-bg px-3 py-2 text-[13px] text-danger">{err}</div>}
        <div className="mt-6 flex justify-end gap-2"><ButtonLink href="/bank" variant="ghost">Cancel</ButtonLink><Button type="submit" variant="primary" loading={busy} disabled={!!ifscErr || !!acctErr || !!mismatch}>Add bank account</Button></div>
      </Card>
    </form>
  );
}
