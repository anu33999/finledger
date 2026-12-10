import { api, rateLimit, readJson } from "@/server/auth";
import { createBankAccount, listBankAccounts, revealAccountNumber } from "@/server/bank";

export const GET = api(async (req, s) => {
  const reveal = new URL(req.url).searchParams.get("reveal");
  if (reveal) {
    await rateLimit(`reveal:${s.userId}`, 10, 60_000);
    return { accountNumber: await revealAccountNumber(s, reveal) };
  }
  return listBankAccounts(s.db, s.orgId);
});
export const POST = api(async (req, s) => createBankAccount(s, await readJson(req)));
