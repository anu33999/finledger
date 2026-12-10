import { api, readJson } from "@/server/auth";
import { AppError } from "@/server/core";
import { confirmInvoiceUpload, discardUpload, type ConfirmInput } from "@/server/uploads";

export const POST = api<{ id: string }>(async (req, s, p) => {
  const b = await readJson<{ action: "confirm" | "discard" } & Partial<ConfirmInput>>(req);
  if (b.action === "discard") { await discardUpload(s, p.id); return { ok: true }; }
  if (b.action === "confirm") return confirmInvoiceUpload(s, p.id, b as ConfirmInput);
  throw new AppError(400, "Unknown action");
});
