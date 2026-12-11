import { api, readJson } from "@/server/auth";
import { createSeller, listSellers } from "@/server/sellers";

export const GET = api(async (_req, s) => listSellers(s.db, s.orgId));
export const POST = api(async (req, s) => createSeller(s, await readJson<unknown>(req)));
