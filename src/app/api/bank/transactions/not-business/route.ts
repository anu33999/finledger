import { api, readJson } from "@/server/auth";
import { setNotBusiness } from "@/server/recon";

export const POST = api(async (req, s) => {
  const b = await readJson<{ ids: string[]; on: boolean }>(req);
  return setNotBusiness(s, Array.isArray(b.ids) ? b.ids.map(String) : [], b.on !== false);
});
