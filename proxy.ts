import { NextResponse, type NextRequest } from "next/server";

// Single user, this Mac only: answer only requests addressed to this machine,
// and refuse requests fired at the app by other websites open in the browser.
const LOCAL = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/;

export function proxy(req: NextRequest) {
  const host = req.headers.get("host") ?? "";
  const origin = req.headers.get("origin");
  if (!LOCAL.test(host) || (origin && origin !== `http://${host}`)) {
    return new NextResponse("Forbidden", { status: 403 });
  }
  return NextResponse.next();
}
