import { api, readJson } from "@/server/auth";
import { updateTaxRate } from "@/server/admin";

export const PATCH = api<{ id: string }>(async (req, s, p) => {
  const b = await readJson<{ rate: unknown; reason?: string }>(req);
  return updateTaxRate(s, p.id, b.rate, b.reason);
});
