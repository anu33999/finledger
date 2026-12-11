import { describe, it, expect } from "vitest";
import { applyMapping, guessMapping, parsePdfStatement } from "@/server/extract/statement";

/** Sample rows in each bank's own export layout (made-up data). */
const table = (header: string[], rows: string[][]) => [["Statement of account"], ["Account No: XXXX1234"], [], header, ...rows];
const run = (grid: string[][]) => {
  const m = guessMapping(grid);
  expect(m, "header not recognised").not.toBeNull();
  return applyMapping(grid, m!);
};

describe("bank statement layouts: Excel / CSV", () => {
  it.each([
    ["HDFC", ["Date", "Narration", "Chq./Ref.No.", "Value Dt", "Withdrawal Amt.", "Deposit Amt.", "Closing Balance"],
      [["01/11/25", "UPI-ACME-123456789012", "0000123456789012", "01/11/25", "", "5,000.00", "15,000.00"], ["02/11/25", "NEFT DR-XYZ", "N123", "02/11/25", "1,200.00", "", "13,800.00"]]],
    ["ICICI", ["S No.", "Value Date", "Transaction Date", "Cheque Number", "Transaction Remarks", "Withdrawal Amount (INR )", "Deposit Amount (INR )", "Balance (INR )"],
      [["1", "01/11/2025", "01/11/2025", "-", "UPI/123456789012/ACME", "0.00", "5000.00", "15000.00"], ["2", "02/11/2025", "02/11/2025", "-", "NEFT-XYZ", "1200.00", "0.00", "13800.00"]]],
    ["SBI", ["Txn Date", "Value Date", "Description", "Ref No./Cheque No.", "Debit", "Credit", "Balance"],
      [["1 Nov 2025", "1 Nov 2025", "BY TRANSFER-UPI/CR/123456789012/ACME", "TRANSFER FROM 1234", "", "5,000.00", "15,000.00"], ["2 Nov 2025", "2 Nov 2025", "TO TRANSFER-NEFT", "TRANSFER TO 99", "1,200.00", "", "13,800.00"]]],
    ["Axis", ["Tran Date", "CHQNO", "PARTICULARS", "DR", "CR", "BAL", "SOL"],
      [["01-11-2025", "", "UPI/P2A/123456789012/ACME", "", "5000.00", "15000.00", "123"], ["02-11-2025", "", "NEFT/XYZ", "1200.00", "", "13800.00", "123"]]],
    ["Kotak", ["Sl. No.", "Transaction Date", "Value Date", "Description", "Chq / Ref No.", "Amount", "Dr / Cr", "Balance"],
      [["1", "01-11-2025", "01-11-2025", "UPI/ACME/123456789012", "UPI-1", "5,000.00", "CR", "15,000.00"], ["2", "02-11-2025", "02-11-2025", "NEFT XYZ", "N1", "1,200.00", "DR", "13,800.00"]]],
    ["Bank of Baroda", ["TRAN DATE", "VALUE DATE", "NARRATION", "CHQ.NO.", "WITHDRAWAL(DR)", "DEPOSIT(CR)", "BALANCE(INR)"],
      [["01/11/2025", "01/11/2025", "UPI/123456789012/ACME", "", "", "5,000.00", "15,000.00Cr"], ["02/11/2025", "02/11/2025", "NEFT-XYZ", "", "1,200.00", "", "13,800.00Cr"]]],
    ["IndusInd (misspelt Withdrawl)", ["Date", "Particulars", "Chq No", "Withdrawl", "Deposit", "Balance"],
      [["01-Nov-2025", "UPI/ACME", "", "", "5000.00", "15000.00"], ["02-Nov-2025", "NEFT XYZ", "", "1200.00", "", "13800.00"]]],
    ["Federal", ["Date", "Value Date", "Particulars", "Tran Type", "Cheque Details", "Withdrawals", "Deposits", "Balance", "Dr/Cr"],
      [["01-11-2025", "01-11-2025", "UPI IN/123456789012/ACME", "TFR", "", "", "5000.00", "15000.00", "Cr"], ["02-11-2025", "02-11-2025", "NEFT XYZ", "TFR", "", "1200.00", "", "13800.00", "Cr"]]],
    ["Single amount, balance decides", ["Date", "Description", "Amount", "Balance"],
      [["", "Opening Balance", "", "10000.00"], ["01/11/2025", "UPI ACME", "5000.00", "15000.00"], ["02/11/2025", "NEFT XYZ", "1200.00", "13800.00"]]],
  ])("%s", (_name, header, rows) => {
    const p = run(table(header as string[], rows as string[][]));
    expect(p.errors).toEqual([]);
    expect(p.txns.map((t) => [t.txnDate, t.direction, t.amount])).toEqual([["2025-11-01", "credit", "5000.00"], ["2025-11-02", "debit", "1200.00"]]);
  });
});

describe("bank statement layouts: PDF text", () => {
  const ok = (lines: string[]) => {
    const p = parsePdfStatement(lines);
    expect(p.errors).toEqual([]);
    return p;
  };

  it("Kotak: row numbers before the date, wrapped narrations, repeated page headers", () => {
    const p = ok([
      "Account Statement", "Account No. 1234567890", "Jane Doe",
      "#   Date   Description   Chq/Ref. No.   Withdrawal (Dr.)   Deposit (Cr.)   Balance",
      "-   -   Opening Balance   -   -   -   10,000.00",
      "1   01 Nov 2025 UPI/ACME TRADERS/530524631321   UPI-530598478624   5,000.00   15,000.00",
      "from Ph",
      "Statement Generated on 09 Oct 2026, 19:59   Page 1 of 2",
      "Jane Doe", "Account No. 1234567890",
      "#   Date   Description   Chq/Ref. No.   Withdrawal (Dr.)   Deposit (Cr.)   Balance",
      "2   02 Nov 2025 NEFT/XYZ   N123   1,200.00   13,800.00",
      "Account Summary", "ATW - ATM withdrawal   UPI - Unified Payment Interface",
    ]);
    expect(p.txns.map((t) => [t.direction, t.amount, t.description])).toEqual([
      ["credit", "5000.00", "UPI/ACME TRADERS/530524631321 UPI-530598478624 from Ph"],
      ["debit", "1200.00", "NEFT/XYZ N123"],
    ]);
    expect(p.checks.every((c) => c.ok)).toBe(true);
  });

  it("SBI: two dates and dash placeholders", () => {
    const p = ok([
      "Balance as on 31 Oct 2025 : 10,000.00",
      "Txn Date   Value Date   Description   Ref No./Cheque No.   Debit   Credit   Balance",
      "1 Nov 2025   1 Nov 2025   BY TRANSFER-UPI/CR/123456789012/ACME   TRANSFER FROM 1234   -   5,000.00   15,000.00",
      "2 Nov 2025   2 Nov 2025   TO TRANSFER-NEFT/XYZ   TRANSFER TO 99   1,200.00   -   13,800.00",
    ]);
    expect(p.txns.map((t) => [t.txnDate, t.valueDate, t.direction, t.amount])).toEqual([["2025-11-01", "2025-11-01", "credit", "5000.00"], ["2025-11-02", "2025-11-02", "debit", "1200.00"]]);
  });

  it("HDFC: value date printed after the narration", () => {
    const p = ok([
      "Opening Balance   10,000.00",
      "Date   Narration   Chq./Ref.No.   Value Dt   Withdrawal Amt.   Deposit Amt.   Closing Balance",
      "01/11/25   UPI-ACME-123456789012   0000123456789012   01/11/25   5,000.00   15,000.00",
      "02/11/25   NEFT DR-XYZ   N123   03/11/25   1,200.00   13,800.00",
    ]);
    expect(p.txns.map((t) => [t.txnDate, t.valueDate, t.direction, t.description])).toEqual([
      ["2025-11-01", "2025-11-01", "credit", "UPI-ACME-123456789012 0000123456789012"],
      ["2025-11-02", "2025-11-03", "debit", "NEFT DR-XYZ N123"],
    ]);
  });

  it("ICICI / BoB: balances marked Cr and Dr", () => {
    const p = ok([
      "Opening Balance   3,000.00 Dr",
      "01-11-2025   UPI/ACME   5,000.00   2,000.00 Cr",
      "02-11-2025   NEFT XYZ   3,000.00   1,000.00 Dr",
    ]);
    expect(p.txns.map((t) => [t.direction, t.runningBalance])).toEqual([["credit", "2000.00"], ["debit", "-1000.00"]]);
  });
});
