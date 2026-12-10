import { api, readJson } from "@/server/auth";
import { createTaxRate, listTaxRates } from "@/server/admin";
import { activeTaxRates } from "@/server/invoices";

export const GET = api(async (req, s) => (new URL(req.url).searchParams.get("active") ? activeTaxRates(s.db, s.orgId, new URL(req.url).searchParams.get("on") || undefined) : listTaxRates(s)));
export const POST = api(async (req, s) => createTaxRate(s, await readJson(req)));
