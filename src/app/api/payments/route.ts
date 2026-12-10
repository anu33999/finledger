import { api, readJson } from "@/server/auth";
import { recordPayment, unappliedPayments } from "@/server/invoices";
import type { PaymentInput } from "@/lib/schemas";

export const GET = api(async (req, s) => unappliedPayments(s.db, s.orgId, new URL(req.url).searchParams.get("party") || undefined));
export const POST = api(async (req, s) => recordPayment(s, await readJson<PaymentInput>(req), req.headers.get("idempotency-key")));
