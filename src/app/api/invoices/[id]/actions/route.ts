import { api, readJson } from "@/server/auth";
import { AppError } from "@/server/core";
import { cancelInvoice, createCreditNote, duplicateInvoice, finaliseInvoice, recordPayment, reviseInvoice, setDisputed } from "@/server/invoices";
import type { InvoiceInput, PaymentInput } from "@/lib/schemas";

type Body = { action: string; reason?: string; amount?: string; issueDate?: string; invoice?: InvoiceInput; payment?: PaymentInput };

export const POST = api<{ id: string }>(async (req, s, p) => {
  const b = await readJson<Body>(req);
  switch (b.action) {
    case "finalise": await finaliseInvoice(s, p.id); return { ok: true };
    case "cancel": await cancelInvoice(s, p.id, b.reason ?? ""); return { ok: true };
    case "duplicate": return { id: await duplicateInvoice(s, p.id) };
    case "dispute": await setDisputed(s, p.id, true, b.reason); return { ok: true };
    case "undispute": await setDisputed(s, p.id, false, b.reason); return { ok: true };
    case "revise": if (!b.invoice) throw new AppError(400, "Missing invoice"); return { id: await reviseInvoice(s, p.id, b.invoice, b.reason ?? "") };
    case "credit_note": return createCreditNote(s, p.id, { amount: b.amount ?? "0", reason: b.reason ?? "", issueDate: b.issueDate });
    case "payment": {
      if (!b.payment) throw new AppError(400, "Missing payment");
      const key = req.headers.get("idempotency-key");
      return recordPayment(s, b.payment, key);
    }
    default: throw new AppError(400, "Unknown action");
  }
});
