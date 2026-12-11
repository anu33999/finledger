import { and, desc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import * as t from "@/db/schema";
import { D, toMoney } from "@/lib/money";
import { parseOrThrow, taxRateInput } from "@/lib/schemas";
import { daysBetween, todayISO } from "@/lib/status";
import { audit, badRequest, conflict, notFound, notify, requirePerm, type Ctx, type Role } from "./core";
import { hashPassword } from "./crypto";
import { fyOf } from "./org";

// ------------------------------------------------------------------ tax rates
export async function listTaxRates(ctx: Ctx) {
  const rows = await ctx.db.select().from(t.taxRates).where(eq(t.taxRates.orgId, ctx.orgId)).orderBy(t.taxRates.percentage, t.taxRates.name);
  const usage = await ctx.db
    .select({ id: t.invoiceItems.taxRateId, n: sql<number>`count(distinct ${t.invoiceItems.invoiceId})::int` })
    .from(t.invoiceItems)
    .innerJoin(t.invoices, eq(t.invoices.id, t.invoiceItems.invoiceId))
    .where(and(eq(t.invoices.orgId, ctx.orgId), eq(t.invoices.state, "finalised")))
    .groupBy(t.invoiceItems.taxRateId);
  return rows.map((r) => ({ ...r, usedBy: usage.find((u) => u.id === r.id)?.n ?? 0 }));
}

export async function createTaxRate(ctx: Ctx, raw: unknown) {
  requirePerm(ctx, "tax.manage");
  const r = parseOrThrow(taxRateInput, raw);
  if (r.effectiveTo && r.effectiveTo < r.effectiveFrom) throw badRequest("End date is before the start date");
  const [row] = await ctx.db.insert(t.taxRates).values({ ...r, orgId: ctx.orgId, percentage: r.category === "standard" ? r.percentage : r.percentage }).returning();
  await audit(ctx.db, ctx, "tax_rate.create", "tax_rate", row.id, { after: row });
  await notify(ctx.db, ctx.orgId, { kind: "tax_change", title: `Tax rate added: ${row.name}`, body: `${row.percentage}% · ${row.category}`, link: "/gst?tab=rates" });
  return row;
}

/** Percentage and category are locked once a finalised invoice uses the rate: invoices keep their own snapshot, and history must stay explainable. */
export async function updateTaxRate(ctx: Ctx, id: string, raw: unknown, reason?: string) {
  requirePerm(ctx, "tax.manage");
  const r = parseOrThrow(taxRateInput, raw);
  return ctx.db.transaction(async (tx) => {
    const [before] = await tx.select().from(t.taxRates).where(and(eq(t.taxRates.id, id), eq(t.taxRates.orgId, ctx.orgId))).for("update");
    if (!before) throw notFound();
    const changedMath = !D(before.percentage).eq(r.percentage) || before.category !== r.category;
    if (changedMath) {
      const [{ n }] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(t.invoiceItems)
        .innerJoin(t.invoices, eq(t.invoices.id, t.invoiceItems.invoiceId))
        .where(and(eq(t.invoiceItems.taxRateId, id), inArray(t.invoices.state, ["finalised", "cancelled"])));
      if (n > 0) throw conflict("This rate is used by finalised invoices. Set an end date on it and add a new rate instead; existing invoices keep the rate they were finalised with.");
    }
    const [row] = await tx.update(t.taxRates).set({ ...r, updatedAt: new Date() }).where(eq(t.taxRates.id, id)).returning();
    await audit(tx, ctx, "tax_rate.update", "tax_rate", id, { before, after: row, reason });
    await notify(tx, ctx.orgId, { kind: "tax_change", title: `Tax rate updated: ${row.name}`, body: `${row.active ? "Active" : "Inactive"} · ${row.percentage}%`, link: "/gst?tab=rates" });
    return row;
  });
}

// ------------------------------------------------------------------ settings & profile
export const profileInput = z.object({
  companyName: z.string().trim().min(1).max(200),
  logoDataUrl: z.string().max(400_000).regex(/^data:image\/(png|jpeg|svg\+xml);base64,/).nullable().optional(),
  address: z.string().max(1000).default(""),
  state: z.string().max(100).default(""),
  gstin: z.string().trim().toUpperCase().regex(/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, "Invalid GSTIN").nullable().optional().or(z.literal("").transform(() => null)),
  pan: z.string().trim().toUpperCase().regex(/^[A-Z]{5}\d{4}[A-Z]$/, "Invalid PAN").nullable().optional().or(z.literal("").transform(() => null)),
  email: z.string().trim().email().nullable().optional().or(z.literal("").transform(() => null)),
  phone: z.string().max(40).nullable().optional(),
  bankDetails: z.string().max(1000).default(""),
  paymentInstructions: z.string().max(1000).default(""),
  invoicePrefix: z.string().trim().min(1).max(12).default("INV-"),
  defaultTerms: z.string().max(4000).default(""),
});

const letterheadInput = z
  .object({
    dataUrl: z.string().max(3_500_000).regex(/^data:image\/(png|jpeg);base64,/, "Use a PNG or JPG image"),
    mode: z.enum(["header", "page"]),
    top: z.number().min(0).max(45),
    bottom: z.number().min(0).max(40),
    fileName: z.string().max(200).optional(),
  })
  .nullable();

/** Save (or remove, with null) the letterhead every sales invoice is drawn on. */
export async function updateLetterhead(ctx: Ctx, raw: unknown, sellerId?: string | null) {
  requirePerm(ctx, "settings.manage");
  const lh = parseOrThrow(letterheadInput, raw);
  const value = lh ? { ...lh, updatedAt: new Date().toISOString() } : null;
  if (sellerId) {
    const { setSellerLetterhead } = await import("./sellers");
    await setSellerLetterhead(ctx, sellerId, value);
  } else {
    await ctx.db.update(t.businessProfiles).set({ letterhead: value, updatedAt: new Date() }).where(eq(t.businessProfiles.orgId, ctx.orgId));
  }
  await audit(ctx.db, ctx, lh ? "letterhead.update" : "letterhead.remove", sellerId ? "seller_profile" : "business_profile", sellerId ?? ctx.orgId, { after: lh ? { mode: lh.mode, top: lh.top, bottom: lh.bottom, fileName: lh.fileName } : null });
  return { letterhead: value };
}

export async function updateProfile(ctx: Ctx, raw: unknown) {
  requirePerm(ctx, "settings.manage");
  const p = parseOrThrow(profileInput, raw);
  const { isUTForGST } = await import("@/lib/tax");
  const { assertPrefixFree } = await import("./sellers");
  await assertPrefixFree(ctx.db, ctx.orgId, p.invoicePrefix, "main");
  const [before] = await ctx.db.select().from(t.businessProfiles).where(eq(t.businessProfiles.orgId, ctx.orgId));
  const [row] = await ctx.db.update(t.businessProfiles).set({ ...p, stateIsUT: isUTForGST(p.state), updatedAt: new Date() }).where(eq(t.businessProfiles.orgId, ctx.orgId)).returning();
  await audit(ctx.db, ctx, "profile.update", "business_profile", ctx.orgId, { before: { ...before, logoDataUrl: undefined, letterhead: undefined }, after: { ...row, logoDataUrl: undefined, letterhead: undefined } });
  return row;
}

export async function updateSettings(ctx: Ctx, raw: unknown) {
  requirePerm(ctx, "settings.manage");
  const s = parseOrThrow(z.object({ autoReconcile: z.boolean(), autoReconcileMinScore: z.number().int().min(70).max(100), taxRounding: z.enum(["line", "invoice"]), roundOffTotal: z.boolean() }), raw);
  const [before] = await ctx.db.select().from(t.applicationSettings).where(eq(t.applicationSettings.orgId, ctx.orgId));
  const [row] = await ctx.db.update(t.applicationSettings).set({ ...s, updatedAt: new Date() }).where(eq(t.applicationSettings.orgId, ctx.orgId)).returning();
  await audit(ctx.db, ctx, "settings.update", "settings", ctx.orgId, { before, after: row });
  return row;
}

// ------------------------------------------------------------------ members
export async function listMembers(ctx: Ctx) {
  return ctx.db
    .select({ userId: t.users.id, name: t.users.name, email: t.users.email, role: t.organisationMembers.role, createdAt: t.organisationMembers.createdAt })
    .from(t.organisationMembers)
    .innerJoin(t.users, eq(t.users.id, t.organisationMembers.userId))
    .where(eq(t.organisationMembers.orgId, ctx.orgId));
}

export async function addMember(ctx: Ctx, input: { email: string; name: string; role: Role; password: string }) {
  requirePerm(ctx, "members.manage");
  const email = input.email.trim().toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(email)) throw badRequest("Invalid email");
  return ctx.db.transaction(async (tx) => {
    let [u] = await tx.select().from(t.users).where(eq(t.users.email, email));
    if (!u) {
      if (input.password.length < 10) throw badRequest("Temporary password must be at least 10 characters");
      [u] = await tx.insert(t.users).values({ email, name: input.name || email, passwordHash: hashPassword(input.password) }).returning();
    }
    await tx.insert(t.organisationMembers).values({ orgId: ctx.orgId, userId: u.id, role: input.role }).onConflictDoUpdate({ target: [t.organisationMembers.orgId, t.organisationMembers.userId], set: { role: input.role } });
    await audit(tx, ctx, "member.upsert", "user", u.id, { after: { email, role: input.role } });
  });
}

export async function removeMember(ctx: Ctx, userId: string) {
  requirePerm(ctx, "members.manage");
  if (userId === ctx.userId) throw badRequest("You cannot remove yourself");
  await ctx.db.delete(t.organisationMembers).where(and(eq(t.organisationMembers.orgId, ctx.orgId), eq(t.organisationMembers.userId, userId)));
  await ctx.db.delete(t.sessions).where(and(eq(t.sessions.orgId, ctx.orgId), eq(t.sessions.userId, userId)));
  await audit(ctx.db, ctx, "member.remove", "user", userId, {});
}

// ------------------------------------------------------------------ periods
export async function listPeriods(ctx: Ctx) {
  // ensure monthly periods exist for the current and previous FY
  const fy = fyOf(todayISO());
  for (const start of [fy.startYear - 1, fy.startYear]) {
    for (let i = 0; i < 12; i++) {
      const y = start + Math.floor((3 + i) / 12);
      const m = ((3 + i) % 12) + 1;
      const s = `${y}-${String(m).padStart(2, "0")}-01`;
      const e = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
      const label = new Date(s + "T00:00:00Z").toLocaleString("en-IN", { month: "short", year: "numeric", timeZone: "UTC" });
      await ctx.db.insert(t.financialPeriods).values({ orgId: ctx.orgId, label, startDate: s, endDate: e }).onConflictDoNothing();
    }
  }
  return ctx.db.select().from(t.financialPeriods).where(eq(t.financialPeriods.orgId, ctx.orgId)).orderBy(desc(t.financialPeriods.startDate));
}

export async function setPeriodLock(ctx: Ctx, id: string, locked: boolean, reason?: string) {
  requirePerm(ctx, "period.lock");
  const [row] = await ctx.db.update(t.financialPeriods).set({ locked, lockedBy: locked ? ctx.userId : null, lockedAt: locked ? new Date() : null }).where(and(eq(t.financialPeriods.id, id), eq(t.financialPeriods.orgId, ctx.orgId))).returning();
  if (!row) throw notFound();
  await audit(ctx.db, ctx, locked ? "period.lock" : "period.unlock", "financial_period", id, { after: { label: row.label, locked }, reason });
  return row;
}

// ------------------------------------------------------------------ notifications
/** Generate due/overdue reminders (idempotent via dedupe keys). Called when the app shell loads. */
export async function refreshDueNotifications(ctx: Ctx) {
  const today = todayISO();
  const settled = sql<string>`(select coalesce(sum(a.amount),0) from payment_allocations a where a.invoice_id = "invoices"."id" and a.status='active')`;
  const rows = await ctx.db
    .select({ id: t.invoices.id, number: t.invoices.number, type: t.invoices.type, dueDate: t.invoices.dueDate, total: t.invoices.grandTotal, settled, party: t.parties.name })
    .from(t.invoices)
    .innerJoin(t.parties, eq(t.parties.id, t.invoices.partyId))
    .where(and(eq(t.invoices.orgId, ctx.orgId), eq(t.invoices.state, "finalised"), sql`${t.invoices.grandTotal} > ${settled}`, sql`${t.invoices.dueDate} <= (${today}::date + 3)`));
  for (const r of rows) {
    const out = toMoney(D(r.total).minus(r.settled));
    const days = daysBetween(r.dueDate, today);
    if (days > 0) await notify(ctx.db, ctx.orgId, { kind: "overdue", severity: "error", title: `${r.number} is overdue`, body: `${r.party} · ₹${out} outstanding · due ${r.dueDate}`, link: `/invoices/${r.id}`, dedupeKey: `overdue:${r.id}` });
    else await notify(ctx.db, ctx.orgId, { kind: "due_soon", severity: "warning", title: `${r.number} due ${days === 0 ? "today" : "in " + -days + " day(s)"}`, body: `${r.party} · ₹${out} ${r.type === "sales" ? "to collect" : "to pay"}`, link: `/invoices/${r.id}`, dedupeKey: `due:${r.id}` });
  }
}

export async function listNotifications(ctx: Ctx, limit = 30) {
  const rows = await ctx.db.select().from(t.notifications).where(eq(t.notifications.orgId, ctx.orgId)).orderBy(desc(t.notifications.createdAt)).limit(limit);
  const [{ unread }] = await ctx.db.select({ unread: sql<number>`count(*)::int` }).from(t.notifications).where(and(eq(t.notifications.orgId, ctx.orgId), isNull(t.notifications.readAt)));
  return { rows, unread };
}
export async function markNotificationsRead(ctx: Ctx, ids?: string[]) {
  await ctx.db.update(t.notifications).set({ readAt: new Date() }).where(and(eq(t.notifications.orgId, ctx.orgId), isNull(t.notifications.readAt), ids?.length ? inArray(t.notifications.id, ids) : undefined));
}

// ------------------------------------------------------------------ audit & search
export async function listAudit(ctx: Ctx, opts: { entityType?: string; entityId?: string; limit?: number } = {}) {
  requirePerm(ctx, "read");
  return ctx.db
    .select({ id: t.auditLogs.id, action: t.auditLogs.action, entityType: t.auditLogs.entityType, entityId: t.auditLogs.entityId, before: t.auditLogs.before, after: t.auditLogs.after, reason: t.auditLogs.reason, createdAt: t.auditLogs.createdAt, user: t.users.name })
    .from(t.auditLogs)
    .leftJoin(t.users, eq(t.users.id, t.auditLogs.userId))
    .where(and(eq(t.auditLogs.orgId, ctx.orgId), opts.entityType ? eq(t.auditLogs.entityType, opts.entityType) : undefined, opts.entityId ? eq(t.auditLogs.entityId, opts.entityId) : undefined))
    .orderBy(desc(t.auditLogs.createdAt))
    .limit(opts.limit ?? 200);
}

export async function globalSearch(ctx: Ctx, q: string) {
  const s = q.trim();
  if (s.length < 2) return [];
  const like = `%${s}%`;
  const amt = s.replace(/[₹,\s]/g, "");
  const isAmt = /^\d+(\.\d+)?$/.test(amt);
  const invs = await ctx.db
    .select({ id: t.invoices.id, number: t.invoices.number, type: t.invoices.type, party: t.parties.name, total: t.invoices.grandTotal, state: t.invoices.state })
    .from(t.invoices)
    .innerJoin(t.parties, eq(t.parties.id, t.invoices.partyId))
    .where(and(eq(t.invoices.orgId, ctx.orgId), or(ilike(t.invoices.number, like), ilike(t.parties.name, like), ilike(t.parties.gstin, like), ilike(t.invoices.reference, like), isAmt ? eq(t.invoices.grandTotal, toMoney(amt)) : undefined)))
    .limit(8);
  const parties = await ctx.db.select({ id: t.parties.id, name: t.parties.name, kind: t.parties.kind, gstin: t.parties.gstin }).from(t.parties).where(and(eq(t.parties.orgId, ctx.orgId), or(ilike(t.parties.name, like), ilike(t.parties.gstin, like)))).limit(5);
  const txns = await ctx.db
    .select({ id: t.bankTransactions.id, date: t.bankTransactions.txnDate, desc: t.bankTransactions.description, amount: t.bankTransactions.amount, direction: t.bankTransactions.direction, utr: t.bankTransactions.utr })
    .from(t.bankTransactions)
    .where(and(eq(t.bankTransactions.orgId, ctx.orgId), or(ilike(t.bankTransactions.utr, like), ilike(t.bankTransactions.reference, like), ilike(t.bankTransactions.description, like), isAmt ? eq(t.bankTransactions.amount, toMoney(amt)) : undefined)))
    .limit(8);
  const pays = await ctx.db
    .select({ id: t.payments.id, ref: t.payments.reference, amount: t.payments.amount, date: t.payments.paymentDate, party: t.parties.name })
    .from(t.payments)
    .leftJoin(t.parties, eq(t.parties.id, t.payments.partyId))
    .where(and(eq(t.payments.orgId, ctx.orgId), ilike(t.payments.reference, like)))
    .limit(5);
  return [
    ...invs.map((i) => ({ group: "Invoices", title: `${i.number} · ${i.party}`, subtitle: `${i.type === "sales" ? "Sales" : "Purchase"} · ₹${i.total} · ${i.state}`, href: `/invoices/${i.id}` })),
    ...parties.map((p) => ({ group: p.kind === "vendor" ? "Vendors" : "Customers", title: p.name, subtitle: p.gstin ?? p.kind, href: `/invoices?party=${p.id}` })),
    ...txns.map((x) => ({ group: "Bank transactions", title: x.desc.slice(0, 70), subtitle: `${x.date} · ${x.direction === "credit" ? "+" : "−"}₹${x.amount}${x.utr ? " · " + x.utr : ""}`, href: `/bank?tab=reconciliation&txn=${x.id}` })),
    ...pays.map((p) => ({ group: "Payments", title: `Ref ${p.ref}`, subtitle: `${p.party ?? ""} · ₹${p.amount} · ${p.date}`, href: `/accounts?tab=ledger` })),
  ];
}
