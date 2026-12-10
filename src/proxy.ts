import { NextResponse, type NextRequest } from "next/server";

// Cheap gate: pages need a session cookie. Real session validation happens server-side on every request.
export function proxy(req: NextRequest) {
  const has = req.cookies.has("fl_session");
  const { pathname } = req.nextUrl;
  const isPublic = pathname === "/login" || pathname === "/signup";
  if (!has && !isPublic) return NextResponse.redirect(new URL("/login", req.url));
  if (has && isPublic) return NextResponse.redirect(new URL("/accounts", req.url));
  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|ico)$).*)"],
};
