import { NextResponse } from "next/server";
import { login, rateLimit, errorResponse, readJson } from "@/server/auth";

export async function POST(req: Request) {
  try {
    await rateLimit("login", 10, 60_000);
    const { email, password } = await readJson<{ email: string; password: string }>(req);
    await login(String(email ?? ""), String(password ?? ""));
    return NextResponse.json({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}
