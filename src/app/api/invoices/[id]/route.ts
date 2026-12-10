import { api, readJson } from "@/server/auth";
import { getInvoice, saveInvoice } from "@/server/invoices";
import type { InvoiceInput } from "@/lib/schemas";

export const GET = api<{ id: string }>(async (_req, s, p) => getInvoice(s, p.id));

export const PATCH = api<{ id: string }>(async (req, s, p) => {
  const b = await readJson<{ invoice: InvoiceInput; finalise?: boolean }>(req);
  // A sales draft keeps the number it was given; it cannot be retyped.
  const invoice = b.invoice?.type === "sales" ? { ...b.invoice, number: null } : b.invoice;
  await saveInvoice(s, invoice, { id: p.id, finalise: !!b.finalise });
  return { id: p.id };
});
