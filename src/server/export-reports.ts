import { and, eq, sql } from "drizzle-orm";
import * as t from "@/db/schema";
import { sum, toMoney } from "@/lib/money";
import { PAYMENT_STATUS_LABEL } from "@/lib/status";
import { AppError, type Ctx } from "./core";
import { listInvoices } from "./invoices";
import { listTransactions } from "./bank";
import { gstBreakdowns, gstRegister, gstTotals, partyLedger } from "./reports";
import { CATEGORY_LABEL } from "./extract/statement";
import type { Table } from "./exports";

const NOTE = "Management report. Not a statutory GST return format.";

export async function buildExport(ctx: Ctx, report: string, p: Record<string, string>): Promise<Table> {
  const from = p.from || "1900-01-01";
  const to = p.to || "2999-12-31";
  const period = `${from} to ${to}`;
  const type = (p.type as "sales" | "purchase") || undefined;
  switch (report) {
    case "invoices":
    case "receivables":
    case "payables": {
      const f = report === "receivables" ? { type: "sales" as const, status: "open" } : report === "payables" ? { type: "purchase" as const, status: "open" } : { type, status: p.status || undefined };
      const { rows } = await listInvoices(ctx.db, ctx.orgId, { ...f, from, to, partyId: p.party || undefined, q: p.q || undefined, pageSize: 500 });
      return {
        title: report === "invoices" ? "Invoice register" : report === "receivables" ? "Outstanding receivables" : "Outstanding payables",
        subtitle: period,
        columns: [{ key: "number", label: "Invoice" }, { key: "type", label: "Type" }, { key: "partyName", label: "Customer / vendor" }, { key: "issueDate", label: "Issued" }, { key: "dueDate", label: "Due" }, { key: "taxableTotal", label: "Taxable", money: true }, { key: "taxTotal", label: "GST", money: true }, { key: "grandTotal", label: "Total", money: true }, { key: "settled", label: "Paid/credited", money: true }, { key: "outstanding", label: "Outstanding", money: true }, { key: "statusLabel", label: "Status" }],
        rows: rows.map((r) => ({ ...r, statusLabel: PAYMENT_STATUS_LABEL[r.payment] + (r.overdue ? ` · Overdue ${r.daysOverdue}d` : "") })),
        totals: { taxableTotal: toMoney(sum(rows.map((r) => r.taxableTotal))), taxTotal: toMoney(sum(rows.map((r) => r.taxTotal))), grandTotal: toMoney(sum(rows.map((r) => r.grandTotal))), settled: toMoney(sum(rows.map((r) => r.settled))), outstanding: toMoney(sum(rows.map((r) => r.outstanding))) },
      };
    }
    case "ledger": {
      const account = (p.account as "AR" | "AP") || "AR";
      const rows = await partyLedger(ctx.db, ctx.orgId, { from, to, partyId: p.party || undefined, account });
      return {
        title: account === "AR" ? "Receivables ledger" : "Payables ledger",
        subtitle: `${period} · accounting debit/credit (not bank statement direction)`,
        columns: [{ key: "date", label: "Date" }, { key: "partyName", label: "Party" }, { key: "invoiceNumber", label: "Invoice" }, { key: "description", label: "Description" }, { key: "category", label: "Category" }, { key: "debit", label: "Debit", money: true }, { key: "credit", label: "Credit", money: true }, { key: "method", label: "Method" }, { key: "bankAccount", label: "Bank" }, { key: "bankReference", label: "Bank ref" }, { key: "balance", label: "Balance", money: true }, { key: "reconciliation", label: "Reconciliation" }],
        rows,
      };
    }
    case "bank-transactions": {
      const { rows } = await listTransactions(ctx.db, ctx.orgId, { bankAccountId: p.bank || undefined, status: p.status || undefined, from, to, q: p.q || undefined, pageSize: 500 });
      return {
        title: "Bank transactions",
        subtitle: `${period} · bank statement credits (money in) and debits (money out)`,
        columns: [{ key: "txnDate", label: "Date" }, { key: "bankNickname", label: "Account" }, { key: "description", label: "Narration" }, { key: "utr", label: "UTR / ref" }, { key: "categoryLabel", label: "Category" }, { key: "credit", label: "Credit", money: true }, { key: "debit", label: "Debit", money: true }, { key: "runningBalance", label: "Balance", money: true }, { key: "reconStatus", label: "Reconciliation" }],
        rows: rows.map((r) => ({ ...r, utr: r.utr ?? r.reference ?? r.chequeNumber, categoryLabel: CATEGORY_LABEL[r.category] ?? r.category, credit: r.direction === "credit" ? r.amount : "", debit: r.direction === "debit" ? r.amount : "" })),
      };
    }
    case "reconciliation": {
      const rows = await ctx.db
        .select({ date: t.bankTransactions.txnDate, desc: t.bankTransactions.description, amount: t.bankTransactions.amount, direction: t.bankTransactions.direction, kind: t.reconciliationRecords.kind, recAmount: t.reconciliationRecords.amount, method: t.reconciliationRecords.method, confidence: t.reconciliationRecords.confidence, status: t.reconciliationRecords.status, at: t.reconciliationRecords.createdAt, reason: t.reconciliationRecords.reversalReason })
        .from(t.reconciliationRecords)
        .innerJoin(t.bankTransactions, eq(t.bankTransactions.id, t.reconciliationRecords.bankTransactionId))
        .where(and(eq(t.reconciliationRecords.orgId, ctx.orgId), sql`${t.bankTransactions.txnDate} between ${from} and ${to}`));
      return { title: "Reconciliation report", subtitle: period, columns: [{ key: "date", label: "Txn date" }, { key: "desc", label: "Narration" }, { key: "direction", label: "Dir" }, { key: "amount", label: "Txn amount", money: true }, { key: "kind", label: "Matched as" }, { key: "recAmount", label: "Reconciled", money: true }, { key: "method", label: "Method" }, { key: "confidence", label: "Score" }, { key: "status", label: "Status" }, { key: "reason", label: "Reversal reason" }], rows };
    }
    case "gst-sales":
    case "gst-purchase": {
      const tp = report === "gst-sales" ? "sales" : "purchase";
      const rows = await gstRegister(ctx.db, ctx.orgId, { from, to, type: tp, partyId: p.party || undefined, rate: p.rate || undefined });
      return {
        title: tp === "sales" ? "GST sales register" : "GST purchase register",
        subtitle: `${period} · ${NOTE}`,
        columns: [{ key: "number", label: "Invoice" }, { key: "issueDate", label: "Date" }, { key: "party", label: tp === "sales" ? "Customer" : "Vendor" }, { key: "gstin", label: "GSTIN" }, { key: "placeOfSupply", label: "Place of supply" }, { key: "rate", label: "Rate" }, { key: "taxable", label: "Taxable", money: true }, { key: "cgst", label: "CGST", money: true }, { key: "sgst", label: "SGST/UTGST", money: true }, { key: "igst", label: "IGST", money: true }, { key: "tax", label: "Total GST", money: true }],
        rows,
        totals: Object.fromEntries(["taxable", "cgst", "sgst", "igst", "tax"].map((k) => [k, toMoney(sum(rows.map((r) => (r as Record<string, string>)[k])))])),
      };
    }
    case "gst-rates": {
      const b = await gstBreakdowns(ctx.db, ctx.orgId, { from, to, type, partyId: p.party || undefined });
      return { title: "GST tax-rate summary", subtitle: `${period} · ${NOTE}`, columns: [{ key: "key", label: "Rate" }, { key: "salesTaxable", label: "Sales taxable", money: true }, { key: "salesTax", label: "Output GST", money: true }, { key: "purchaseTaxable", label: "Purchase taxable", money: true }, { key: "purchaseTax", label: "Input GST", money: true }], rows: b.byRate };
    }
    case "gst-itc": {
      const rows = await gstRegister(ctx.db, ctx.orgId, { from, to, type: "purchase", partyId: p.party || undefined });
      return {
        title: "Input tax credit review",
        subtitle: `${period} · eligibility is indicative: requires vendor GSTIN, receipt of goods/services, and vendor filing. Verify before claiming.`,
        columns: [{ key: "number", label: "Invoice" }, { key: "issueDate", label: "Date" }, { key: "party", label: "Vendor" }, { key: "gstin", label: "Vendor GSTIN" }, { key: "rate", label: "Rate" }, { key: "taxable", label: "Taxable", money: true }, { key: "tax", label: "GST", money: true }, { key: "flag", label: "Review" }],
        rows: rows.map((r) => ({ ...r, flag: !r.gstin ? "No vendor GSTIN — likely ineligible" : r.category !== "standard" ? "No tax charged" : "Potentially eligible" })),
      };
    }
    case "gst-liability": {
      const g = await gstTotals(ctx.db, ctx.orgId, { from, to });
      const rows = [
        { item: "Taxable sales (net of credit notes)", amount: g.taxableSales },
        { item: "Output GST", amount: g.outputTax },
        { item: "   of which CGST", amount: g.outputSplit.cgst },
        { item: "   of which SGST/UTGST", amount: g.outputSplit.sgst },
        { item: "   of which IGST", amount: g.outputSplit.igst },
        { item: "Taxable purchases", amount: g.taxablePurchases },
        { item: "Input GST", amount: g.inputTax },
        { item: "Potentially eligible input tax credit", amount: g.eligibleItc },
        { item: "Estimated net GST liability", amount: g.netLiability },
        { item: "Zero-rated / exempt / non-taxable sales", amount: g.exemptSales },
      ];
      return { title: "GST liability summary", subtitle: `${period} · ${NOTE} Custom rates (0/10/15%) are configured values, not validated statutory slabs.`, columns: [{ key: "item", label: "Item" }, { key: "amount", label: "Amount (INR)", money: true }], rows };
    }
    default:
      throw new AppError(400, "Unknown report");
  }
}
