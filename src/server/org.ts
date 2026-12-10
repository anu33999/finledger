import type { DB, Executor } from "@/db/client";
import * as t from "@/db/schema";
import { seedLedger } from "./ledger";
import { hashPassword } from "./crypto";
import { badRequest, type Role } from "./core";
import { eq } from "drizzle-orm";

export const DEFAULT_TAX_RATES = [
  { name: "GST 0%", percentage: "0", category: "zero_rated" as const, description: "Custom initial configuration — validate before relying on it for compliance." },
  { name: "GST 10%", percentage: "10", category: "standard" as const, description: "Custom initial configuration — not a standard Indian GST slab." },
  { name: "GST 15%", percentage: "15", category: "standard" as const, description: "Custom initial configuration — not a standard Indian GST slab." },
];

export function fyOf(date: string) {
  const [y, m] = date.split("-").map(Number);
  const start = m >= 4 ? y : y - 1;
  return { label: `FY ${start}-${String((start + 1) % 100).padStart(2, "0")}`, start: `${start}-04-01`, end: `${start + 1}-03-31`, startYear: start };
}

export async function seedOrganisation(db: Executor, orgId: string, companyName: string, state = "") {
  await seedLedger(db, orgId);
  await db.insert(t.taxRates).values(DEFAULT_TAX_RATES.map((r) => ({ ...r, orgId, effectiveFrom: "2000-01-01", jurisdiction: "India" })));
  await db.insert(t.businessProfiles).values({ orgId, companyName, state }).onConflictDoNothing();
  await db.insert(t.applicationSettings).values({ orgId }).onConflictDoNothing();
}

export async function createUserWithOrg(db: DB, input: { email: string; name: string; password: string; companyName: string; state?: string; isDemo?: boolean; role?: Role }) {
  const email = input.email.trim().toLowerCase();
  if (input.password.length < 10) throw badRequest("Password must be at least 10 characters");
  return db.transaction(async (tx) => {
    const existing = await tx.select({ id: t.users.id }).from(t.users).where(eq(t.users.email, email));
    if (existing.length) throw badRequest("An account with this email already exists");
    const [user] = await tx.insert(t.users).values({ email, name: input.name, passwordHash: hashPassword(input.password) }).returning();
    const [org] = await tx.insert(t.organisations).values({ name: input.companyName, isDemo: !!input.isDemo }).returning();
    await tx.insert(t.organisationMembers).values({ orgId: org.id, userId: user.id, role: input.role ?? "admin" });
    await seedOrganisation(tx, org.id, input.companyName, input.state);
    return { user, org };
  });
}
