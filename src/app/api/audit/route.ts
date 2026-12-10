import { api } from "@/server/auth";
import { listAudit } from "@/server/admin";

export const GET = api(async (req, s) => {
  const u = new URL(req.url).searchParams;
  return listAudit(s, { entityType: u.get("type") || undefined, entityId: u.get("id") || undefined });
});
