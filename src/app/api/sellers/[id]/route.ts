import { api, readJson } from "@/server/auth";
import { archiveSeller, updateSeller } from "@/server/sellers";

export const PATCH = api<{ id: string }>(async (req, s, p) => updateSeller(s, p.id, await readJson<unknown>(req)));
export const DELETE = api<{ id: string }>(async (_req, s, p) => archiveSeller(s, p.id));
