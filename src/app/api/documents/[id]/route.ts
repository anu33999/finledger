import { and, eq } from "drizzle-orm";
import { api } from "@/server/auth";
import * as t from "@/db/schema";
import { AppError } from "@/server/core";
import { signToken, verifyToken } from "@/server/crypto";
import { storage } from "@/server/storage";

/** Private documents: session + org check, then a short-lived signed URL. Never publicly addressable. */
export const GET = api<{ id: string }>(async (req, s, p) => {
  const [doc] = await s.db.select().from(t.invoiceDocuments).where(and(eq(t.invoiceDocuments.id, p.id), eq(t.invoiceDocuments.orgId, s.orgId)));
  if (!doc) throw new AppError(404, "Document not found");
  const u = new URL(req.url);
  const token = u.searchParams.get("token");
  if (!token) return { url: `/api/documents/${doc.id}?token=${signToken(`${s.orgId}:${doc.id}`)}` };
  if (!verifyToken(`${s.orgId}:${doc.id}`, token)) throw new AppError(403, "Link expired");
  const data = await storage().get(doc.storageKey);
  return new Response(new Uint8Array(data), { headers: { "Content-Type": doc.mimeType, "Content-Disposition": `inline; filename="${doc.fileName.replace(/[^\w.\- ]/g, "_")}"`, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox" } });
});
