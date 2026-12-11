import { describe, it, expect } from "vitest";
import * as XLSX from "xlsx";
import { readTable } from "@/server/extract/text";
import { sniffFile, ALLOWED_STATEMENT_TYPES } from "@/server/storage";
import { applyMapping, guessMapping, parsePdfStatement } from "@/server/extract/statement";
import { ocrImages } from "@/server/extract/ocr";

const ROWS = [
  ["Statement of account"],
  ["Date", "Narration", "Withdrawal Amt.", "Deposit Amt.", "Closing Balance"],
  ["01/11/2025", "UPI ACME", "", "5000.00", "15000.00"],
  ["02/11/2025", "NEFT XYZ", "1200.00", "", "13800.00"],
];
const parsed = async (buf: Buffer, ext: string) => {
  sniffFile(`s.${ext}`, buf, ALLOWED_STATEMENT_TYPES);
  const grid = await readTable(buf, ext);
  const m = guessMapping(grid);
  expect(m).not.toBeNull();
  return applyMapping(grid, m!).txns.map((t) => [t.txnDate, t.direction, t.amount]);
};
const EXPECTED = [["2025-11-01", "credit", "5000.00"], ["2025-11-02", "debit", "1200.00"]];

describe("statement file types", () => {
  it("old binary Excel 97-2003 .xls", async () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(ROWS), "Sheet1");
    const buf = Buffer.from(XLSX.write(wb, { type: "buffer", bookType: "biff8" }));
    expect(buf.subarray(0, 4).toString("hex")).toBe("d0cf11e0");
    expect(await parsed(buf, "xls")).toEqual(EXPECTED);
  });

  it("a web page saved as .xls (HDFC, ICICI)", async () => {
    const html = `<html><body><table>${ROWS.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</table></body></html>`;
    expect(await parsed(Buffer.from(html), "xls")).toEqual(EXPECTED);
  });

  it("tab-separated text saved as .xls", async () => {
    expect(await parsed(Buffer.from(ROWS.map((r) => r.join("\t")).join("\n")), "xls")).toEqual(EXPECTED);
  });

  it("UTF-16 CSV with semicolons", async () => {
    const text = "﻿" + ROWS.map((r) => r.join(";")).join("\r\n");
    expect(await parsed(Buffer.from(text, "utf16le"), "csv")).toEqual(EXPECTED);
  });

  it("OpenDocument .ods", async () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(ROWS), "Sheet1");
    expect(await parsed(Buffer.from(XLSX.write(wb, { type: "buffer", bookType: "ods" })), "ods")).toEqual(EXPECTED);
  });
});

describe("Paytm and signed-amount exports", () => {
  it("minus sign marks money out; the rest is money in", () => {
    const grid = [
      ["Date", "Time", "Transaction Details", "Other Transaction Details (UPI ID or A/c No)", "Your Account", "Amount", "UPI Ref No.", "Order ID", "Remarks", "Tags", "Comment"],
      ["01/11/2025", "10:30", "Received from ACME", "acme@upi", "SBI 1234", "+5,000.00", "530598478624", "", "", "", ""],
      ["02/11/2025", "18:05", "Paid to XYZ Store", "xyz@upi", "SBI 1234", "-1,200.00", "530598478625", "", "", "", ""],
      ["03/11/2025", "09:00", "Cashback", "", "SBI 1234", "Rs.15.00", "", "", "", "", ""],
    ];
    const m = guessMapping(grid);
    expect(m).not.toBeNull();
    expect(applyMapping(grid, m!).txns.map((t) => [t.direction, t.amount])).toEqual([["credit", "5000.00"], ["debit", "1200.00"], ["credit", "15.00"]]);
  });
});

describe("PDF with no running balance", () => {
  it("decides debit or credit from which column the amount sits under", () => {
    const lines = [
      "Date   Description   Withdrawal   Deposit",
      "01/11/2025   UPI ACME   5,000.00",
      "02/11/2025   NEFT XYZ   1,200.00",
    ];
    const cells = [
      [{ str: "Date", x: 40 }, { str: "Description", x: 160 }, { str: "Withdrawal", x: 400 }, { str: "Deposit", x: 500 }],
      [{ str: "01/11/2025", x: 40 }, { str: "UPI ACME", x: 160 }, { str: "5,000.00", x: 505 }],
      [{ str: "02/11/2025", x: 40 }, { str: "NEFT XYZ", x: 160 }, { str: "1,200.00", x: 398 }],
    ];
    const p = parsePdfStatement(lines, cells);
    expect(p.errors).toEqual([]);
    expect(p.txns.map((t) => [t.direction, t.amount])).toEqual([["credit", "5000.00"], ["debit", "1200.00"]]);
  });
});

describe("scanned statements (OCR on this machine)", () => {
  it("reads a page image and fixes a digit OCR got wrong from the balance", async () => {
    const { createCanvas } = await import("@napi-rs/canvas");
    const c = createCanvas(1700, 520);
    const g = c.getContext("2d");
    g.fillStyle = "#fff"; g.fillRect(0, 0, 1700, 520);
    g.fillStyle = "#000"; g.font = "28px sans-serif";
    const row = (y: number, cols: string[]) => { const xs = [40, 260, 900, 1130, 1380]; cols.forEach((t, i) => g.fillText(t, xs[i], y)); };
    row(60, ["Date", "Description", "Withdrawal", "Deposit", "Balance"]);
    row(130, ["", "Opening Balance", "", "", "10,000.00"]);
    row(200, ["01/11/2025", "UPI ACME TRADERS", "", "5,000.00", "15,000.00"]);
    row(270, ["02/11/2025", "NEFT XYZ SUPPLIES", "1,200.00", "", "13,800.00"]);
    row(340, ["03/11/2025", "ATM CASH", "500.00", "", "13,300.00"]);
    const ocr = await ocrImages([c.toBuffer("image/png")]);
    const p = parsePdfStatement(ocr.lines, ocr.cells, { ocr: true });
    expect(p.txns.map((t) => [t.txnDate, t.direction, t.amount])).toEqual([["2025-11-01", "credit", "5000.00"], ["2025-11-02", "debit", "1200.00"], ["2025-11-03", "debit", "500.00"]]);
    expect(p.checks.find((x) => x.label.startsWith("Opening"))?.ok).toBe(true);
  }, 60_000);
});
