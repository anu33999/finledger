import { NextResponse } from "next/server";
import { cookies } from "next/headers";

export async function POST(req: Request) {
  const { year } = (await req.json().catch(() => ({}))) as { year?: number };
  if (!year || year < 2000 || year > 2100) return NextResponse.json({ error: "Invalid year" }, { status: 400 });
  (await cookies()).set("fy", String(year), { path: "/", sameSite: "lax", maxAge: 60 * 60 * 24 * 365 });
  return NextResponse.json({ ok: true });
}
