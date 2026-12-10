import { api, readJson } from "@/server/auth";
import { setPeriodLock } from "@/server/admin";

export const POST = api<{ id: string }>(async (req, s, p) => {
  const b = await readJson<{ locked: boolean; reason?: string }>(req);
  return setPeriodLock(s, p.id, !!b.locked, b.reason);
});
