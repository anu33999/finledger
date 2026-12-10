import { and, eq, lte, gte, sql } from "drizzle-orm";
import type { DB, Executor, Tx } from "@/db/client";
import * as t from "@/db/schema";

export type Role = "admin" | "finance_manager" | "accountant" | "auditor";

export interface Ctx {
  db: DB;
  orgId: string;
  userId: string | null;
  role: Role;
}

export class AppError extends Error {
  constructor(public status: number, message: string, public code = "error", public details?: unknown) {
    super(message);
  }
}
export const badRequest = (m: string, details?: unknown) => new AppError(400, m, "bad_request", details);
export const notFound = (m = "Not found") => new AppError(404, m, "not_found");
export const conflict = (m: string, details?: unknown) => new AppError(409, m, "conflict", details);
export const forbidden = (m = "You do not have permission for this action") => new AppError(403, m, "forbidden");

export type Permission =
  | "read"
  | "export"
  | "invoice.write"
  | "invoice.finalise"
  | "invoice.cancel"
  | "payment.write"
  | "bank.write"
  | "reconcile"
  | "tax.manage"
  | "period.lock"
  | "settings.manage"
  | "members.manage";

const ROLE_PERMS: Record<Role, Permission[] | "all"> = {
  admin: "all",
  finance_manager: ["read", "export", "invoice.write", "invoice.finalise", "invoice.cancel", "payment.write", "bank.write", "reconcile", "tax.manage", "period.lock", "settings.manage"],
  accountant: ["read", "export", "invoice.write", "invoice.finalise", "payment.write", "bank.write", "reconcile"],
  auditor: ["read", "export"],
};
export const ROLE_LABEL: Record<Role, string> = {
  admin: "Administrator",
  finance_manager: "Finance Manager",
  accountant: "Accountant",
  auditor: "Read-only Auditor",
};

export const can = (role: Role, p: Permission) => ROLE_PERMS[role] === "all" || (ROLE_PERMS[role] as Permission[]).includes(p);
export function requirePerm(ctx: Ctx, p: Permission) {
  if (!can(ctx.role, p)) throw forbidden();
}

export async function audit(
  db: Executor,
  ctx: Ctx,
  action: string,
  entityType: string,
  entityId: string | null,
  data: { before?: unknown; after?: unknown; reason?: string | null } = {},
) {
  await db.insert(t.auditLogs).values({
    orgId: ctx.orgId,
    userId: ctx.userId,
    action,
    entityType,
    entityId,
    before: (data.before ?? null) as object | null,
    after: (data.after ?? null) as object | null,
    reason: data.reason ?? null,
  });
}

export async function notify(
  db: Executor,
  orgId: string,
  n: { kind: string; title: string; body?: string; link?: string; severity?: "info" | "success" | "warning" | "error"; dedupeKey?: string },
) {
  await db
    .insert(t.notifications)
    .values({ orgId, kind: n.kind, title: n.title, body: n.body ?? "", link: n.link, severity: n.severity ?? "info", dedupeKey: n.dedupeKey })
    .onConflictDoNothing();
}

/** Reject writes dated inside a locked financial period. */
export async function assertPeriodOpen(db: Executor, orgId: string, date: string) {
  const locked = await db
    .select({ label: t.financialPeriods.label })
    .from(t.financialPeriods)
    .where(and(eq(t.financialPeriods.orgId, orgId), eq(t.financialPeriods.locked, true), lte(t.financialPeriods.startDate, date), gte(t.financialPeriods.endDate, date)))
    .limit(1);
  if (locked.length) throw conflict(`The financial period ${locked[0].label} is locked. Changes dated ${date} are not allowed.`);
}

/** Serialise competing writers on the same logical key inside a transaction (e.g. two uploads of one file). */
export async function advisoryLock(tx: Tx, key: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}

export function isUniqueViolation(e: unknown): boolean {
  const err = e as { code?: string; cause?: { code?: string } };
  return err?.code === "23505" || err?.cause?.code === "23505";
}
