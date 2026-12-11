import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import * as t from "@/db/schema";
import { D, toMoney } from "@/lib/money";
import { todayISO } from "@/lib/status";
import { normaliseInvoiceNumber, normaliseName, sha256 } from "@/lib/text";
import { stateFromGstin } from "@/lib/tax";
import type { InvoiceInput } from "@/lib/schemas";
import { advisoryLock, audit, badRequest, conflict, isUniqueViolation, notFound, notify, requirePerm, type Ctx } from "./core";
import { ALLOWED_INVOICE_TYPES, sniffFile, storage } from "./storage";
import { extractText, readTable } from "./extract/text";
import { extractInvoiceFromText, extractInvoicesFromTable, type ExtractedInvoice } from "./extract/invoice";
import { aiExtractInvoice, aiExtractionEnabled } from "./extract/ai";
import { saveInvoice } from "./invoices";

export interface UploadResult {
  fileName: string;
  outcome: "pending_review" | "duplicate" | "failed";
  uploadId?: string;
  message: string;
  existingInvoiceId?: string;
  candidates?: (ExtractedInvoice & { duplicateOf?: DupCheck })[];
}
type DupCheck = { kind: "duplicate" | "conflict"; invoiceId: string; number: string; differences: string[] } | null;

/** Step 1: receive files, detect exact-file duplicates, extract, and stage for review. Nothing financial is written here. */
export async function receiveInvoiceUploads(ctx: Ctx, files: { name: string; data: Buffer }[]): Promise<UploadResult[]> {
  requirePerm(ctx, "invoice.write");
  const [profile] = await ctx.db.select().from(t.businessProfiles).where(eq(t.businessProfiles.orgId, ctx.orgId));
  const org = { gstin: profile?.gstin, companyName: profile?.companyName ?? "" };
  const results: UploadResult[] = [];

  for (const f of files) {
    const name = f.name.replace(/[^\w.\- ()]/g, "_").slice(0, 200);
    let ext: string, mime: string;
    try {
      ({ ext, mime } = sniffFile(name, f.data, ALLOWED_INVOICE_TYPES));
    } catch (e) {
      await ctx.db.insert(t.uploadHistory).values({ orgId: ctx.orgId, kind: "invoice", fileName: name, sha256: sha256(f.data), outcome: "failed", message: (e as Error).message, uploadedBy: ctx.userId });
      results.push({ fileName: name, outcome: "failed", message: (e as Error).message });
      continue;
    }
    const hash = sha256(f.data);

    // Layer 1: identical file already turned into an invoice
    const [doc] = await ctx.db.select({ invoiceId: t.invoiceDocuments.invoiceId }).from(t.invoiceDocuments).where(and(eq(t.invoiceDocuments.orgId, ctx.orgId), eq(t.invoiceDocuments.sha256, hash)));
    if (doc?.invoiceId) {
      await ctx.db.insert(t.uploadHistory).values({ orgId: ctx.orgId, kind: "invoice", fileName: name, sha256: hash, mimeType: mime, sizeBytes: f.data.length, outcome: "duplicate", message: "Identical file already uploaded", relatedInvoiceId: doc.invoiceId, uploadedBy: ctx.userId });
      await notify(ctx.db, ctx.orgId, { kind: "duplicate_upload", severity: "warning", title: `Duplicate skipped: ${name}`, body: "This exact file was uploaded before. Nothing was changed.", link: `/invoices/${doc.invoiceId}` });
      results.push({ fileName: name, outcome: "duplicate", message: "This exact file was already uploaded. The existing invoice was not changed.", existingInvoiceId: doc.invoiceId });
      continue;
    }
    // Idempotent re-send of a file still waiting for review
    const [pending] = await ctx.db.select().from(t.uploadHistory).where(and(eq(t.uploadHistory.orgId, ctx.orgId), eq(t.uploadHistory.sha256, hash), eq(t.uploadHistory.kind, "invoice"), eq(t.uploadHistory.outcome, "pending_review"))).orderBy(desc(t.uploadHistory.createdAt)).limit(1);
    if (pending) {
      results.push({ fileName: name, outcome: "pending_review", uploadId: pending.id, message: "Already waiting for review", candidates: await withDupChecks(ctx, (pending.extracted as { candidates: ExtractedInvoice[] }).candidates) });
      continue;
    }

    try {
      let candidates: ExtractedInvoice[];
      if (ext === "csv" || ext === "xlsx") {
        candidates = extractInvoicesFromTable(await readTable(f.data, ext), org);
      } else {
        const txt = await extractText(f.data, ext);
        let c = extractInvoiceFromText(txt.lines, txt.method, org);
        const weak = !c.fields.invoiceNumber.value || !c.fields.totalAmount.value || txt.method === "none";
        if (weak && aiExtractionEnabled()) {
          const ai = await aiExtractInvoice(f.data, mime).catch(() => null);
          if (ai?.fields) c = { ...c, fields: { ...c.fields, ...Object.fromEntries(Object.entries(ai.fields).filter(([, v]) => v.value)) }, lines: ai.lines?.length ? ai.lines : c.lines, method: "ai" };
        }
        if (txt.method === "none" && !c.fields.totalAmount.value) {
          c.warnings.unshift(
            ext === "pdf"
              ? "No text layer found (scanned PDF). Enter the details manually, or configure ANTHROPIC_API_KEY for AI extraction."
              : "Image text could not be read. Enable OCR (OCR_ENGINE=tesseract) or AI extraction, or enter the details manually.",
          );
        }
        candidates = [c];
      }
      const key = await storage().put(ctx.orgId, f.data, ext);
      const [h] = await ctx.db
        .insert(t.uploadHistory)
        .values({ orgId: ctx.orgId, kind: "invoice", fileName: name, sha256: hash, mimeType: mime, sizeBytes: f.data.length, storageKey: key, outcome: "pending_review", extracted: { candidates, confirmed: [] }, uploadedBy: ctx.userId })
        .returning();
      results.push({ fileName: name, outcome: "pending_review", uploadId: h.id, message: `${candidates.length} invoice${candidates.length > 1 ? "s" : ""} found. Review before saving.`, candidates: await withDupChecks(ctx, candidates) });
    } catch (e) {
      await ctx.db.insert(t.uploadHistory).values({ orgId: ctx.orgId, kind: "invoice", fileName: name, sha256: hash, outcome: "failed", message: (e as Error).message, uploadedBy: ctx.userId });
      await notify(ctx.db, ctx.orgId, { kind: "processing_failed", severity: "error", title: `Could not process ${name}`, body: (e as Error).message, link: "/invoices?tab=upload" });
      results.push({ fileName: name, outcome: "failed", message: (e as Error).message });
    }
  }
  return results;
}

async function findParty(db: Tx | Ctx["db"], orgId: string, name: string | null, gstin: string | null) {
  if (gstin) {
    const [p] = await db.select().from(t.parties).where(and(eq(t.parties.orgId, orgId), eq(t.parties.gstin, gstin)));
    if (p) return p;
  }
  if (name) {
    const [p] = await db.select().from(t.parties).where(and(eq(t.parties.orgId, orgId), eq(t.parties.nameNormalised, normaliseName(name))));
    if (p) return p;
  }
  return null;
}

/** Layers 3–4: same invoice identity (number + party + type), compared on date, currency and amount. */
async function identityCheck(db: Tx | Ctx["db"], orgId: string, type: "sales" | "purchase", number: string, partyId: string | null, issueDate: string | null, total: string | null, currency: string | null): Promise<DupCheck> {
  const conds = [eq(t.invoices.orgId, orgId), eq(t.invoices.type, type), eq(t.invoices.numberNormalised, normaliseInvoiceNumber(number))];
  if (type === "purchase") {
    if (!partyId) return null;
    conds.push(eq(t.invoices.partyId, partyId));
  }
  const [ex] = await db.select().from(t.invoices).where(and(...conds));
  if (!ex) return null;
  const differences: string[] = [];
  if (issueDate && ex.issueDate !== issueDate) differences.push(`date ${ex.issueDate} → ${issueDate}`);
  if (total && !D(ex.grandTotal).minus(total).abs().lte(1)) differences.push(`total ₹${ex.grandTotal} → ₹${toMoney(total)}`);
  if (currency && ex.currency !== currency) differences.push(`currency ${ex.currency} → ${currency}`);
  return { kind: differences.length ? "conflict" : "duplicate", invoiceId: ex.id, number: ex.number, differences };
}

async function withDupChecks(ctx: Ctx, cands: ExtractedInvoice[]) {
  return Promise.all(
    cands.map(async (c) => {
      const num = c.fields.invoiceNumber.value;
      if (!num || !c.suggestedType) return { ...c, duplicateOf: null };
      const partyName = c.suggestedType === "sales" ? c.fields.customerName.value : c.fields.supplierName.value;
      const partyGstin = c.suggestedType === "sales" ? c.fields.customerGstin.value : c.fields.supplierGstin.value;
      const party = await findParty(ctx.db, ctx.orgId, partyName, partyGstin);
      return { ...c, duplicateOf: await identityCheck(ctx.db, ctx.orgId, c.suggestedType, num, party?.id ?? null, c.fields.invoiceDate.value, c.fields.totalAmount.value, c.fields.currency.value) };
    }),
  );
}

export interface ConfirmInput {
  candidateIndex: number;
  party: { name: string; gstin?: string | null; state?: string | null; address?: string | null; email?: string | null };
  invoice: Omit<InvoiceInput, "partyId" | "newParty">;
}

/** Step 2: user-reviewed data becomes a finalised invoice — only after every duplicate layer passes, atomically. */
export async function confirmInvoiceUpload(ctx: Ctx, uploadId: string, input: ConfirmInput) {
  requirePerm(ctx, "invoice.finalise");
  return ctx.db.transaction(async (tx) => {
    const [h] = await tx.select().from(t.uploadHistory).where(and(eq(t.uploadHistory.id, uploadId), eq(t.uploadHistory.orgId, ctx.orgId))).for("update");
    if (!h) throw notFound("Upload not found");
    await advisoryLock(tx, `invoice-upload:${ctx.orgId}:${h.sha256}`);
    const state = h.extracted as { candidates: ExtractedInvoice[]; confirmed: { index: number; invoiceId: string }[] };
    const done = state.confirmed.find((c) => c.index === input.candidateIndex);
    if (done) return { outcome: "duplicate" as const, invoiceId: done.invoiceId, message: "Already saved" };
    if (h.outcome !== "pending_review") throw conflict(`This upload is already ${h.outcome}`);
    if (!input.invoice.number) throw badRequest("Invoice number is required");
    await advisoryLock(tx, `invoice-identity:${ctx.orgId}:${input.invoice.type}:${normaliseInvoiceNumber(input.invoice.number)}`);

    const gstin = input.party.gstin?.trim().toUpperCase() || null;
    const existingParty = await findParty(tx, ctx.orgId, input.party.name, gstin);
    const dup = await identityCheck(tx, ctx.orgId, input.invoice.type, input.invoice.number, existingParty?.id ?? null, input.invoice.issueDate, null, input.invoice.currency ?? "INR");
    const finishAs = async (outcome: "duplicate" | "conflict", invoiceId: string, message: string) => {
      const remaining = state.candidates.length - state.confirmed.length - 1;
      await tx.update(t.uploadHistory).set({ outcome: remaining > 0 ? "pending_review" : outcome, message, relatedInvoiceId: invoiceId, extracted: { ...state, confirmed: [...state.confirmed, { index: input.candidateIndex, invoiceId, skipped: outcome }] } }).where(eq(t.uploadHistory.id, h.id));
      await notify(tx, ctx.orgId, { kind: "duplicate_upload", severity: "warning", title: outcome === "duplicate" ? `Duplicate invoice skipped: ${input.invoice.number}` : `Possible conflict: ${input.invoice.number}`, body: message, link: `/invoices/${invoiceId}` });
      return { outcome, invoiceId, message };
    };

    if (dup) {
      // compare the totals the engine would produce against the stored invoice
      const [ex] = await tx.select().from(t.invoices).where(eq(t.invoices.id, dup.invoiceId));
      const preview = await previewTotal(ctx, tx, input, existingParty?.id ?? null);
      const diffs = [...dup.differences];
      if (preview && !D(ex.grandTotal).minus(preview).abs().lte(1)) diffs.push(`total ₹${ex.grandTotal} → ₹${preview}`);
      if (!diffs.length) return finishAs("duplicate", ex.id, `Invoice ${ex.number} already exists. The original invoice, payments, GST and ledger entries were kept unchanged.`);
      return finishAs("conflict", ex.id, `Invoice ${ex.number} already exists with different values (${diffs.join("; ")}). Nothing was overwritten. Review manually.`);
    }

    const kind = input.invoice.type === "sales" ? "customer" : "vendor";
    try {
      const invoiceId = await saveInvoice(
        ctx,
        {
          ...input.invoice,
          partyId: existingParty?.id ?? null,
          newParty: existingParty ? null : { kind, name: input.party.name, gstin, state: input.party.state || stateFromGstin(gstin) || "", billingAddress: input.party.address ?? "", email: input.party.email ?? null },
        },
        { finalise: true, source: "uploaded" },
        tx,
      );
      await tx.insert(t.invoiceDocuments).values({ orgId: ctx.orgId, invoiceId, fileName: h.fileName, mimeType: h.mimeType ?? "application/octet-stream", sizeBytes: h.sizeBytes ?? 0, sha256: h.sha256, storageKey: h.storageKey!, uploadedBy: ctx.userId });
      const confirmed = [...state.confirmed, { index: input.candidateIndex, invoiceId }];
      await tx.update(t.uploadHistory).set({ outcome: confirmed.length >= state.candidates.length ? "success" : "pending_review", message: `Saved ${confirmed.length} of ${state.candidates.length}`, relatedInvoiceId: invoiceId, extracted: { ...state, confirmed } }).where(eq(t.uploadHistory.id, h.id));
      await audit(tx, ctx, "invoice.upload_confirm", "invoice", invoiceId, { after: { uploadId, fileName: h.fileName } });
      return { outcome: "success" as const, invoiceId, message: "Invoice saved" };
    } catch (e) {
      if (isUniqueViolation(e) || (e as { code?: string }).code === "conflict") {
        throw conflict(`Invoice ${input.invoice.number} already exists. Nothing was overwritten.`);
      }
      throw e;
    }
  });
}

async function previewTotal(ctx: Ctx, tx: Tx, input: ConfirmInput, partyId: string | null) {
  // Run the full save inside a savepoint and roll it back: gives the exact engine total without writing anything.
  let total: string | null = null;
  try {
    await tx.transaction(async (sp) => {
      const id = await saveInvoice(ctx, { ...input.invoice, number: `__preview_${Date.now()}`, partyId, newParty: partyId ? null : { kind: input.invoice.type === "sales" ? "customer" : "vendor", name: input.party.name } }, {}, sp);
      const [r] = await sp.select({ g: t.invoices.grandTotal }).from(t.invoices).where(eq(t.invoices.id, id));
      total = r.g;
      throw new RollbackSignal();
    });
  } catch (e) {
    if (!(e instanceof RollbackSignal)) return null;
  }
  return total;
}
class RollbackSignal extends Error {}

export async function discardUpload(ctx: Ctx, uploadId: string) {
  requirePerm(ctx, "invoice.write");
  const [row] = await ctx.db.update(t.uploadHistory).set({ outcome: "discarded" }).where(and(eq(t.uploadHistory.id, uploadId), eq(t.uploadHistory.orgId, ctx.orgId), eq(t.uploadHistory.outcome, "pending_review"))).returning({ id: t.uploadHistory.id });
  if (!row) throw notFound("Upload not found or not pending");
}

export async function uploadHistoryList(ctx: Ctx, kind: "invoice" | "statement") {
  return ctx.db
    .select({ id: t.uploadHistory.id, fileName: t.uploadHistory.fileName, outcome: t.uploadHistory.outcome, message: t.uploadHistory.message, relatedInvoiceId: t.uploadHistory.relatedInvoiceId, relatedStatementId: t.uploadHistory.relatedStatementId, createdAt: t.uploadHistory.createdAt, extracted: t.uploadHistory.extracted, invoiceType: t.invoices.type })
    .from(t.uploadHistory)
    .leftJoin(t.invoices, eq(t.invoices.id, t.uploadHistory.relatedInvoiceId))
    .where(and(eq(t.uploadHistory.orgId, ctx.orgId), eq(t.uploadHistory.kind, kind), inArray(t.uploadHistory.outcome, ["pending_review", "success", "duplicate", "conflict", "failed"])))
    .orderBy(desc(t.uploadHistory.createdAt))
    .limit(100);
}

export { todayISO };

export interface BillForTxnInput {
  uploadId?: string | null; // a bill file uploaded through receiveInvoiceUploads, attached to the new bill
  vendorName: string;
  vendorGstin?: string | null;
  number: string;
  issueDate: string;
  amount: string; // the bill total including GST
  taxRateId: string;
  description?: string | null;
}

/**
 * A payment went out with no bill in the books: record the vendor's bill and match the payment to it, in one step.
 * The amount is treated as GST-inclusive, so the bill total equals what was paid.
 */
export async function addBillForTransaction(ctx: Ctx, txnId: string, input: BillForTxnInput) {
  requirePerm(ctx, "invoice.finalise");
  requirePerm(ctx, "reconcile");
  const name = input.vendorName.trim();
  const number = input.number.trim();
  if (!name) throw badRequest("Enter the vendor's name");
  if (!number) throw badRequest("Enter the bill number");
  const amount = D(input.amount || 0);
  if (amount.lte(0)) throw badRequest("Enter the bill amount");
  const { reconcileWithInvoices } = await import("./recon");

  return ctx.db.transaction(async (tx) => {
    const [txn] = await tx.select().from(t.bankTransactions).where(and(eq(t.bankTransactions.id, txnId), eq(t.bankTransactions.orgId, ctx.orgId)));
    if (!txn) throw notFound("Transaction not found");
    if (txn.direction !== "debit") throw badRequest("Bills can only be added to payments made");
    if (txn.reconStatus === "excluded") throw badRequest("This payment is marked not business. Undo that first.");

    await advisoryLock(tx, `invoice-identity:${ctx.orgId}:purchase:${normaliseInvoiceNumber(number)}`);
    const gstin = input.vendorGstin?.trim().toUpperCase() || null;
    const party = await findParty(tx, ctx.orgId, name, gstin);
    const dup = await identityCheck(tx, ctx.orgId, "purchase", number, party?.id ?? null, input.issueDate, null, "INR");
    if (dup) throw conflict(`Bill ${dup.number} from this vendor is already recorded. Match the payment to it from "Match bills" instead.`);

    let upload: typeof t.uploadHistory.$inferSelect | undefined;
    if (input.uploadId) {
      [upload] = await tx.select().from(t.uploadHistory).where(and(eq(t.uploadHistory.id, input.uploadId), eq(t.uploadHistory.orgId, ctx.orgId))).for("update");
      if (!upload || upload.outcome !== "pending_review" || !upload.storageKey) throw badRequest("The uploaded bill file was not found. Upload it again.");
    }

    const invoiceId = await saveInvoice(
      ctx,
      {
        type: "purchase",
        number,
        partyId: party?.id ?? null,
        newParty: party ? null : { kind: "vendor", name, gstin, state: stateFromGstin(gstin) || "", billingAddress: "", email: null },
        issueDate: input.issueDate,
        dueDate: input.issueDate,
        pricingMode: "inclusive",
        lines: [{ name: input.description?.trim() || `Bill from ${name}`, quantity: "1", unitPrice: amount.toFixed(2), taxRateId: input.taxRateId }],
      },
      { finalise: true, source: upload ? "uploaded" : "created" },
      tx,
    );
    const [inv] = await tx.select({ grandTotal: t.invoices.grandTotal, partyId: t.invoices.partyId }).from(t.invoices).where(eq(t.invoices.id, invoiceId));

    if (upload) {
      await tx.insert(t.invoiceDocuments).values({ orgId: ctx.orgId, invoiceId, fileName: upload.fileName, mimeType: upload.mimeType ?? "application/octet-stream", sizeBytes: upload.sizeBytes ?? 0, sha256: upload.sha256, storageKey: upload.storageKey!, uploadedBy: ctx.userId });
      await tx.update(t.uploadHistory).set({ outcome: "success", message: "Saved as a bill for a bank payment", relatedInvoiceId: invoiceId }).where(eq(t.uploadHistory.id, upload.id));
    }

    // Match only what is still open on the bank line; a bill larger than the payment stays partly unpaid.
    const [{ done }] = await tx.select({ done: sql<string>`coalesce(sum(${t.reconciliationRecords.amount}),0)` }).from(t.reconciliationRecords).where(and(eq(t.reconciliationRecords.bankTransactionId, txnId), eq(t.reconciliationRecords.status, "active")));
    const open = D(txn.amount).minus(done);
    const allocate = D(inv.grandTotal).lt(open) ? D(inv.grandTotal) : open;
    await reconcileWithInvoices(ctx, txnId, { allocations: [{ invoiceId, amount: toMoney(allocate) }], partyId: inv.partyId, advanceAmount: "0", method: "manual" }, tx);
    await audit(tx, ctx, "bank.bill_added", "bank_transaction", txnId, { after: { invoiceId, number, amount: toMoney(amount), uploadId: upload?.id ?? null } });
    return { invoiceId, matched: toMoney(allocate) };
  });
}
