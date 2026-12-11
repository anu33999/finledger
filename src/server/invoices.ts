import { and, asc, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import type { Executor, Tx } from "@/db/client";
import { getSeller, nextSellerNumber } from "./sellers";
import * as t from "@/db/schema";
import { D, Decimal, round2, sum, toMoney } from "@/lib/money";
import { calculateInvoice, isUTForGST, supplyTypeFor, type RateSnapshot } from "@/lib/tax";
import { invoiceStatus, todayISO } from "@/lib/status";
import { invoiceInput, parseOrThrow, partyInput, paymentInput, type InvoiceInput, type PartyInput, type PaymentInput } from "@/lib/schemas";
import { normaliseInvoiceNumber, normaliseName, sha256 } from "@/lib/text";
import { advisoryLock, assertPeriodOpen, audit, badRequest, conflict, isUniqueViolation, notFound, notify, requirePerm, type Ctx } from "./core";
import { postJournal, reverseJournalsFor } from "./ledger";

// ------------------------------------------------------------------ parties
export async function createParty(db: Executor, ctx: Ctx, raw: PartyInput) {
  requirePerm(ctx, "invoice.write");
  const p = parseOrThrow(partyInput, raw);
  if (p.gstin) {
    const [ex] = await db.select().from(t.parties).where(and(eq(t.parties.orgId, ctx.orgId), eq(t.parties.gstin, p.gstin)));
    if (ex) {
      // Same GSTIN = same business. Widen the kind instead of creating a second record.
      if (ex.kind !== p.kind && ex.kind !== "both") await db.update(t.parties).set({ kind: "both" }).where(eq(t.parties.id, ex.id));
      return ex;
    }
  }
  if (!p.gstin) {
    // A name typed on an invoice that matches an existing party without GSTIN reuses that party instead of duplicating it.
    const [ex] = await db.select().from(t.parties).where(and(eq(t.parties.orgId, ctx.orgId), eq(t.parties.nameNormalised, normaliseName(p.name)), sql`${t.parties.gstin} is null`));
    if (ex) {
      if (ex.kind !== p.kind && ex.kind !== "both") await db.update(t.parties).set({ kind: "both" }).where(eq(t.parties.id, ex.id));
      return ex;
    }
  }
  const [row] = await db
    .insert(t.parties)
    .values({ ...p, orgId: ctx.orgId, nameNormalised: normaliseName(p.name) })
    .returning();
  await audit(db, ctx, "party.create", "party", row.id, { after: row });
  return row;
}

export async function listParties(db: Executor, orgId: string) {
  return db.select().from(t.parties).where(eq(t.parties.orgId, orgId)).orderBy(asc(t.parties.name));
}

// ------------------------------------------------------------------ tax rates
export async function activeTaxRates(db: Executor, orgId: string, onDate = todayISO()) {
  const rows = await db.select().from(t.taxRates).where(and(eq(t.taxRates.orgId, orgId), eq(t.taxRates.active, true))).orderBy(asc(t.taxRates.percentage));
  return rows.filter((r) => r.effectiveFrom <= onDate && (!r.effectiveTo || r.effectiveTo >= onDate));
}

async function rateSnapshots(db: Executor, orgId: string, ids: string[], onDate: string) {
  const rows = await db.select().from(t.taxRates).where(and(eq(t.taxRates.orgId, orgId), inArray(t.taxRates.id, [...new Set(ids)])));
  const map = new Map<string, RateSnapshot>();
  for (const r of rows) {
    if (!r.active) throw badRequest(`Tax rate "${r.name}" is inactive`);
    if (r.effectiveFrom > onDate || (r.effectiveTo && r.effectiveTo < onDate)) throw badRequest(`Tax rate "${r.name}" is not effective on ${onDate}`);
    map.set(r.id, { id: r.id, name: r.name, percent: r.percentage, category: r.category });
  }
  for (const id of ids) if (!map.has(id)) throw badRequest("Unknown tax rate selected");
  return map;
}

// ------------------------------------------------------------------ helpers
const settledExpr = sql<string>`(select coalesce(sum(a.amount),0) from payment_allocations a where a.invoice_id = "invoices"."id" and a.status = 'active')`;

async function settledFor(db: Executor, invoiceId: string) {
  const [r] = await db
    .select({ s: sql<string>`coalesce(sum(${t.paymentAllocations.amount}),0)` })
    .from(t.paymentAllocations)
    .where(and(eq(t.paymentAllocations.invoiceId, invoiceId), eq(t.paymentAllocations.status, "active")));
  return D(r.s);
}

async function loadInvoiceForUpdate(tx: Tx, ctx: Ctx, id: string) {
  const rows = await tx.select().from(t.invoices).where(and(eq(t.invoices.id, id), eq(t.invoices.orgId, ctx.orgId))).for("update");
  if (!rows.length) throw notFound("Invoice not found");
  return rows[0];
}


export function invoiceFingerprint(i: { type: string; numberNormalised: string; partyKey: string; issueDate: string; grandTotal: string; currency: string }) {
  return sha256([i.type, i.numberNormalised, i.partyKey, i.issueDate, D(i.grandTotal).toFixed(2), i.currency].join("|"));
}
export const partyKey = (p: { gstin: string | null; nameNormalised: string }) => (p.gstin ? `gstin:${p.gstin}` : `name:${p.nameNormalised}`);

// ------------------------------------------------------------------ save (draft)
export interface SaveOptions {
  id?: string; // update an existing draft
  finalise?: boolean;
  source?: "created" | "uploaded";
}

export async function saveInvoice(ctx: Ctx, raw: InvoiceInput, opts: SaveOptions = {}, outerTx?: Tx) {
  requirePerm(ctx, "invoice.write");
  const input = parseOrThrow(invoiceInput, raw);
  if (input.dueDate < input.issueDate) throw badRequest("Due date cannot be before the issue date");
  if (input.type === "purchase" && !input.number) throw badRequest("Enter the vendor's invoice number");

  const run = async (tx: Tx) => {
    let partyId = input.partyId ?? null;
    if (!partyId && input.newParty) partyId = (await createParty(tx, ctx, input.newParty)).id;
    if (!partyId) throw badRequest(input.type === "sales" ? "Choose or create a customer" : "Choose or create a vendor");
    const [party] = await tx.select().from(t.parties).where(and(eq(t.parties.id, partyId), eq(t.parties.orgId, ctx.orgId)));
    if (!party) throw badRequest("Customer/vendor not found");

    const sellerProfileId = input.type === "sales" ? input.sellerProfileId ?? null : null;
    if (sellerProfileId) {
      const [sp] = await tx.select({ archivedAt: t.sellerProfiles.archivedAt }).from(t.sellerProfiles).where(and(eq(t.sellerProfiles.id, sellerProfileId), eq(t.sellerProfiles.orgId, ctx.orgId)));
      if (!sp) throw badRequest("Business profile not found");
      if (sp.archivedAt && !opts.id) throw badRequest("That business profile is archived. Pick another one.");
    }
    const profile = await getSeller(tx, ctx.orgId, sellerProfileId);
    const [settings] = await tx.select().from(t.applicationSettings).where(eq(t.applicationSettings.orgId, ctx.orgId));
    const rates = await rateSnapshots(tx, ctx.orgId, input.lines.map((l) => l.taxRateId), input.issueDate);

    const place = input.placeOfSupply || party.state || profile?.state || "";
    // Sales: supplier is us. Purchase: supplier is the vendor, place of supply is usually our state.
    const supplierState = input.type === "sales" ? profile?.state ?? "" : party.state;
    const supplyType = supplyTypeFor({ supplierState, placeOfSupply: place, placeIsUT: isUTForGST(place), country: input.type === "sales" ? party.country : "India" });

    const calc = calculateInvoice({
      lines: input.lines.map((l) => ({ ...l, rate: rates.get(l.taxRateId)! })),
      pricingMode: input.pricingMode,
      supplyType,
      additionalCharges: input.additionalCharges,
      rounding: (settings?.taxRounding as "line" | "invoice") ?? "line",
      roundOffTotal: input.type === "sales" ? settings?.roundOffTotal ?? true : false,
    });

    let invoiceId = opts.id;
    let number = input.number?.trim() || "";
    const header = {
      type: input.type,
      partyId,
      sellerProfileId,
      issueDate: input.issueDate,
      dueDate: input.dueDate,
      poNumber: input.poNumber,
      reference: input.reference,
      currency: input.currency,
      paymentTerms: input.paymentTerms,
      notes: input.notes,
      terms: input.terms,
      pricingMode: input.pricingMode,
      placeOfSupply: place,
      supplyType,
      shippingAddress: input.shippingAddress,
      subtotal: calc.subtotal,
      discountTotal: calc.discountTotal,
      taxableTotal: calc.taxableTotal,
      taxTotal: calc.taxTotal,
      cgstTotal: calc.cgstTotal,
      sgstTotal: calc.sgstTotal,
      utgstTotal: calc.utgstTotal,
      igstTotal: calc.igstTotal,
      additionalCharges: calc.additionalCharges,
      additionalChargesLabel: input.additionalChargesLabel,
      roundOff: calc.roundOff,
      grandTotal: calc.grandTotal,
      updatedAt: new Date(),
    };

    try {
      if (invoiceId) {
        const existing = await loadInvoiceForUpdate(tx, ctx, invoiceId);
        if (existing.state !== "draft") throw conflict("Only drafts can be edited. Use a revision, credit note or cancellation for finalised invoices.");
        if (!number) number = existing.number;
        await tx.update(t.invoices).set({ ...header, number, numberNormalised: normaliseInvoiceNumber(number) }).where(eq(t.invoices.id, invoiceId));
        await tx.delete(t.invoiceItems).where(eq(t.invoiceItems.invoiceId, invoiceId));
      } else {
        if (!number) number = await nextSellerNumber(tx, ctx.orgId, sellerProfileId);
        const [row] = await tx
          .insert(t.invoices)
          .values({ ...header, orgId: ctx.orgId, number, numberNormalised: normaliseInvoiceNumber(number), source: opts.source ?? "created", createdBy: ctx.userId })
          .returning({ id: t.invoices.id });
        invoiceId = row.id;
      }
    } catch (e) {
      if (isUniqueViolation(e)) {
        throw conflict(
          input.type === "sales"
            ? `Invoice number ${number} already exists.`
            : `Invoice ${number} from ${party.name} already exists. Duplicate invoices are never created or overwritten.`,
        );
      }
      throw e;
    }

    await tx.insert(t.invoiceItems).values(
      input.lines.map((l, i) => {
        const r = rates.get(l.taxRateId)!;
        const c = calc.lines[i];
        return {
          invoiceId: invoiceId!,
          position: i,
          name: l.name,
          description: l.description,
          hsnSac: l.hsnSac,
          quantity: l.quantity,
          unit: l.unit,
          unitPrice: l.unitPrice,
          discount: c.discount,
          taxableAmount: c.taxableAmount,
          taxRateId: r.id,
          taxRateName: r.name,
          taxRatePercent: r.percent,
          taxCategory: r.category,
          taxAmount: c.taxAmount,
          cgst: c.cgst,
          sgst: c.sgst,
          utgst: c.utgst,
          igst: c.igst,
          total: c.total,
        };
      }),
    );
    await audit(tx, ctx, opts.id ? "invoice.update_draft" : "invoice.create", "invoice", invoiceId!, { after: { number, ...calc, lines: undefined } });
    if (opts.finalise) await finaliseInTx(tx, ctx, invoiceId!);
    return invoiceId!;
  };

  return outerTx ? run(outerTx) : ctx.db.transaction(run);
}

// ------------------------------------------------------------------ finalise
async function finaliseInTx(tx: Tx, ctx: Ctx, id: string) {
  requirePerm(ctx, "invoice.finalise");
  const inv = await loadInvoiceForUpdate(tx, ctx, id);
  if (inv.state !== "draft") throw conflict(`Invoice is already ${inv.state}`);
  await assertPeriodOpen(tx, ctx.orgId, inv.issueDate);
  const [party] = await tx.select().from(t.parties).where(eq(t.parties.id, inv.partyId));
  const items = await tx.select().from(t.invoiceItems).where(eq(t.invoiceItems.invoiceId, id)).orderBy(asc(t.invoiceItems.position));
  if (!items.length) throw badRequest("Invoice has no line items");

  // Rates are snapshotted on the line items. Group them into the permanent per-rate tax record.
  const buckets = new Map<string, typeof t.invoiceTaxDetails.$inferInsert>();
  for (const it of items) {
    const key = `${it.taxCategory}|${it.taxRatePercent}|${it.taxRateName}`;
    const b = buckets.get(key) ?? { invoiceId: id, taxRateName: it.taxRateName, taxRatePercent: it.taxRatePercent, taxCategory: it.taxCategory, taxableAmount: "0", cgst: "0", sgst: "0", utgst: "0", igst: "0", taxAmount: "0" };
    b.taxableAmount = toMoney(D(b.taxableAmount).plus(it.taxableAmount));
    b.cgst = toMoney(D(b.cgst).plus(it.cgst));
    b.sgst = toMoney(D(b.sgst).plus(it.sgst));
    b.utgst = toMoney(D(b.utgst).plus(it.utgst));
    b.igst = toMoney(D(b.igst).plus(it.igst));
    b.taxAmount = toMoney(D(b.taxAmount).plus(it.taxAmount));
    buckets.set(key, b);
  }
  await tx.delete(t.invoiceTaxDetails).where(eq(t.invoiceTaxDetails.invoiceId, id));
  await tx.insert(t.invoiceTaxDetails).values([...buckets.values()]);

  const fingerprint = invoiceFingerprint({ type: inv.type, numberNormalised: inv.numberNormalised, partyKey: partyKey(party), issueDate: inv.issueDate, grandTotal: inv.grandTotal, currency: inv.currency });
  try {
    await tx.update(t.invoices).set({ state: "finalised", finalisedAt: new Date(), fingerprint, updatedAt: new Date() }).where(eq(t.invoices.id, id));
  } catch (e) {
    if (isUniqueViolation(e)) throw conflict("An identical invoice already exists");
    throw e;
  }
  await postInvoiceJournal(tx, ctx, inv);
  await audit(tx, ctx, "invoice.finalise", "invoice", id, { after: { number: inv.number, grandTotal: inv.grandTotal, taxTotal: inv.taxTotal } });
}

async function postInvoiceJournal(tx: Tx, ctx: Ctx, inv: typeof t.invoices.$inferSelect) {
  const revenue = D(inv.taxableTotal).plus(inv.additionalCharges);
  if (inv.type === "sales") {
    await postJournal(tx, ctx, {
      date: inv.issueDate,
      memo: `Sales invoice ${inv.number}`,
      sourceType: "invoice",
      sourceId: inv.id,
      lines: [
        { account: "AR", debit: inv.grandTotal, partyId: inv.partyId, invoiceId: inv.id },
        { account: "SALES", credit: revenue, invoiceId: inv.id },
        { account: "GST_OUTPUT", credit: inv.taxTotal, invoiceId: inv.id },
        { account: "ROUND_OFF", credit: inv.roundOff, invoiceId: inv.id },
      ],
    });
  } else {
    await postJournal(tx, ctx, {
      date: inv.issueDate,
      memo: `Purchase invoice ${inv.number}`,
      sourceType: "invoice",
      sourceId: inv.id,
      lines: [
        { account: "PURCHASES", debit: revenue, invoiceId: inv.id },
        { account: "GST_INPUT", debit: inv.taxTotal, invoiceId: inv.id },
        { account: "ROUND_OFF", debit: inv.roundOff, invoiceId: inv.id },
        { account: "AP", credit: inv.grandTotal, partyId: inv.partyId, invoiceId: inv.id },
      ],
    });
  }
}

export async function finaliseInvoice(ctx: Ctx, id: string) {
  await ctx.db.transaction((tx) => finaliseInTx(tx, ctx, id));
}

// ------------------------------------------------------------------ revise / cancel / duplicate / dispute
/** Controlled revision of a finalised invoice that has no payments: snapshot → reverse journals → re-save → re-finalise. */
export async function reviseInvoice(ctx: Ctx, id: string, raw: InvoiceInput, reason: string) {
  requirePerm(ctx, "invoice.finalise");
  if (!reason?.trim()) throw badRequest("A reason is required to revise a finalised invoice");
  return ctx.db.transaction(async (tx) => {
    const inv = await loadInvoiceForUpdate(tx, ctx, id);
    if (inv.state !== "finalised") throw conflict("Only finalised invoices can be revised");
    if (!(await settledFor(tx, id)).isZero()) throw conflict("This invoice has payments or credit notes applied. Reverse them, or issue a credit note instead.");
    await assertPeriodOpen(tx, ctx.orgId, inv.issueDate);
    const items = await tx.select().from(t.invoiceItems).where(eq(t.invoiceItems.invoiceId, id));
    await tx.insert(t.invoiceRevisions).values({ invoiceId: id, revision: inv.revision, snapshot: { invoice: inv, items }, reason, createdBy: ctx.userId });
    await reverseJournalsFor(tx, ctx, "invoice", id, todayISO(), `Revision of ${inv.number}`);
    await tx.update(t.invoices).set({ state: "draft", fingerprint: null, revision: inv.revision + 1 }).where(eq(t.invoices.id, id));
    await saveInvoice(ctx, { ...raw, type: inv.type, number: inv.number }, { id, finalise: true }, tx);
    await audit(tx, ctx, "invoice.revise", "invoice", id, { before: { revision: inv.revision, grandTotal: inv.grandTotal }, reason });
    return id;
  });
}

export async function cancelInvoice(ctx: Ctx, id: string, reason: string) {
  requirePerm(ctx, "invoice.cancel");
  if (!reason?.trim()) throw badRequest("A cancellation reason is required");
  await ctx.db.transaction(async (tx) => {
    const inv = await loadInvoiceForUpdate(tx, ctx, id);
    if (inv.state === "cancelled") throw conflict("Invoice is already cancelled");
    if (inv.state === "finalised") {
      if (!(await settledFor(tx, id)).isZero()) throw conflict("Reverse the payments and credit notes applied to this invoice before cancelling it");
      await assertPeriodOpen(tx, ctx.orgId, todayISO());
      await reverseJournalsFor(tx, ctx, "invoice", id, todayISO(), `Cancellation of ${inv.number}`);
    }
    await tx.update(t.invoices).set({ state: "cancelled", cancelledAt: new Date(), cancelReason: reason, updatedAt: new Date() }).where(eq(t.invoices.id, id));
    await audit(tx, ctx, "invoice.cancel", "invoice", id, { before: { state: inv.state }, after: { state: "cancelled" }, reason });
  });
}

export async function setDisputed(ctx: Ctx, id: string, disputed: boolean, reason?: string) {
  requirePerm(ctx, "invoice.write");
  const [row] = await ctx.db.update(t.invoices).set({ disputed }).where(and(eq(t.invoices.id, id), eq(t.invoices.orgId, ctx.orgId))).returning({ id: t.invoices.id });
  if (!row) throw notFound();
  await audit(ctx.db, ctx, disputed ? "invoice.dispute" : "invoice.undispute", "invoice", id, { reason });
}

export async function duplicateInvoice(ctx: Ctx, id: string) {
  const d = await getInvoice(ctx, id);
  const today = todayISO();
  const termDays = Math.max(0, Math.round((Date.parse(d.invoice.dueDate) - Date.parse(d.invoice.issueDate)) / 86400000));
  const due = new Date(Date.parse(today) + termDays * 86400000).toISOString().slice(0, 10);
  return saveInvoice(ctx, {
    type: d.invoice.type,
    number: null,
    partyId: d.invoice.partyId,
    issueDate: today,
    dueDate: due,
    currency: d.invoice.currency,
    paymentTerms: d.invoice.paymentTerms,
    notes: d.invoice.notes,
    terms: d.invoice.terms,
    pricingMode: d.invoice.pricingMode,
    placeOfSupply: d.invoice.placeOfSupply,
    additionalCharges: d.invoice.additionalCharges,
    additionalChargesLabel: d.invoice.additionalChargesLabel,
    lines: d.items.map((i) => ({ name: i.name, description: i.description, hsnSac: i.hsnSac, quantity: i.quantity, unit: i.unit, unitPrice: i.unitPrice, discount: i.discount, taxRateId: i.taxRateId! })),
  }).catch((e) => {
    if (d.invoice.type === "purchase") throw badRequest("Purchase invoices carry the vendor's number and cannot be duplicated");
    throw e;
  });
}

// ------------------------------------------------------------------ payments
export interface CreatePaymentArgs {
  direction: "received" | "made";
  partyId: string | null;
  paymentDate: string;
  amount: string;
  method: string;
  bankAccountId?: string | null;
  bankTransactionId?: string | null;
  reference?: string | null;
  notes?: string | null;
  allocations: { invoiceId: string; amount: string }[];
  idempotencyKey?: string | null;
}

/** Create a payment, its cash journal, and allocations. Used by manual payments and by reconciliation. */
export async function createPaymentTx(tx: Tx, ctx: Ctx, a: CreatePaymentArgs) {
  requirePerm(ctx, "payment.write");
  const amount = round2(a.amount);
  if (amount.lte(0)) throw badRequest("Payment amount must be greater than zero");
  await assertPeriodOpen(tx, ctx.orgId, a.paymentDate);
  if (a.idempotencyKey) {
    const [ex] = await tx.select().from(t.payments).where(and(eq(t.payments.orgId, ctx.orgId), eq(t.payments.idempotencyKey, a.idempotencyKey)));
    if (ex) return ex;
  }
  const allocTotal = sum(a.allocations.map((x) => x.amount));
  if (allocTotal.gt(amount)) throw badRequest("Allocations exceed the payment amount");
  if (a.bankAccountId) {
    const [b] = await tx.select({ id: t.bankAccounts.id }).from(t.bankAccounts).where(and(eq(t.bankAccounts.id, a.bankAccountId), eq(t.bankAccounts.orgId, ctx.orgId)));
    if (!b) throw badRequest("Bank account not found");
  }
  const [p] = await tx
    .insert(t.payments)
    .values({
      orgId: ctx.orgId,
      direction: a.direction,
      partyId: a.partyId,
      paymentDate: a.paymentDate,
      amount: toMoney(amount),
      method: a.method,
      bankAccountId: a.bankAccountId ?? null,
      bankTransactionId: a.bankTransactionId ?? null,
      reference: a.reference ?? null,
      notes: a.notes ?? null,
      idempotencyKey: a.idempotencyKey ?? null,
      createdBy: ctx.userId,
    })
    .returning();
  const cash = a.bankAccountId ? (`BANK:${a.bankAccountId}` as const) : ("CASH" as const);
  const advance = a.direction === "received" ? "CUSTOMER_ADVANCES" : "VENDOR_ADVANCES";
  await postJournal(tx, ctx, {
    date: a.paymentDate,
    memo: `${a.direction === "received" ? "Receipt" : "Payment"}${a.reference ? " ref " + a.reference : ""}`,
    sourceType: "payment",
    sourceId: p.id,
    lines:
      a.direction === "received"
        ? [{ account: cash, debit: amount }, { account: advance, credit: amount, partyId: a.partyId }]
        : [{ account: advance, debit: amount, partyId: a.partyId }, { account: cash, credit: amount }],
  });
  for (const al of a.allocations) await allocateTx(tx, ctx, { paymentId: p.id, invoiceId: al.invoiceId, amount: al.amount, date: a.paymentDate });
  await audit(tx, ctx, "payment.create", "payment", p.id, { after: { ...p, allocations: a.allocations } });
  return p;
}

/** Apply part of a payment's unapplied balance to an invoice. Locks both rows so concurrent allocations cannot overspend. */
export async function allocateTx(tx: Tx, ctx: Ctx, a: { paymentId: string; invoiceId: string; amount: string; date: string }) {
  const amount = round2(a.amount);
  if (amount.lte(0)) return;
  const [p] = await tx.select().from(t.payments).where(and(eq(t.payments.id, a.paymentId), eq(t.payments.orgId, ctx.orgId))).for("update");
  if (!p || p.status !== "active") throw badRequest("Payment not found or reversed");
  const inv = await loadInvoiceForUpdate(tx, ctx, a.invoiceId);
  if (inv.state !== "finalised") throw badRequest(`Invoice ${inv.number} is not finalised`);
  if ((p.direction === "received") !== (inv.type === "sales")) throw badRequest("Receipts apply to sales invoices; payments made apply to purchase invoices");
  if (p.partyId && p.partyId !== inv.partyId) throw badRequest(`Invoice ${inv.number} belongs to a different customer/vendor`);
  const outstanding = D(inv.grandTotal).minus(await settledFor(tx, inv.id));
  if (amount.gt(outstanding)) throw badRequest(`Allocation ₹${amount.toFixed(2)} exceeds the outstanding ₹${outstanding.toFixed(2)} on ${inv.number}`);
  const [used] = await tx
    .select({ s: sql<string>`coalesce(sum(${t.paymentAllocations.amount}),0)` })
    .from(t.paymentAllocations)
    .where(and(eq(t.paymentAllocations.paymentId, p.id), eq(t.paymentAllocations.status, "active")));
  if (D(used.s).plus(amount).gt(p.amount)) throw badRequest("Allocation exceeds the unapplied balance of this payment");
  if (!p.partyId) await tx.update(t.payments).set({ partyId: inv.partyId }).where(eq(t.payments.id, p.id));

  const [al] = await tx
    .insert(t.paymentAllocations)
    .values({ orgId: ctx.orgId, invoiceId: inv.id, paymentId: p.id, amount: toMoney(amount), allocatedOn: a.date, createdBy: ctx.userId })
    .returning();
  await postJournal(tx, ctx, {
    date: a.date,
    memo: `Apply ${p.direction === "received" ? "receipt" : "payment"} to ${inv.number}`,
    sourceType: "allocation",
    sourceId: al.id,
    lines:
      inv.type === "sales"
        ? [{ account: "CUSTOMER_ADVANCES", debit: amount, partyId: inv.partyId }, { account: "AR", credit: amount, partyId: inv.partyId, invoiceId: inv.id }]
        : [{ account: "AP", debit: amount, partyId: inv.partyId, invoiceId: inv.id }, { account: "VENDOR_ADVANCES", credit: amount, partyId: inv.partyId }],
  });
  const st = invoiceStatus({ state: "finalised", grandTotal: inv.grandTotal, settled: D(inv.grandTotal).minus(outstanding).plus(amount), dueDate: inv.dueDate });
  if (st.payment === "paid") {
    await notify(tx, ctx.orgId, { kind: "invoice_paid", severity: "success", title: `${inv.number} fully ${inv.type === "sales" ? "received" : "paid"}`, link: `/invoices/${inv.id}`, dedupeKey: `paid:${inv.id}:${al.id}` });
  }
  return al;
}

export async function recordPayment(ctx: Ctx, raw: PaymentInput, idempotencyKey?: string | null) {
  const p = parseOrThrow(paymentInput, raw);
  return ctx.db.transaction((tx) => createPaymentTx(tx, ctx, { ...p, idempotencyKey }));
}

export async function applyCredit(ctx: Ctx, paymentId: string, invoiceId: string, amount: string) {
  requirePerm(ctx, "payment.write");
  return ctx.db.transaction(async (tx) => {
    await assertPeriodOpen(tx, ctx.orgId, todayISO());
    const al = await allocateTx(tx, ctx, { paymentId, invoiceId, amount, date: todayISO() });
    await audit(tx, ctx, "payment.apply_credit", "payment", paymentId, { after: al });
    return al;
  });
}

/** Reverse a payment: allocations and journals are reversed, the records stay for the audit trail. */
export async function reversePaymentTx(tx: Tx, ctx: Ctx, paymentId: string, reason: string) {
  const [p] = await tx.select().from(t.payments).where(and(eq(t.payments.id, paymentId), eq(t.payments.orgId, ctx.orgId))).for("update");
  if (!p) throw notFound("Payment not found");
  if (p.status === "reversed") return;
  const today = todayISO();
  await assertPeriodOpen(tx, ctx.orgId, today);
  const allocs = await tx.select().from(t.paymentAllocations).where(and(eq(t.paymentAllocations.paymentId, p.id), eq(t.paymentAllocations.status, "active")));
  for (const al of allocs) {
    await tx.update(t.paymentAllocations).set({ status: "reversed", reversedAt: new Date() }).where(eq(t.paymentAllocations.id, al.id));
    await reverseJournalsFor(tx, ctx, "allocation", al.id, today, reason);
  }
  await reverseJournalsFor(tx, ctx, "payment", p.id, today, reason);
  await tx.update(t.payments).set({ status: "reversed", reversedAt: new Date() }).where(eq(t.payments.id, p.id));
  await audit(tx, ctx, "payment.reverse", "payment", p.id, { before: { status: "active", amount: p.amount }, after: { status: "reversed" }, reason });
}

export async function reversePayment(ctx: Ctx, paymentId: string, reason: string) {
  requirePerm(ctx, "payment.write");
  if (!reason?.trim()) throw badRequest("A reason is required");
  await ctx.db.transaction(async (tx) => {
    const [p] = await tx.select({ txn: t.payments.bankTransactionId }).from(t.payments).where(eq(t.payments.id, paymentId));
    if (p?.txn) throw conflict("This payment came from bank reconciliation. Unreconcile the bank transaction instead.");
    await reversePaymentTx(tx, ctx, paymentId, reason);
  });
}

// ------------------------------------------------------------------ credit notes
export async function createCreditNote(ctx: Ctx, invoiceId: string, input: { amount: string; reason: string; issueDate?: string }) {
  requirePerm(ctx, "invoice.finalise");
  if (!input.reason?.trim()) throw badRequest("A reason is required");
  return ctx.db.transaction(async (tx) => {
    const inv = await loadInvoiceForUpdate(tx, ctx, invoiceId);
    if (inv.state !== "finalised") throw conflict("Credit notes can only be issued against finalised invoices");
    const date = input.issueDate ?? todayISO();
    await assertPeriodOpen(tx, ctx.orgId, date);
    const total = round2(input.amount);
    const outstanding = D(inv.grandTotal).minus(await settledFor(tx, inv.id));
    if (total.lte(0)) throw badRequest("Amount must be greater than zero");
    if (total.gt(outstanding)) throw badRequest(`Credit note cannot exceed the outstanding ₹${outstanding.toFixed(2)}. For paid invoices, refund through a payment.`);
    // Tax is reversed in the same proportion as the original invoice.
    const ratio = D(inv.grandTotal).isZero() ? D(0) : total.div(inv.grandTotal);
    const tax = round2(D(inv.taxTotal).times(ratio));
    const taxable = total.minus(tax);
    const comp = (v: string) => round2(D(v).times(ratio));
    let cgst = comp(inv.cgstTotal), sgst = comp(inv.sgstTotal), utgst = comp(inv.utgstTotal), igst = comp(inv.igstTotal);
    const drift = tax.minus(cgst.plus(sgst).plus(utgst).plus(igst));
    if (!drift.isZero()) { if (!igst.isZero()) igst = igst.plus(drift); else cgst = cgst.plus(drift); }

    let number: string;
    if (inv.type === "sales") {
      const [p] = await tx
        .update(t.businessProfiles)
        .set({ nextCreditNoteSeq: sql`${t.businessProfiles.nextCreditNoteSeq} + 1` })
        .where(eq(t.businessProfiles.orgId, ctx.orgId))
        .returning({ prefix: t.businessProfiles.creditNotePrefix, seq: t.businessProfiles.nextCreditNoteSeq });
      number = `${p.prefix}${String(p.seq - 1).padStart(4, "0")}`;
    } else {
      number = `VCN-${inv.number}-${Date.now().toString(36).toUpperCase()}`;
    }
    const [cn] = await tx
      .insert(t.creditNotes)
      .values({ orgId: ctx.orgId, invoiceId, number, issueDate: date, reason: input.reason, taxableAmount: toMoney(taxable), taxAmount: toMoney(tax), cgst: toMoney(cgst), sgst: toMoney(sgst), utgst: toMoney(utgst), igst: toMoney(igst), total: toMoney(total), createdBy: ctx.userId })
      .returning();
    await tx.insert(t.paymentAllocations).values({ orgId: ctx.orgId, invoiceId, creditNoteId: cn.id, amount: toMoney(total), allocatedOn: date, createdBy: ctx.userId });
    await postJournal(tx, ctx, {
      date,
      memo: `Credit note ${number} against ${inv.number}`,
      sourceType: "credit_note",
      sourceId: cn.id,
      lines:
        inv.type === "sales"
          ? [{ account: "SALES_RETURNS", debit: taxable }, { account: "GST_OUTPUT", debit: tax }, { account: "AR", credit: total, partyId: inv.partyId, invoiceId }]
          : [{ account: "AP", debit: total, partyId: inv.partyId, invoiceId }, { account: "PURCHASE_RETURNS", credit: taxable }, { account: "GST_INPUT", credit: tax }],
    });
    await audit(tx, ctx, "credit_note.create", "invoice", invoiceId, { after: cn, reason: input.reason });
    return cn;
  });
}

// ------------------------------------------------------------------ queries
export interface InvoiceFilters {
  type?: "sales" | "purchase";
  status?: string; // draft|pending|partially_paid|paid|overdue|cancelled|disputed|open
  partyId?: string;
  from?: string;
  to?: string;
  q?: string;
  sort?: string;
  dir?: "asc" | "desc";
  page?: number;
  pageSize?: number;
}

export const paymentStatusSql = sql<string>`case
  when ${t.invoices.state} = 'draft' then 'draft'
  when ${t.invoices.state} = 'cancelled' then 'cancelled'
  when ${settledExpr} <= 0 and ${t.invoices.grandTotal} > 0 then 'pending'
  when ${settledExpr} < ${t.invoices.grandTotal} then 'partially_paid'
  else 'paid' end`;

export async function listInvoices(db: Executor, orgId: string, f: InvoiceFilters = {}) {
  const today = todayISO();
  const conds: SQL[] = [eq(t.invoices.orgId, orgId)];
  if (f.type) conds.push(eq(t.invoices.type, f.type));
  if (f.partyId) conds.push(eq(t.invoices.partyId, f.partyId));
  if (f.from) conds.push(sql`${t.invoices.issueDate} >= ${f.from}`);
  if (f.to) conds.push(sql`${t.invoices.issueDate} <= ${f.to}`);
  if (f.q) {
    const q = `%${f.q.trim()}%`;
    conds.push(sql`(${t.invoices.number} ilike ${q} or ${t.parties.name} ilike ${q} or ${t.parties.gstin} ilike ${q} or ${t.invoices.grandTotal}::text like ${q.replace(/,/g, "")})`);
  }
  const overdueCond = sql`${t.invoices.state} = 'finalised' and ${t.invoices.dueDate} < ${today} and ${settledExpr} < ${t.invoices.grandTotal}`;
  switch (f.status) {
    case "overdue": conds.push(overdueCond); break;
    case "disputed": conds.push(sql`${t.invoices.disputed} and ${t.invoices.state} = 'finalised'`); break;
    case "open": conds.push(sql`${t.invoices.state} = 'finalised' and ${settledExpr} < ${t.invoices.grandTotal}`); break;
    case "draft": case "pending": case "partially_paid": case "paid": case "cancelled": conds.push(sql`${paymentStatusSql} = ${f.status}`); break;
  }
  const sortCols: Record<string, SQL> = {
    number: sql`${t.invoices.numberNormalised}`,
    party: sql`${t.parties.name}`,
    issueDate: sql`${t.invoices.issueDate}`,
    dueDate: sql`${t.invoices.dueDate}`,
    total: sql`${t.invoices.grandTotal}`,
    outstanding: sql`(${t.invoices.grandTotal} - ${settledExpr})`,
    created: sql`${t.invoices.createdAt}`,
  };
  const order = sortCols[f.sort ?? ""] ?? sql`${t.invoices.issueDate}`;
  const pageSize = Math.min(Math.max(f.pageSize ?? 25, 1), 500);
  const page = Math.max(f.page ?? 1, 1);
  const where = and(...conds);

  const rows = await db
    .select({
      id: t.invoices.id,
      type: t.invoices.type,
      state: t.invoices.state,
      number: t.invoices.number,
      partyId: t.invoices.partyId,
      partyName: t.parties.name,
      issueDate: t.invoices.issueDate,
      dueDate: t.invoices.dueDate,
      currency: t.invoices.currency,
      taxableTotal: t.invoices.taxableTotal,
      taxTotal: t.invoices.taxTotal,
      grandTotal: t.invoices.grandTotal,
      disputed: t.invoices.disputed,
      source: t.invoices.source,
      settled: settledExpr,
    })
    .from(t.invoices)
    .innerJoin(t.parties, eq(t.parties.id, t.invoices.partyId))
    .where(where)
    .orderBy(f.dir === "asc" ? sql`${order} asc` : sql`${order} desc`, desc(t.invoices.createdAt))
    .limit(pageSize)
    .offset((page - 1) * pageSize);
  const [{ count }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(t.invoices)
    .innerJoin(t.parties, eq(t.parties.id, t.invoices.partyId))
    .where(where);
  return {
    total: count,
    page,
    pageSize,
    rows: rows.map((r) => ({ ...r, settled: toMoney(r.settled), ...invoiceStatus({ ...r, today }) })),
  };
}

export async function getInvoice(ctx: Ctx, id: string) {
  const db = ctx.db;
  const [invoice] = await db.select().from(t.invoices).where(and(eq(t.invoices.id, id), eq(t.invoices.orgId, ctx.orgId)));
  if (!invoice) throw notFound("Invoice not found");
  const [party] = await db.select().from(t.parties).where(eq(t.parties.id, invoice.partyId));
  const items = await db.select().from(t.invoiceItems).where(eq(t.invoiceItems.invoiceId, id)).orderBy(asc(t.invoiceItems.position));
  const taxDetails = await db.select().from(t.invoiceTaxDetails).where(eq(t.invoiceTaxDetails.invoiceId, id));
  const allocations = await db
    .select({
      id: t.paymentAllocations.id,
      amount: t.paymentAllocations.amount,
      allocatedOn: t.paymentAllocations.allocatedOn,
      status: t.paymentAllocations.status,
      paymentId: t.paymentAllocations.paymentId,
      creditNoteId: t.paymentAllocations.creditNoteId,
      method: t.payments.method,
      reference: t.payments.reference,
      paymentDate: t.payments.paymentDate,
      bankTransactionId: t.payments.bankTransactionId,
      creditNoteNumber: t.creditNotes.number,
    })
    .from(t.paymentAllocations)
    .leftJoin(t.payments, eq(t.payments.id, t.paymentAllocations.paymentId))
    .leftJoin(t.creditNotes, eq(t.creditNotes.id, t.paymentAllocations.creditNoteId))
    .where(eq(t.paymentAllocations.invoiceId, id))
    .orderBy(asc(t.paymentAllocations.createdAt));
  const documents = await db.select().from(t.invoiceDocuments).where(eq(t.invoiceDocuments.invoiceId, id));
  const revisions = await db.select({ id: t.invoiceRevisions.id, revision: t.invoiceRevisions.revision, reason: t.invoiceRevisions.reason, createdAt: t.invoiceRevisions.createdAt }).from(t.invoiceRevisions).where(eq(t.invoiceRevisions.invoiceId, id)).orderBy(desc(t.invoiceRevisions.revision));
  const creditNotes = await db.select().from(t.creditNotes).where(eq(t.creditNotes.invoiceId, id));
  const settled = sum(allocations.filter((a) => a.status === "active").map((a) => a.amount));
  const status = invoiceStatus({ state: invoice.state, grandTotal: invoice.grandTotal, settled, dueDate: invoice.dueDate, disputed: invoice.disputed });
  const paid = sum(allocations.filter((a) => a.status === "active" && a.paymentId).map((a) => a.amount));
  const credited = sum(allocations.filter((a) => a.status === "active" && a.creditNoteId).map((a) => a.amount));
  return { invoice, party, items, taxDetails, allocations, documents, revisions, creditNotes, status, amountPaid: toMoney(paid), amountCredited: toMoney(credited) };
}

/** Customer/vendor unapplied credits (overpayments and advances). */
export async function unappliedPayments(db: Executor, orgId: string, partyId?: string) {
  const alloc = sql<string>`(select coalesce(sum(a.amount),0) from payment_allocations a where a.payment_id = "payments"."id" and a.status='active')`;
  const rows = await db
    .select({ id: t.payments.id, direction: t.payments.direction, partyId: t.payments.partyId, partyName: t.parties.name, paymentDate: t.payments.paymentDate, amount: t.payments.amount, reference: t.payments.reference, allocated: alloc })
    .from(t.payments)
    .leftJoin(t.parties, eq(t.parties.id, t.payments.partyId))
    .where(and(eq(t.payments.orgId, orgId), eq(t.payments.status, "active"), partyId ? eq(t.payments.partyId, partyId) : undefined, sql`${t.payments.amount} > ${alloc}`));
  return rows.map((r) => ({ ...r, unapplied: toMoney(D(r.amount).minus(r.allocated)) }));
}

export { Decimal };
