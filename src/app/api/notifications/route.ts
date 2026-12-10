import { api, readJson } from "@/server/auth";
import { listNotifications, markNotificationsRead } from "@/server/admin";

export const GET = api(async (_req, s) => listNotifications(s));
export const POST = api(async (req, s) => {
  const b = await readJson<{ ids?: string[] }>(req);
  await markNotificationsRead(s, b.ids);
  return { ok: true };
});
