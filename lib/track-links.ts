import "server-only";
import crypto from "node:crypto";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { adminApp } from "@/lib/firebase-admin";

/**
 * Tracked file links (client 2026-12-01: «اي ملف وعميل له رابط» — know which client opened a project file or the
 * photos link). Each client + property + kind gets its own short link, binslmahre.com/f/<code>, kept in `tracks/<code>`
 * (Admin SDK only, no browser rule). Opening it counts the open on that doc and on the client
 * (`clients/<id>.fileOpens.<propertyId>.<kind>` = { n, first, last }), then redirects to the real file.
 */
export type TrackKind = "pdf" | "drive";
const db = getFirestore(adminApp);

/** The same link again for the same client, property and kind, so counts add up; a new one otherwise. */
export async function linkFor(by: string, clientId: string, propertyId: string, kind: TrackKind, url: string) {
  const q = await db.collection("tracks").where("clientId", "==", clientId).where("propertyId", "==", propertyId).where("kind", "==", kind).limit(1).get();
  if (!q.empty) {
    const d = q.docs[0];
    if (d.get("url") !== url) await d.ref.update({ url });
    return d.id;
  }
  for (let i = 0; i < 5; i++) {
    const code = crypto.randomBytes(6).toString("base64url").replace(/[-_]/g, "").slice(0, 7).toLowerCase();
    if (code.length < 6) continue;
    const ref = db.collection("tracks").doc(code);
    try {
      await ref.create({ code, by, clientId, propertyId, kind, url, opens: 0, firstAt: null, lastAt: null, log: [], createdAt: new Date().toISOString() });
      return code;
    } catch { /* code taken: try another */ }
  }
  throw new Error("no code");
}

/** What the link's preview card shows: «📄 ملف المشروع — <name>» or «📸 صور وفيديو — <name>», and the cover photo. */
export async function previewOf(code: string) {
  if (!/^[a-z0-9]{6,8}$/.test(code)) return null;
  const s = await db.collection("tracks").doc(code).get();
  if (!s.exists) return null;
  const kind = s.get("kind") as TrackKind;
  const p = await db.collection("properties").doc(String(s.get("propertyId"))).get();
  const name = p.exists ? String(p.get("title") || "") : "";
  const imgs = (p.exists ? p.get("images") : null) as string[] | null;
  return {
    title: (kind === "pdf" ? "📄 ملف المشروع" : "📸 صور وفيديو المشروع") + (name ? " — " + name : ""),
    description: kind === "pdf" ? "PDF · اضغط لفتح الملف · بن سلمه العقارية" : "اضغط لمشاهدة الصور والفيديو · بن سلمه العقارية",
    image: Array.isArray(imgs) && imgs[0] ? imgs[0] : null,
  };
}

// Link previews (WhatsApp fetches the link to draw the card) and crawlers are not a client opening the file.
const BOT = /whatsapp|facebookexternalhit|facebot|telegrambot|twitterbot|slackbot|discordbot|linkedinbot|skypeuripreview|googlebot|bingbot|bot\b|crawler|spider|preview|curl|wget|python|headless/i;
export const isBot = (ua: string) => !ua || BOT.test(ua);

/** Counts one open (unless it's a bot) and returns where to send the visitor; null for an unknown code. */
export async function openLink(code: string, ua: string, count: boolean): Promise<string | null> {
  if (!/^[a-z0-9]{6,8}$/.test(code)) return null;
  const ref = db.collection("tracks").doc(code);
  if (!count) { const s = await ref.get(); return s.exists ? String(s.get("url") || "") || null : null; }
  return db.runTransaction(async (tx) => {
    const s = await tx.get(ref);
    if (!s.exists) return null;
    const t = s.data()!, at = new Date().toISOString();
    const cRef = db.collection("clients").doc(String(t.clientId));
    const c = await tx.get(cRef);
    tx.update(ref, { opens: FieldValue.increment(1), firstAt: t.firstAt || at, lastAt: at, log: [{ at, ua: ua.slice(0, 160) }, ...(t.log || [])].slice(0, 30) });
    if (c.exists) {
      const prev = c.get(`fileOpens.${t.propertyId}.${t.kind}`) as { n?: number; first?: string } | undefined;
      tx.update(cRef, { [`fileOpens.${t.propertyId}.${t.kind}`]: { n: (prev?.n || 0) + 1, first: prev?.first || at, last: at } });
    }
    return String(t.url || "") || null;
  });
}
