import { and, eq, isNull, inArray, sql } from "drizzle-orm";
import type { Executor } from "@/db/client";
import * as t from "@/db/schema";
import { D, round2, sum, toMoney, type Num } from "@/lib/money";
import type { Ctx } from "./core";

export const SYSTEM_ACCOUNTS = [
  { key: "AR", code: "1200", name: "Accounts Receivable", type: "asset" },
  { key: "GST_INPUT", code: "1300", name: "GST Input Tax Credit", type: "asset" },
  { key: "VENDOR_ADVANCES", code: "1400", name: "Vendor Advances", type: "asset" },
  { key: "CASH", code: "1050", name: "Cash in Hand", type: "asset" },
  { key: "SUSPENSE", code: "1900", name: "Bank Suspense (unidentified)", type: "asset" },
  { key: "AP", code: "2100", name: "Accounts Payable", type: "liability" },
  { key: "GST_OUTPUT", code: "2200", name: "GST Output Tax", type: "liability" },
  { key: "CUSTOMER_ADVANCES", code: "2300", name: "Customer Advances / Unapplied Credits", type: "liability" },
  { key: "OPENING_EQUITY", code: "3000", name: "Opening Balance Equity", type: "equity" },
  { key: "SALES", code: "4000", name: "Sales", type: "income" },
  { key: "SALES_RETURNS", code: "4100", name: "Sales Returns (Credit Notes)", type: "income" },
  { key: "INTEREST_INCOME", code: "4200", name: "Interest Income", type: "income" },
  { key: "OTHER_INCOME", code: "4300", name: "Other Income", type: "income" },
  { key: "PURCHASES", code: "5000", name: "Purchases & Expenses", type: "expense" },
  { key: "PURCHASE_RETURNS", code: "5100", name: "Purchase Returns (Vendor Credit Notes)", type: "expense" },
  { key: "BANK_CHARGES", code: "5200", name: "Bank Charges", type: "expense" },
  { key: "OTHER_EXPENSE", code: "5300", name: "Other Expenses", type: "expense" },
  { key: "ROUND_OFF", code: "5900", name: "Round-off", type: "expense" },
] as const;
export type SystemKey = (typeof SYSTEM_ACCOUNTS)[number]["key"];

export async function seedLedger(db: Executor, orgId: string) {
  await db
    .insert(t.ledgerAccounts)
    .values(SYSTEM_ACCOUNTS.map((a) => ({ orgId, code: a.code, name: a.name, type: a.type, systemKey: a.key })))
    .onConflictDoNothing();
}

export async function accountId(db: Executor, orgId: string, key: SystemKey | `BANK:${string}`) {
  if (key.startsWith("BANK:")) {
    const [b] = await db.select({ id: t.bankAccounts.ledgerAccountId }).from(t.bankAccounts).where(and(eq(t.bankAccounts.id, key.slice(5)), eq(t.bankAccounts.orgId, orgId)));
    if (!b) throw new Error("Bank account not found");
    return b.id;
  }
  const [a] = await db.select({ id: t.ledgerAccounts.id }).from(t.ledgerAccounts).where(and(eq(t.ledgerAccounts.orgId, orgId), eq(t.ledgerAccounts.systemKey, key)));
  if (!a) throw new Error(`Ledger account ${key} missing`);
  return a.id;
}

export interface JLine {
  account: SystemKey | `BANK:${string}`;
  debit?: Num;
  credit?: Num;
  partyId?: string | null;
  invoiceId?: string | null;
  description?: string;
}

/** Post a balanced journal entry. Throws if debits ≠ credits. Zero lines are dropped. */
export async function postJournal(
  db: Executor,
  ctx: Ctx,
  e: { date: string; memo: string; sourceType: string; sourceId: string | null; reversesId?: string | null; lines: JLine[] },
) {
  const lines = e.lines
    .map((l) => ({ ...l, debit: round2(l.debit ?? 0), credit: round2(l.credit ?? 0) }))
    .map((l) => {
      // normalise negative amounts onto the other side
      if (l.debit.isNegative()) return { ...l, credit: l.credit.plus(l.debit.abs()), debit: D(0) };
      if (l.credit.isNegative()) return { ...l, debit: l.debit.plus(l.credit.abs()), credit: D(0) };
      return l;
    })
    .filter((l) => !l.debit.isZero() || !l.credit.isZero());
  const dr = sum(lines.map((l) => l.debit));
  const cr = sum(lines.map((l) => l.credit));
  if (!dr.eq(cr)) throw new Error(`Unbalanced journal "${e.memo}": debit ${dr} ≠ credit ${cr}`);
  if (!lines.length) return null;
  const [entry] = await db
    .insert(t.journalEntries)
    .values({ orgId: ctx.orgId, entryDate: e.date, memo: e.memo, sourceType: e.sourceType, sourceId: e.sourceId, reversesId: e.reversesId ?? null, createdBy: ctx.userId })
    .returning({ id: t.journalEntries.id });
  const ids = new Map<string, string>();
  for (const l of lines) if (!ids.has(l.account)) ids.set(l.account, await accountId(db, ctx.orgId, l.account));
  await db.insert(t.journalEntryLines).values(
    lines.map((l) => ({
      entryId: entry.id,
      accountId: ids.get(l.account)!,
      debit: toMoney(l.debit),
      credit: toMoney(l.credit),
      partyId: l.partyId ?? null,
      invoiceId: l.invoiceId ?? null,
      description: l.description ?? null,
    })),
  );
  return entry.id;
}

/** Reverse every not-yet-reversed journal entry of a source document by posting mirror entries. */
export async function reverseJournalsFor(db: Executor, ctx: Ctx, sourceType: string, sourceId: string, date: string, memo: string) {
  const entries = await db
    .select()
    .from(t.journalEntries)
    .where(and(eq(t.journalEntries.orgId, ctx.orgId), eq(t.journalEntries.sourceType, sourceType), eq(t.journalEntries.sourceId, sourceId), isNull(t.journalEntries.reversesId)));
  if (!entries.length) return;
  const already = await db
    .select({ r: t.journalEntries.reversesId })
    .from(t.journalEntries)
    .where(inArray(t.journalEntries.reversesId, entries.map((e) => e.id)));
  const done = new Set(already.map((a) => a.r));
  for (const e of entries) {
    if (done.has(e.id)) continue;
    const lines = await db.select().from(t.journalEntryLines).where(eq(t.journalEntryLines.entryId, e.id));
    const [rev] = await db
      .insert(t.journalEntries)
      .values({ orgId: ctx.orgId, entryDate: date, memo: `${memo} (reverses: ${e.memo})`, sourceType, sourceId, reversesId: e.id, createdBy: ctx.userId })
      .returning({ id: t.journalEntries.id });
    await db.insert(t.journalEntryLines).values(
      lines.map((l) => ({ entryId: rev.id, accountId: l.accountId, debit: l.credit, credit: l.debit, partyId: l.partyId, invoiceId: l.invoiceId, description: l.description })),
    );
  }
}

export async function trialBalance(db: Executor, orgId: string) {
  const rows = await db
    .select({
      id: t.ledgerAccounts.id,
      code: t.ledgerAccounts.code,
      name: t.ledgerAccounts.name,
      type: t.ledgerAccounts.type,
      debit: sql<string>`coalesce(sum(${t.journalEntryLines.debit}),0)`,
      credit: sql<string>`coalesce(sum(${t.journalEntryLines.credit}),0)`,
    })
    .from(t.ledgerAccounts)
    .leftJoin(t.journalEntryLines, eq(t.journalEntryLines.accountId, t.ledgerAccounts.id))
    .where(eq(t.ledgerAccounts.orgId, orgId))
    .groupBy(t.ledgerAccounts.id)
    .orderBy(t.ledgerAccounts.code);
  const totalDr = sum(rows.map((r) => r.debit));
  const totalCr = sum(rows.map((r) => r.credit));
  return { rows, totalDebit: toMoney(totalDr), totalCredit: toMoney(totalCr), balanced: totalDr.eq(totalCr) };
}
