import { NextResponse } from "next/server";
import { getDb } from "@/db/client";
import { createUserWithOrg } from "@/server/org";
import { createSession, rateLimit, errorResponse, readJson } from "@/server/auth";

export async function POST(req: Request) {
  try {
    await rateLimit("signup", 5, 60_000);
    const b = await readJson<{ email: string; name: string; password: string; companyName: string; state?: string }>(req);
    if (!b.email || !b.name || !b.companyName) return NextResponse.json({ error: "Name, email and company are required" }, { status: 400 });
    const db = await getDb();
    const { user, org } = await createUserWithOrg(db, { email: b.email, name: b.name, password: b.password ?? "", companyName: b.companyName, state: b.state });
    await createSession(user.id, org.id);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}
