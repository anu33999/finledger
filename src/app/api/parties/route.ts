import { api, readJson } from "@/server/auth";
import { createParty, listParties } from "@/server/invoices";
import type { PartyInput } from "@/lib/schemas";

export const GET = api(async (_req, s) => listParties(s.db, s.orgId));
export const POST = api(async (req, s) => createParty(s.db, s, await readJson<PartyInput>(req)));
