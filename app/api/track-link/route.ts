import { NextRequest, NextResponse } from "next/server";
import { activeStaffUid } from "@/lib/verify-staff";
import { linkFor, type TrackKind } from "@/lib/track-links";

// A local dev copy of the CRM (no admin key on the PC) calls this route on the live site, so it may be called from
// localhost:3000; the caller still has to be active staff.
const cors = (req: NextRequest): Record<string, string> =>
  req.headers.get("origin") === "http://localhost:3000"
    ? { "Access-Control-Allow-Origin": "http://localhost:3000", "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "Authorization, Content-Type", Vary: "Origin" }
    : {};
export function OPTIONS(req: NextRequest) { return new NextResponse(null, { status: 204, headers: cors(req) }); }

/** Active staff get a client's own tracked link to a property's file or photos (see lib/track-links.ts). */
export async function POST(req: NextRequest) {
  const h = cors(req);
  const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token) return NextResponse.json({ error: "Missing auth token" }, { status: 401, headers: h });
  let uid: string | null = null;
  try { uid = await activeStaffUid(token); } catch { return NextResponse.json({ error: "Invalid auth token" }, { status: 401, headers: h }); }
  if (!uid) return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: h });
  const b = (await req.json().catch(() => ({}))) as { clientId?: string; propertyId?: string; kind?: string; url?: string };
  if (!b.clientId || !b.propertyId || !b.url || !["pdf", "drive"].includes(String(b.kind))) return NextResponse.json({ error: "Bad request" }, { status: 400, headers: h });
  try { if (new URL(b.url).protocol !== "https:") throw 0; } catch { return NextResponse.json({ error: "https only" }, { status: 400, headers: h }); }
  const code = await linkFor(uid, b.clientId, b.propertyId, b.kind as TrackKind, b.url);
  return NextResponse.json({ url: "https://www.binslmahre.com/f/" + code }, { headers: h });
}
