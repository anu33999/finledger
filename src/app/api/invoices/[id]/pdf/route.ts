import { api } from "@/server/auth";
import { getInvoice } from "@/server/invoices";
import { invoicePdf } from "@/server/invoice-pdf";
import { getSeller } from "@/server/sellers";

export const GET = api<{ id: string }>(async (req, s, p) => {
  const d = await getInvoice(s, p.id);
  const profile = await getSeller(s.db, s.orgId, d.invoice.type === "sales" ? d.invoice.sellerProfileId : null);
  const pdf = await invoicePdf(d, profile);
  const inline = new URL(req.url).searchParams.get("inline") === "1";
  return new Response(new Uint8Array(pdf), {
    headers: { "Content-Type": "application/pdf", "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${d.invoice.number.replace(/[^\w.-]/g, "_")}.pdf"`, "Cache-Control": "private, no-store" },
  });
});
