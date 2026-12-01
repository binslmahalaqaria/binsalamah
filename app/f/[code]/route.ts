import { NextRequest, NextResponse } from "next/server";
import { isBot, openLink } from "@/lib/track-links";

/**
 * binslmahre.com/f/<code>: a client's own link to a property file or photos. Counts the open (not link previews or
 * bots, not HEAD) and redirects to the file. An unknown code goes to the home page.
 */
async function go(req: NextRequest, code: string, count: boolean) {
  const ua = req.headers.get("user-agent") || "";
  const url = await openLink(code.toLowerCase(), ua, count && !isBot(ua)).catch((e) => { console.error("track open", code, e); return null; });
  const res = NextResponse.redirect(url || new URL("/", req.url), 302);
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
