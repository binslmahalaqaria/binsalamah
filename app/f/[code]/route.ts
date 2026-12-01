import { NextRequest, NextResponse } from "next/server";
import { isBot, openLink } from "@/lib/track-links";

/**
 * binslmahre.com/f/<code>: a client's own link to a property file or photos. Counts the open (not link previews or
 * bots, not HEAD) and redirects to the file. An unknown code goes to the home page.
 */
async function go(req: NextRequest, code: string, count: boolean) {
  const ua = req.headers.get("user-agent") || "";
  let err = "";
  const url = await openLink(code.toLowerCase(), ua, count && !isBot(ua)).catch((e) => { err = String(e?.message || e).slice(0, 200); return null; });
  const res = NextResponse.redirect(url || new URL("/", req.url), 302);
  if (err) res.headers.set("X-Track-Error", encodeURIComponent(err));
  res.headers.set("Cache-Control", "no-store");
  res.headers.set("X-Robots-Tag", "noindex");
  return res;
}
export async function GET(req: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  return go(req, (await params).code, true);
}
export async function HEAD(req: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  return go(req, (await params).code, false);
}
