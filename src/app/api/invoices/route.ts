import { api, readJson } from "@/server/auth";
import { listInvoices, saveInvoice } from "@/server/invoices";
import type { InvoiceInput } from "@/lib/schemas";

export const GET = api(async (req, s) => {
  const u = new URL(req.url).searchParams;
  return listInvoices(s.db, s.orgId, {
    type: (u.get("type") as "sales" | "purchase") || undefined,
    status: u.get("status") || undefined,
    partyId: u.get("party") || undefined,
    from: u.get("from") || undefined,
    to: u.get("to") || undefined,
    q: u.get("q") || undefined,
    sort: u.get("sort") || undefined,
    dir: (u.get("dir") as "asc" | "desc") || undefined,
    page: Number(u.get("page")) || 1,
    pageSize: Number(u.get("pageSize")) || 25,
  });
});

export const POST = api(async (req, s) => {
  const b = await readJson<{ invoice: InvoiceInput; finalise?: boolean }>(req);
  // Sales invoice numbers are always generated from the sequence, never typed, so they stay unique and gap-free.
  const invoice = b.invoice?.type === "sales" ? { ...b.invoice, number: null } : b.invoice;
  const id = await saveInvoice(s, invoice, { finalise: !!b.finalise });
  return { id };
});
