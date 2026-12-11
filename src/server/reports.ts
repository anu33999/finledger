import { and, asc, eq, inArray, sql, type SQL } from "drizzle-orm";
import type { Executor } from "@/db/client";
import * as t from "@/db/schema";
import { D, sum, toMoney } from "@/lib/money";
import { AGEING_BUCKETS, ageingBucket, daysBetween, invoiceStatus, todayISO } from "@/lib/status";

export interface ReportFilters {
  from: string;
  to: string;
  partyId?: string;
  type?: "sales" | "purchase";
  bankAccountId?: string;
  status?: string;
}

const settledExpr = sql<string>`(select coalesce(sum(a.amount),0) from payment_allocations a where a.invoice_id = "invoices"."id" and a.status='active')`;
const settledAsOf = (d: string) => sql<string>`(select coalesce(sum(a.amount),0) from payment_allocations a where a.invoice_id = "invoices"."id" and a.allocated_on <= ${d} and (a.status='active' or a.reversed_at::date > ${d}))`;

function invoiceConds(orgId: string, f: ReportFilters): SQL[] {
  const c: SQL[] = [eq(t.invoices.orgId, orgId), eq(t.invoices.state, "finalised"), sql`${t.invoices.issueDate} between ${f.from} and ${f.to}`];
  if (f.partyId) c.push(eq(t.invoices.partyId, f.partyId));
  if (f.type) c.push(eq(t.invoices.type, f.type));
  return c;
}

/** Every figure is derived from invoices, allocations, payments and bank lines — nothing is stored as a separate total. */
export async function accountsSummary(db: Executor, orgId: string, f: ReportFilters) {
  const today = todayISO();
  const invs = await db
    .select({ type: t.invoices.type, grandTotal: t.invoices.grandTotal, taxTotal: t.invoices.taxTotal, dueDate: t.invoices.dueDate, settled: settledExpr })
    .from(t.invoices)
    .where(and(...invoiceConds(orgId, f)));
  const sales = invs.filter((i) => i.type === "sales");
  const purchases = invs.filter((i) => i.type === "purchase");
  const outstanding = (list: typeof invs) => sum(list.map((i) => pos(D(i.grandTotal).minus(i.settled))));
  const withStatus = invs.map((i) => ({ ...i, st: invoiceStatus({ state: "finalised", grandTotal: i.grandTotal, settled: i.settled, dueDate: i.dueDate, today }) }));
  const partial = withStatus.filter((i) => i.st.payment === "partially_paid");
  const overdue = withStatus.filter((i) => i.st.overdue);

  const payConds: SQL[] = [eq(t.payments.orgId, orgId), eq(t.payments.status, "active"), sql`${t.payments.paymentDate} between ${f.from} and ${f.to}`];
  if (f.partyId) payConds.push(eq(t.payments.partyId, f.partyId));
  if (f.bankAccountId) payConds.push(eq(t.payments.bankAccountId, f.bankAccountId));
  const [pay] = await db
    .select({
      received: sql<string>`coalesce(sum(case when ${t.payments.direction}='received' then ${t.payments.amount} end),0)`,
      made: sql<string>`coalesce(sum(case when ${t.payments.direction}='made' then ${t.payments.amount} end),0)`,
    })
    .from(t.payments)
    .where(and(...payConds));

  const bankConds: SQL[] = [eq(t.bankTransactions.orgId, orgId), sql`${t.bankTransactions.txnDate} between ${f.from} and ${f.to}`];
  if (f.bankAccountId) bankConds.push(eq(t.bankTransactions.bankAccountId, f.bankAccountId));
  // Internal transfers move money between own accounts; they are excluded so they do not inflate inflow/outflow.
  bankConds.push(sql`${t.bankTransactions.category} <> 'internal_transfer'`);
  // Lines marked "Not business" (personal spends) stay in the bank balance but not in business inflow/outflow.
  bankConds.push(sql`${t.bankTransactions.reconStatus} <> 'excluded'`);
  const [bank] = await db
    .select({
      credited: sql<string>`coalesce(sum(case when ${t.bankTransactions.direction}='credit' then ${t.bankTransactions.amount} end),0)`,
      debited: sql<string>`coalesce(sum(case when ${t.bankTransactions.direction}='debit' then ${t.bankTransactions.amount} end),0)`,
    })
    .from(t.bankTransactions)
    .where(and(...bankConds));

  const gst = await gstTotals(db, orgId, f);
  return {
    totalInvoiced: toMoney(sum(invs.map((i) => i.grandTotal))),
    salesTotal: toMoney(sum(sales.map((i) => i.grandTotal))),
    salesCount: sales.length,
    purchaseTotal: toMoney(sum(purchases.map((i) => i.grandTotal))),
    purchaseCount: purchases.length,
    received: toMoney(pay.received),
    paid: toMoney(pay.made),
    pendingReceivables: toMoney(outstanding(sales)),
    pendingPayables: toMoney(outstanding(purchases)),
    partiallyPaidCount: partial.length,
    partiallyPaidOutstanding: toMoney(outstanding(partial)),
    overdueCount: overdue.length,
    overdueAmount: toMoney(outstanding(overdue)),
    credited: toMoney(bank.credited),
    debited: toMoney(bank.debited),
    netCashFlow: toMoney(D(bank.credited).minus(bank.debited)),
    gstCollected: gst.outputTax,
    gstPaid: gst.inputTax,
  };
}

const pos = (d: ReturnType<typeof D>) => (d.isNegative() ? D(0) : d);

function months(from: string, to: string) {
  const out: string[] = [];
  let [y, m] = from.split("-").map(Number);
  const [ty, tm] = to.split("-").map(Number);
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}-${String(m).padStart(2, "0")}`);
    m++;
    if (m > 12) { m = 1; y++; }
    if (out.length > 60) break;
  }
  return out;
}
const monthLabel = (ym: string) => new Date(ym + "-01T00:00:00Z").toLocaleString("en-IN", { month: "short", year: "2-digit", timeZone: "UTC" });
const monthEnd = (ym: string) => {
  const [y, m] = ym.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};

export async function accountsCharts(db: Executor, orgId: string, f: ReportFilters) {
  const ms = months(f.from, f.to > todayISO() ? todayISO() : f.to);
  const bankConds: SQL[] = [eq(t.bankTransactions.orgId, orgId), sql`${t.bankTransactions.txnDate} between ${f.from} and ${f.to}`, sql`${t.bankTransactions.category} <> 'internal_transfer'`, sql`${t.bankTransactions.reconStatus} <> 'excluded'`];
  if (f.bankAccountId) bankConds.push(eq(t.bankTransactions.bankAccountId, f.bankAccountId));
  const bank = await db
    .select({ m: sql<string>`to_char(${t.bankTransactions.txnDate}, 'YYYY-MM')`, dir: t.bankTransactions.direction, s: sql<string>`sum(${t.bankTransactions.amount})` })
    .from(t.bankTransactions)
    .where(and(...bankConds))
    .groupBy(sql`1`, t.bankTransactions.direction);
  const inv = await db
    .select({ m: sql<string>`to_char(${t.invoices.issueDate}, 'YYYY-MM')`, type: t.invoices.type, s: sql<string>`sum(${t.invoices.taxableTotal} + ${t.invoices.additionalCharges})` })
    .from(t.invoices)
    .where(and(...invoiceConds(orgId, { ...f, type: undefined })))
    .groupBy(sql`1`, t.invoices.type);
  const get = (rows: { m: string; s: string }[], m: string, pred: (r: never) => boolean) => toMoney(sum(rows.filter((r) => r.m === m && pred(r as never)).map((r) => r.s)));

  const monthly = await Promise.all(
    ms.map(async (m) => {
      const end = monthEnd(m);
      const [o] = await db
        .select({
          ar: sql<string>`coalesce(sum(case when ${t.invoices.type}='sales' then greatest(${t.invoices.grandTotal} - ${settledAsOf(end)},0) end),0)`,
          ap: sql<string>`coalesce(sum(case when ${t.invoices.type}='purchase' then greatest(${t.invoices.grandTotal} - ${settledAsOf(end)},0) end),0)`,
        })
        .from(t.invoices)
        .where(and(eq(t.invoices.orgId, orgId), eq(t.invoices.state, "finalised"), sql`${t.invoices.issueDate} <= ${end}`, f.partyId ? eq(t.invoices.partyId, f.partyId) : undefined));
      const credit = get(bank, m, (r: { dir: string }) => r.dir === "credit");
      const debit = get(bank, m, (r: { dir: string }) => r.dir === "debit");
      return {
        month: monthLabel(m),
        credit,
        debit,
        net: toMoney(D(credit).minus(debit)),
        revenue: get(inv, m, (r: { type: string }) => r.type === "sales"),
        expense: get(inv, m, (r: { type: string }) => r.type === "purchase"),
        receivable: toMoney(o.ar),
        payable: toMoney(o.ap),
      };
    }),
  );

  // Payment status distribution
  const today = todayISO();
  const list = await db
    .select({ type: t.invoices.type, grandTotal: t.invoices.grandTotal, dueDate: t.invoices.dueDate, settled: settledExpr })
    .from(t.invoices)
    .where(and(...invoiceConds(orgId, f)));
  const dist: Record<string, { count: number; amount: string }> = { Paid: { count: 0, amount: "0" }, Pending: { count: 0, amount: "0" }, "Partially Paid": { count: 0, amount: "0" }, Overdue: { count: 0, amount: "0" } };
  const ageing = { sales: Object.fromEntries(AGEING_BUCKETS.map((b) => [b, "0"])), purchase: Object.fromEntries(AGEING_BUCKETS.map((b) => [b, "0"])) } as Record<"sales" | "purchase", Record<string, string>>;
  for (const i of list) {
    const st = invoiceStatus({ state: "finalised", grandTotal: i.grandTotal, settled: i.settled, dueDate: i.dueDate, today });
    const key = st.overdue ? "Overdue" : st.payment === "paid" ? "Paid" : st.payment === "partially_paid" ? "Partially Paid" : "Pending";
    dist[key].count++;
    dist[key].amount = toMoney(D(dist[key].amount).plus(key === "Paid" ? i.grandTotal : st.outstanding));
    if (D(st.outstanding).gt(0)) {
      const b = ageingBucket(daysBetween(i.dueDate, today));
      ageing[i.type][b] = toMoney(D(ageing[i.type][b]).plus(st.outstanding));
    }
  }
  const banks = await db.select().from(t.bankAccounts).where(and(eq(t.bankAccounts.orgId, orgId), eq(t.bankAccounts.archived, false)));
  const bal = banks.length
    ? await db
        .select({ id: t.bankTransactions.bankAccountId, net: sql<string>`coalesce(sum(case when ${t.bankTransactions.direction}='credit' then ${t.bankTransactions.amount} else -${t.bankTransactions.amount} end),0)` })
        .from(t.bankTransactions)
        .where(and(eq(t.bankTransactions.orgId, orgId), sql`${t.bankTransactions.txnDate} <= ${f.to}`))
        .groupBy(t.bankTransactions.bankAccountId)
    : [];
  return {
    monthly,
    distribution: Object.entries(dist).map(([name, v]) => ({ name, ...v })),
    arAgeing: AGEING_BUCKETS.map((b) => ({ bucket: b, amount: ageing.sales[b] })),
    apAgeing: AGEING_BUCKETS.map((b) => ({ bucket: b, amount: ageing.purchase[b] })),
    bankBalances: banks.map((b) => ({ name: `${b.nickname} ••${b.accountLast4}`, balance: toMoney(D(b.openingBalance).plus(bal.find((x) => x.id === b.id)?.net ?? 0)) })),
  };
}

// ------------------------------------------------------------------ ledger
/** Receivable/payable ledger built from journal lines on AR and AP, joined back to their source documents. */
export async function partyLedger(db: Executor, orgId: string, f: ReportFilters & { account?: "AR" | "AP" }) {
  const acct = f.account ?? "AR";
  const [la] = await db.select({ id: t.ledgerAccounts.id }).from(t.ledgerAccounts).where(and(eq(t.ledgerAccounts.orgId, orgId), eq(t.ledgerAccounts.systemKey, acct)));
  const conds: SQL[] = [eq(t.journalEntryLines.accountId, la.id), sql`${t.journalEntries.entryDate} between ${f.from} and ${f.to}`];
  if (f.partyId) conds.push(eq(t.journalEntryLines.partyId, f.partyId));
  const rows = await db
    .select({
      lineId: t.journalEntryLines.id,
      entryId: t.journalEntries.id,
      date: t.journalEntries.entryDate,
      memo: t.journalEntries.memo,
      sourceType: t.journalEntries.sourceType,
      sourceId: t.journalEntries.sourceId,
      reverses: t.journalEntries.reversesId,
      debit: t.journalEntryLines.debit,
      credit: t.journalEntryLines.credit,
      partyId: t.journalEntryLines.partyId,
      partyName: t.parties.name,
      invoiceId: t.journalEntryLines.invoiceId,
      invoiceNumber: t.invoices.number,
    })
    .from(t.journalEntryLines)
    .innerJoin(t.journalEntries, eq(t.journalEntries.id, t.journalEntryLines.entryId))
    .leftJoin(t.parties, eq(t.parties.id, t.journalEntryLines.partyId))
    .leftJoin(t.invoices, eq(t.invoices.id, t.journalEntryLines.invoiceId))
    .where(and(...conds))
    .orderBy(asc(t.journalEntries.entryDate), asc(t.journalEntries.createdAt));

  // payment details for allocation lines
  const allocIds = rows.filter((r) => r.sourceType === "allocation" && r.sourceId).map((r) => r.sourceId!);
  const allocs = allocIds.length
    ? await db
        .select({ id: t.paymentAllocations.id, method: t.payments.method, reference: t.payments.reference, bank: t.bankAccounts.nickname, last4: t.bankAccounts.accountLast4, txnId: t.payments.bankTransactionId })
        .from(t.paymentAllocations)
        .innerJoin(t.payments, eq(t.payments.id, t.paymentAllocations.paymentId))
        .leftJoin(t.bankAccounts, eq(t.bankAccounts.id, t.payments.bankAccountId))
        .where(inArray(t.paymentAllocations.id, allocIds))
    : [];
  let running = D(0);
  return rows.map((r) => {
    running = acct === "AR" ? running.plus(r.debit).minus(r.credit) : running.plus(r.credit).minus(r.debit);
    const a = allocs.find((x) => x.id === r.sourceId);
    const category = r.reverses ? "Reversal" : r.sourceType === "invoice" ? (acct === "AR" ? "Sales invoice" : "Purchase invoice") : r.sourceType === "allocation" ? (acct === "AR" ? "Receipt applied" : "Payment applied") : r.sourceType === "credit_note" ? "Credit note" : r.sourceType;
    return {
      id: r.lineId,
      date: r.date,
      partyName: r.partyName,
      invoiceId: r.invoiceId,
      invoiceNumber: r.invoiceNumber,
      description: r.memo,
      category,
      debit: toMoney(r.debit),
      credit: toMoney(r.credit),
      method: a?.method ?? null,
      bankAccount: a?.bank ? `${a.bank} ••${a.last4}` : null,
      bankReference: a?.reference ?? null,
      balance: toMoney(running),
      reconciliation: r.sourceType === "allocation" ? (a?.txnId ? "Reconciled" : "Not matched to bank") : "—",
    };
  });
}

export async function journal(db: Executor, orgId: string, f: ReportFilters) {
  const entries = await db
    .select({ id: t.journalEntries.id, date: t.journalEntries.entryDate, memo: t.journalEntries.memo, sourceType: t.journalEntries.sourceType, reversesId: t.journalEntries.reversesId })
    .from(t.journalEntries)
    .where(and(eq(t.journalEntries.orgId, orgId), sql`${t.journalEntries.entryDate} between ${f.from} and ${f.to}`))
    .orderBy(asc(t.journalEntries.entryDate), asc(t.journalEntries.createdAt))
    .limit(500);
  if (!entries.length) return [];
  const lines = await db
    .select({ entryId: t.journalEntryLines.entryId, code: t.ledgerAccounts.code, account: t.ledgerAccounts.name, debit: t.journalEntryLines.debit, credit: t.journalEntryLines.credit })
    .from(t.journalEntryLines)
    .innerJoin(t.ledgerAccounts, eq(t.ledgerAccounts.id, t.journalEntryLines.accountId))
    .where(inArray(t.journalEntryLines.entryId, entries.map((e) => e.id)));
  return entries.map((e) => {
    const ls = lines.filter((l) => l.entryId === e.id);
    return { ...e, lines: ls, balanced: sum(ls.map((l) => l.debit)).eq(sum(ls.map((l) => l.credit))) };
  });
}

// ------------------------------------------------------------------ GST
export interface GstFilters extends ReportFilters {
  rate?: string; // tax rate name
}

/** GST is recognised on the invoice (issue date), not when cash moves. Credit notes reduce it on their own date. */
export async function gstTotals(db: Executor, orgId: string, f: GstFilters) {
  const conds = invoiceConds(orgId, f);
  if (f.rate) conds.push(eq(t.invoiceTaxDetails.taxRateName, f.rate));
  const rows = await db
    .select({ type: t.invoices.type, category: t.invoiceTaxDetails.taxCategory, taxable: sql<string>`sum(${t.invoiceTaxDetails.taxableAmount})`, tax: sql<string>`sum(${t.invoiceTaxDetails.taxAmount})`, cgst: sql<string>`sum(${t.invoiceTaxDetails.cgst})`, sgst: sql<string>`sum(${t.invoiceTaxDetails.sgst} + ${t.invoiceTaxDetails.utgst})`, igst: sql<string>`sum(${t.invoiceTaxDetails.igst})`, withGstin: sql<string>`sum(case when ${t.parties.gstin} is not null then ${t.invoiceTaxDetails.taxAmount} else 0 end)` })
    .from(t.invoiceTaxDetails)
    .innerJoin(t.invoices, eq(t.invoices.id, t.invoiceTaxDetails.invoiceId))
    .innerJoin(t.parties, eq(t.parties.id, t.invoices.partyId))
    .where(and(...conds))
    .groupBy(t.invoices.type, t.invoiceTaxDetails.taxCategory);
  const cnConds: SQL[] = [eq(t.creditNotes.orgId, orgId), sql`${t.creditNotes.issueDate} between ${f.from} and ${f.to}`, eq(t.invoices.state, "finalised")];
  if (f.partyId) cnConds.push(eq(t.invoices.partyId, f.partyId));
  if (f.type) cnConds.push(eq(t.invoices.type, f.type));
  const cns = f.rate
    ? []
    : await db
        .select({ type: t.invoices.type, taxable: sql<string>`sum(${t.creditNotes.taxableAmount})`, tax: sql<string>`sum(${t.creditNotes.taxAmount})` })
        .from(t.creditNotes)
        .innerJoin(t.invoices, eq(t.invoices.id, t.creditNotes.invoiceId))
        .where(and(...cnConds))
        .groupBy(t.invoices.type);
  const pick = (type: string, field: "taxable" | "tax" | "cgst" | "sgst" | "igst" | "withGstin", cat?: (c: string) => boolean) => sum(rows.filter((r) => r.type === type && (!cat || cat(r.category))).map((r) => r[field]));
  const cn = (type: string, field: "taxable" | "tax") => sum(cns.filter((r) => r.type === type).map((r) => r[field]));
  const outputTax = pick("sales", "tax").minus(cn("sales", "tax"));
  const inputTax = pick("purchase", "tax").minus(cn("purchase", "tax"));
  const eligibleItc = pick("purchase", "withGstin").minus(cn("purchase", "tax"));
  const nonTaxable = (c: string) => c !== "standard";
  return {
    taxableSales: toMoney(pick("sales", "taxable").minus(cn("sales", "taxable"))),
    taxablePurchases: toMoney(pick("purchase", "taxable").minus(cn("purchase", "taxable"))),
    outputTax: toMoney(outputTax),
    inputTax: toMoney(inputTax),
    eligibleItc: toMoney(pos(eligibleItc)),
    netLiability: toMoney(outputTax.minus(pos(eligibleItc))),
    exemptSales: toMoney(pick("sales", "taxable", nonTaxable)),
    exemptPurchases: toMoney(pick("purchase", "taxable", nonTaxable)),
    outputSplit: { cgst: toMoney(pick("sales", "cgst")), sgst: toMoney(pick("sales", "sgst")), igst: toMoney(pick("sales", "igst")) },
    inputSplit: { cgst: toMoney(pick("purchase", "cgst")), sgst: toMoney(pick("purchase", "sgst")), igst: toMoney(pick("purchase", "igst")) },
    creditNoteTax: toMoney(cn("sales", "tax").plus(cn("purchase", "tax"))),
  };
}

export async function gstBreakdowns(db: Executor, orgId: string, f: GstFilters) {
  const conds = invoiceConds(orgId, f);
  if (f.rate) conds.push(eq(t.invoiceTaxDetails.taxRateName, f.rate));
  const base = db
    .select({
      type: t.invoices.type,
      rateName: t.invoiceTaxDetails.taxRateName,
      percent: t.invoiceTaxDetails.taxRatePercent,
      category: t.invoiceTaxDetails.taxCategory,
      month: sql<string>`to_char(${t.invoices.issueDate}, 'YYYY-MM')`,
      partyName: t.parties.name,
      partyGstin: t.parties.gstin,
      taxable: t.invoiceTaxDetails.taxableAmount,
      tax: t.invoiceTaxDetails.taxAmount,
    })
    .from(t.invoiceTaxDetails)
    .innerJoin(t.invoices, eq(t.invoices.id, t.invoiceTaxDetails.invoiceId))
    .innerJoin(t.parties, eq(t.parties.id, t.invoices.partyId))
    .where(and(...conds));
  const rows = await base;
  const group = <K extends string>(keyFn: (r: (typeof rows)[number]) => K) => {
    const m = new Map<K, { salesTaxable: string; salesTax: string; purchaseTaxable: string; purchaseTax: string }>();
    for (const r of rows) {
      const k = keyFn(r);
      const g = m.get(k) ?? { salesTaxable: "0", salesTax: "0", purchaseTaxable: "0", purchaseTax: "0" };
      if (r.type === "sales") { g.salesTaxable = toMoney(D(g.salesTaxable).plus(r.taxable)); g.salesTax = toMoney(D(g.salesTax).plus(r.tax)); }
      else { g.purchaseTaxable = toMoney(D(g.purchaseTaxable).plus(r.taxable)); g.purchaseTax = toMoney(D(g.purchaseTax).plus(r.tax)); }
      m.set(k, g);
    }
    return [...m.entries()].map(([key, v]) => ({ key, ...v }));
  };
  const ms = months(f.from, f.to > todayISO() ? todayISO() : f.to);
  const byMonth = group((r) => r.month);
  return {
    byRate: group((r) => `${r.rateName} (${D(r.percent).toString()}%, ${r.category.replace("_", "-")})`),
    byParty: group((r) => `${r.partyName}${r.partyGstin ? " · " + r.partyGstin : ""}`).sort((a, b) => D(b.salesTax).plus(b.purchaseTax).cmp(D(a.salesTax).plus(a.purchaseTax))),
    monthly: ms.map((m) => {
      const g = byMonth.find((x) => x.key === m);
      return { month: monthLabel(m), output: g?.salesTax ?? "0.00", input: g?.purchaseTax ?? "0.00" };
    }),
  };
}

/** Sales or purchase register — one row per invoice and rate. */
export async function gstRegister(db: Executor, orgId: string, f: GstFilters & { type: "sales" | "purchase" }) {
  const conds = invoiceConds(orgId, f);
  if (f.rate) conds.push(eq(t.invoiceTaxDetails.taxRateName, f.rate));
  return db
    .select({
      number: t.invoices.number,
      issueDate: t.invoices.issueDate,
      party: t.parties.name,
      gstin: t.parties.gstin,
      placeOfSupply: t.invoices.placeOfSupply,
      supplyType: t.invoices.supplyType,
      rate: t.invoiceTaxDetails.taxRateName,
      percent: t.invoiceTaxDetails.taxRatePercent,
      category: t.invoiceTaxDetails.taxCategory,
      taxable: t.invoiceTaxDetails.taxableAmount,
      cgst: t.invoiceTaxDetails.cgst,
      sgst: sql<string>`${t.invoiceTaxDetails.sgst} + ${t.invoiceTaxDetails.utgst}`,
      igst: t.invoiceTaxDetails.igst,
      tax: t.invoiceTaxDetails.taxAmount,
      invoiceTotal: t.invoices.grandTotal,
    })
    .from(t.invoiceTaxDetails)
    .innerJoin(t.invoices, eq(t.invoices.id, t.invoiceTaxDetails.invoiceId))
    .innerJoin(t.parties, eq(t.parties.id, t.invoices.partyId))
    .where(and(...conds))
    .orderBy(asc(t.invoices.issueDate), asc(t.invoices.numberNormalised));
}
