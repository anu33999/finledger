import { api, readJson } from "@/server/auth";
import { AppError } from "@/server/core";
import { applyCredit, reversePayment } from "@/server/invoices";

export const POST = api<{ id: string }>(async (req, s, p) => {
  const b = await readJson<{ action: "reverse" | "apply"; reason?: string; invoiceId?: string; amount?: string }>(req);
  if (b.action === "reverse") { await reversePayment(s, p.id, b.reason ?? ""); return { ok: true }; }
  if (b.action === "apply") return applyCredit(s, p.id, b.invoiceId ?? "", b.amount ?? "0");
  throw new AppError(400, "Unknown action");
});
