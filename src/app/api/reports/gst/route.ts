import { api } from "@/server/auth";
import { gstBreakdowns, gstTotals } from "@/server/reports";

export const GET = api(async (req, s) => {
  const u = new URL(req.url).searchParams;
  const f = { from: u.get("from") ?? "1900-01-01", to: u.get("to") ?? "2999-12-31", partyId: u.get("party") || undefined, type: (u.get("type") as "sales" | "purchase") || undefined, rate: u.get("rate") || undefined };
  return { totals: await gstTotals(s.db, s.orgId, f), breakdowns: await gstBreakdowns(s.db, s.orgId, f) };
});
