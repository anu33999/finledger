import { api } from "@/server/auth";
import { listTransactions } from "@/server/bank";

export const GET = api(async (req, s) => {
  const u = new URL(req.url).searchParams;
  return listTransactions(s.db, s.orgId, {
    bankAccountId: u.get("bank") || undefined,
    status: u.get("status") || undefined,
    direction: (u.get("direction") as "credit" | "debit") || undefined,
    from: u.get("from") || undefined,
    to: u.get("to") || undefined,
    q: u.get("q") || undefined,
    page: Number(u.get("page")) || 1,
    pageSize: Number(u.get("pageSize")) || 50,
  });
});
