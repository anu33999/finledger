import { api, rateLimit } from "@/server/auth";
import { AppError } from "@/server/core";
import { receiveInvoiceUploads, uploadHistoryList } from "@/server/uploads";

export const GET = api(async (_req, s) => uploadHistoryList(s, "invoice"));

export const POST = api(async (req, s) => {
  await rateLimit("upload", 30, 60_000);
  const form = await req.formData();
  const files = form.getAll("files").filter((f): f is File => f instanceof File);
  if (!files.length) throw new AppError(400, "No files received");
  if (files.length > 25) throw new AppError(400, "Upload at most 25 files at a time");
  const payload = await Promise.all(files.map(async (f) => ({ name: f.name, data: Buffer.from(await f.arrayBuffer()) })));
  return { results: await receiveInvoiceUploads(s, payload) };
});
