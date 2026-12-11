import { eq } from "drizzle-orm";
import * as t from "@/db/schema";
import { api, readJson } from "@/server/auth";
import { AppError } from "@/server/core";
import { addBillForTransaction, type BillForTxnInput } from "@/server/uploads";
import { linkExistingPayment, postBankLine, reconcileWithInvoices, reconciliationsFor, suggestMatches, type LedgerPostingKind, type ReconcileInput } from "@/server/recon";

export const GET = api<{ id: string }>(async (_req, s, p) => {
  const m = await suggestMatches(s.db, s.orgId, p.id);
  const [bank] = await s.db.select({ nickname: t.bankAccounts.nickname }).from(t.bankAccounts).where(eq(t.bankAccounts.id, m.txn.bankAccountId));
  return { ...m, txn: { ...m.txn, bankNickname: bank?.nickname ?? "" }, records: await reconciliationsFor(s.db, s.orgId, p.id) };
});

type Body = { mode: "invoices" | "link" | "post" | "bill"; bill?: BillForTxnInput; input?: ReconcileInput; paymentId?: string; kind?: LedgerPostingKind; counterBankAccountId?: string; transferRecordId?: string; note?: string };

export const POST = api<{ id: string }>(async (req, s, p) => {
  const b = await readJson<Body>(req);
  if (b.mode === "bill" && b.bill) return addBillForTransaction(s, p.id, b.bill);
  if (b.mode === "invoices" && b.input) return reconcileWithInvoices(s, p.id, b.input);
  if (b.mode === "link" && b.paymentId) return linkExistingPayment(s, p.id, b.paymentId);
  if (b.mode === "post" && b.kind) return postBankLine(s, p.id, b.kind, { counterBankAccountId: b.counterBankAccountId, transferRecordId: b.transferRecordId, note: b.note });
  throw new AppError(400, "Invalid reconciliation request");
});
