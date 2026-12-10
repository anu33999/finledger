import { api, readJson } from "@/server/auth";
import { AppError } from "@/server/core";
import { discardStatement, importStatement, remapStatement } from "@/server/bank";
import type { ColumnMapping } from "@/server/extract/statement";

export const POST = api<{ id: string }>(async (req, s, p) => {
  const b = await readJson<{ action: "map" | "import" | "discard"; mapping?: ColumnMapping; includeReviewRows?: number[] }>(req);
  if (b.action === "map" && b.mapping) return remapStatement(s, p.id, b.mapping);
  if (b.action === "import") {
    const r = await importStatement(s, p.id, { includeReviewRows: b.includeReviewRows });
    return { already: r.already, counts: r.counts, auto: r.auto };
  }
  if (b.action === "discard") { await discardStatement(s, p.id); return { ok: true }; }
  throw new AppError(400, "Unknown action");
});
