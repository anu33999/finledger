import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Executor, Tx } from "@/db/client";
import * as t from "@/db/schema";
import { D, Decimal, round2, sum, toMoney } from "@/lib/money";
import { daysBetween, todayISO } from "@/lib/status";
import { normaliseInvoiceNumber, normaliseName } from "@/lib/text";
import { assertPeriodOpen, audit, badRequest, conflict, notFound, notify, requirePerm, type Ctx } from "./core";
import { createPaymentTx, reversePaymentTx } from "./invoices";
import { postJournal, reverseJournalsFor } from "./ledger";

export interface MatchCandidate {
  kind: "invoices" | "payment" | "transfer";
  score: number;
  confidence: "high" | "medium" | "low";
  reasons: string[];
  partyId?: string | null;
  partyName?: string | null;
  invoices?: { id: string; number: string; outstanding: string; allocate: string; dueDate: string }[];
  paymentId?: string;
  transferRecordId?: string;
  amount: string;
  deterministic: boolean;
}

const level = (s: number): MatchCandidate["confidence"] => (s >= 80 ? "high" : s >= 50 ? "medium" : "low");

type OpenInvoice = { id: string; number: string; numberNormalised: string; partyId: string; partyName: string; partyNorm: string; issueDate: string; dueDate: string; grandTotal: string; outstanding: Decimal };

async function openInvoices(db: Executor, orgId: string, type: "sales" | "purchase"): Promise<OpenInvoice[]> {
  const settled = sql<string>`(select coalesce(sum(a.amount),0) from payment_allocations a where a.invoice_id = "invoices"."id" and a.status='active')`;
  const rows = await db
    .select({ id: t.invoices.id, number: t.invoices.number, numberNormalised: t.invoices.numberNormalised, partyId: t.invoices.partyId, partyName: t.parties.name, partyNorm: t.parties.nameNormalised, issueDate: t.invoices.issueDate, dueDate: t.invoices.dueDate, grandTotal: t.invoices.grandTotal, settled })
    .from(t.invoices)
    .innerJoin(t.parties, eq(t.parties.id, t.invoices.partyId))
    .where(and(eq(t.invoices.orgId, orgId), eq(t.invoices.type, type), eq(t.invoices.state, "finalised"), sql`${t.invoices.grandTotal} > ${settled}`));
  return rows.map((r) => ({ ...r, outstanding: D(r.grandTotal).minus(r.settled) }));
}

/** How well a party name appears in a bank narration: share of significant name tokens present. */
export function nameScore(partyNorm: string, descUpper: string) {
  const d = " " + normaliseName(descUpper) + " ";
  const tokens = partyNorm.split(" ").filter((w) => w.length >= 3);
  if (!tokens.length) return 0;
  const hit = tokens.filter((w) => d.includes(" " + w + " ") || d.includes(w)).length;
  return hit / tokens.length;
}

export function invoiceNumberIn(desc: string, numberNormalised: string) {
  if (numberNormalised.length < 3) return false;
  const d = desc.toUpperCase().replace(/[^A-Z0-9]/g, " ");
  // Match the normalised number as its own token or as a token with separators removed (INV-0042 → INV0042)
  const squashed = desc.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (squashed.includes(numberNormalised) && /[A-Z]/.test(numberNormalised)) return true;
  return d.split(/\s+/).some((tok) => normaliseInvoiceNumber(tok) === numberNormalised);
}

function scoreInvoice(inv: OpenInvoice, txn: { description: string; txnDate: string; amount: Decimal }, paymentRefs: Set<string>, utr: string | null) {
  let score = 0;
  const reasons: string[] = [];
  const numHit = invoiceNumberIn(txn.description, inv.numberNormalised);
  if (numHit) { score += 50; reasons.push(`Invoice number ${inv.number} in narration`); }
  const ns = nameScore(inv.partyNorm, txn.description);
  if (ns >= 0.99) { score += 20; reasons.push(`Name "${inv.partyName}" in narration`); }
  else if (ns >= 0.5) { score += 10; reasons.push(`Partial name match "${inv.partyName}"`); }
  if (txn.amount.eq(inv.outstanding)) { score += 25; reasons.push("Amount equals outstanding"); }
  else if (txn.amount.eq(inv.grandTotal)) { score += 15; reasons.push("Amount equals invoice total"); }
  else if (txn.amount.lt(inv.outstanding) && numHit && ns >= 0.99) { score += 15; reasons.push("Partial payment that names the invoice and the party"); }
  else if (txn.amount.lt(inv.outstanding) && (numHit || ns >= 0.99)) { score += 5; reasons.push("Partial payment"); }
  if (utr && paymentRefs.has(utr)) { score += 15; reasons.push("Reference seen on earlier payments from this party"); }
  const days = daysBetween(inv.issueDate, txn.txnDate);
  if (days < -3) { score -= 25; reasons.push("Payment dated before the invoice"); }
  else if (txn.txnDate <= inv.dueDate || daysBetween(inv.dueDate, txn.txnDate) <= 45) { score += 5; reasons.push("Within the expected payment window"); }
  // An equal amount alone is never enough
  if (!numHit && ns < 0.5) score = Math.min(score, 40);
  return { score, reasons, numHit, nameHit: ns >= 0.99 };
}

/** Find combinations of a party's open invoices whose outstanding sum equals the amount (one payment → many invoices). */
function subsetSum(invs: OpenInvoice[], target: Decimal, maxSize = 5): OpenInvoice[] | null {
  const list = invs.slice(0, 18).sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  let best: OpenInvoice[] | null = null;
  const walk = (i: number, acc: OpenInvoice[], total: Decimal) => {
    if (best) return;
    if (total.eq(target) && acc.length >= 2) { best = [...acc]; return; }
    if (acc.length >= maxSize || total.gt(target) || i >= list.length) return;
    for (let j = i; j < list.length && !best; j++) walk(j + 1, [...acc, list[j]], total.plus(list[j].outstanding));
  };
  walk(0, [], D(0));
  return best;
}

export async function suggestMatches(db: Executor, orgId: string, txnId: string): Promise<{ txn: typeof t.bankTransactions.$inferSelect; remaining: string; candidates: MatchCandidate[] }> {
  const [txn] = await db.select().from(t.bankTransactions).where(and(eq(t.bankTransactions.id, txnId), eq(t.bankTransactions.orgId, orgId)));
  if (!txn) throw notFound("Transaction not found");
  const remaining = D(txn.amount).minus(await reconciledAmount(db, txnId));
  const candidates: MatchCandidate[] = [];
  if (remaining.lte(0)) return { txn, remaining: toMoney(remaining), candidates };
  const type = txn.direction === "credit" ? "sales" : "purchase";
  const invs = await openInvoices(db, orgId, type);
  const refs = await db
    .select({ partyId: t.payments.partyId, ref: t.payments.reference })
    .from(t.payments)
    .where(and(eq(t.payments.orgId, orgId), eq(t.payments.status, "active")));
  const refsByParty = new Map<string, Set<string>>();
  for (const r of refs) if (r.partyId && r.ref) refsByParty.set(r.partyId, (refsByParty.get(r.partyId) ?? new Set()).add(r.ref.toUpperCase()));

  const tx = { description: txn.description, txnDate: txn.txnDate, amount: remaining };
  for (const inv of invs) {
    const s = scoreInvoice(inv, tx, refsByParty.get(inv.partyId) ?? new Set(), txn.utr);
    if (s.score < 30) continue;
    const allocate = Decimal.min(remaining, inv.outstanding);
    candidates.push({
      kind: "invoices",
      score: Math.min(100, s.score),
      confidence: level(s.score),
      reasons: [...s.reasons, ...(remaining.gt(inv.outstanding) ? [`₹${toMoney(remaining.minus(inv.outstanding))} would remain as an unapplied credit`] : [])],
      partyId: inv.partyId,
      partyName: inv.partyName,
      invoices: [{ id: inv.id, number: inv.number, outstanding: toMoney(inv.outstanding), allocate: toMoney(allocate), dueDate: inv.dueDate }],
      amount: toMoney(allocate),
      // deterministic: invoice number is in the narration and the amount fits within the outstanding exactly
      deterministic: s.numHit && (remaining.eq(inv.outstanding) || (s.nameHit && remaining.lt(inv.outstanding))),
    });
  }
  // One payment against several invoices of the same party
  const byParty = new Map<string, OpenInvoice[]>();
  for (const inv of invs) byParty.set(inv.partyId, [...(byParty.get(inv.partyId) ?? []), inv]);
  for (const [, list] of byParty) {
    if (list.length < 2) continue;
    const ns = nameScore(list[0].partyNorm, txn.description);
    const numbersHit = list.filter((i) => invoiceNumberIn(txn.description, i.numberNormalised));
    if (ns < 0.5 && numbersHit.length < 2) continue;
    const combo = subsetSum(list, remaining);
    if (!combo) continue;
    const allNums = combo.every((i) => invoiceNumberIn(txn.description, i.numberNormalised));
    const score = (ns >= 0.99 ? 55 : 40) + (allNums ? 35 : 15);
    candidates.push({
      kind: "invoices",
      score: Math.min(100, score),
      confidence: level(score),
      reasons: [`Total of ${combo.length} open invoices equals the amount`, ns >= 0.99 ? `Name "${list[0].partyName}" in narration` : "Partial name match", ...(allNums ? ["All invoice numbers in narration"] : [])],
      partyId: list[0].partyId,
      partyName: list[0].partyName,
      invoices: combo.map((i) => ({ id: i.id, number: i.number, outstanding: toMoney(i.outstanding), allocate: toMoney(i.outstanding), dueDate: i.dueDate })),
      amount: toMoney(remaining),
      deterministic: allNums,
    });
  }
  // Existing manual payments not yet matched to a bank line (avoids recording the same money twice)
  const unlinked = await db
    .select({ id: t.payments.id, amount: t.payments.amount, reference: t.payments.reference, paymentDate: t.payments.paymentDate, partyName: t.parties.name, partyId: t.payments.partyId, bankAccountId: t.payments.bankAccountId })
    .from(t.payments)
    .leftJoin(t.parties, eq(t.parties.id, t.payments.partyId))
    .where(and(eq(t.payments.orgId, orgId), eq(t.payments.status, "active"), isNull(t.payments.bankTransactionId), eq(t.payments.direction, txn.direction === "credit" ? "received" : "made"), sql`${t.payments.method} <> 'cash'`));
  for (const p of unlinked) {
    if (p.bankAccountId && p.bankAccountId !== txn.bankAccountId) continue;
    if (!D(p.amount).eq(remaining)) continue;
    const refHit = !!p.reference && !!(txn.utr || txn.reference || txn.description).toUpperCase().includes(p.reference.toUpperCase());
    const dayGap = Math.abs(daysBetween(p.paymentDate, txn.txnDate));
    const score = 40 + (refHit ? 45 : 0) + (dayGap <= 3 ? 15 : dayGap <= 10 ? 5 : -10);
    candidates.push({ kind: "payment", score: Math.min(100, score), confidence: level(score), reasons: [`Recorded payment of ₹${p.amount} on ${p.paymentDate}`, ...(refHit ? ["Reference matches"] : [])], paymentId: p.id, partyId: p.partyId, partyName: p.partyName, amount: toMoney(remaining), deterministic: refHit && dayGap <= 3 });
  }
  // Pending internal transfer leg from another account
  const pendingTransfers = await db
    .select({ id: t.reconciliationRecords.id, amount: t.reconciliationRecords.amount, details: t.reconciliationRecords.details })
    .from(t.reconciliationRecords)
    .where(and(eq(t.reconciliationRecords.orgId, orgId), eq(t.reconciliationRecords.kind, "internal_transfer"), eq(t.reconciliationRecords.status, "active")));
  for (const p of pendingTransfers) {
    const d = p.details as { counterBankAccountId?: string; counterLinked?: boolean; date?: string; direction?: string } | null;
    if (!d || d.counterLinked || d.counterBankAccountId !== txn.bankAccountId || d.direction === txn.direction || !D(p.amount).eq(remaining)) continue;
    if (d.date && Math.abs(daysBetween(d.date, txn.txnDate)) > 5) continue;
    candidates.push({ kind: "transfer", score: 85, confidence: "high", reasons: ["Matching leg of an internal transfer already recorded from the other account"], transferRecordId: p.id, amount: toMoney(remaining), deterministic: true });
  }
  candidates.sort((a, b) => b.score - a.score);
  return { txn, remaining: toMoney(remaining), candidates: candidates.filter((c) => c.score >= 30).slice(0, 10) };
}

async function reconciledAmount(db: Executor, txnId: string) {
  const [r] = await db
    .select({ s: sql<string>`coalesce(sum(${t.reconciliationRecords.amount}),0)` })
    .from(t.reconciliationRecords)
    .where(and(eq(t.reconciliationRecords.bankTransactionId, txnId), eq(t.reconciliationRecords.status, "active")));
  return D(r.s);
}

async function lockTxn(tx: Tx, ctx: Ctx, txnId: string) {
  const [txn] = await tx.select().from(t.bankTransactions).where(and(eq(t.bankTransactions.id, txnId), eq(t.bankTransactions.orgId, ctx.orgId))).for("update");
  if (!txn) throw notFound("Bank transaction not found");
  const remaining = D(txn.amount).minus(await reconciledAmount(tx, txnId));
  return { txn, remaining };
}

async function refreshTxnStatus(tx: Tx, txnId: string) {
  const [txn] = await tx.select({ amount: t.bankTransactions.amount, status: t.bankTransactions.reconStatus }).from(t.bankTransactions).where(eq(t.bankTransactions.id, txnId));
  const done = await reconciledAmount(tx, txnId);
  const status = done.lte(0) ? "unreconciled" : done.lt(txn.amount) ? "partial" : "reconciled";
  await tx.update(t.bankTransactions).set({ reconStatus: status }).where(eq(t.bankTransactions.id, txnId));
  return status;
}

export interface ReconcileInput {
  allocations: { invoiceId: string; amount: string }[];
  partyId?: string | null;
  advanceAmount?: string; // part of the bank line to keep as an unapplied credit / advance
  confidence?: number;
  method?: "auto" | "manual";
}

/** Reconcile a bank line against invoices. Creates a payment, allocations, journals, and updates every dependent figure atomically. */
export async function reconcileWithInvoices(ctx: Ctx, txnId: string, input: ReconcileInput, outer?: Tx) {
  requirePerm(ctx, "reconcile");
  const run = async (tx: Tx) => {
    const { txn, remaining } = await lockTxn(tx, ctx, txnId);
    const allocTotal = sum(input.allocations.map((a) => a.amount));
    const advance = round2(input.advanceAmount ?? 0);
    const total = allocTotal.plus(advance);
    if (total.lte(0)) throw badRequest("Nothing to reconcile");
    // The core guard against double allocation: the bank line can be used once, up to its amount.
    if (total.gt(remaining)) throw conflict(`Only ₹${toMoney(remaining)} of this bank transaction is still unreconciled`);
    let partyId = input.partyId ?? null;
    if (input.allocations.length) {
      const invs = await tx.select({ partyId: t.invoices.partyId }).from(t.invoices).where(and(inArray(t.invoices.id, input.allocations.map((a) => a.invoiceId)), eq(t.invoices.orgId, ctx.orgId)));
      const parties = new Set(invs.map((i) => i.partyId));
      if (parties.size > 1) throw badRequest("All invoices in one reconciliation must belong to the same customer/vendor");
      partyId = invs[0]?.partyId ?? partyId;
    }
    if (!partyId && advance.gt(0)) throw badRequest("Choose the customer/vendor for the advance");
    const payment = await createPaymentTx(tx, ctx, {
      direction: txn.direction === "credit" ? "received" : "made",
      partyId,
      paymentDate: txn.txnDate,
      amount: toMoney(total),
      method: methodFromCategory(txn.category),
      bankAccountId: txn.bankAccountId,
      bankTransactionId: txn.id,
      reference: txn.utr ?? txn.reference ?? txn.chequeNumber,
      notes: txn.description.slice(0, 300),
      allocations: input.allocations,
    });
    const [rec] = await tx
      .insert(t.reconciliationRecords)
      .values({ orgId: ctx.orgId, bankTransactionId: txn.id, paymentId: payment.id, kind: input.allocations.length ? "invoice_payment" : "advance", amount: toMoney(total), confidence: input.confidence ?? null, method: input.method ?? "manual", details: { allocations: input.allocations, advance: toMoney(advance) }, createdBy: ctx.userId })
      .returning();
    const status = await refreshTxnStatus(tx, txn.id);
    await tx.update(t.bankTransactions).set({ category: txn.direction === "credit" ? "customer_payment" : "vendor_payment" }).where(and(eq(t.bankTransactions.id, txn.id), inArray(t.bankTransactions.category, ["other", "neft", "rtgs", "imps", "upi", "cheque"])));
    await audit(tx, ctx, input.method === "auto" ? "reconcile.auto" : "reconcile.manual", "bank_transaction", txn.id, { after: { recordId: rec.id, paymentId: payment.id, amount: toMoney(total), allocations: input.allocations, status } });
    return rec;
  };
  return outer ? run(outer) : ctx.db.transaction(run);
}

const methodFromCategory = (c: string) => (c === "upi" ? "upi" : c === "cheque" ? "cheque" : c === "cash_deposit" || c === "cash_withdrawal" ? "cash" : "bank_transfer");

/** Match a bank line to a payment that was already recorded manually. No new money is created. */
export async function linkExistingPayment(ctx: Ctx, txnId: string, paymentId: string) {
  requirePerm(ctx, "reconcile");
  return ctx.db.transaction(async (tx) => {
    const { txn, remaining } = await lockTxn(tx, ctx, txnId);
    const [p] = await tx.select().from(t.payments).where(and(eq(t.payments.id, paymentId), eq(t.payments.orgId, ctx.orgId))).for("update");
    if (!p || p.status !== "active") throw notFound("Payment not found");
    if (p.bankTransactionId) throw conflict("This payment is already matched to a bank transaction");
    if ((p.direction === "received") !== (txn.direction === "credit")) throw badRequest("Direction does not match");
    if (D(p.amount).gt(remaining)) throw conflict(`Payment ₹${p.amount} exceeds the unreconciled ₹${toMoney(remaining)}`);
    if (p.bankAccountId && p.bankAccountId !== txn.bankAccountId) throw badRequest("The payment was recorded against a different bank account");
    await tx.update(t.payments).set({ bankTransactionId: txn.id, bankAccountId: txn.bankAccountId }).where(eq(t.payments.id, p.id));
    const [rec] = await tx.insert(t.reconciliationRecords).values({ orgId: ctx.orgId, bankTransactionId: txn.id, paymentId: p.id, kind: "linked_payment", amount: p.amount, method: "manual", details: { hadBankAccount: !!p.bankAccountId }, createdBy: ctx.userId }).returning();
    if (!p.bankAccountId) {
      // payment had been booked to cash; move it to the bank ledger
      await postJournal(tx, ctx, {
        date: txn.txnDate,
        memo: "Move matched payment from cash to bank",
        sourceType: "reconciliation",
        sourceId: rec.id,
        lines: p.direction === "received" ? [{ account: `BANK:${txn.bankAccountId}`, debit: p.amount }, { account: "CASH", credit: p.amount }] : [{ account: "CASH", debit: p.amount }, { account: `BANK:${txn.bankAccountId}`, credit: p.amount }],
      });
    }
    await refreshTxnStatus(tx, txn.id);
    await audit(tx, ctx, "reconcile.link_payment", "bank_transaction", txn.id, { after: { paymentId: p.id, recordId: rec.id } });
    return rec;
  });
}

export type LedgerPostingKind = "bank_charge" | "interest" | "other_income" | "other_expense" | "internal_transfer";

/** Reconcile lines that are not invoice payments: charges, interest, transfers between own accounts. Transfers never touch income or expense. */
export async function postBankLine(ctx: Ctx, txnId: string, kind: LedgerPostingKind, opts: { counterBankAccountId?: string; transferRecordId?: string; note?: string } = {}) {
  requirePerm(ctx, "reconcile");
  return ctx.db.transaction(async (tx) => {
    const { txn, remaining } = await lockTxn(tx, ctx, txnId);
    if (remaining.lte(0)) throw conflict("Transaction is already fully reconciled");
    await assertPeriodOpen(tx, ctx.orgId, txn.txnDate);
    const bank = `BANK:${txn.bankAccountId}` as const;
    const amt = remaining;
    let details: Record<string, unknown> = { note: opts.note ?? null };

    if (kind === "internal_transfer") {
      if (opts.transferRecordId) {
        // second leg of a transfer whose journal was posted from the other account
        const [first] = await tx.select().from(t.reconciliationRecords).where(and(eq(t.reconciliationRecords.id, opts.transferRecordId), eq(t.reconciliationRecords.orgId, ctx.orgId))).for("update");
        const fd = first?.details as { counterBankAccountId?: string; counterLinked?: boolean } | null;
        if (!first || first.status !== "active" || fd?.counterLinked || fd?.counterBankAccountId !== txn.bankAccountId) throw badRequest("Transfer leg not available");
        if (!D(first.amount).eq(amt)) throw badRequest("Transfer amounts differ");
        await tx.update(t.reconciliationRecords).set({ details: { ...fd, counterLinked: true, counterTxnId: txn.id } }).where(eq(t.reconciliationRecords.id, first.id));
        details = { ...details, pairedRecordId: first.id, secondLeg: true };
      } else {
        if (!opts.counterBankAccountId || opts.counterBankAccountId === txn.bankAccountId) throw badRequest("Choose the other bank account of the transfer");
        const [counter] = await tx.select({ id: t.bankAccounts.id }).from(t.bankAccounts).where(and(eq(t.bankAccounts.id, opts.counterBankAccountId), eq(t.bankAccounts.orgId, ctx.orgId)));
        if (!counter) throw badRequest("Counter bank account not found");
        const other = `BANK:${opts.counterBankAccountId}` as const;
        details = { ...details, counterBankAccountId: opts.counterBankAccountId, date: txn.txnDate, direction: txn.direction, counterLinked: false };
        const [rec] = await tx.insert(t.reconciliationRecords).values({ orgId: ctx.orgId, bankTransactionId: txn.id, kind, amount: toMoney(amt), method: "manual", details, createdBy: ctx.userId }).returning();
        await postJournal(tx, ctx, {
          date: txn.txnDate,
          memo: "Internal transfer between own accounts",
          sourceType: "reconciliation",
          sourceId: rec.id,
          lines: txn.direction === "credit" ? [{ account: bank, debit: amt }, { account: other, credit: amt }] : [{ account: other, debit: amt }, { account: bank, credit: amt }],
        });
        // If the other leg is already imported, close it in the same step without a second journal.
        const [leg] = await tx
          .select({ id: t.bankTransactions.id })
          .from(t.bankTransactions)
          .where(and(eq(t.bankTransactions.bankAccountId, opts.counterBankAccountId), eq(t.bankTransactions.amount, toMoney(amt)), eq(t.bankTransactions.direction, txn.direction === "credit" ? "debit" : "credit"), eq(t.bankTransactions.reconStatus, "unreconciled"), sql`abs(${t.bankTransactions.txnDate} - ${txn.txnDate}::date) <= 5`))
          .limit(1);
        if (leg) {
          await tx.insert(t.reconciliationRecords).values({ orgId: ctx.orgId, bankTransactionId: leg.id, kind, amount: toMoney(amt), method: "manual", details: { pairedRecordId: rec.id, secondLeg: true }, createdBy: ctx.userId });
          await tx.update(t.reconciliationRecords).set({ details: { ...details, counterLinked: true, counterTxnId: leg.id } }).where(eq(t.reconciliationRecords.id, rec.id));
          await tx.update(t.bankTransactions).set({ category: "internal_transfer" }).where(eq(t.bankTransactions.id, leg.id));
          await refreshTxnStatus(tx, leg.id);
        }
        await tx.update(t.bankTransactions).set({ category: "internal_transfer" }).where(eq(t.bankTransactions.id, txn.id));
        await refreshTxnStatus(tx, txn.id);
        await audit(tx, ctx, "reconcile.internal_transfer", "bank_transaction", txn.id, { after: details });
        return rec;
      }
    }

    const [rec] = await tx.insert(t.reconciliationRecords).values({ orgId: ctx.orgId, bankTransactionId: txn.id, kind, amount: toMoney(amt), method: "manual", details, createdBy: ctx.userId }).returning();
    if (kind !== "internal_transfer") {
      const account = kind === "bank_charge" ? "BANK_CHARGES" : kind === "interest" ? "INTEREST_INCOME" : kind === "other_income" ? "OTHER_INCOME" : "OTHER_EXPENSE";
      await postJournal(tx, ctx, {
        date: txn.txnDate,
        memo: `${kind.replace("_", " ")}: ${txn.description.slice(0, 80)}`,
        sourceType: "reconciliation",
        sourceId: rec.id,
        lines: txn.direction === "credit" ? [{ account: bank, debit: amt }, { account, credit: amt }] : [{ account, debit: amt }, { account: bank, credit: amt }],
      });
      await tx.update(t.bankTransactions).set({ category: kind === "bank_charge" ? "bank_charges" : kind === "interest" ? "interest" : txn.category }).where(eq(t.bankTransactions.id, txn.id));
    } else {
      await tx.update(t.bankTransactions).set({ category: "internal_transfer" }).where(eq(t.bankTransactions.id, txn.id));
    }
    await refreshTxnStatus(tx, txn.id);
    await audit(tx, ctx, `reconcile.${kind}`, "bank_transaction", txn.id, { after: { recordId: rec.id, amount: toMoney(amt) } });
    return rec;
  });
}

/** Reverse a reconciliation. The bank transaction is kept; payments, allocations and journals are reversed, not deleted. */
export async function unreconcile(ctx: Ctx, recordId: string, reason: string) {
  requirePerm(ctx, "reconcile");
  if (!reason?.trim()) throw badRequest("A reason is required to reverse a reconciliation");
  return ctx.db.transaction(async (tx) => {
    const [rec] = await tx.select().from(t.reconciliationRecords).where(and(eq(t.reconciliationRecords.id, recordId), eq(t.reconciliationRecords.orgId, ctx.orgId))).for("update");
    if (!rec) throw notFound("Reconciliation not found");
    if (rec.status !== "active") throw conflict("Already reversed");
    await assertPeriodOpen(tx, ctx.orgId, todayISO());
    const d = (rec.details ?? {}) as Record<string, unknown>;
    if (rec.kind === "invoice_payment" || rec.kind === "advance") {
      await reversePaymentTx(tx, ctx, rec.paymentId!, `Unreconcile: ${reason}`);
    } else if (rec.kind === "linked_payment") {
      await tx.update(t.payments).set({ bankTransactionId: null, bankAccountId: d.hadBankAccount ? undefined : null }).where(eq(t.payments.id, rec.paymentId!));
      await reverseJournalsFor(tx, ctx, "reconciliation", rec.id, todayISO(), `Unreconcile: ${reason}`);
    } else if (rec.kind === "internal_transfer") {
      if (d.secondLeg) {
        const first = d.pairedRecordId as string;
        const [f] = await tx.select().from(t.reconciliationRecords).where(eq(t.reconciliationRecords.id, first));
        if (f) await tx.update(t.reconciliationRecords).set({ details: { ...(f.details as object), counterLinked: false, counterTxnId: null } }).where(eq(t.reconciliationRecords.id, first));
      } else {
        if (d.counterLinked && d.counterTxnId) {
          // reverse the paired leg too, it has no journal of its own
          const legs = await tx.select().from(t.reconciliationRecords).where(and(eq(t.reconciliationRecords.bankTransactionId, d.counterTxnId as string), eq(t.reconciliationRecords.status, "active"), eq(t.reconciliationRecords.kind, "internal_transfer")));
          for (const l of legs) {
            await tx.update(t.reconciliationRecords).set({ status: "reversed", reversedAt: new Date(), reversedBy: ctx.userId, reversalReason: reason }).where(eq(t.reconciliationRecords.id, l.id));
            await refreshTxnStatus(tx, l.bankTransactionId);
          }
        }
        await reverseJournalsFor(tx, ctx, "reconciliation", rec.id, todayISO(), `Unreconcile: ${reason}`);
      }
    } else {
      await reverseJournalsFor(tx, ctx, "reconciliation", rec.id, todayISO(), `Unreconcile: ${reason}`);
    }
    await tx.update(t.reconciliationRecords).set({ status: "reversed", reversedAt: new Date(), reversedBy: ctx.userId, reversalReason: reason }).where(eq(t.reconciliationRecords.id, rec.id));
    const status = await refreshTxnStatus(tx, rec.bankTransactionId);
    await audit(tx, ctx, "reconcile.reverse", "bank_transaction", rec.bankTransactionId, { before: { recordId: rec.id, kind: rec.kind, amount: rec.amount }, after: { status }, reason });
  });
}

export async function reconciliationsFor(db: Executor, orgId: string, txnId: string) {
  return db
    .select({ id: t.reconciliationRecords.id, kind: t.reconciliationRecords.kind, amount: t.reconciliationRecords.amount, method: t.reconciliationRecords.method, confidence: t.reconciliationRecords.confidence, status: t.reconciliationRecords.status, createdAt: t.reconciliationRecords.createdAt, details: t.reconciliationRecords.details, paymentId: t.reconciliationRecords.paymentId, reversalReason: t.reconciliationRecords.reversalReason })
    .from(t.reconciliationRecords)
    .where(and(eq(t.reconciliationRecords.orgId, orgId), eq(t.reconciliationRecords.bankTransactionId, txnId)));
}

/** Auto-reconcile only when the best match is high-confidence, deterministic, and clearly ahead of the next one. */
export async function autoReconcile(ctx: Ctx, txnIds: string[]) {
  const [settings] = await ctx.db.select().from(t.applicationSettings).where(eq(t.applicationSettings.orgId, ctx.orgId));
  let reconciled = 0, suggested = 0;
  for (const id of txnIds) {
    const { candidates } = await suggestMatches(ctx.db, ctx.orgId, id);
    const [best, second] = candidates;
    if (!best) continue;
    if (best.confidence !== "low") suggested++;
    if (!settings?.autoReconcile || best.score < (settings?.autoReconcileMinScore ?? 85) || !best.deterministic) continue;
    if (second && best.score - second.score < 15) continue;
    try {
      if (best.kind === "invoices") {
        await reconcileWithInvoices(ctx, id, { allocations: best.invoices!.map((i) => ({ invoiceId: i.id, amount: i.allocate })), confidence: best.score, method: "auto" });
      } else if (best.kind === "payment") {
        await linkExistingPayment(ctx, id, best.paymentId!);
      } else if (best.kind === "transfer") {
        await postBankLine(ctx, id, "internal_transfer", { transferRecordId: best.transferRecordId });
      }
      reconciled++;
    } catch {
      // leave for manual review
    }
  }
  if (reconciled) await notify(ctx.db, ctx.orgId, { kind: "reconciled", severity: "success", title: `${reconciled} transaction${reconciled > 1 ? "s" : ""} reconciled automatically`, link: "/bank?tab=reconciliation" });
  const open = txnIds.length - reconciled;
  if (open > 0) await notify(ctx.db, ctx.orgId, { kind: "unmatched", severity: "info", title: `${open} bank transaction${open > 1 ? "s" : ""} need matching`, link: "/bank?tab=reconciliation" });
  return { reconciled, suggested };
}

/**
 * Mark bank lines as not business (personal spends, own savings) so they leave the reconciliation queue
 * and business cash-flow totals. Only lines with nothing matched can be marked; undo puts them back.
 */
export async function setNotBusiness(ctx: Ctx, ids: string[], on: boolean) {
  requirePerm(ctx, "reconcile");
  const unique = [...new Set(ids)].slice(0, 1000);
  if (!unique.length) throw badRequest("No transactions selected");
  return ctx.db.transaction(async (tx) => {
    const rows = await tx
      .select({ id: t.bankTransactions.id, status: t.bankTransactions.reconStatus })
      .from(t.bankTransactions)
      .where(and(eq(t.bankTransactions.orgId, ctx.orgId), inArray(t.bankTransactions.id, unique)))
      .for("update");
    const from = on ? "unreconciled" : "excluded";
    const change = rows.filter((r) => r.status === from).map((r) => r.id);
    if (change.length) {
      await tx
        .update(t.bankTransactions)
        .set(on ? { reconStatus: "excluded", excludedReason: "Not business" } : { reconStatus: "unreconciled", excludedReason: null })
        .where(and(eq(t.bankTransactions.orgId, ctx.orgId), inArray(t.bankTransactions.id, change)));
      await audit(tx, ctx, on ? "bank.not_business" : "bank.not_business_undo", "bank_transaction", change.length === 1 ? change[0] : null, { after: { ids: change } });
    }
    return { changed: change.length, skipped: rows.length - change.length };
  });
}
