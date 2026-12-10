import { api } from "@/server/auth";
import { requirePerm } from "@/server/core";
import { buildExport } from "@/server/export-reports";
import { render } from "@/server/exports";
import { audit } from "@/server/core";

export const GET = api(async (req, s) => {
  requirePerm(s, "export");
  const u = new URL(req.url).searchParams;
  const format = (u.get("format") ?? "csv") as "csv" | "xlsx" | "pdf";
  if (!["csv", "xlsx", "pdf"].includes(format)) throw new Error("bad format");
  const table = await buildExport(s, u.get("report") ?? "", Object.fromEntries(u.entries()));
  const out = await render(table, format);
  await audit(s.db, s, "export", "report", u.get("report"), { after: { format, rows: table.rows.length } });
  return new Response(new Uint8Array(out.body), { headers: { "Content-Type": out.type, "Content-Disposition": `attachment; filename="${out.name}"`, "Cache-Control": "private, no-store" } });
});
