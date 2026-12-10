import { api } from "@/server/auth";
import { accountsCharts, accountsSummary, partyLedger, journal } from "@/server/reports";
import { trialBalance } from "@/server/ledger";

export const GET = api(async (req, s) => {
  const u = new URL(req.url).searchParams;
  const f = { from: u.get("from") ?? "1900-01-01", to: u.get("to") ?? "2999-12-31", partyId: u.get("party") || undefined, type: (u.get("type") as "sales" | "purchase") || undefined, bankAccountId: u.get("bank") || undefined };
  const view = u.get("view") ?? "summary";
  if (view === "ledger") return partyLedger(s.db, s.orgId, { ...f, account: (u.get("account") as "AR" | "AP") || "AR" });
  if (view === "journal") return journal(s.db, s.orgId, f);
  if (view === "trial") return trialBalance(s.db, s.orgId);
  return { summary: await accountsSummary(s.db, s.orgId, f), charts: await accountsCharts(s.db, s.orgId, f) };
});
