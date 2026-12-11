import { and, asc, eq, isNull, sql } from "drizzle-orm";
import * as t from "@/db/schema";
import { parseOrThrow } from "@/lib/schemas";
import { isUTForGST } from "@/lib/tax";
import type { Letterhead } from "@/lib/letterhead";
import type { Executor as Q, Tx } from "@/db/client";
import { audit, badRequest, conflict, notFound, requirePerm, type Ctx } from "./core";
import { profileInput } from "./admin";

/** One business that can issue sales invoices. `id` is null for the main business profile. */
export interface Seller {
  id: string | null;
  companyName: string;
  address: string;
  state: string;
  stateIsUT: boolean;
  gstin: string | null;
  pan: string | null;
  email: string | null;
  phone: string | null;
  logoDataUrl: string | null;
  letterhead: Letterhead | null;
  bankDetails: string;
  paymentInstructions: string;
  defaultTerms: string;
  invoicePrefix: string;
  nextNumber: string;
  nextSeq: number;
  archived: boolean;
}

type Row = typeof t.businessProfiles.$inferSelect | typeof t.sellerProfiles.$inferSelect;
const view = (r: Row, id: string | null): Seller => ({
  id,
  companyName: r.companyName, address: r.address, state: r.state, stateIsUT: r.stateIsUT, gstin: r.gstin, pan: r.pan, email: r.email, phone: r.phone,
  logoDataUrl: r.logoDataUrl, letterhead: r.letterhead ?? null, bankDetails: r.bankDetails, paymentInstructions: r.paymentInstructions, defaultTerms: r.defaultTerms,
  invoicePrefix: r.invoicePrefix,
  nextNumber: `${r.invoicePrefix}${String(r.nextInvoiceSeq).padStart(4, "0")}`,
  nextSeq: r.nextInvoiceSeq,
  archived: "archivedAt" in r && !!r.archivedAt,
});

/** Main business first, then the extra profiles in the order they were added. Archived ones only when asked. */
export async function listSellers(db: Q, orgId: string, opts: { includeArchived?: boolean } = {}): Promise<Seller[]> {
  const [main] = await db.select().from(t.businessProfiles).where(eq(t.businessProfiles.orgId, orgId));
  const extra = await db
    .select()
    .from(t.sellerProfiles)
    .where(opts.includeArchived ? eq(t.sellerProfiles.orgId, orgId) : and(eq(t.sellerProfiles.orgId, orgId), isNull(t.sellerProfiles.archivedAt)))
    .orderBy(asc(t.sellerProfiles.createdAt));
  return [...(main ? [view(main, null)] : []), ...extra.map((r) => view(r, r.id))];
}

/** The seller for one invoice. Archived profiles still resolve, so old invoices keep showing who issued them. */
export async function getSeller(db: Q, orgId: string, id: string | null | undefined): Promise<Seller> {
  if (id) {
    const [r] = await db.select().from(t.sellerProfiles).where(and(eq(t.sellerProfiles.id, id), eq(t.sellerProfiles.orgId, orgId)));
    if (r) return view(r, r.id);
  }
  const [main] = await db.select().from(t.businessProfiles).where(eq(t.businessProfiles.orgId, orgId));
  return view(main, null);
}

/** Takes the next number from the chosen business's own sequence. */
export async function nextSellerNumber(tx: Tx, orgId: string, id: string | null) {
  if (!id) {
    const [p] = await tx
      .update(t.businessProfiles)
      .set({ nextInvoiceSeq: sql`${t.businessProfiles.nextInvoiceSeq} + 1` })
      .where(eq(t.businessProfiles.orgId, orgId))
      .returning({ prefix: t.businessProfiles.invoicePrefix, seq: t.businessProfiles.nextInvoiceSeq });
    return `${p.prefix}${String(p.seq - 1).padStart(4, "0")}`;
  }
  const [p] = await tx
    .update(t.sellerProfiles)
    .set({ nextInvoiceSeq: sql`${t.sellerProfiles.nextInvoiceSeq} + 1` })
    .where(and(eq(t.sellerProfiles.id, id), eq(t.sellerProfiles.orgId, orgId)))
    .returning({ prefix: t.sellerProfiles.invoicePrefix, seq: t.sellerProfiles.nextInvoiceSeq });
  if (!p) throw badRequest("Business profile not found");
  return `${p.prefix}${String(p.seq - 1).padStart(4, "0")}`;
}

/** Sales numbers are unique across the whole organisation, so each business needs its own prefix. */
/** `exceptId` is the business being edited: a seller id, "main" for the main business, or null when adding a new one. */
export async function assertPrefixFree(db: Q, orgId: string, prefix: string, exceptId: string | null) {
  const all = await listSellers(db, orgId, { includeArchived: true });
  const clash = all.find((s) => (s.id ?? "main") !== exceptId && s.invoicePrefix.toUpperCase() === prefix.toUpperCase());
  if (clash) throw conflict(`${clash.companyName} already uses the prefix "${clash.invoicePrefix}". Pick a different one, for example "${prefix.replace(/-?$/, "")}2-".`);
}

export async function createSeller(ctx: Ctx, raw: unknown) {
  requirePerm(ctx, "settings.manage");
  const p = parseOrThrow(profileInput, raw);
  await assertPrefixFree(ctx.db, ctx.orgId, p.invoicePrefix, null);
  const [row] = await ctx.db.insert(t.sellerProfiles).values({ ...p, orgId: ctx.orgId, stateIsUT: isUTForGST(p.state) }).returning();
  await audit(ctx.db, ctx, "seller.create", "seller_profile", row.id, { after: { ...row, logoDataUrl: undefined, letterhead: undefined } });
  return view(row, row.id);
}

export async function updateSeller(ctx: Ctx, id: string, raw: unknown) {
  requirePerm(ctx, "settings.manage");
  const p = parseOrThrow(profileInput, raw);
  const [before] = await ctx.db.select().from(t.sellerProfiles).where(and(eq(t.sellerProfiles.id, id), eq(t.sellerProfiles.orgId, ctx.orgId)));
  if (!before) throw notFound("Business profile not found");
  await assertPrefixFree(ctx.db, ctx.orgId, p.invoicePrefix, id);
  const [row] = await ctx.db.update(t.sellerProfiles).set({ ...p, stateIsUT: isUTForGST(p.state), updatedAt: new Date() }).where(eq(t.sellerProfiles.id, id)).returning();
  await audit(ctx.db, ctx, "seller.update", "seller_profile", id, { before: { ...before, logoDataUrl: undefined, letterhead: undefined }, after: { ...row, logoDataUrl: undefined, letterhead: undefined } });
  return view(row, row.id);
}

/** Archived, never deleted: invoices it issued must still show its name, GSTIN and address. */
export async function archiveSeller(ctx: Ctx, id: string) {
  requirePerm(ctx, "settings.manage");
  const [row] = await ctx.db.update(t.sellerProfiles).set({ archivedAt: new Date(), updatedAt: new Date() }).where(and(eq(t.sellerProfiles.id, id), eq(t.sellerProfiles.orgId, ctx.orgId))).returning();
  if (!row) throw notFound("Business profile not found");
  await audit(ctx.db, ctx, "seller.archive", "seller_profile", id, { after: { companyName: row.companyName } });
  return { ok: true };
}

export async function setSellerLetterhead(ctx: Ctx, id: string, value: Letterhead | null) {
  const [row] = await ctx.db.update(t.sellerProfiles).set({ letterhead: value, updatedAt: new Date() }).where(and(eq(t.sellerProfiles.id, id), eq(t.sellerProfiles.orgId, ctx.orgId))).returning({ id: t.sellerProfiles.id });
  if (!row) throw notFound("Business profile not found");
}
