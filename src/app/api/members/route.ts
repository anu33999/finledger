import { api, readJson } from "@/server/auth";
import { addMember, listMembers, removeMember } from "@/server/admin";
import type { Role } from "@/server/core";

export const GET = api(async (_req, s) => listMembers(s));
export const POST = api(async (req, s) => {
  const b = await readJson<{ email: string; name: string; role: Role; password: string }>(req);
  await addMember(s, b);
  return { ok: true };
});
export const DELETE = api(async (req, s) => {
  await removeMember(s, new URL(req.url).searchParams.get("user") ?? "");
  return { ok: true };
});
