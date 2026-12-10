import { api, rateLimit } from "@/server/auth";
import { AppError } from "@/server/core";
import { listStatements, stageStatement } from "@/server/bank";

export const GET = api(async (_req, s) => listStatements(s.db, s.orgId));

export const POST = api(async (req, s) => {
  await rateLimit("upload", 30, 60_000);
  const form = await req.formData();
  const file = form.get("file");
  const bankAccountId = String(form.get("bankAccountId") ?? "");
  const password = form.get("password") ? String(form.get("password")) : undefined; // used once in memory, never stored or logged
  if (!(file instanceof File)) throw new AppError(400, "No file received");
  if (!bankAccountId) throw new AppError(400, "Choose a bank account");
  return stageStatement(s, bankAccountId, { name: file.name, data: Buffer.from(await file.arrayBuffer()) }, password);
});
