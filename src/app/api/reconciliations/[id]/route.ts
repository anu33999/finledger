import { api, readJson } from "@/server/auth";
import { unreconcile } from "@/server/recon";

export const POST = api<{ id: string }>(async (req, s, p) => {
  const b = await readJson<{ reason: string }>(req);
  await unreconcile(s, p.id, b.reason);
  return { ok: true };
});
