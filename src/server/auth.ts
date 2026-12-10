import "server-only";
import crypto from "node:crypto";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { NextResponse } from "next/server";
import { and, eq, gt } from "drizzle-orm";
import { getDb } from "@/db/client";
import * as t from "@/db/schema";
import { AppError, type Ctx, type Role } from "./core";
import { verifyPassword } from "./crypto";

export const SESSION_COOKIE = "fl_session";
const SESSION_DAYS = 14;
const tokenHash = (tok: string) => crypto.createHash("sha256").update(tok).digest("hex");

export async function createSession(userId: string, orgId: string) {
  const db = await getDb();
  const token = crypto.randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86400_000);
  await db.insert(t.sessions).values({ id: tokenHash(token), userId, orgId, expiresAt });
  (await cookies()).set(SESSION_COOKIE, token, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", expires: expiresAt });
}

export async function destroySession() {
  const jar = await cookies();
  const tok = jar.get(SESSION_COOKIE)?.value;
  if (tok) (await getDb()).delete(t.sessions).where(eq(t.sessions.id, tokenHash(tok))).catch(() => {});
  jar.delete(SESSION_COOKIE);
}

export interface Session extends Ctx {
  user: { id: string; name: string; email: string };
  org: { id: string; name: string; isDemo: boolean };
}

export async function getSession(): Promise<Session | null> {
  const tok = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!tok) return null;
  const db = await getDb();
  const [row] = await db
    .select({ userId: t.users.id, name: t.users.name, email: t.users.email, orgId: t.organisations.id, orgName: t.organisations.name, isDemo: t.organisations.isDemo, role: t.organisationMembers.role })
    .from(t.sessions)
    .innerJoin(t.users, eq(t.users.id, t.sessions.userId))
    .innerJoin(t.organisations, eq(t.organisations.id, t.sessions.orgId))
    .innerJoin(t.organisationMembers, and(eq(t.organisationMembers.orgId, t.sessions.orgId), eq(t.organisationMembers.userId, t.sessions.userId)))
    .where(and(eq(t.sessions.id, tokenHash(tok)), gt(t.sessions.expiresAt, new Date())));
  if (!row) return null;
  return { db, orgId: row.orgId, userId: row.userId, role: row.role as Role, user: { id: row.userId, name: row.name, email: row.email }, org: { id: row.orgId, name: row.orgName, isDemo: row.isDemo } };
}

export async function requireSession() {
  const s = await getSession();
  if (!s) redirect("/login");
  return s;
}

export async function login(email: string, password: string) {
  const db = await getDb();
  const [u] = await db.select().from(t.users).where(eq(t.users.email, email.trim().toLowerCase()));
  // constant work whether or not the user exists
  const ok = u ? verifyPassword(password, u.passwordHash) : (verifyPassword(password, "scrypt$AAAAAAAAAAAAAAAAAAAAAA==$" + "A".repeat(86) + "=="), false);
  if (!u || !ok) throw new AppError(401, "Incorrect email or password", "unauthorised");
  const [m] = await db.select().from(t.organisationMembers).where(eq(t.organisationMembers.userId, u.id)).limit(1);
  if (!m) throw new AppError(403, "This user is not a member of any organisation", "forbidden");
  await createSession(u.id, m.orgId);
}

// ------------------------------------------------------------------ rate limiting (per instance; use Redis/Upstash when running several instances)
const buckets = new Map<string, { n: number; reset: number }>();
export async function rateLimit(key: string, limit: number, windowMs: number) {
  const h = await headers();
  const ip = h.get("x-forwarded-for")?.split(",")[0].trim() || h.get("x-real-ip") || "local";
  const k = `${key}:${ip}`;
  const now = Date.now();
  const b = buckets.get(k);
  if (!b || b.reset < now) { buckets.set(k, { n: 1, reset: now + windowMs }); return; }
  if (++b.n > limit) throw new AppError(429, "Too many requests. Try again shortly.", "rate_limited");
}

// ------------------------------------------------------------------ API wrapper
type Handler<P> = (req: Request, ctx: Session, params: P) => Promise<unknown>;

/** Authenticated JSON route: session check, same-origin check on writes, consistent error shape, no stack traces leaked. */
export function api<P = Record<string, string>>(handler: Handler<P>) {
  return async (req: Request, routeCtx: { params: Promise<P> }) => {
    try {
      if (req.method !== "GET" && req.method !== "HEAD") {
        const origin = req.headers.get("origin");
        const host = req.headers.get("host");
        if (origin && host && new URL(origin).host !== host) throw new AppError(403, "Cross-origin request blocked", "forbidden");
      }
      const s = await getSession();
      if (!s) throw new AppError(401, "Sign in required", "unauthorised");
      const out = await handler(req, s, (await routeCtx.params) ?? ({} as P));
      if (out instanceof Response) return out;
      return NextResponse.json(out ?? { ok: true });
    } catch (e) {
      return errorResponse(e);
    }
  };
}

export function errorResponse(e: unknown) {
  const err = e as { status?: number; message?: string; code?: string; details?: unknown };
  const status = typeof err.status === "number" && err.status >= 400 && err.status < 600 ? err.status : 500;
  if (status === 500) console.error("[api]", e instanceof Error ? e.message : e);
  return NextResponse.json({ error: status === 500 ? "Something went wrong. The change was not saved." : err.message, code: err.code ?? "error", details: status === 500 ? undefined : err.details }, { status });
}

export async function readJson<T = Record<string, unknown>>(req: Request): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    throw new AppError(400, "Invalid JSON body");
  }
}
