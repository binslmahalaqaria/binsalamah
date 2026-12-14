/**
 * Automatic WhatsApp follow-up on a sent offer (client 2026-11-30: «بعد 3 ايام يرسل للعميل عن انطباعه… ونقدر نتحكم
 * بالرسالة»). Settings live in `crm/settings.autoFollow` (owner). An offer still «أُرسل» / «بانتظار الرد» after N days,
 * sent after the feature was switched on, with no visit booked, gets one message from the client's employee's linked
 * number (or the chosen company number). Runs in staff browsers (like escalation): each offer is claimed in a
 * transaction first, so two open sessions never send it twice.
 */
import { collection, doc, getDoc, getDocs, query, runTransaction, updateDoc, where } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { nameOf, propById, type CrmData } from "./logic";
import { addDays, nowStamp } from "./util";
import type { AutoFollow, Client, Interest, Proposal } from "./types";

export const AUTO_FOLLOW_DEFAULT: AutoFollow = {
  on: false, days: 3, source: null, since: null,
  text: "السلام عليكم ورحمة الله، حيّاك الله 🌷\n\nمعك {الموظف} من بن سلمه العقارية.\nسبق وأرسلنا لك عرض {العقار}، وودنا نعرف انطباعك عنه: هل تمت الزيارة؟ هل ناسبك وحاب ننسّق لك موعد زيارة؟ أو حاب نشوف لك عقار آخر اذا العرض غير مناسب معك؟\n\nحاضرين لخدمتك طال عمرك.",
};
/** The automatic message for a property the client already visited (owner 2026-12-13): asks for the impression. */
export const VISITED_FOLLOW_TEXT = "السلام عليكم ورحمة الله، حيّاك الله 🌷\n\nمعك {الموظف} من بن سلمه العقارية.\nسعدنا بزيارتك، وودنا نعرف انطباعك عن {العقار}: هل ناسبك ونكمل معك؟ وإذا عندك أي استفسار عن السعر أو التفاصيل حنا حاضرين، وإذا ما ناسبك نرشّح لك غيره.\n\nحاضرين لخدمتك طال عمرك.";

/** A visit is recorded («تمت») for this client on this property; `title` matches a property not in the system. */
export function hasVisited(d: CrmData, c: Client, propertyId: string | null | undefined, title?: string | null) {
  return d.viewings.some((v) => v.clientId === c.id && v.status === "تمت" && (propertyId ? v.propertyId === propertyId : !v.propertyId && !!title && v.propertyTitle === title))
    || (!!propertyId && (c.log || []).some((l) => l.type === "زار العقار" && l.propertyId === propertyId));
}

export const AUTO_LOG = "متابعة تلقائية";
/** Sending hours (Riyadh, the browser's clock): 10:00–21:00. */
export const inSendingHours = (d = new Date()) => d.getHours() >= 10 && d.getHours() < 21;

/**
 * «{العقار}», «{الموظف}» (first name). No client name and no «أستاذ» (client 2026-11-30: many are saved as
 * «غير متوفر»): a leftover «{الاسم}» (and an «أستاذ» before it) is simply removed.
 */
export function fillFollow(text: string, d: CrmData, _c: Client, title: string, staffId: string | null) {
  const staff = (nameOf(d, staffId) || "").trim().split(/\s+/)[0] || "فريق";
  return text
    .replace(/(أستاذ\s*)?\{الاسم\}/g, "")
    .split("{العقار}").join(title || "العقار")
    .split("{الموظف}").join(staff)
    .replace(/[ \t]{2,}/g, " ").replace(/ +([،,.!؟🌷])/g, " $1").replace(/الله +🌷/, "الله 🌷").trim();
}

/**
 * What gets the automatic message (client 2026-11-30: «في اي عرض ينرسل عنده طلب او اهتمام بدون طلب»):
 * an offer on a request, or an interest of a client without a request (not ad leads, which are not offers).
 */
export type FollowItem =
  | { kind: "offer"; c: Client; p: Proposal; at: string; title: string }
  | { kind: "interest"; c: Client; x: Interest; at: string; title: string };

const OPEN_VISIT = ["مجدولة", "مؤجلة"];

/** Items due for the automatic message, oldest first. `mine` keeps an employee's session to their own clients. */
export function dueFollows(d: CrmData, cfg: AutoFollow, mine: (c: Client) => boolean): FollowItem[] {
  if (!cfg.on || !cfg.since) return [];
  const wait = cfg.minutes ? cfg.minutes * 60e3 : (cfg.days || 3) * 864e5;
  const since = cfg.since, cut = new Date(Date.now() - wait).toISOString();
  const okClient = (c: Client | undefined): c is Client => !!c?.phone && c.status !== "غير مهتم" && !c.noAutoFollow && mine(c);
  const out: FollowItem[] = [];
  for (const p of d.proposals) {
    if (!["أُرسل", "بانتظار الرد"].includes(p.status) || p.autoFollowAt || p.sentAt < since || p.sentAt > cut) continue;
    const c = d.clients.find((x) => x.id === p.clientId), r = d.requests.find((x) => x.id === p.requestId);
    if (!okClient(c) || !r || ["تم البيع", "ملغي"].includes(r.status)) continue;
    // A visit already booked for this property: the follow-up is the visit itself.
    if (d.viewings.some((v) => v.requestId === p.requestId && (v.propertyId || "") === (p.propertyId || "") && OPEN_VISIT.includes(v.status))) continue;
    out.push({ kind: "offer", c, p, at: p.sentAt, title: propById(d, p.propertyId)?.title || p.propertyTitle || "العقار" });
  }
  for (const c of d.clients) {
    if (!okClient(c) || !(c.interests || []).length) continue;
    for (const x of c.interests || []) {
      // Still waiting (nothing recorded on it yet), not from an ad, not turned into a request.
      if (x.status !== "متابعة" || x.origin || x.requestId || x.autoFollowAt || (x.history || []).length || x.at < since || x.at > cut) continue;
      if (d.viewings.some((v) => v.clientId === c.id && v.interestId === x.id && OPEN_VISIT.includes(v.status))) continue;
      out.push({ kind: "interest", c, x, at: x.at, title: propById(d, x.propertyId)?.title || x.propertyTitle || "العقار" });
    }
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

/** Marks the item as followed up (or releases it with `undo`); false when another session already did. */
export async function claimFollow(it: FollowItem, by: string | null, undo = false) {
  return runTransaction(db, async (tx) => {
    if (it.kind === "offer") {
      const ref = doc(db, "proposals", it.p.id);
      const s = await tx.get(ref);
      if (!s.exists() || (!undo && s.data().autoFollowAt)) return false;
      tx.update(ref, undo ? { autoFollowAt: null, autoFollowBy: null } : { autoFollowAt: nowStamp(), autoFollowBy: by, updatedAt: nowStamp() });
      return true;
    }
    const ref = doc(db, "clients", it.c.id);
    const s = await tx.get(ref);
    const list = (s.data()?.interests || []) as Interest[];
    const cur = list.find((i) => i.id === it.x.id);
    if (!cur || (!undo && cur.autoFollowAt)) return false;
    tx.update(ref, { interests: list.map((i) => (i.id === it.x.id ? { ...i, autoFollowAt: undo ? null : nowStamp() } : i)) });
    return true;
  });
}

/**
 * «لا ترسل له» (client 2026-11-30: «ابي خيار جمب العميل… انه ما يرسل له الرسالة عشان يمكن قد كلمته»): the item is
 * marked as handled without a message (`autoFollowSkip`), so `dueFollows` skips it. `undo` clears it again.
 */
export async function skipFollow(it: { kind: "offer"; id: string } | { kind: "interest"; clientId: string; id: string }, by: string | null, undo = false) {
  if (it.kind === "offer")
    return updateDoc(doc(db, "proposals", it.id), undo ? { autoFollowAt: null, autoFollowBy: null, autoFollowSkip: null } : { autoFollowAt: nowStamp(), autoFollowBy: by, autoFollowSkip: true });
  return runTransaction(db, async (tx) => {
    const ref = doc(db, "clients", it.clientId);
    const s = await tx.get(ref);
    const list = (s.data()?.interests || []) as Interest[];
    tx.update(ref, { interests: list.map((i) => (i.id === it.id ? { ...i, autoFollowAt: undo ? null : nowStamp(), autoFollowSkip: undo ? null : true } : i)) });
  });
}

/**
 * The «لا ترسل له متابعة تلقائية» tick in the update / interest / offers-sent forms (client 2026-11-30): every offer
 * and interest of this client recorded since `from` (the moment the form saved) is marked skipped.
 */
export async function skipNewFollows(clientId: string, from: string, by: string | null) {
  const snap = await getDocs(query(collection(db, "proposals"), where("clientId", "==", clientId)));
  for (const s of snap.docs) {
    const p = s.data() as Proposal;
    if (!p.autoFollowAt && String(p.sentAt || "") >= from) await skipFollow({ kind: "offer", id: s.id }, by);
  }
  await runTransaction(db, async (tx) => {
    const ref = doc(db, "clients", clientId);
    const s = await tx.get(ref);
    const list = (s.data()?.interests || []) as Interest[];
    if (!list.some((i) => !i.autoFollowAt && String(i.at || "") >= from)) return;
    tx.update(ref, { interests: list.map((i) => (!i.autoFollowAt && String(i.at || "") >= from ? { ...i, autoFollowAt: nowStamp(), autoFollowSkip: true } : i)) });
  });
}

/** Undoes `skipNewFollows`: the offers and interests of this client recorded since `from` and cancelled get the message again. */
export async function unskipNewFollows(clientId: string, from: string) {
  const snap = await getDocs(query(collection(db, "proposals"), where("clientId", "==", clientId)));
  for (const s of snap.docs) {
    const p = s.data() as Proposal;
    if (p.autoFollowSkip && String(p.sentAt || "") >= from) await skipFollow({ kind: "offer", id: s.id }, null, true);
  }
  await runTransaction(db, async (tx) => {
    const ref = doc(db, "clients", clientId);
    const s = await tx.get(ref);
    const list = (s.data()?.interests || []) as Interest[];
    if (!list.some((i) => i.autoFollowSkip && String(i.at || "") >= from)) return;
    tx.update(ref, { interests: list.map((i) => (i.autoFollowSkip && String(i.at || "") >= from ? { ...i, autoFollowAt: null, autoFollowSkip: null } : i)) });
  });
}

/**
 * Right after a property is sent from anywhere (client 2026-12-06: «اول ماترسل يجيني خيار اوقف الارسال او اخليه»):
 * the send code calls `askFollow`, and `FollowAsk` (in the CRM shell) asks «خلها / أوقفها» for what is now waiting.
 */
export const FOLLOW_ASK = "crm-follow-ask";
export function askFollow(clientId: string | null | undefined, from: string) {
  if (clientId && typeof window !== "undefined") window.dispatchEvent(new CustomEvent(FOLLOW_ASK, { detail: { clientId, from } }));
}

/** Titles of this client's offers and interests recorded since `from` that will get the automatic message. */
export async function newFollowTitles(d: CrmData, clientId: string, from: string): Promise<string[]> {
  const out: string[] = [];
  const title = (pid: string | null | undefined, t: string | null | undefined) => propById(d, pid || null)?.title || t || "العقار";
  const snap = await getDocs(query(collection(db, "proposals"), where("clientId", "==", clientId)));
  for (const s of snap.docs) {
    const p = s.data() as Proposal;
    if (!p.autoFollowAt && ["أُرسل", "بانتظار الرد"].includes(p.status) && String(p.sentAt || "") >= from) out.push(title(p.propertyId, p.propertyTitle));
  }
  const c = await getDoc(doc(db, "clients", clientId));
  if (c.data()?.noAutoFollow) return [];
  for (const i of ((c.data()?.interests || []) as Interest[]))
    if (!i.autoFollowAt && i.status === "متابعة" && !i.origin && !i.requestId && String(i.at || "") >= from) out.push(title(i.propertyId, i.propertyTitle));
  return Array.from(new Set(out));
}

/**
 * After sending: a line in the client's log, and the next check two days later in ONE place only (client 2026-11-30:
 * «ما نبي تكرار ابدا»). An offer → the client's call date (the home page lists them once). An interest → that
 * interest's own follow-up date, not a client call, so the client shows only under «متابعة الاهتمامات».
 */
export async function finishFollow(it: FollowItem, uid: string | null) {
  const next = addDays(2);
  return runTransaction(db, async (tx) => {
    const ref = doc(db, "clients", it.c.id);
    const s = await tx.get(ref);
    if (!s.exists()) return;
    const c = s.data() as Client, at = nowStamp();
    const log = [{ at, byId: uid, type: AUTO_LOG, text: "رسالة متابعة تلقائية عن «" + it.title + "»", call: false }, ...(c.log || [])].slice(0, 80);
    if (it.kind === "interest") {
      const interests = (c.interests || []).map((i) => (i.id === it.x.id && !(i.followUp && i.followUp > next) ? { ...i, followUp: next } : i));
      tx.update(ref, { log, interests, updatedAt: at });
    } else {
      // An offer is waiting, so the client always gets a call date (client 2026-12-01), even after «بدون موعد».
      tx.update(ref, { log, ...(c.nextCall && c.nextCall <= next ? {} : { nextCall: next, noCall: false }), updatedAt: at });
    }
  });
}
