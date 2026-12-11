import { api, readJson } from "@/server/auth";
import { AppError } from "@/server/core";
import { updateLetterhead, updateProfile, updateSettings } from "@/server/admin";

export const PUT = api(async (req, s) => {
  const b = await readJson<{ kind: "profile" | "app" | "letterhead"; data: unknown; sellerId?: string | null }>(req);
  if (b.kind === "profile") return updateProfile(s, b.data);
  if (b.kind === "app") return updateSettings(s, b.data);
  if (b.kind === "letterhead") return updateLetterhead(s, b.data, b.sellerId);
  throw new AppError(400, "Unknown settings kind");
});
