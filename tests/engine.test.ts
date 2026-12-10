import { describe, it, expect } from "vitest";
import { calculateInvoice, splitTax, supplyTypeFor, type RateSnapshot } from "@/lib/tax";
import { invoiceStatus } from "@/lib/status";
import { D, parseAmount } from "@/lib/money";
import { parseDate } from "@/server/extract/text";
import { applyMapping, guessMapping, parsePdfStatement, extractUtr, categorise, withOccurrences } from "@/server/extract/statement";
import { extractInvoiceFromText } from "@/server/extract/invoice";

const r = (pct: string, category: RateSnapshot["category"] = "standard"): RateSnapshot => ({ id: null, name: `GST ${pct}%`, percent: pct, category });

describe("calculation engine", () => {
  it("₹10,000 at 10% → ₹11,000 with ₹1,000 tax", () => {
    const c = calculateInvoice({ lines: [{ name: "x", quantity: "1", unitPrice: "10000", rate: r("10") }], pricingMode: "exclusive", supplyType: "intra_state" });
    expect(c.taxTotal).toBe("1000.00");
    expect(c.grandTotal).toBe("11000.00");
    expect(c.cgstTotal).toBe("500.00");
    expect(c.sgstTotal).toBe("500.00");
  });
  it("0% / 15% / mixed rates and discounts", () => {
    const c = calculateInvoice({
      lines: [
        { name: "a", quantity: "2", unitPrice: "1500", discount: "300", rate: r("15") },
        { name: "b", quantity: "3", unitPrice: "333.33", rate: r("0", "zero_rated") },
        { name: "c", quantity: "1", unitPrice: "100", rate: r("10") },
      ],
      pricingMode: "exclusive",
      supplyType: "inter_state",
    });
    expect(c.lines[0].taxableAmount).toBe("2700.00");
    expect(c.lines[0].taxAmount).toBe("405.00");
    expect(c.lines[1].taxAmount).toBe("0.00");
    expect(c.taxTotal).toBe("415.00");
    expect(c.igstTotal).toBe("415.00");
    expect(c.grandTotal).toBe("4214.99");
    expect(c.byRate).toHaveLength(3);
  });
  it("tax-inclusive pricing backs tax out of the price", () => {
    const c = calculateInvoice({ lines: [{ name: "x", quantity: "1", unitPrice: "11000", rate: r("10") }], pricingMode: "inclusive", supplyType: "intra_state" });
    expect(c.taxableTotal).toBe("10000.00");
    expect(c.taxTotal).toBe("1000.00");
    expect(c.grandTotal).toBe("11000.00");
  });
  it("uses decimal arithmetic (0.1 + 0.2 style cases stay exact)", () => {
    const c = calculateInvoice({ lines: Array.from({ length: 3 }, () => ({ name: "x", quantity: "1", unitPrice: "0.10", rate: r("15") })), pricingMode: "exclusive", supplyType: "intra_state" });
    expect(c.taxableTotal).toBe("0.30");
    // per-line rounding: 0.015 → 0.02 on each line
    expect(c.grandTotal).toBe("0.36");
    const inv = calculateInvoice({ lines: Array.from({ length: 3 }, () => ({ name: "x", quantity: "1", unitPrice: "0.10", rate: r("15") })), pricingMode: "exclusive", supplyType: "intra_state", rounding: "invoice" });
    // invoice-level rounding: 0.045 → 0.05 once
    expect(inv.grandTotal).toBe("0.35");
  });
  it("round-off to whole rupees records the adjustment", () => {
    const c = calculateInvoice({ lines: [{ name: "x", quantity: "1", unitPrice: "999.55", rate: r("10") }], pricingMode: "exclusive", supplyType: "intra_state", roundOffTotal: true });
    expect(c.grandTotal).toBe("1100.00");
    expect(D(c.taxableTotal).plus(c.taxTotal).plus(c.roundOff).toFixed(2)).toBe("1100.00");
  });
  it("odd tax splits into CGST/SGST that add back exactly", () => {
    const s = splitTax(D("100.01"), "intra_state");
    expect(s.cgst.plus(s.sgst).toFixed(2)).toBe("100.01");
    expect(supplyTypeFor({ supplierState: "Telangana", placeOfSupply: "Karnataka" })).toBe("inter_state");
    expect(supplyTypeFor({ supplierState: "Chandigarh", placeOfSupply: "Chandigarh", placeIsUT: true })).toBe("intra_ut");
  });
  it("rejects discounts above the line amount", () => {
    expect(() => calculateInvoice({ lines: [{ name: "x", quantity: "1", unitPrice: "10", discount: "11", rate: r("10") }], pricingMode: "exclusive", supplyType: "intra_state" })).toThrow();
  });
});

describe("payment status", () => {
  const base = { state: "finalised" as const, grandTotal: "11000", dueDate: "2026-12-31", today: "2026-12-10" };
  it("pending → partially paid → paid", () => {
    expect(invoiceStatus({ ...base, settled: "0" }).payment).toBe("pending");
    const p = invoiceStatus({ ...base, settled: "4000" });
    expect(p.payment).toBe("partially_paid");
    expect(p.outstanding).toBe("7000.00");
    expect(invoiceStatus({ ...base, settled: "11000" }).payment).toBe("paid");
  });
  it("overdue is tracked separately from payment status", () => {
    const s = invoiceStatus({ ...base, dueDate: "2026-11-30", settled: "4000" });
    expect(s.payment).toBe("partially_paid");
    expect(s.overdue).toBe(true);
    expect(s.daysOverdue).toBe(10);
  });
});

describe("parsers", () => {
  it("parses Indian date and amount formats", () => {
    expect(parseDate("05/04/2026")).toBe("2026-04-05");
    expect(parseDate("5-Apr-26")).toBe("2026-04-05");
    expect(parseDate("2026-04-05")).toBe("2026-04-05");
    expect(parseDate("31/02/2026")).toBeNull();
    expect(parseAmount("1,23,456.50")!.toFixed(2)).toBe("123456.50");
    expect(parseAmount("₹ 4,000")!.toFixed(2)).toBe("4000.00");
    expect(parseAmount("(250.00)")!.toFixed(2)).toBe("-250.00");
  });
  it("recognises a CSV bank statement and validates balances", () => {
    const rows = [
      ["Date", "Narration", "Chq./Ref.No.", "Value Dt", "Withdrawal Amt.", "Deposit Amt.", "Closing Balance"],
      ["01/12/26", "NEFT-HDFCN52026120111-STUDIO NORTH-INV-0001", "", "01/12/26", "", "4,000.00", "54,000.00"],
      ["02/12/26", "UPI/612345678901/ATLAS", "", "02/12/26", "500.00", "", "53,500.00"],
    ];
    const m = guessMapping(rows)!;
    expect(m).not.toBeNull();
    const p = applyMapping(rows, m);
    expect(p.txns).toHaveLength(2);
    expect(p.txns[0].direction).toBe("credit");
    expect(p.txns[0].utr).toBe("HDFCN52026120111");
    expect(p.openingBalance).toBe("50000.00");
    expect(p.checks.every((c) => c.ok)).toBe(true);
  });
  it("parses a text PDF statement using running balances for direction", () => {
    const p = parsePdfStatement([
      "Opening Balance 10,000.00",
      "01-12-2026  NEFT CR STUDIO NORTH INV-0001     4,000.00    14,000.00",
      "02-12-2026  ATM WDL CASH                      1,000.00    13,000.00",
      "Closing Balance 13,000.00",
    ]);
    expect(p.txns.map((x) => x.direction)).toEqual(["credit", "debit"]);
    expect(p.checks[0].ok).toBe(true);
  });
  it("categorises and extracts UTRs", () => {
    expect(extractUtr("IMPS/P2A/612312341234/Vertex")).toBe("612312341234");
    expect(categorise("SMS ALERT CHARGES", "debit")).toBe("bank_charges");
    expect(categorise("INT.PD 01-12", "credit")).toBe("interest");
  });
  it("keeps identical rows distinct with occurrence numbers", () => {
    const tx = { row: 1, txnDate: "2026-12-01", valueDate: null, description: "CASH DEP", reference: null, utr: null, chequeNumber: null, direction: "credit" as const, amount: "500.00", runningBalance: null, category: "cash_deposit" };
    const out = withOccurrences([tx, { ...tx, row: 2 }]);
    expect(out[0].fingerprint).toBe(out[1].fingerprint);
    expect([out[0].occurrence, out[1].occurrence]).toEqual([1, 2]);
  });
  it("extracts invoice fields from text without inventing missing ones", () => {
    const e = extractInvoiceFromText(
      ["Vertex Supplies Pvt Ltd", "GSTIN: 29PQRSX9876K1Z2", "TAX INVOICE", "Invoice No: VS/2026/118   Invoice Date: 03/12/2026", "Bill To: Kreatif Test Pvt Ltd", "GSTIN: 36KRTVE1234A1Z9", "1  Paper A4 boxes   4819   10   500.00   5000.00", "Taxable Value 5,000.00", "IGST @15% 750.00", "Grand Total 5,750.00"],
      "pdf-text",
      { gstin: "36KRTVE1234A1Z9", companyName: "Kreatif Test Pvt Ltd" },
    );
    expect(e.fields.invoiceNumber.value).toBe("VS/2026/118");
    expect(e.fields.invoiceDate.value).toBe("2026-12-03");
    expect(e.fields.totalAmount.value).toBe("5750.00");
    expect(e.fields.taxAmount.value).toBe("750.00");
    expect(e.suggestedType).toBe("purchase");
    expect(e.lines[0]).toMatchObject({ quantity: "10", unitPrice: "500" });
    expect(e.fields.dueDate.value).toBeNull();
  });
});
