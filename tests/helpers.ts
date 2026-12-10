import { createMemoryDb, type DB } from "@/db/client";
import * as t from "@/db/schema";
import { eq } from "drizzle-orm";
import { createUserWithOrg } from "@/server/org";
import { setStorageDriver, type StorageDriver } from "@/server/storage";
import type { Ctx, Role } from "@/server/core";
import { createParty } from "@/server/invoices";

class MemoryStorage implements StorageDriver {
  files = new Map<string, Buffer>();
  async put(orgId: string, data: Buffer, ext: string) { const k = `${orgId}/${crypto.randomUUID()}.${ext}`; this.files.set(k, data); return k; }
  async get(k: string) { return this.files.get(k)!; }
}

let shared: DB | null = null;
export async function setup(opts: { fresh?: boolean; company?: string; state?: string; gstin?: string } = {}) {
  setStorageDriver(new MemoryStorage());
  const db = opts.fresh || !shared ? await createMemoryDb() : shared;
  if (!shared) shared = db;
  const email = `u${crypto.randomUUID().slice(0, 8)}@test.local`;
  const { user, org } = await createUserWithOrg(db, { email, name: "Test Admin", password: "correct-horse-battery", companyName: opts.company ?? "Kreatif Test Pvt Ltd", state: opts.state ?? "Telangana" });
  if (opts.gstin) await db.update(t.businessProfiles).set({ gstin: opts.gstin }).where(eq(t.businessProfiles.orgId, org.id));
  const ctx: Ctx = { db, orgId: org.id, userId: user.id, role: "admin" };
  const rates = await db.select().from(t.taxRates).where(eq(t.taxRates.orgId, org.id));
  const rate = (pct: string) => rates.find((r) => Number(r.percentage) === Number(pct))!.id;
  const as = (role: Role): Ctx => ({ ...ctx, role });
  const customer = await createParty(db, ctx, { kind: "customer", name: "Studio North", state: "Telangana", gstin: "36ABCDE1234F1Z5" });
  const vendor = await createParty(db, ctx, { kind: "vendor", name: "Vertex Supplies", state: "Karnataka", gstin: "29PQRSX9876K1Z2" });
  return { db, ctx, org, user, rate, as, customer, vendor };
}

export const line = (taxRateId: string, unitPrice: string, quantity = "1", extra: Record<string, string> = {}) => ({ name: "Consulting", quantity, unitPrice, taxRateId, ...extra });
