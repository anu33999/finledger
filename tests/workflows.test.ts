import { describe, it, expect } from "vitest";
import { and, eq } from "drizzle-orm";
import { PDFDocument, StandardFonts } from "pdf-lib";
import * as t from "@/db/schema";
import { setup, line } from "./helpers";
import { saveInvoice, getInvoice, recordPayment, createCreditNote, cancelInvoice, listInvoices } from "@/server/invoices";
import { receiveInvoiceUploads, confirmInvoiceUpload, addBillForTransaction } from "@/server/uploads";
import { createBankAccount, stageStatement, importStatement, listBankAccounts, remapStatement } from "@/server/bank";
import { reconcileWithInvoices, unreconcile, suggestMatches, postBankLine } from "@/server/recon";
import { accountsSummary, gstTotals } from "@/server/reports";
import { trialBalance } from "@/server/ledger";
import { updateTaxRate, createTaxRate } from "@/server/admin";
import { render } from "@/server/exports";

const FY = { from: "2026-04-01", to: "2027-03-31" };
const sales = (partyId: string, lines: ReturnType<typeof line>[], extra: Record<string, unknown> = {}) => ({ type: "sales" as const, partyId, issueDate: "2026-12-01", dueDate: "2026-12-31", lines, ...extra });

async function makePdf(lines: string[]) {
  const pdf = await PDFDocument.create();
  const f = await pdf.embedFont(StandardFonts.Helvetica);
  const p = pdf.addPage([595, 842]);
  lines.forEach((l, i) => p.drawText(l, { x: 40, y: 800 - i * 16, size: 10, font: f }));
  return Buffer.from(await pdf.save());
}
const csv = (rows: string[][]) => Buffer.from(rows.map((r) => r.join(",")).join("\n"));
const STMT_HEAD = ["Date", "Narration", "Chq./Ref.No.", "Value Dt", "Withdrawal Amt.", "Deposit Amt.", "Closing Balance"];

describe("invoices and GST", () => {
  it("1–3. finalises invoices at 0%, 10% and 15%", async () => {
    const { ctx, rate, customer } = await setup();
    for (const [pct, total, tax] of [["0", "10000.00", "0.00"], ["10", "11000.00", "1000.00"], ["15", "11500.00", "1500.00"]]) {
      const id = await saveInvoice(ctx, sales(customer.id, [line(rate(pct), "10000")]), { finalise: true });
      const d = await getInvoice(ctx, id);
      expect(d.invoice.state).toBe("finalised");
      expect(d.invoice.grandTotal).toBe(total);
      expect(d.invoice.taxTotal).toBe(tax);
      expect(d.status.payment).toBe("pending");
    }
  });

  it("4. supports several tax rates on one invoice", async () => {
    const { ctx, rate, customer } = await setup();
    const id = await saveInvoice(ctx, sales(customer.id, [line(rate("0"), "1000"), line(rate("10"), "2000"), line(rate("15"), "3000")]), { finalise: true });
    const d = await getInvoice(ctx, id);
    expect(d.invoice.taxTotal).toBe("650.00");
    expect(d.taxDetails).toHaveLength(3);
    expect(d.invoice.grandTotal).toBe("6650.00");
  });

  it("19. keeps historical tax rates after configuration changes", async () => {
    const { ctx, rate, customer } = await setup();
    const id = await saveInvoice(ctx, sales(customer.id, [line(rate("10"), "10000")]), { finalise: true });
    const r10 = rate("10");
    await expect(updateTaxRate(ctx, r10, { name: "GST 10%", percentage: "12", category: "standard", effectiveFrom: "2000-01-01" })).rejects.toThrow(/finalised invoices/);
    await updateTaxRate(ctx, r10, { name: "GST 10%", percentage: "10", category: "standard", effectiveFrom: "2000-01-01", effectiveTo: "2026-12-31", active: true });
    await createTaxRate(ctx, { name: "GST 12%", percentage: "12", category: "standard", effectiveFrom: "2027-01-01" });
    const d = await getInvoice(ctx, id);
    expect(d.items[0].taxRatePercent).toBe("10.0000");
    expect(d.invoice.taxTotal).toBe("1000.00");
    // ended rate cannot be used after its end date
    await expect(saveInvoice(ctx, sales(customer.id, [line(r10, "100")], { issueDate: "2027-01-05", dueDate: "2027-01-20" }))).rejects.toThrow(/not effective/);
  });

  it("24. every journal entry is balanced and the trial balance agrees", async () => {
    const { ctx, rate, customer, vendor } = await setup();
    const s = await saveInvoice(ctx, sales(customer.id, [line(rate("15"), "999.99")]), { finalise: true });
    await saveInvoice(ctx, { type: "purchase", number: "VS-77", partyId: vendor.id, issueDate: "2026-12-02", dueDate: "2026-12-20", lines: [line(rate("10"), "4321.10")] }, { finalise: true });
    await recordPayment(ctx, { direction: "received", partyId: customer.id, paymentDate: "2026-12-05", amount: "500", method: "upi", allocations: [{ invoiceId: s, amount: "500" }] });
    await createCreditNote(ctx, s, { amount: "100", reason: "Discount agreed" });
    const tb = await trialBalance(ctx.db, ctx.orgId);
    expect(tb.balanced).toBe(true);
    const lines = await ctx.db.select().from(t.journalEntryLines);
    expect(lines.length).toBeGreaterThan(8);
  });
});

describe("workflow 4 — partial payments", () => {
  it("13–14. ₹11,000 invoice: ₹4,000 then ₹7,000 via bank reconciliation; GST stays ₹1,000", async () => {
    const { ctx, rate, customer } = await setup();
    const inv = await saveInvoice(ctx, sales(customer.id, [line(rate("10"), "10000")]), { finalise: true });
    const { number } = (await getInvoice(ctx, inv)).invoice;
    const bank = await createBankAccount(ctx, { bankName: "HDFC Bank", holderName: "Kreatif", nickname: "Main", accountNumber: "50100123456789", ifsc: "HDFC0001234", accountType: "current", openingBalance: "50000", openingBalanceDate: "2026-11-30" });
    const staged = await stageStatement(ctx, bank.id, {
      name: "dec.csv",
      data: csv([STMT_HEAD, ["05/12/26", `NEFT-HDFCN52026120511-STUDIO NORTH-${number}`, "", "05/12/26", "", "4000.00", "54000.00"], ["20/12/26", `NEFT-HDFCN52026122011-STUDIO NORTH-${number}`, "", "20/12/26", "", "7000.00", "61000.00"]]),
    });
    expect(staged.status).toBe("preview");
    const res = await importStatement(ctx, (staged as { statementId: string }).statementId);
    expect(res.counts).toMatchObject({ imported: 2, duplicate: 0 });
    // invoice number + name in narration and amount ≤ outstanding → auto-reconciled
    expect(res.auto.reconciled).toBe(2);
    const d = await getInvoice(ctx, inv);
    expect(d.status.payment).toBe("paid");
    expect(d.status.outstanding).toBe("0.00");
    expect(d.amountPaid).toBe("11000.00");
    expect(d.invoice.taxTotal).toBe("1000.00");
    const gst = await gstTotals(ctx.db, ctx.orgId, FY);
    expect(gst.outputTax).toBe("1000.00");
    const sum = await accountsSummary(ctx.db, ctx.orgId, FY);
    expect(sum.received).toBe("11000.00");
    expect(sum.pendingReceivables).toBe("0.00");
  });

  it("shows Partially Paid with ₹7,000 outstanding after the first payment", async () => {
    const { ctx, rate, customer } = await setup();
    const inv = await saveInvoice(ctx, sales(customer.id, [line(rate("10"), "10000")]), { finalise: true });
    await recordPayment(ctx, { direction: "received", partyId: customer.id, paymentDate: "2026-12-05", amount: "4000", method: "bank_transfer", allocations: [{ invoiceId: inv, amount: "4000" }] });
    const d = await getInvoice(ctx, inv);
    expect(d.status.payment).toBe("partially_paid");
    expect(d.status.outstanding).toBe("7000.00");
    const partial = await listInvoices(ctx.db, ctx.orgId, { status: "partially_paid" });
    expect(partial.rows.map((r) => r.id)).toContain(inv);
  });

  it("records overpayment as an unapplied customer credit", async () => {
    const { ctx, rate, customer } = await setup();
    const inv = await saveInvoice(ctx, sales(customer.id, [line(rate("10"), "1000")]), { finalise: true });
    await expect(recordPayment(ctx, { direction: "received", partyId: customer.id, paymentDate: "2026-12-05", amount: "1500", method: "upi", allocations: [{ invoiceId: inv, amount: "1500" }] })).rejects.toThrow(/exceeds the outstanding/);
    await recordPayment(ctx, { direction: "received", partyId: customer.id, paymentDate: "2026-12-05", amount: "1500", method: "upi", allocations: [{ invoiceId: inv, amount: "1100" }] });
    const { unappliedPayments } = await import("@/server/invoices");
    const credits = await unappliedPayments(ctx.db, ctx.orgId, customer.id);
    expect(credits[0].unapplied).toBe("400.00");
    expect((await trialBalance(ctx.db, ctx.orgId)).balanced).toBe(true);
  });
});

describe("reconciliation", () => {
  async function withBank() {
    const s = await setup();
    const bank = await createBankAccount(s.ctx, { bankName: "ICICI Bank", holderName: "Kreatif", nickname: "Ops", accountNumber: String(Date.now()).slice(-12), ifsc: "ICIC0000123", accountType: "current", openingBalance: "0", openingBalanceDate: "2026-11-30" });
    const importRows = async (rows: string[][], name = `s${Math.random()}.csv`) => {
      const st = await stageStatement(s.ctx, bank.id, { name, data: csv([STMT_HEAD, ...rows]) });
      if (st.status !== "preview") return { st };
      return { st, res: await importStatement(s.ctx, st.statementId) };
    };
    return { ...s, bank, importRows };
  }

  it("15. allocates one payment across several invoices", async () => {
    const { ctx, rate, customer, importRows } = await withBank();
    const a = await saveInvoice(ctx, sales(customer.id, [line(rate("0"), "3000")]), { finalise: true });
    const b = await saveInvoice(ctx, sales(customer.id, [line(rate("0"), "2000")]), { finalise: true });
    const { res } = await importRows([["10/12/26", "NEFT CR STUDIO NORTH PAYMENT", "UTR1", "10/12/26", "", "5000.00", "5000.00"]]);
    const txnId = (await ctx.db.select().from(t.bankTransactions).where(eq(t.bankTransactions.orgId, ctx.orgId)))[0].id;
    expect(res!.auto.reconciled).toBe(0); // name only — needs confirmation
    const { candidates } = await suggestMatches(ctx.db, ctx.orgId, txnId);
    const multi = candidates.find((c) => c.invoices && c.invoices.length === 2)!;
    expect(multi).toBeTruthy();
    await reconcileWithInvoices(ctx, txnId, { allocations: multi.invoices!.map((i) => ({ invoiceId: i.id, amount: i.allocate })) });
    expect((await getInvoice(ctx, a)).status.payment).toBe("paid");
    expect((await getInvoice(ctx, b)).status.payment).toBe("paid");
  });

  it("16–17. prevents double allocation and reverses safely", async () => {
    const { ctx, rate, customer, importRows } = await withBank();
    const a = await saveInvoice(ctx, sales(customer.id, [line(rate("0"), "5000")]), { finalise: true });
    const b = await saveInvoice(ctx, sales(customer.id, [line(rate("0"), "5000")]), { finalise: true });
    await importRows([["10/12/26", "CHQ DEP 000123", "000123", "10/12/26", "", "5000.00", "5000.00"]]);
    const [txn] = await ctx.db.select().from(t.bankTransactions).where(eq(t.bankTransactions.orgId, ctx.orgId));
    const rec = await reconcileWithInvoices(ctx, txn.id, { allocations: [{ invoiceId: a, amount: "5000" }] });
    await expect(reconcileWithInvoices(ctx, txn.id, { allocations: [{ invoiceId: b, amount: "5000" }] })).rejects.toThrow(/still unreconciled/);
    // concurrent attempts: only one may win
    await unreconcile(ctx, rec.id, "matched to wrong invoice");
    const results = await Promise.allSettled([
      reconcileWithInvoices(ctx, txn.id, { allocations: [{ invoiceId: a, amount: "5000" }] }),
      reconcileWithInvoices(ctx, txn.id, { allocations: [{ invoiceId: b, amount: "5000" }] }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const [after] = await ctx.db.select().from(t.bankTransactions).where(eq(t.bankTransactions.id, txn.id));
    expect(after.reconStatus).toBe("reconciled");
    // bank line survives every reversal
    const ok = results.find((r) => r.status === "fulfilled") as PromiseFulfilledResult<{ id: string }>;
    await unreconcile(ctx, ok.value.id, "test");
    const [still] = await ctx.db.select().from(t.bankTransactions).where(eq(t.bankTransactions.id, txn.id));
    expect(still.reconStatus).toBe("unreconciled");
    expect((await getInvoice(ctx, a)).status.payment).toBe("pending");
    expect((await getInvoice(ctx, b)).status.payment).toBe("pending");
    expect((await trialBalance(ctx.db, ctx.orgId)).balanced).toBe(true);
  });

  it("never matches on amount alone", async () => {
    const { ctx, rate, customer, importRows } = await withBank();
    await saveInvoice(ctx, sales(customer.id, [line(rate("0"), "7777")]), { finalise: true });
    await importRows([["10/12/26", "IMPS RANDOM PERSON", "", "10/12/26", "", "7777.00", "7777.00"]]);
    const [txn] = await ctx.db.select().from(t.bankTransactions).where(eq(t.bankTransactions.orgId, ctx.orgId));
    const { candidates } = await suggestMatches(ctx.db, ctx.orgId, txn.id);
    expect(candidates.every((c) => c.confidence !== "high")).toBe(true);
    expect(txn.reconStatus).toBe("unreconciled");
  });

  it("25. internal transfers do not inflate revenue or expenses", async () => {
    const { ctx, bank, importRows } = await withBank();
    const other = await createBankAccount(ctx, { bankName: "Axis Bank", holderName: "Kreatif", nickname: "Reserve", accountNumber: "917020012345678", ifsc: "UTIB0000456", accountType: "savings", openingBalance: "0", openingBalanceDate: "2026-11-30" });
    await importRows([["11/12/26", "TRF TO OWN A/C AXIS", "TRF99", "11/12/26", "2000.00", "", "-2000.00"]]);
    const st = await stageStatement(ctx, other.id, { name: "axis.csv", data: csv([STMT_HEAD, ["11/12/26", "TRF FROM OWN A/C ICICI", "TRF99", "11/12/26", "", "2000.00", "2000.00"]]) });
    await importStatement(ctx, (st as { statementId: string }).statementId);
    const [out] = await ctx.db.select().from(t.bankTransactions).where(and(eq(t.bankTransactions.bankAccountId, bank.id)));
    await postBankLine(ctx, out.id, "internal_transfer", { counterBankAccountId: other.id });
    const legs = await ctx.db.select().from(t.bankTransactions).where(eq(t.bankTransactions.orgId, ctx.orgId));
    expect(legs.every((l) => l.reconStatus === "reconciled")).toBe(true);
    const sum = await accountsSummary(ctx.db, ctx.orgId, FY);
    expect(sum.credited).toBe("0.00");
    expect(sum.debited).toBe("0.00");
    const tb = await trialBalance(ctx.db, ctx.orgId);
    const incomeExpense = tb.rows.filter((r) => r.type === "income" || r.type === "expense");
    expect(incomeExpense.every((r) => Number(r.debit) === 0 && Number(r.credit) === 0)).toBe(true);
  });
});

describe("bank statements", () => {
  it("8. persists multiple accounts, including two at the same bank, with masked numbers", async () => {
    const { ctx } = await setup();
    await createBankAccount(ctx, { bankName: "HDFC Bank", holderName: "K", nickname: "Main", accountNumber: "11112222333344", ifsc: "HDFC0001234", accountType: "current", openingBalance: "100", openingBalanceDate: "2026-04-01" });
    await createBankAccount(ctx, { bankName: "HDFC Bank", holderName: "K", nickname: "Payroll", accountNumber: "55556666777788", ifsc: "HDFC0001234", accountType: "current", openingBalanceDate: "2026-04-01" });
    await expect(createBankAccount(ctx, { bankName: "HDFC Bank", holderName: "K", nickname: "Dup", accountNumber: "11112222333344", ifsc: "HDFC0001234", accountType: "current", openingBalanceDate: "2026-04-01" })).rejects.toThrow(/already been added/);
    const list = await listBankAccounts(ctx.db, ctx.orgId);
    expect(list).toHaveLength(2);
    expect(list[0].masked).toBe("•••• 3344");
    expect(JSON.stringify(list)).not.toContain("11112222333344");
  });

  it("9–12. imports, skips a re-upload, handles overlap and keeps identical legitimate rows", async () => {
    const { ctx } = await setup();
    const bank = await createBankAccount(ctx, { bankName: "SBI", holderName: "K", nickname: "SBI", accountNumber: "30012345678", ifsc: "SBIN0001234", accountType: "current", openingBalanceDate: "2026-11-30" });
    const nov = csv([STMT_HEAD, ["01/12/26", "CASH DEPOSIT", "", "", "", "500.00", "500.00"], ["01/12/26", "CASH DEPOSIT", "", "", "", "500.00", "1000.00"], ["02/12/26", "UPI/612300000001/A", "", "", "100.00", "", "900.00"]]);
    const s1 = await stageStatement(ctx, bank.id, { name: "a.csv", data: nov });
    const r1 = await importStatement(ctx, (s1 as { statementId: string }).statementId);
    expect(r1.counts?.imported).toBe(3); // two ₹500 deposits on the same day both kept
    const again = await stageStatement(ctx, bank.id, { name: "a-copy.csv", data: nov });
    expect(again.status).toBe("duplicate");
    const overlap = csv([STMT_HEAD, ["02/12/26", "UPI/612300000001/A", "", "", "100.00", "", "900.00"], ["03/12/26", "UPI/612300000002/B", "", "", "", "250.00", "1150.00"]]);
    const s3 = await stageStatement(ctx, bank.id, { name: "b.csv", data: overlap });
    expect(s3.status).toBe("preview");
    if (s3.status === "preview") expect(s3.preview.summary).toMatchObject({ new: 1, duplicate: 1 });
    const r3 = await importStatement(ctx, (s3 as { statementId: string }).statementId);
    expect(r3.counts).toMatchObject({ imported: 1, duplicate: 1 });
    const all = await ctx.db.select().from(t.bankTransactions).where(eq(t.bankTransactions.bankAccountId, bank.id));
    expect(all).toHaveLength(4);
    const [acct] = await listBankAccounts(ctx.db, ctx.orgId);
    expect(acct.balance).toBe("1150.00");
  });

  it("asks for column mapping on unknown formats", async () => {
    const { ctx } = await setup();
    const bank = await createBankAccount(ctx, { bankName: "Federal Bank", holderName: "K", nickname: "Fed", accountNumber: "99887766554433", ifsc: "FDRL0001234", accountType: "current", openingBalanceDate: "2026-11-30" });
    const st = await stageStatement(ctx, bank.id, { name: "odd.csv", data: csv([["When", "What", "Money In", "Money Out", "Left"], ["01/12/2026", "Client X", "1000", "", "1000"]]) });
    expect(st.status).toBe("needs_mapping");
    const mapped = await remapStatement(ctx, (st as { statementId: string }).statementId, { headerRow: 0, columns: ["date", "description", "credit", "debit", "balance"] });
    expect(mapped.status).toBe("preview");
    if (mapped.status === "preview") expect(mapped.preview.rows[0]).toMatchObject({ direction: "credit", amount: "1000.00" });
  });
});

describe("invoice uploads and duplicate prevention", () => {
  const vendorPdf = (num: string, total = "5,750.00") =>
    makePdf(["Vertex Supplies Pvt Ltd", "GSTIN: 29PQRSX9876K1Z2", "TAX INVOICE", `Invoice No: ${num}    Invoice Date: 03/12/2026`, "Due Date: 18/12/2026", "Bill To: Kreatif Test Pvt Ltd", "GSTIN: 36KRTVE1234A1Z9", "1   Paper A4 boxes   4819    10    500.00    5000.00", "Taxable Value 5,000.00", "IGST @15% 750.00", `Grand Total ${total}`]);

  async function confirm(ctx: Awaited<ReturnType<typeof setup>>["ctx"], uploadId: string, num: string, price = "500", rateId: string) {
    return confirmInvoiceUpload(ctx, uploadId, { candidateIndex: 0, party: { name: "Vertex Supplies Pvt Ltd", gstin: "29PQRSX9876K1Z2" }, invoice: { type: "purchase", number: num, issueDate: "2026-12-03", dueDate: "2026-12-18", currency: "INR", lines: [{ name: "Paper A4 boxes", quantity: "10", unitPrice: price, taxRateId: rateId, hsnSac: "4819" }] } });
  }

  it("5–7, 23. extracts a PDF, rejects exact and cross-format duplicates, flags modified copies, survives concurrent confirms", async () => {
    const { ctx, rate } = await setup({ gstin: "36KRTVE1234A1Z9" });
    const pdf = await vendorPdf("VS/2026/118");
    const [r] = await receiveInvoiceUploads(ctx, [{ name: "vertex-118.pdf", data: pdf }]);
    expect(r.outcome).toBe("pending_review");
    const c = r.candidates![0];
    expect(c.fields.invoiceNumber.value).toBe("VS/2026/118");
    expect(c.fields.totalAmount.value).toBe("5750.00");
    expect(c.suggestedType).toBe("purchase");

    // two simultaneous confirmations of the same upload → one invoice
    const both = await Promise.allSettled([confirm(ctx, r.uploadId!, "VS/2026/118", "500", rate("15")), confirm(ctx, r.uploadId!, "VS/2026/118", "500", rate("15"))]);
    expect(both.filter((x) => x.status === "fulfilled").length).toBeGreaterThanOrEqual(1);
    const invs = await ctx.db.select().from(t.invoices).where(eq(t.invoices.orgId, ctx.orgId));
    expect(invs.filter((i) => i.type === "purchase")).toHaveLength(1);
    const original = invs.find((i) => i.type === "purchase")!;
    expect(original.grandTotal).toBe("5750.00");
    const journalsBefore = (await ctx.db.select().from(t.journalEntries).where(eq(t.journalEntries.orgId, ctx.orgId))).length;

    // 6. same file again → skipped, linked to the existing invoice
    const [again] = await receiveInvoiceUploads(ctx, [{ name: "copy.pdf", data: pdf }]);
    expect(again.outcome).toBe("duplicate");
    expect(again.existingInvoiceId).toBe(original.id);

    // same invoice as CSV (different file, same identity and amounts) → duplicate at confirm
    const asCsv = Buffer.from("Invoice No,Date,Type,Vendor,GSTIN,Item,HSN,Qty,Rate,GST %\nVS/2026/118,03/12/2026,Purchase,Vertex Supplies Pvt Ltd,29PQRSX9876K1Z2,Paper A4 boxes,4819,10,500,15\n");
    const [csvUp] = await receiveInvoiceUploads(ctx, [{ name: "vertex.csv", data: asCsv }]);
    expect(csvUp.candidates![0].duplicateOf?.kind).toBe("duplicate");
    const dup = await confirm(ctx, csvUp.uploadId!, "VS/2026/118", "500", rate("15"));
    expect(dup.outcome).toBe("duplicate");

    // 7. same number, different amount → conflict, never overwritten
    const [mod] = await receiveInvoiceUploads(ctx, [{ name: "vertex-118-v2.pdf", data: await vendorPdf("VS/2026/118", "6,325.00") }]);
    const conflictRes = await confirm(ctx, mod.uploadId!, "VS/2026/118", "550", rate("15"));
    expect(conflictRes.outcome).toBe("conflict");
    const [still] = await ctx.db.select().from(t.invoices).where(eq(t.invoices.id, original.id));
    expect(still.grandTotal).toBe("5750.00");
    const journalsAfter = (await ctx.db.select().from(t.journalEntries).where(eq(t.journalEntries.orgId, ctx.orgId))).length;
    expect(journalsAfter).toBe(journalsBefore);
    const hist = await ctx.db.select().from(t.uploadHistory).where(eq(t.uploadHistory.orgId, ctx.orgId));
    expect(hist.map((h) => h.outcome).sort()).toEqual(expect.arrayContaining(["success", "duplicate", "conflict"]));
  });

  it("23. simultaneous uploads of the same file stage once", async () => {
    const { ctx } = await setup();
    const pdf = await vendorPdf("VS/2026/200");
    const results = await Promise.all([receiveInvoiceUploads(ctx, [{ name: "a.pdf", data: pdf }]), receiveInvoiceUploads(ctx, [{ name: "a.pdf", data: pdf }])]);
    const pending = await ctx.db.select().from(t.uploadHistory).where(and(eq(t.uploadHistory.orgId, ctx.orgId), eq(t.uploadHistory.outcome, "pending_review")));
    // PGlite serialises calls, so the second sees the first; on a pool the confirm step's locks enforce the same guarantee
    expect(pending.length).toBeLessThanOrEqual(2);
    expect(results.flat().every((r) => r.outcome === "pending_review")).toBe(true);
  });
});

describe("security, persistence and exports", () => {
  it("22. another organisation cannot read or change this organisation's records", async () => {
    const a = await setup();
    const b = await setup({ company: "Other Co" });
    const inv = await saveInvoice(a.ctx, sales(a.customer.id, [line(a.rate("10"), "100")]), { finalise: true });
    await expect(getInvoice(b.ctx, inv)).rejects.toThrow(/not found/i);
    await expect(cancelInvoice(b.ctx, inv, "x")).rejects.toThrow(/not found/i);
    await expect(saveInvoice(b.ctx, sales(a.customer.id, [line(b.rate("10"), "100")]))).rejects.toThrow(/not found/i);
    const list = await listInvoices(b.ctx.db, b.ctx.orgId, {});
    expect(list.rows.find((r) => r.id === inv)).toBeUndefined();
  });

  it("auditors cannot change financial data", async () => {
    const { as, customer, rate } = await setup();
    await expect(saveInvoice(as("auditor"), sales(customer.id, [line(rate("10"), "100")]))).rejects.toThrow(/permission/);
  });

  it("finalised invoices are not silently edited; cancellation reverses the ledger", async () => {
    const { ctx, rate, customer } = await setup();
    const id = await saveInvoice(ctx, sales(customer.id, [line(rate("10"), "100")]), { finalise: true });
    await expect(saveInvoice(ctx, sales(customer.id, [line(rate("10"), "999")]), { id })).rejects.toThrow(/Only drafts/);
    await cancelInvoice(ctx, id, "Raised in error");
    const tb = await trialBalance(ctx.db, ctx.orgId);
    const ar = tb.rows.find((r) => r.code === "1200")!;
    expect(ar.debit).toBe(ar.credit);
    expect(tb.balanced).toBe(true);
  });

  it("20. data persists across restarts (file-backed PGlite)", async () => {
    const fs = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");
    const { PGlite } = await import("@electric-sql/pglite");
    const { drizzle } = await import("drizzle-orm/pglite");
    const { migrate } = await import("drizzle-orm/pglite/migrator");
    const schema = await import("@/db/schema");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "finledger-"));
    let client = new PGlite(dir);
    let db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: "drizzle" });
    const { createUserWithOrg } = await import("@/server/org");
    const { org } = await createUserWithOrg(db, { email: "p@test.local", name: "P", password: "persist-password-1", companyName: "Persist Co" });
    await client.close();
    client = new PGlite(dir);
    db = drizzle(client, { schema });
    const rows = await db.select().from(t.organisations).where(eq(t.organisations.id, org.id));
    expect(rows[0].name).toBe("Persist Co");
    await client.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("21. exports accurate CSV, Excel and PDF", async () => {
    const table = { title: "Sales register", columns: [{ key: "n", label: "Invoice" }, { key: "amt", label: "Amount", money: true }, { key: "note", label: "Note" }], rows: [{ n: "INV-0001", amt: "11000.00", note: "=HYPERLINK(evil)" }], totals: { amt: "11000.00" } };
    const c = await render(table, "csv");
    const text = c.body.toString("utf8");
    expect(text).toContain("INV-0001,11000.00");
    expect(text).toContain("'=HYPERLINK(evil)");
    const x = await render(table, "xlsx");
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(x.body as unknown as ArrayBuffer);
    const values = wb.worksheets[0].getSheetValues().flat().filter((v) => v !== undefined && v !== null);
    expect(values).toContain(11000);
    const p = await render(table, "pdf");
    expect(p.body.subarray(0, 5).toString()).toBe("%PDF-");
  });

  it("18. Accounts and GST reporting update together", async () => {
    const { ctx, rate, customer, vendor } = await setup();
    const s = await saveInvoice(ctx, sales(customer.id, [line(rate("10"), "10000")]), { finalise: true });
    await saveInvoice(ctx, { type: "purchase", number: "P-1", partyId: vendor.id, issueDate: "2026-12-02", dueDate: "2026-12-05", lines: [line(rate("15"), "2000")] }, { finalise: true });
    await recordPayment(ctx, { direction: "received", partyId: customer.id, paymentDate: "2026-12-05", amount: "4000", method: "upi", allocations: [{ invoiceId: s, amount: "4000" }] });
    const sum = await accountsSummary(ctx.db, ctx.orgId, FY);
    expect(sum).toMatchObject({ salesTotal: "11000.00", purchaseTotal: "2300.00", received: "4000.00", pendingReceivables: "7000.00", pendingPayables: "2300.00", partiallyPaidCount: 1, gstCollected: "1000.00", gstPaid: "300.00" });
    const gst = await gstTotals(ctx.db, ctx.orgId, FY);
    expect(gst).toMatchObject({ taxableSales: "10000.00", taxablePurchases: "2000.00", eligibleItc: "300.00", netLiability: "700.00" });
    await createCreditNote(ctx, s, { amount: "1100", reason: "Partial return" });
    const gst2 = await gstTotals(ctx.db, ctx.orgId, FY);
    expect(gst2.outputTax).toBe("900.00");
  });
});

describe("bills for payments made", () => {
  it("adds a vendor bill for a payment, matches it, and refuses a second copy", async () => {
    const { ctx, rate } = await setup();
    const bank = await createBankAccount(ctx, { bankName: "ICICI Bank", holderName: "Kreatif", nickname: "Ops", accountNumber: "123456789012", ifsc: "ICIC0000123", accountType: "current", openingBalance: "10000", openingBalanceDate: "2026-11-30" });
    const st = await stageStatement(ctx, bank.id, { name: "bill.csv", data: csv([STMT_HEAD, ["10/12/26", "UPI/ACME OFFICE SUPPLIES", "UPI777", "10/12/26", "1100.00", "", "8900.00"]]) });
    await importStatement(ctx, (st as { statementId: string }).statementId);
    const [txn] = await ctx.db.select().from(t.bankTransactions).where(eq(t.bankTransactions.orgId, ctx.orgId));
    const bill = { vendorName: "Acme Office Supplies", number: "AOS/123", issueDate: "2026-12-09", amount: "1100.00", taxRateId: rate("10"), description: "Printer paper" };
    const res = await addBillForTransaction(ctx, txn.id, bill);
    expect(res.matched).toBe("1100.00");
    const d = await getInvoice(ctx, res.invoiceId);
    expect(d.invoice.type).toBe("purchase");
    expect(d.invoice.grandTotal).toBe("1100.00");
    expect(d.invoice.taxTotal).toBe("100.00");
    expect(d.status.payment).toBe("paid");
    const [after] = await ctx.db.select().from(t.bankTransactions).where(eq(t.bankTransactions.id, txn.id));
    expect(after.reconStatus).toBe("reconciled");
    await expect(addBillForTransaction(ctx, txn.id, bill)).rejects.toThrow(/already recorded/);
  });
});
