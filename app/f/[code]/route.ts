import { NextRequest, NextResponse } from "next/server";
import { isBot, openLink, previewOf } from "@/lib/track-links";

/**
 * binslmahre.com/f/<code>: a client's own link to a property file or photos. A person opening it is counted and sent
 * to the file. Link-preview bots (WhatsApp…) get a small page with the card details instead (cover photo, «📄 ملف
 * المشروع — <name> · PDF», client 2026-12-01: so it looks like a file), not counted. `?meta=1` returns the same as
 * JSON for the WhatsApp server, which draws the card when the CRM sends the link. HEAD is not counted.
 */
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
// q must be 75: the only quality the image optimizer allows here (others answer 400).
const thumb = (img: string | null, w: number) => (img ? "https://www.binslmahre.com/_next/image?url=" + encodeURIComponent(img) + "&w=" + w + "&q=75" : null);

async function go(req: NextRequest, code: string, count: boolean) {
  code = code.toLowerCase();
  const ua = req.headers.get("user-agent") || "";
  if (req.nextUrl.searchParams.get("meta") === "1") {
    const p = await previewOf(code).catch(() => null);
    if (!p) return NextResponse.json({ error: "not found" }, { status: 404 });
    return NextResponse.json({ title: p.title, description: p.description, thumb: thumb(p.image, 384) }, { headers: { "Cache-Control": "no-store" } });
  }
  if (count && isBot(ua)) {
    const p = await previewOf(code).catch(() => null);
    if (p) {
      const img = thumb(p.image, 1200);
      const html = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>${esc(p.title)}</title>` +
        `<meta property="og:title" content="${esc(p.title)}"><meta property="og:description" content="${esc(p.description)}">` +
        `<meta property="og:site_name" content="بن سلمه العقارية"><meta property="og:type" content="website">` +
        (img ? `<meta property="og:image" content="${esc(img)}"><meta name="twitter:card" content="summary_large_image">` : "") +
        `<meta name="robots" content="noindex"></head><body></body></html>`;
      return new NextResponse(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
    }
  }
  const url = await openLink(code, ua, count && !isBot(ua)).catch((e) => { console.error("track open", code, e); return null; });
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
