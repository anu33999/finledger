import { api } from "@/server/auth";
import { globalSearch } from "@/server/admin";

export const GET = api(async (req, s) => globalSearch(s, new URL(req.url).searchParams.get("q") ?? ""));
