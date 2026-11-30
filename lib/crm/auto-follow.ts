/**
 * Automatic WhatsApp follow-up on a sent offer (client 2026-11-30: «بعد 3 ايام يرسل للعميل عن انطباعه… ونقدر نتحكم
 * بالرسالة»). Settings live in `crm/settings.autoFollow` (owner). An offer still «أُرسل» / «بانتظار الرد» after N days,
 * sent after the feature was switched on, with no visit booked, gets one message from the client's employee's linked
 * number (or the chosen company number). Runs in staff browsers (like escalation): each offer is claimed in a
 * transaction first, so two open sessions never send it twice.
 */
import { doc, runTransaction } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { nameOf, type CrmData } from "./logic";
import { addDays, nowStamp } from "./util";
import type { AutoFollow, Client, Proposal } from "./types";

export const AUTO_FOLLOW_DEFAULT: AutoFollow = {
  on: false, days: 3, source: null, since: null,
  text: "السلام عليكم ورحمة الله، حيّاك الله {الاسم} 🌷\n\nمعك {الموظف} من بن سلمه العقارية.\nسبق وأرسلنا لك عرض {العقار}، وودنا نعرف انطباعك عنه: هل تمت الزيارة؟ هل ناسبك وحاب ننسّق لك موعد زيارة؟ أو حاب نشوف لك عقار آخر اذا العرض غير مناسب معك؟\n\nحاضرين لخدمتك طال عمرك.",
};
export const AUTO_LOG = "متابعة تلقائية";
/** Sending hours (Riyadh, the browser's clock): 10:00–21:00. */
export const inSendingHours = (d = new Date()) => d.getHours() >= 10 && d.getHours() < 21;

/** «{الاسم}» → «أستاذ محمد» (nothing for a client saved under a number), «{العقار}», «{الموظف}» (first name). */
export function fillFollow(text: string, d: CrmData, c: Client, title: string, staffId: string | null) {
  const nameOnly = !c.name?.trim() || /^[\d\s+()-]+$/.test(c.name.trim());
  const staff = (nameOf(d, staffId) || "").trim().split(/\s+/)[0] || "فريق";
  return text
    .split("{الاسم}").join(nameOnly ? "" : "أستاذ " + c.name.trim())
    .split("{العقار}").join(title || "العقار")
    .split("{الموظف}").join(staff)
    .replace(/[ \t]{2,}/g, " ").replace(/ +([،,.!؟🌷])/g, " $1").replace(/الله +🌷/, "الله 🌷").trim();
}

/** Offers due for the automatic message, oldest first. */
export function dueFollows(d: CrmData, cfg: AutoFollow, mine: (p: Proposal) => boolean) {
  if (!cfg.on || !cfg.since) return [];
  const cut = new Date(Date.now() - (cfg.days || 3) * 864e5).toISOString();
  return d.proposals
    .filter((p) => ["أُرسل", "بانتظار الرد"].includes(p.status) && !p.autoFollowAt && p.sentAt >= cfg.since! && p.sentAt <= cut && mine(p))
    .filter((p) => {
      const c = d.clients.find((x) => x.id === p.clientId);
      const r = d.requests.find((x) => x.id === p.requestId);
      if (!c?.phone || !r || ["تم البيع", "ملغي"].includes(r.status) || c.status === "غير مهتم") return false;
      // A visit already booked for this property: the follow-up is the visit itself.
      return !d.viewings.some((v) => v.requestId === p.requestId && (v.propertyId || "") === (p.propertyId || "") && ["مجدولة", "مؤجلة"].includes(v.status));
    })
    .sort((a, b) => a.sentAt.localeCompare(b.sentAt));
}

/** Marks the offer as followed up; false when another session already did. */
export async function claimFollow(p: Proposal, by: string | null) {
  return runTransaction(db, async (tx) => {
    const ref = doc(db, "proposals", p.id);
    const s = await tx.get(ref);
    if (!s.exists() || s.data().autoFollowAt) return false;
    tx.update(ref, { autoFollowAt: nowStamp(), autoFollowBy: by, updatedAt: nowStamp() });
    return true;
  });
}

/** After sending: a line in the client's log and a call two days later (unless one is already set sooner). */
export function followLogPatch(c: Client, title: string, uid: string | null) {
  const at = nowStamp(), next = addDays(2);
  const log = [{ at, byId: uid, type: AUTO_LOG, text: "رسالة متابعة تلقائية عن «" + title + "» بعد إرسال العرض", call: false }, ...(c.log || [])].slice(0, 80);
  return { log, ...(c.noCall || (c.nextCall && c.nextCall <= next) ? {} : { nextCall: next }), updatedAt: at };
}
