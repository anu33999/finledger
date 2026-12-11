import "server-only";
import { eq } from "drizzle-orm";
import * as t from "@/db/schema";
import { can, type Ctx } from "./core";
import { activeTaxRates, listParties } from "./invoices";
import { listBankAccounts } from "./bank";
import { listSellers } from "./sellers";

/** Everything the invoice editor needs, serialisable for a client component. */
export async function editorData(ctx: Ctx) {
  const [sellers, [settings], parties, rates, banks] = await Promise.all([
    listSellers(ctx.db, ctx.orgId, { includeArchived: true }),
    ctx.db.select().from(t.applicationSettings).where(eq(t.applicationSettings.orgId, ctx.orgId)),
    listParties(ctx.db, ctx.orgId),
    ctx.db.select().from(t.taxRates).where(eq(t.taxRates.orgId, ctx.orgId)),
    listBankAccounts(ctx.db, ctx.orgId),
  ]);
  const active = await activeTaxRates(ctx.db, ctx.orgId);
  return {
    /** The main business. `sellers` holds it first, then any extra business profiles (archived ones too, for old invoices). */
    profile: sellers[0],
    sellers,
    canSetLetterhead: can(ctx.role, "settings.manage"),
    settings: { taxRounding: settings.taxRounding as "line" | "invoice", roundOffTotal: settings.roundOffTotal },
    parties: parties.map((p) => ({ id: p.id, kind: p.kind, name: p.name, gstin: p.gstin, state: p.state, country: p.country, billingAddress: p.billingAddress, email: p.email })),
    rates: rates.map((r) => ({ id: r.id, name: r.name, percentage: r.percentage, category: r.category, active: active.some((a) => a.id === r.id), effectiveFrom: r.effectiveFrom, effectiveTo: r.effectiveTo })),
    banks: banks.map((b) => ({ id: b.id, label: `${b.nickname} ••${b.accountLast4}` })),
  };
}
export type EditorData = Awaited<ReturnType<typeof editorData>>;
