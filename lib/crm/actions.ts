/**
 * Firestore writes for the sales CRM. Each mirrors a behavior of the
 * original artifact CRM: logging a client update also advances the
 * client's open request, closing a sale marks the unit/property sold,
 * cancelling releases it, reassigning a client moves its open requests,
 * and overdue clients escalate back to the sales manager.
 */
import {
  addDoc, collection, deleteDoc, doc, getDoc, getDocs, runTransaction, setDoc, updateDoc,
  writeBatch, type DocumentReference,
} from "firebase/firestore";
import { db } from "@/lib/firebase";
import { assertWritable, isPreview } from "./preview";
import { isCall, CALL_T, MISSED, NO_RESP, PROP_OPEN, REQ, SENT_T, SOLD_ST, TO_CONTACT, UPD, UPD_STAGE, WA_LOG } from "./constants";
import {
  answeredSince, clientById, inSearch, missedStreak, mustCall, nameOf, OPEN_REQ, propById, reqsOf, unitsOf, type CrmData,
} from "./logic";
import type { AttendanceDay, Client, Interest, LogEntry, Property, Proposal, Request, Unit, Viewing } from "./types";
import { pushPropertyToOffers } from "./web-sync";
import { DEAL_COLLECTIONS, withDeal } from "./dept";
import { addDays, dayDiff, enDigits, fmtVisit, localDay, moneyFull, normPhone, nowStamp, num, phoneProblem, today } from "./util";

const LOG_MAX = 80;
// Drops undefined; every text saved keeps English digits only (client 2026-11-10).
const clean = <T extends object>(o: T) => JSON.parse(JSON.stringify(o), (_k, v) => (typeof v === "string" ? enDigits(v) : v)) as T;

export async function write(col: string, id: string | null, data: object, mode: "set" | "update" = "set") {
  assertWritable();
  if (id) {
    const ref = doc(db, col, id);
    if (mode === "update") await updateDoc(ref, clean(data) as Record<string, unknown>);
    else await setDoc(ref, clean(data));
    return id;
  }
  // A new record belongs to the creator's department (lib/crm/dept.ts).
  const ref = await addDoc(collection(db, col), clean(DEAL_COLLECTIONS.includes(col) ? withDeal(data) : data));
  return ref.id;
}
/** Property writes also update the property's website listing, if it has one (lib/crm/web-sync.ts). */
export async function writeProperty(id: string, data: { units?: Unit[]; status?: string | null } & Record<string, unknown>) {
  await write("properties", id, data, "update");
  await pushPropertyToOffers(id).catch(() => {});
}
/**
 * One client per phone number, enforced by the database (client 2026-10-21): every new client also
 * creates `phones/<normalised number>` in the same batch/transaction, and the rules allow creating
 * that document but never overwriting it — so a second client with the same number fails even when
 * two people save at the same moment. (Numbers already in the CRM are also checked in the browser.)
 */
type Writer = { set(ref: DocumentReference, data: object): unknown; delete(ref: DocumentReference): unknown };
export function claimPhone(w: Writer, phone: string | null | undefined, clientId: string) {
  const n = normPhone(phone);
  if (n) w.set(doc(db, "phones", n), { clientId, at: nowStamp() });
}
export function releasePhone(w: Writer, phone: string | null | undefined) {
  const n = normPhone(phone);
  if (n) w.delete(doc(db, "phones", n));
}
/** Firestore refused the write: with claimPhone in it, that means the number is already taken. */
export const isPhoneTaken = (e: unknown) => (e as { code?: string })?.code === "permission-denied";
export const PHONE_TAKEN = "ترا الرقم هذا موجود — سُجّل لعميل آخر قبل لحظات. ابحث عنه في العملاء.";

/** A wrong number never reaches the database (client 2026-11-30: «النظام خله ما يقبل اي رقم غلط»). */
export class BadPhoneError extends Error {}
export const isBadPhone = (e: unknown): e is BadPhoneError => e instanceof BadPhoneError;
const checkPhone = (p: string | null | undefined) => { if (p && String(p).trim()) { const bad = phoneProblem(p); if (bad) throw new BadPhoneError(bad); } };

/** Creates a client and reserves its phone number in one batch. */
export async function createClient(data: { phone?: string | null } & Record<string, unknown>) {
  assertWritable();
  checkPhone(data.phone);
  const ref = doc(collection(db, "clients"));
  const b = writeBatch(db);
  b.set(ref, clean(withDeal(data)));
  claimPhone(b, data.phone, ref.id);
  await b.commit();
  return ref.id;
}
/** Updates a client; when the phone changes, the new number is reserved and the old one freed. */
export async function updateClient(c: Client, patch: { phone?: string | null } & Record<string, unknown>) {
  assertWritable();
  const changed = patch.phone !== undefined && normPhone(patch.phone) !== normPhone(c.phone);
  if (!changed) return write("clients", c.id, patch, "update");
  checkPhone(patch.phone);
  const b = writeBatch(db);
  b.update(doc(db, "clients", c.id), clean(patch) as Record<string, unknown>);
  claimPhone(b, patch.phone, c.id);
  releasePhone(b, c.phone);
  await b.commit();
  return c.id;
}
/** Deletes a client with their requests (no orphan «عميل محذوف» requests), frees their number and any property they held. */
export async function deleteClient(d: CrmData, c: Client) {
  assertWritable();
  const reqs = d.requests.filter((r) => r.clientId === c.id);
  const b = writeBatch(db);
  b.delete(doc(db, "clients", c.id));
  for (const r of reqs) b.delete(doc(db, "requests", r.id));
  // Their offers and viewings go too (they used to stay behind as nameless rows).
  for (const p of d.proposals.filter((x) => x.clientId === c.id)) b.delete(doc(db, "proposals", p.id));
  for (const v of d.viewings.filter((x) => x.clientId === c.id)) b.delete(doc(db, "viewings", v.id));
  releasePhone(b, c.phone);
  await b.commit();
  for (const r of reqs) if (SOLD_ST.includes(r.status) && r.propertyId) await releaseUnit(d, r.propertyId, r.unit);
}

export const remove = (col: string, id: string) => {
  assertWritable();
  return deleteDoc(doc(db, col, id));
};

function pushLog(c: Client, entry: LogEntry) {
  return [entry].concat(c.log || []).slice(0, LOG_MAX);
}

/** Moves the client's newest open request forward to `to` (never backwards, except cancel/sold). */
/** `reqId`: the request the update was made from (else the client's newest open request). */
export async function advanceReq(d: CrmData, clientId: string, to: string, reqId?: string) {
  const c = clientById(d, clientId);
  if (!c || !to) return;
  const r = (reqId && d.requests.find((x) => x.id === reqId && x.clientId === c.id && OPEN_REQ(x))) || reqsOf(d, c)[0];
  if (!r) return;
  const cur = REQ.indexOf((r.status || "جديد") as never),
    nx = REQ.indexOf(to as never);
  // A client who backs out while holding a deposit/sale: clear the deal and free the property or unit too
  // (it used to stay «محجوز» with the request cancelled).
  if (to === "ملغي" && SOLD_ST.includes(r.status || "")) {
    await write("requests", r.id, { status: to, depositAt: null, closedAt: null, deposit: null, depositBy: null, closedBy: null, updatedAt: nowStamp() }, "update");
    if (r.propertyId) await releaseUnit(d, r.propertyId, r.unit);
    return;
  }
  if (to === "ملغي" || to === "تم البيع" || nx > cur) await write("requests", r.id, { status: to, updatedAt: nowStamp() }, "update");
}

/** Logs what happened with a client and sets their next call. Doesn't touch requests. */
export async function applyUpdate0(d: CrmData, id: string, type: string, next: string | null, text: string, propertyId: string | null, opts: { call?: boolean; noCall?: boolean } = {}) {
  const c = clientById(d, id);
  if (!c) return false;
  const u = UPD.find((x) => x.k === type);
  // Something was sent (now or before): a call date is required, 3 days by default (client 2026-12-01). Not when the
  // result closes the client (e.g. «غير مهتم»).
  if (!next && !u?.status && (SENT_T.includes(type) || mustCall(d, id))) { next = addDays(3); opts = { ...opts, noCall: false }; }
  const entry: LogEntry = { at: nowStamp(), byId: d.uid || null, type, text: text || "", propertyId: propertyId || null, call: opts.call ?? CALL_T.includes(type) };
  const patch: Partial<Client> = {
    log: pushLog(c, entry),
    lastUpdate: type,
    lastUpdateAt: entry.at,
    nextCall: next,
    updatedAt: nowStamp(),
    unseen: false,
  };
  if (opts.noCall) patch.noCall = true;
  else if (next) patch.noCall = false;
  if (u?.status) patch.status = u.status;
  // A «لا يوجد رد» client who answers later is active again, with everything kept.
  else if (c.status === NO_RESP && entry.call && !MISSED.includes(type)) { patch.status = "نشط"; patch.waSentAt = null; }
  // A new number who answered is a working client: they leave «الأرقام» and the new-calls list.
  else if (c.status === TO_CONTACT && entry.call && !MISSED.includes(type)) patch.status = "نشط";
  if (type === "زار العقار" || u?.status) {
    patch.visitAt = null;
    patch.visitConfirmed = false;
  }
  if (propertyId && !c.interestIn) patch.interestIn = propertyId;
  await write("clients", id, patch, "update");
  // Third unanswered call in a row → a task to send a WhatsApp message as the fourth attempt (once).
  if (MISSED.includes(type) && missedStreak(c) + 1 >= 3 && !c.waSentAt &&
      !d.tasks.some((x) => x.kind === "wa4" && x.clientId === id && !x.done)) {
    await write("tasks", null, {
      kind: "wa4", title: "إرسال رسالة واتساب (المحاولة الرابعة) — لم يرد على 3 مكالمات", assignee: c.assignee || d.uid,
      due: today(), priority: "مهمة", clientId: id, propertyId: null, notes: null, done: false, seen: c.assignee === d.uid,
      createdBy: d.uid, createdAt: nowStamp(), updatedAt: nowStamp(),
    });
  }
  // The client's new log (truthy): a caller writing the client again builds on it instead of the older copy.
  return patch.log as LogEntry[];
}

/** The fourth attempt: WhatsApp message sent. Not a call; 48 h without a reply moves the client to «لا يوجد رد». */
export async function markWaSent(d: CrmData, clientId: string) {
  const c = clientById(d, clientId);
  if (!c) return;
  const at = nowStamp();
  await write("clients", c.id, {
    waSentAt: at, nextCall: addDays(2), updatedAt: at,
    log: pushLog(c, { at, byId: d.uid, type: WA_LOG, text: "المحاولة الرابعة: رسالة واتساب بعد 3 مكالمات لم يُرد عليها", call: false }),
  }, "update");
  for (const x of d.tasks.filter((x) => x.kind === "wa4" && x.clientId === c.id && !x.done))
    await write("tasks", x.id, { done: true, doneAt: at, doneBy: d.uid, updatedAt: at }, "update");
}

/** Clients 48 h past the WhatsApp message with no answered call since → «لا يوجد رد» (runs in staff browsers). */
export async function runNoResponse(d: CrmData, done: Set<string>) {
  const cut = new Date(Date.now() - 48 * 3600e3).toISOString();
  const mine = (c: Client) => d.isMgr || c.assignee === d.uid;
  for (const c of d.clients) {
    if (!c.waSentAt || c.waSentAt > cut || done.has(c.id) || !mine(c)) continue;
    if (![ "نشط", TO_CONTACT ].includes(c.status || "نشط") || answeredSince(c, c.waSentAt)) continue;
    done.add(c.id);
    await write("clients", c.id, {
      status: NO_RESP, nextCall: null, updatedAt: nowStamp(),
      log: pushLog(c, { at: nowStamp(), byId: d.uid, type: "نقل إلى لا يوجد رد", text: "لم يرد خلال 48 ساعة من رسالة الواتساب", call: false }),
    }, "update");
  }
}

/* ---------- interests: a client asked about a specific property (client 2026-11-07) ---------- */
/** «مهتم» (client 2026-11-14): the only positive answer for ad interests; keeps the interest open with its next date. */
export type InterestResult = "ممتاز" | "يفكر" | "مهتم" | "لم يرد" | "غير مهتم";
const newId = () => Math.random().toString(36).slice(2, 10);
const historyOf = (x: Interest, d: CrmData, result: string, note: string) =>
  [...(x.history || []), { at: nowStamp(), by: d.uid || null, result, note: note || null }].slice(-10);

/** One property the client asked about; `propertyId` is null when it isn't in the system yet. */
export interface InterestItem { propertyId: string | null; title: string; unit: string | null; note: string | null }

/** Records the interests in one write, or moves the date on an open one for the same property. Asking is not a call we made, so it never counts as one. */
export async function addInterests(d: CrmData, c: Client, items: InterestItem[], followUp: string, opts: { log?: boolean } = {}) {
  const open = ["متابعة", "ممتاز"];
  let interests: Interest[] = [...(c.interests || [])];
  for (const v of items) {
    const same = interests.find((x) => open.includes(x.status) && (v.propertyId ? x.propertyId === v.propertyId : !x.propertyId && x.propertyTitle === v.title));
    interests = same
      ? interests.map((x) => (x === same ? { ...x, unit: v.unit || x.unit || null, note: v.note || x.note || null, followUp } : x))
      : [{ id: newId(), propertyId: v.propertyId, propertyTitle: v.title, unit: v.unit, note: v.note, followUp, status: "متابعة", by: d.uid || null, at: nowStamp() }, ...interests];
  }
  const asleep = [TO_CONTACT, NO_RESP, "غير مهتم"].includes(c.status || "");
  await write("clients", c.id, {
    interests, interestIn: c.interestIn || items.find((x) => x.propertyId)?.propertyId || null, unseen: false, updatedAt: nowStamp(), ...(asleep ? { status: "نشط" } : {}),
    // Skipped when the caller has just written the client's log itself (it would be overwritten).
    ...(opts.log === false ? {} : { log: pushLog(c, { at: nowStamp(), byId: d.uid || null, type: "استفسر", text: "استفسر عن " + items.map((x) => x.title).join("، ") + (items.length === 1 && items[0].note ? " — " + items[0].note : ""), propertyId: items.find((x) => x.propertyId)?.propertyId || null, call: false }) }),
  }, "update");
}

/** Logs the follow-up. Excellent keeps it open and makes the client hot; not interested closes this interest only, not the client. */
/**
 * `visit` (client 2026-11-10): a visit appointment taken in the same call — booked as a viewing on the interest,
 * and the interest's check-back becomes the visit day.
 */
export async function followInterest(d: CrmData, c: Client, x: Interest, result: InterestResult, next: string | null, note: string, visit?: { at: string } | null) {
  const status = result === "ممتاز" ? "ممتاز" : result === "غير مهتم" ? "غير مهتم" : x.status;
  const followUp = visit ? visit.at.slice(0, 10) : next;
  const interests = (c.interests || []).map((i) => (i.id === x.id ? { ...i, status, followUp, history: historyOf(x, d, result, [note, visit ? "موعد زيارة " + fmtVisit(visit.at) : ""].filter(Boolean).join(" — ")) } : i));
  await write("clients", c.id, { interests, ...(result === "ممتاز" ? { temp: "ساخن" } : {}), updatedAt: nowStamp() }, "update");
  // The client's own next call is left as it was: the interest has its own date.
  const log = await applyUpdate0(d, c.id, result === "لم يرد" ? "ما رد" : "اتصلت عليه", c.nextCall, "اهتمام " + x.propertyTitle + ": " + result + (note ? " — " + note : ""), x.propertyId);
  if (visit && log) {
    const id = await interestViewing(d, c, x, visit.at, note);
    // Built on the log just written (not the older copy), so the call entry stays.
    if (id) await saveClientVisit(d, { ...c, log, interests }, visit.at, x.propertyId || null, x.propertyId ? "" : x.propertyTitle);
  }
}

/** The interest became a request. */
export async function closeInterest(d: CrmData, c: Client, x: Interest, requestId: string, note: string) {
  const interests = (c.interests || []).map((i) => (i.id === x.id ? { ...i, status: "حُوّل لطلب", followUp: null, requestId, history: historyOf(x, d, "حُوّل لطلب", note) } : i));
  await write("clients", c.id, { interests, updatedAt: nowStamp() }, "update");
}

/** Moves an interest's check-back to `day` («⏰ تأجيل», client 2026-11-15). */
export async function postponeInterest(d: CrmData, c: Client, x: Interest, day: string | null) {
  const interests = (c.interests || []).map((i) => (i.id === x.id ? { ...i, followUp: day, history: historyOf(i, d, "تأجيل", day ? "إلى " + day : "بدون موعد") } : i));
  await write("clients", c.id, { interests, updatedAt: nowStamp() }, "update");
}

export async function removeInterest(c: Client, x: Interest) {
  await write("clients", c.id, { interests: (c.interests || []).filter((i) => i.id !== x.id), updatedAt: nowStamp() }, "update");
}

/** Brings a «لا يوجد رد» client back to the active list, calling today. */
export async function reactivateClient(d: CrmData, clientId: string) {
  const c = clientById(d, clientId);
  if (!c) return;
  await write("clients", c.id, {
    status: "نشط", waSentAt: null, nextCall: today(), updatedAt: nowStamp(),
    log: pushLog(c, { at: nowStamp(), byId: d.uid, type: "إعادة تفعيل", text: "أُعيد من قائمة لا يوجد رد", call: false }),
  }, "update");
}

export async function applyUpdate(d: CrmData, id: string, type: string, next: string | null, text: string, propertyId: string | null, opts: { call?: boolean; noCall?: boolean; reqId?: string } = {}) {
  const ok = await applyUpdate0(d, id, type, next, text, propertyId, opts);
  // The first real update on a website request clears «بانتظار تحديث الموظف» (who and when are kept).
  if (ok) {
    const w = (opts.reqId && d.requests.find((x) => x.id === opts.reqId && x.awaitingUpdate)) || (!opts.reqId && d.requests.find((x) => x.clientId === id && x.awaitingUpdate && OPEN_REQ(x)));
    if (w) await write("requests", w.id, { awaitingUpdate: false, firstUpdateAt: nowStamp(), firstUpdateBy: d.uid || null, updatedAt: nowStamp() }, "update");
  }
  // The stage is the employee's decision only (client 2026-10-25): an update never moves the request by itself.
  void UPD_STAGE; void advanceReq;
  return ok;
}

/** Removes the next call date on purpose; it stays empty until someone sets one. */
export async function clearNextCall(d: CrmData, c: Client) {
  // Not for a client who was sent something (client 2026-12-01); the buttons hide it, this is the guard.
  if (mustCall(d, c.id)) throw new Error("لازم يكون له موعد متابعة — انرسل له عرض");
  await write("clients", c.id, {
    nextCall: null, noCall: true, updatedAt: nowStamp(),
    log: pushLog(c, { at: nowStamp(), byId: d.uid || null, type: "إلغاء موعد", text: "أُلغي موعد الاتصال القادم", call: false }),
  }, "update");
}

/** Moves the next call 3 days on, or to `date` when one is picked (client 2026-11-11). */
export async function postpone(d: CrmData, id: string, date?: string) {
  const c = clientById(d, id);
  if (!c) return null;
  const next = date || addDays(3);
  await write(
    "clients",
    id,
    { nextCall: next, noCall: false, log: pushLog(c, { at: nowStamp(), byId: d.uid, type: "تأجيل", text: date ? "تأجيل الاتصال إلى " + date : "تأجيل الاتصال 3 أيام" }), updatedAt: nowStamp() },
    "update"
  );
  return next;
}

export async function confirmVisit(d: CrmData, id: string) {
  const c = clientById(d, id);
  if (!c) return;
  await write(
    "clients",
    id,
    {
      visitConfirmed: true,
      log: pushLog(c, { at: nowStamp(), byId: d.uid, type: "تأكيد زيارة", text: "تم تأكيد موعد الزيارة " + fmtVisit(c.visitAt), call: true }),
      updatedAt: nowStamp(),
    },
    "update"
  );
}

/** Sets (or clears) the client's visit date; the request keeps its stage (a visit is not a stage). */
export async function saveVisit(d: CrmData, reqId: string, at: string | null, propId: string | null, note: string) {
  const r = d.requests.find((x) => x.id === reqId);
  const c = r && clientById(d, r.clientId);
  if (!c) return false;
  return saveClientVisit(d, c, at, propId, note);
}

/** The client side of a visit (date, reminder call the day before, log); `extra` is merged into the same write. */
export async function saveClientVisit(d: CrmData, c: Client, at: string | null, propId: string | null, note: string, extra: Record<string, unknown> = {}) {
  const clear = !at;
  const day = at ? at.slice(0, 10) : null;
  // Call the day before the visit to confirm it.
  const diff = day ? dayDiff(day) ?? 0 : 0;
  await write(
    "clients",
    c.id,
    {
      visitAt: at,
      visitProperty: propId,
      visitConfirmed: false,
      log: pushLog(c, {
        at: nowStamp(),
        byId: d.uid,
        type: clear ? "إلغاء موعد" : "حدد موعد زيارة",
        text: clear ? "تم إلغاء موعد الزيارة" : fmtVisit(at) + (note ? " — " + note : ""),
        propertyId: propId,
      }),
      lastUpdate: clear ? c.lastUpdate || null : "حدد موعد زيارة",
      lastUpdateAt: nowStamp(),
      nextCall: day && diff > 0 && !c.noCall ? addDays(diff - 1) : c.nextCall || null,
      updatedAt: nowStamp(),
      ...extra,
    },
    "update"
  );
  return true;
}

/** «تمت الزيارة» on an interest with no appointment booked: the visit is recorded as of now, ready for its result. */
export async function quickInterestVisit(d: CrmData, c: Client, x: Interest) {
  const n = new Date(), p = (k: number) => String(k).padStart(2, "0");
  const at = today() + "T" + p(n.getHours()) + ":" + p(n.getMinutes());
  return write("viewings", null, {
    requestId: null, clientId: c.id, interestId: x.id, propertyId: x.propertyId || null, propertyTitle: x.propertyId ? null : x.propertyTitle || null,
    at, status: "مجدولة", feedback: null, followUp: null, assignee: c.assignee || d.uid || null, by: d.uid || null,
    history: [ev(d, "مجدولة", "زيارة بدون موعد مسبق")], createdAt: nowStamp(), updatedAt: nowStamp(),
  });
}

/**
 * A visit for a client without a request, on a property they asked about (client 2026-11-10): a viewing linked to
 * the interest (no request), the client's visit date and reminder, and the interest's check-back moved to the visit day.
 */
/** The viewing record for a visit on an interest; an open one for the same interest is moved instead (returns null then). */
async function interestViewing(d: CrmData, c: Client, x: Interest, at: string, note: string) {
  const dup = d.viewings.find((v) => v.clientId === c.id && !v.requestId && v.interestId === x.id && ["مجدولة", "مؤجلة"].includes(v.status));
  if (dup) { if (dup.at !== at) await postponeViewing(d, dup, at, note); return null; }
  return write("viewings", null, {
    requestId: null, clientId: c.id, interestId: x.id, propertyId: x.propertyId || null, propertyTitle: x.propertyId ? null : x.propertyTitle || null,
    at, status: "مجدولة", feedback: null, followUp: null, assignee: c.assignee || d.uid || null, by: d.uid || null,
    history: [ev(d, "مجدولة", note)], createdAt: nowStamp(), updatedAt: nowStamp(),
  });
}

export async function scheduleInterestViewing(d: CrmData, c: Client, x: Interest, at: string, note: string) {
  const id = await interestViewing(d, c, x, at, note);
  if (!id) return null;
  const interests = (c.interests || []).map((i) => (i.id === x.id ? { ...i, followUp: at.slice(0, 10), history: historyOf(i, d, "حدد زيارة", fmtVisit(at)) } : i));
  await saveClientVisit(d, c, at, x.propertyId || null, [x.propertyId ? "" : x.propertyTitle, note].filter(Boolean).join(" — "), { interests });
  return id;
}

/** Puts a booked/sold unit (or whole property) back on the market. */
export async function releaseUnit(d: CrmData, pid: string, unit: string | null | undefined) {
  const p = propById(d, pid);
  if (!p) return;
  if (unit && unitsOf(p).length) {
    if (!(p.units || []).some((u) => u && u.name === unit && u.status !== "متاح")) return;
    const units = (p.units || []).map((u) => (u && u.name === unit ? { ...u, status: "متاح" } : u));
    await writeProperty(p.id, { units, updatedAt: nowStamp() });
  } else if (!unitsOf(p).length && p.status !== "متاح") await writeProperty(p.id, { status: "متاح", updatedAt: nowStamp() });
}

async function markUnit(d: CrmData, pid: string, unit: string | null, st: string) {
  const p = propById(d, pid);
  if (!p) return;
  if (unit && unitsOf(p).length) {
    const units = (p.units || []).map((u) => (u && u.name === unit ? { ...u, status: st } : u));
    await writeProperty(p.id, { units, updatedAt: nowStamp() });
  } else if (!unitsOf(p).length) await writeProperty(p.id, { status: st, updatedAt: nowStamp() });
}

/** Records a deposit (عربون) or a completed sale (تم البيع) on a request. */
export async function saveClose(
  d: CrmData,
  reqId: string,
  to: string,
  v: { propertyId: string; unit: string | null; price: number; pct: number; extra: string; depositDay?: string | null }
) {
  const r = d.requests.find((x) => x.id === reqId);
  if (!r) return false;
  const patch: Partial<Request> = {
    status: to, propertyId: v.propertyId, unit: v.unit || null, price: v.price, commissionPct: v.pct, updatedAt: nowStamp(),
  };
  if (to === "عربون") {
    // Keep the original timestamp unless the user picked a different day for the deposit.
    patch.depositAt =
      v.depositDay && v.depositDay !== localDay(r.depositAt)
        ? (v.depositDay === today() ? nowStamp() : new Date(v.depositDay + "T12:00:00").toISOString())
        : r.depositAt || nowStamp();
    patch.deposit = num(v.extra);
    patch.depositBy = r.status === "عربون" && r.depositBy ? r.depositBy : d.uid;
  } else {
    patch.closedBy = r.status === "تم البيع" && r.closedBy ? r.closedBy : d.uid;
    patch.closedAt = v.extra ? new Date(v.extra + "T12:00:00").toISOString() : nowStamp();
    if (!r.depositAt) {
      patch.depositAt = patch.closedAt;
      patch.depositBy = d.uid;
    }
  }
  await write("requests", r.id, patch, "update");
  if (r.propertyId && SOLD_ST.includes(r.status) && (r.propertyId !== v.propertyId || (r.unit || null) !== (v.unit || null)))
    await releaseUnit(d, r.propertyId, r.unit);
  const p = propById(d, v.propertyId);
  await markUnit(d, v.propertyId, v.unit, to === "تم البيع" ? "مباع" : "محجوز");
  if (r.clientId)
    await applyUpdate0(
      d, r.clientId, to === "تم البيع" ? "تم الإغلاق" : "دفع عربون", null,
      (to === "عربون" && patch.deposit ? "عربون " + moneyFull(patch.deposit) + " · " : "") +
        (p ? p.title : "") + (v.unit ? " — " + v.unit : "") + " · قيمة البيع " + moneyFull(v.price), v.propertyId
    );
  if (to === "تم البيع" && r.clientId && !d.requests.some((x) => x.clientId === r.clientId && x.id !== r.id && OPEN_REQ(x)))
    await write("clients", r.clientId, { status: "مغلق" }, "update");
  return true;
}

/** Cancels a deposit/sale: releases the unit, moves the request back, and reopens the client. */
export async function cancelSale(d: CrmData, reqId: string, to: string, note: string) {
  const r = d.requests.find((x) => x.id === reqId);
  if (!r) return false;
  const was = r.status;
  await write("requests", r.id, { status: to, depositAt: null, closedAt: null, deposit: null, depositBy: null, closedBy: null, updatedAt: nowStamp() }, "update");
  if (r.propertyId) await releaseUnit(d, r.propertyId, r.unit);
  if (r.clientId) {
    const c = clientById(d, r.clientId);
    if (c && c.status === "مغلق") await write("clients", c.id, { status: "نشط" }, "update");
    // Logged as a deal cancellation, not as a call (it used to count as «تم الاتصال» in the call figures).
    await applyUpdate0(
      d, r.clientId, "إلغاء صفقة", null,
      "إلغاء " + (was === "تم البيع" ? "البيع" : "العربون") + (note ? ": " + note : ""), r.propertyId || null
    );
  }
  return true;
}

/** Changes a request's stage directly (callers route deposit/sale/cancel through the modals first). */
/** Interest level (ساخن / دافئ / بارد) is set by hand only; the change is logged with who and when. */
export async function setTemp(d: CrmData, c: Client, to: string) {
  await write("clients", c.id, { temp: to || null, updatedAt: nowStamp(), log: pushLog(c, { at: nowStamp(), byId: d.uid, type: "درجة الاهتمام", text: (c.temp || "لم يُحدد") + " ← " + (to || "لم يُحدد"), call: false }) }, "update");
}

export async function setReqStage(reqId: string, to: string, d?: CrmData) {
  await write("requests", reqId, { status: to, updatedAt: nowStamp() }, "update");
  // An explicit stage change is kept in the client's log (who, when, from → to).
  const r = d?.requests.find((x) => x.id === reqId);
  const c = d && r && clientById(d, r.clientId);
  // Back to search clears the call date only when nothing was ever sent on the request.
  const search = ["جديد", "جاري البحث"].includes(to) && !!r && !(r.sent || []).length && !d?.proposals.some((p) => p.requestId === r.id);
  if (d && r && c) await write("clients", c.id, { ...(search && !c.visitAt ? { nextCall: null } : {}), log: pushLog(c, { at: nowStamp(), byId: d.uid, type: "تغيير المرحلة", text: (r.status || "جديد") + " ← " + to, call: false }), updatedAt: nowStamp() }, "update");
}

/** Records that a property was sent to a request's client; nudges early-stage requests forward. */
export async function reqSent(d: CrmData, reqId: string, pid: string) {
  const r = d.requests.find((x) => x.id === reqId);
  if (!r) return;
  // A property sent from the matching screen / WhatsApp is not a call.
  if (r.clientId) await applyUpdate(d, r.clientId, "تم إرسال التفاصيل", clientById(d, r.clientId)?.noCall ? null : addDays(3), "", pid, { call: false });
  const early = ["جديد", "جاري البحث"].includes(r.status || "جديد");
  const sent = [...new Set((r.sent || []).concat(pid))];
  await recordProposal(d, r, pid);
  // The first offer sent moves the request to «تم إرسال عروض»; if it is not suitable the employee returns it to «جاري البحث».
  await write("requests", reqId, { sent, ...(early ? { status: "أرسلنا خيارات" } : {}), updatedAt: nowStamp() }, "update");
}

/** Several properties sent in one update (client 2026-11-08): each becomes an offer on the request, which moves forward once. */
export async function recordSends(d: CrmData, reqId: string, pids: string[]) {
  const r = d.requests.find((x) => x.id === reqId);
  if (!r || !pids.length) return;
  for (const pid of pids) await recordProposal(d, r, pid);
  const early = ["جديد", "جاري البحث"].includes(r.status || "جديد");
  await write("requests", reqId, { sent: [...new Set((r.sent || []).concat(pids))], ...(early ? { status: "أرسلنا خيارات" } : {}), updatedAt: nowStamp() }, "update");
}

/** An unlisted property sent moves the request forward too, like `recordSends` (client 2026-11-19). */
export async function advanceOnSend(r: { id: string; status?: string | null }) {
  if (["جديد", "جاري البحث"].includes(r.status || "جديد")) await write("requests", r.id, { status: "أرسلنا خيارات", updatedAt: nowStamp() }, "update");
}

/** Records on the client what was sent for a property (message / photos link / file) and writes it to the client's log. */
export async function markSent(d: CrmData, clientId: string, p: Property, kinds: ("msg" | "drive" | "pdf")[], withLog = true) {
  const c = clientById(d, clientId);
  if (!c || !kinds.length) return;
  const at = nowStamp();
  const cur = (c.sentProps || {})[p.id] || {};
  const next = { ...cur, ...Object.fromEntries(kinds.map((k) => [k, at])) };
  const names = { msg: "الرسالة", drive: "الفيديوهات والصور", pdf: "الملف" } as const;
  await write("clients", c.id, {
    sentProps: { ...(c.sentProps || {}), [p.id]: next },
    // When the send was also recorded on a request (reqSent), that already wrote the log entry — writing it again here would overwrite it.
    ...(withLog ? { log: pushLog(c, { at, byId: d.uid, type: "تم إرسال التفاصيل", text: "أُرسل «" + (p.ref ? "#" + p.ref + " " : "") + p.title + "»: " + kinds.map((k) => names[k]).join(" + "), call: false }) } : {}),
    updatedAt: at,
  }, "update");
}

/**
 * A property sent to a client on WhatsApp from the CRM (client 2026-12-02: «اذا ارسلت لعميل عقار يتسجل اهتمامات + واذا
 * كان عنده طلبات يتسجل العروض المرسلة»): with an open request (`reqId`, or his newest open one) it becomes an offer on
 * it (`reqSent`, which also sets the call in 3 days); without one, an interest «متابعة» due in 3 days. Either way what
 * was sent is marked (`sentProps`). `c` may be a client created a moment ago (not in `d` yet).
 */
export async function recordWaSend(d: CrmData, c: Client, p: Property, kinds: ("msg" | "drive" | "pdf")[], reqId?: string): Promise<"offer" | "interest"> {
  const r = (reqId && d.requests.find((x) => x.id === reqId && OPEN_REQ(x))) || reqsOf(d, c)[0];
  const at = nowStamp();
  const sentProps = { ...(c.sentProps || {}), [p.id]: { ...((c.sentProps || {})[p.id] || {}), ...Object.fromEntries(kinds.map((k) => [k, at])) } };
  if (r) {
    await reqSent(d, r.id, p.id);
    // reqSent wrote the log entry; only the marks here (no log, it would overwrite).
    await write("clients", c.id, { sentProps, updatedAt: at }, "update");
    return "offer";
  }
  const open = ["متابعة", "ممتاز"], followUp = addDays(3);
  const same = (c.interests || []).find((x) => open.includes(x.status) && x.propertyId === p.id);
  const interests: Interest[] = same
    ? (c.interests || []).map((x) => (x === same ? { ...x, followUp } : x))
    : [{ id: newId(), propertyId: p.id, propertyTitle: p.title, unit: null, note: "أُرسل له على واتساب", followUp, status: "متابعة", by: d.uid || null, at }, ...(c.interests || [])];
  const asleep = [TO_CONTACT, NO_RESP, "غير مهتم"].includes(c.status || "");
  await write("clients", c.id, {
    sentProps, interests, interestIn: c.interestIn || p.id, unseen: false, updatedAt: at, ...(asleep ? { status: "نشط" } : {}),
    log: pushLog(c, { at, byId: d.uid || null, type: "تم إرسال التفاصيل", text: "أُرسل «" + (p.ref ? "#" + p.ref + " " : "") + p.title + "» على واتساب — سُجّل اهتمام", propertyId: p.id, call: false }),
  }, "update");
  return "interest";
}

/**
 * The client for a number typed in «إرسال للعميل» (client 2026-12-02: «حتى لو العميل مب مسجل بالنظام سجله مجرد ما
 * ارسل»): the saved client with that number, or a new one («غير متوفر», source «واتساب», for the sender). Null when the
 * number can't be saved (wrong, or taken by a client this user can't see).
 */
export async function clientForNumber(d: CrmData, typed: string): Promise<Client | null> {
  const n = normPhone(typed);
  if (!n || phoneProblem(typed)) return null;
  const found = d.clients.find((x) => normPhone(x.phone) === n);
  if (found) return found;
  const phone = n.startsWith("9665") && n.length === 12 ? "0" + n.slice(3) : "+" + n;
  const body = { name: "غير متوفر", phone, source: "واتساب", status: "نشط", assignee: d.uid || null, assignedAt: nowStamp(), assignedBy: d.uid || null,
    unseen: false, createdBy: d.uid || null, createdAt: nowStamp(), updatedAt: nowStamp(), log: [] as LogEntry[] };
  try {
    const id = await createClient(body);
    return { id, ...body } as unknown as Client;
  } catch { return null; }
}

/** Assigns a client and its open requests (plus `reqId`, if given) to a staff member. */
export async function assignClient(d: CrmData, cid: string | null, uid: string | null, reqId?: string) {
  const c = clientById(d, cid);
  if (c)
    await write(
      "clients", c.id,
      {
        assignee: uid, assignedAt: nowStamp(), assignedBy: d.uid, unseen: !!uid && uid !== d.uid, escalatedFrom: null, updatedAt: nowStamp(), freezeFrom: null,
        ...(c.assignee !== uid ? { log: pushLog(c, { at: nowStamp(), byId: d.uid, type: "إسناد", text: "الإسناد: " + (uid ? nameOf(d, uid) : "بدون مسؤول"), call: false }) } : {}),
      },
      "update"
    );
  const rs = d.requests.filter((r) => (c ? r.clientId === c.id && OPEN_REQ(r) : false) || r.id === reqId);
  for (const r of rs) if (r.assignee !== uid) await write("requests", r.id, { assignee: uid, updatedAt: nowStamp(), freezeFrom: null }, "update");
  return { n: rs.length, name: uid ? nameOf(d, uid) : null };
}

/**
 * «تحويل الطلب» (client 2026-10-21): hands a request to another employee. The client goes with it
 * (with their other open requests — one client, one owner), and the client's file records who moved it
 * and why («تحويل», never counted as a call).
 */
export async function transferRequest(d: CrmData, r: Request, to: string, note: string) {
  const c = clientById(d, r.clientId);
  const from = r.assignee || c?.assignee || null;
  const res = await assignClient(d, r.clientId, to, r.id);
  if (c) {
    const text = "تحويل الطلب من " + (from ? nameOf(d, from) : "غير مسند") + " إلى " + nameOf(d, to) + (note ? ": " + note : "");
    // assignClient just wrote «إسناد» from the same older copy of the client; keep it under the transfer entry.
    const assigned = c.assignee !== to ? [{ at: nowStamp(), byId: d.uid, type: "إسناد", text: "الإسناد: " + nameOf(d, to), call: false }] : [];
    await write("clients", c.id, { log: [{ at: nowStamp(), byId: d.uid, type: "تحويل", text, call: false }, ...assigned, ...(c.log || [])].slice(0, LOG_MAX), updatedAt: nowStamp() }, "update");
  }
  return res;
}

export async function toggleTask(d: CrmData, id: string, done: boolean) {
  await write("tasks", id, { done, doneAt: done ? nowStamp() : null, doneBy: done ? d.uid : null, updatedAt: nowStamp() }, "update");
}
export async function markTasksSeen(d: CrmData) {
  for (const t of d.tasks.filter((x) => x.seen === false && x.assignee === d.uid)) await write("tasks", t.id, { seen: true }, "update");
}

export async function checkIO(uid: string, kind: "in" | "out", loc: AttendanceDay["inLoc"] = null) {
  assertWritable();
  const ref = doc(db, "attendance", uid, "days", today());
  if (kind === "in") await setDoc(ref, { date: today(), in: nowStamp(), out: null, inLoc: loc });
  else await updateDoc(ref, { out: nowStamp(), outLoc: loc });
}

export async function saveAttendance(uid: string, date: string, inT: string, outT: string, by: string) {
  assertWritable();
  const mk = (v: string) => (v ? new Date(date + "T" + v + ":00").toISOString() : null);
  await setDoc(doc(db, "attendance", uid, "days", date), { date, in: mk(inT), out: mk(outT), editedBy: by });
}
export const deleteAttendance = (uid: string, date: string) => {
  assertWritable();
  return deleteDoc(doc(db, "attendance", uid, "days", date));
};

export async function sendChat(d: CrmData, text: string, clientId: string | null, reqId: string | null = null) {
  assertWritable();
  await addDoc(collection(db, "chat"), { text: text.slice(0, 2000), by: d.uid, at: nowStamp(), clientId: clientId || null, reqId: reqId || null });
}

/**
 * Escalation: active clients whose next call is overdue by more than
 * `days` go back to the sales manager (logged on the client). Runs in the
 * browser of whichever manager has the CRM open, like the original.
 * Only new numbers go back (client 2026-11-17/18): a number still in «الأرقام» (status «للتواصل») with no
 * request and no interest. Every other client stays with their employee however late the call is.
 */
export async function runEscalation(d: CrmData, mgr: string, days: number, done: Set<string>) {
  const list = d.clients.filter(
    (c) =>
      c.status === TO_CONTACT && c.assignee && c.assignee !== mgr && c.nextCall &&
      (dayDiff(c.nextCall) ?? 0) < -days && !done.has(c.id) &&
      !d.requests.some((r) => r.clientId === c.id) && !(c.interests || []).length
  );
  for (const c of list) {
    done.add(c.id);
    await write(
      "clients", c.id,
      {
        assignee: mgr, escalatedFrom: c.assignee, escalatedAt: nowStamp(), assignedAt: nowStamp(), assignedBy: null, unseen: true,
        log: pushLog(c, {
          at: nowStamp(), byId: d.uid, type: "أُعيد إلى مدير المبيعات",
          text: "لم يتم التواصل خلال " + days + " أيام من الموعد (كان عند " + nameOf(d, c.assignee) + ")",
        }),
        updatedAt: nowStamp(),
      },
      "update"
    );
    for (const r of reqsOf(d, c)) if (r.assignee === c.assignee) await write("requests", r.id, { assignee: mgr, updatedAt: nowStamp() }, "update");
  }
  return list.length;
}

/**
 * Round-robin: the next active employee in crm/lists.rr.order after the last one who got a request.
 * Runs in a transaction so two managers adding requests at once never get the same turn.
 * Returns null when auto-assignment is off or nobody in the list is active.
 */
export async function nextAssignee(d: CrmData): Promise<string | null> {
  assertWritable();
  const ref = doc(db, "crm", "lists");
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    const rr = (snap.exists() ? snap.data().rr : null) as { on?: boolean; order?: string[]; last?: string | null } | null;
    // The order set in Settings; without one, every active sales employee in turn (same as website requests).
    const set = (rr?.order || []).filter((id) => d.staff.some((s) => s.id === id && s.active));
    const order = set.length ? set : d.staff.filter((s) => s.active && s.role === "sales").sort((a, b) => (a.created_at || 0) - (b.created_at || 0)).map((s) => s.id);
    if (!order.length) return null;
    const i = rr?.last ? order.indexOf(rr.last) : -1;
    const next = order[(i + 1) % order.length];
    tx.set(ref, { rr: { on: false, order: [], ...(rr || {}), last: next } }, { merge: true });
    return next;
  });
}

/** Private message to one colleague (collection "dm"). */
export async function sendDm(d: CrmData, to: string, text: string, clientId: string | null, reqId: string | null = null) {
  assertWritable();
  const members = [d.uid, to].sort() as [string, string];
  await addDoc(collection(db, "dm"), { members, by: d.uid, to, text: text.slice(0, 2000), at: nowStamp(), clientId: clientId || null, reqId: reqId || null, read: false });
}
/** Marks private messages sent to me as read (only the "read" flag may change). */
export async function markDmRead(ids: string[]) {
  if (isPreview() || !ids.length) return;
  const b = writeBatch(db);
  ids.forEach((id) => b.update(doc(db, "dm", id), { read: true }));
  await b.commit().catch(() => {});
}

/** Deletes a request after a confirmation; a property/unit it had reserved or sold goes back on the market. */
export async function deleteRequest(d: CrmData, r: Request) {
  const c = clientById(d, r.clientId);
  if (!window.confirm("حذف هذا الطلب" + (c ? " للعميل " + c.name : "") + " نهائياً؟ يبقى العميل نفسه.")) return false;
  await remove("requests", r.id);
  await Promise.all([
    ...d.proposals.filter((x) => x.requestId === r.id).map((x) => remove("proposals", x.id)),
    ...d.viewings.filter((x) => x.requestId === r.id).map((x) => remove("viewings", x.id)),
  ]);
  if (SOLD_ST.includes(r.status) && r.propertyId) await releaseUnit(d, r.propertyId, r.unit);
  return true;
}

/* ---------- offers and viewings (trial 2026-10-22) ---------- */
const ev = (d: CrmData, status: string, note?: string | null) => ({ at: nowStamp(), by: d.uid || null, status, note: note || null });
const propTitle = (d: CrmData, p: Pick<Proposal, "propertyId" | "propertyTitle">) => propById(d, p.propertyId)?.title || p.propertyTitle || "عقار";

/** Every property sent to a customer becomes an offer (once per request + property; re-sending refreshes it). */
export async function recordProposal(d: CrmData, r: Request, pid: string, unit?: string | null) {
  const old = d.proposals.find((x) => x.requestId === r.id && x.propertyId === pid && (x.unit || null) === (unit || null));
  if (old) {
    await write("proposals", old.id, { sentAt: nowStamp(), status: "أُرسل", autoFollowAt: null, autoFollowBy: null, autoFollowSkip: null, history: [...(old.history || []), ev(d, "أُرسل", "أُعيد الإرسال")], updatedAt: nowStamp() }, "update");
    return old.id;
  }
  const p = propById(d, pid);
  return write("proposals", null, {
    requestId: r.id, clientId: r.clientId, propertyId: pid, unit: unit || null, price: p?.price ?? null,
    sentAt: nowStamp(), by: d.uid || null, assignee: r.assignee || clientById(d, r.clientId)?.assignee || d.uid || null,
    status: "أُرسل", feedback: null, history: [ev(d, "أُرسل")], updatedAt: nowStamp(),
  });
}

type ReqRef = Pick<Request, "id" | "clientId" | "assignee">;

/** A property that isn't in the system, sent or asked about on a request: an offer holding its name and details. */
export async function recordUnlisted(d: CrmData, r: ReqRef, title: string, note: string | null, status = "أُرسل") {
  return write("proposals", null, {
    requestId: r.id, clientId: r.clientId, propertyId: "", propertyTitle: title, note: note || null, unit: null, price: null,
    sentAt: nowStamp(), by: d.uid || null, assignee: r.assignee || clientById(d, r.clientId)?.assignee || d.uid || null,
    status, feedback: null, history: [ev(d, status)], updatedAt: nowStamp(),
  });
}

/** Records a property on the request as an offer with the given status (listed or not). */
async function offerWithStatus(d: CrmData, r: ReqRef, v: { propertyId: string | null; title: string; unit?: string | null; note?: string | null }, status: string) {
  if (!v.propertyId) return recordUnlisted(d, r, v.title, v.note || null, status);
  const id = await recordProposal(d, r as Request, v.propertyId, v.unit);
  if (id && status !== "أُرسل") await write("proposals", id, { status, updatedAt: nowStamp() }, "update");
  return id;
}

/**
 * One place per property (client 2026-11-08): when a client gets a request, their open interests move into it as
 * offers and leave الاهتمامات. `only` limits it to one interest.
 */
export async function interestsToOffers(d: CrmData, c: Client, r: ReqRef, only?: string) {
  const open = (c.interests || []).filter((x) => ["متابعة", "ممتاز"].includes(x.status) && (!only || x.id === only));
  if (!open.length) return;
  for (const x of open) {
    const id = await offerWithStatus(d, r, { propertyId: x.propertyId, title: x.propertyTitle, unit: x.unit, note: x.note }, x.status === "ممتاز" ? "مهتم" : "بانتظار الرد");
    if (id && x.followUp) await write("proposals", id, { followUp: x.followUp }, "update"); // keeps its check-back date
  }
  const ids = new Set(open.map((x) => x.id));
  await write("clients", c.id, {
    interests: (c.interests || []).map((i) => (ids.has(i.id) ? { ...i, status: "حُوّل لطلب", followUp: null, requestId: r.id } : i)), updatedAt: nowStamp(),
  }, "update");
}

/** A client with a request asked about properties: they go to that request's offers as «مهتم», not to الاهتمامات. */
export async function askedOnRequest(d: CrmData, c: Client, r: ReqRef, items: InterestItem[], followUp?: string | null) {
  for (const v of items) {
    const id = await offerWithStatus(d, r, v, "مهتم");
    if (id && followUp) await write("proposals", id, { followUp }, "update");
  }
  await write("clients", c.id, {
    log: pushLog(c, { at: nowStamp(), byId: d.uid || null, type: "استفسر", text: "استفسر عن " + items.map((x) => x.title).join("، "), propertyId: items.find((x) => x.propertyId)?.propertyId || null, call: false }),
    updatedAt: nowStamp(),
  }, "update");
}

/**
 * Properties a client with a request asked about, from «تحديث» (client 2026-11-10): offers «مهتم» with the check-back
 * date. Writes no log entry (the update already wrote one; a second write from the same copy would overwrite it).
 */
export async function interestOnRequest(d: CrmData, r: ReqRef, items: InterestItem[], followUp: string | null) {
  for (const v of items) {
    const id = await offerWithStatus(d, r, v, "مهتم");
    if (id && followUp) await write("proposals", id, { followUp }, "update");
  }
}

/** Sets or clears when to check back about an offer the client is interested in. */
export async function setProposalFollowUp(p: Proposal, date: string | null) {
  await write("proposals", p.id, { followUp: date || null, updatedAt: nowStamp() }, "update");
}

/** Back to the property search list (even from a later stage) unless a deal is recorded. */
async function backToSearch(d: CrmData, requestId: string | null | undefined) {
  const r = d.requests.find((x) => x.id === requestId);
  if (r && OPEN_REQ(r) && !SOLD_ST.includes(r.status || "")) {
    await write("requests", r.id, { status: "جاري البحث", updatedAt: nowStamp() }, "update");
    const c = clientById(d, r.clientId);
    if (c?.nextCall && !c.visitAt) await write("clients", c.id, { nextCall: null, updatedAt: nowStamp() }, "update");
  }
}

/** Changes an offer's status; «غير مناسب» returns the request to the search list when no other offer is still open. */
export async function setProposalStatus(d: CrmData, p: Proposal, status: string, feedback?: string, opts: { log?: boolean } = {}) {
  await write("proposals", p.id, {
    status, ...(feedback !== undefined ? { feedback: feedback || null } : {}),
    history: [...(p.history || []), ev(d, status, feedback)], updatedAt: nowStamp(),
  }, "update");
  const c = clientById(d, p.clientId);
  // Every offer sent on the request is now «غير مناسب»: the request goes back to «جاري البحث» by itself (client 2026-11-08).
  // One offer still open (waiting, interested, viewing booked) keeps it where it is.
  const r = d.requests.find((x) => x.id === p.requestId);
  const allBad = status === "غير مناسب" && !!r && r.status === "أرسلنا خيارات" &&
    d.proposals.filter((x) => x.requestId === p.requestId && x.id !== p.id).every((x) => x.status === "غير مناسب");
  if (c && ["مهتم", "غير مناسب"].includes(status)) {
    const log = pushLog(c, { at: nowStamp(), byId: d.uid, type: status === "مهتم" ? "مهتم بعرض" : "عرض غير مناسب", text: propTitle(d, p) + (feedback ? " — " + feedback : ""), propertyId: p.propertyId || null, call: false });
    await write("clients", c.id, {
      // Skipped when the caller has just written the client's log (it would be overwritten from the older copy).
      ...(opts.log === false ? {} : { log: allBad ? [{ at: nowStamp(), byId: d.uid, type: "تغيير المرحلة", text: "كل العروض غير مناسبة ← جاري البحث", call: false }, ...log].slice(0, LOG_MAX) : log }),
      ...(status === "مهتم" && p.propertyId ? { interestIn: p.propertyId } : {}),
      ...(allBad && !c.visitAt ? { nextCall: null } : {}), updatedAt: nowStamp(),
    }, "update");
  }
  if (allBad) await write("requests", r!.id, { status: "جاري البحث", updatedAt: nowStamp() }, "update");
  void PROP_OPEN; void backToSearch;
}

/** Books a viewing: a viewing record, the client's visit (reminder/call the day before), the request to «زيارة», the offer linked. */
export async function scheduleViewing(d: CrmData, reqId: string, at: string, propId: string | null, note: string, title: string | null = null) {
  const r = d.requests.find((x) => x.id === reqId);
  if (!r) return false;
  // A property not in the system is visited by its name (client 2026-11-10: it used to fall back to a listed property).
  const t = propId ? null : (title || "").trim() || null;
  // Never a second open viewing for the same request and property: the existing one is moved instead.
  const dup = d.viewings.find((x) => x.requestId === r.id && (x.propertyId || null) === (propId || null) && (propId || (x.propertyTitle || null) === t) && ["مجدولة", "مؤجلة"].includes(x.status));
  if (dup) { if (dup.at !== at) await postponeViewing(d, dup, at, note); return true; }
  await write("viewings", null, {
    requestId: r.id, clientId: r.clientId, propertyId: propId, propertyTitle: t, at, status: "مجدولة", feedback: null, followUp: null,
    assignee: r.assignee || clientById(d, r.clientId)?.assignee || d.uid || null, by: d.uid || null,
    history: [ev(d, "مجدولة", note)], createdAt: nowStamp(), updatedAt: nowStamp(),
  });
  await saveVisit(d, r.id, at, propId, t ? t + (note ? " — " + note : "") : note);
  return true;
}

/**
 * «تمت الزيارة» on an offer (client 2026-11-30): the open viewing booked for this request and property, or, when
 * the client visited without one, a viewing recorded as of now. Returns its id so the result form can open.
 */
export async function quickOfferVisit(d: CrmData, p: Proposal) {
  const pid = p.propertyId || null, t = pid ? null : p.propertyTitle || null;
  const open = d.viewings.find((x) => x.requestId === p.requestId && (x.propertyId || null) === pid && (pid || (x.propertyTitle || null) === t) && ["مجدولة", "مؤجلة"].includes(x.status));
  if (open) return open.id;
  const r = d.requests.find((x) => x.id === p.requestId);
  const n = new Date(), z = (k: number) => String(k).padStart(2, "0");
  return write("viewings", null, {
    requestId: p.requestId, clientId: p.clientId, propertyId: pid, propertyTitle: t, at: today() + "T" + z(n.getHours()) + ":" + z(n.getMinutes()),
    status: "مجدولة", feedback: null, followUp: null, assignee: r?.assignee || clientById(d, p.clientId)?.assignee || d.uid || null, by: d.uid || null,
    history: [ev(d, "مجدولة", "زيارة بدون موعد مسبق")], createdAt: nowStamp(), updatedAt: nowStamp(),
  });
}

/** Postpones a viewing to a new time (status «مؤجلة»; still upcoming). */
export async function postponeViewing(d: CrmData, v: Viewing, at: string, note: string) {
  await write("viewings", v.id, { at, status: "مؤجلة", history: [...(v.history || []), ev(d, "مؤجلة", note || "إلى " + fmtVisit(at))], updatedAt: nowStamp() }, "update");
  const text = (v.propertyTitle ? v.propertyTitle + " — " : "") + "تأجيل الزيارة" + (note ? ": " + note : "");
  if (v.requestId) await saveVisit(d, v.requestId, at, v.propertyId, text);
  else { const c = clientById(d, v.clientId); if (c) await saveClientVisit(d, c, at, v.propertyId, text); }
}

/** Cancels a viewing (kept in the record as «ملغاة»). */
export async function cancelViewing(d: CrmData, v: Viewing, note: string) {
  await write("viewings", v.id, { status: "ملغاة", history: [...(v.history || []), ev(d, "ملغاة", note)], updatedAt: nowStamp() }, "update");
  if (v.requestId) await saveVisit(d, v.requestId, null, null, note);
  else { const c = clientById(d, v.clientId); if (c) await saveClientVisit(d, c, null, null, note); }
}

/**
 * Records how a viewing went. Interested → negotiation; unsuitable → the offer «غير مناسب» and the request
 * back to the search list; thinking → just a follow-up. Always schedules the post-viewing follow-up call.
 */
export async function viewingResult(d: CrmData, v: Viewing, result: "interested" | "unsuitable" | "thinking", feedback: string, followUp: string | null) {
  await write("viewings", v.id, {
    status: "تمت", feedback: feedback || null, followUp, updatedAt: nowStamp(),
    history: [...(v.history || []), ev(d, "تمت", { interested: "مهتم", unsuitable: "غير مناسب", thinking: "يفكر" }[result] + (feedback ? " — " + feedback : ""))],
  }, "update");
  await applyUpdate0(d, v.clientId, "زار العقار", followUp, (feedback || "") + (result === "interested" ? " (مهتم)" : result === "unsuitable" ? " (غير مناسب)" : ""), v.propertyId);
  // A visit on an interest (no request): the interest gets the result and the follow-up date (client 2026-11-10).
  // Written without the log: applyUpdate0 has just written it from the same copy.
  const ic = v.interestId ? clientById(d, v.clientId) : undefined;
  const ix = ic?.interests?.find((i) => i.id === v.interestId);
  if (ic && ix) {
    const label = { interested: "زار — مناسب", unsuitable: "زار — غير مناسب", thinking: "زار — يفكر" }[result];
    const status = result === "interested" ? "ممتاز" : result === "unsuitable" ? "غير مهتم" : ix.status;
    await write("clients", ic.id, {
      interests: (ic.interests || []).map((i) => (i.id === ix.id ? { ...i, status, followUp: result === "unsuitable" ? null : followUp, history: historyOf(i, d, label, feedback) } : i)),
      ...(result === "interested" ? { temp: "ساخن" } : {}), updatedAt: nowStamp(),
    }, "update");
  }
  const p = v.requestId ? d.proposals.find((x) => x.requestId === v.requestId && (v.propertyId ? x.propertyId === v.propertyId : !x.propertyId && !!v.propertyTitle && x.propertyTitle === v.propertyTitle)) : undefined;
  if (result === "interested") {
    if (p && p.status !== "مهتم") await setProposalStatus(d, p, "مهتم", "بعد الزيارة", { log: false });
  } else if (result === "unsuitable") {
    if (p) await setProposalStatus(d, p, "غير مناسب", feedback || "بعد الزيارة", { log: false });
  }
}

/**
 * One-time clean-up (client 2026-10-24): before the new rule, every update set a call date. Customers with a
 * request now get one only after options are sent, after a visit, or before a viewing — older dates that don't
 * fit are cleared once (owner session; flagged in settings/migrations so it never runs again).
 */
export async function cleanOldCallDates(d: CrmData) {
  if (!d.isAdmin) return;
  const flag = doc(db, "settings", "migrations");
  const f = await getDoc(flag);
  if (f.exists() && f.data().callDates20261107) return;
  // Client 2026-11-07: requests in «جديد» or «جاري البحث» carry no call date.
  const stale = d.clients.filter((c) => c.nextCall && !c.visitAt && inSearch(d, c));
  for (let k = 0; k < stale.length; k += 400) {
    const b = writeBatch(db);
    stale.slice(k, k + 400).forEach((c) => b.update(doc(db, "clients", c.id), { nextCall: null }));
    await b.commit();
  }
  await setDoc(flag, { callDates20261107: true, cleared20261107: stale.length, at: nowStamp() }, { merge: true });
}

/** Strings inside plain values (arrays, plain objects); Firestore Timestamps and other objects are left as they are. */
const isPlainObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype;
const hasArDigits = (v: unknown): boolean =>
  typeof v === "string" ? /[٠-٩۰-۹]/.test(v) : Array.isArray(v) ? v.some(hasArDigits) : isPlainObj(v) ? Object.values(v).some(hasArDigits) : false;
const toEnDeep = (v: unknown): unknown =>
  typeof v === "string" ? enDigits(v) : Array.isArray(v) ? v.map(toEnDeep) : isPlainObj(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toEnDeep(x)])) : v;

/**
 * One-time (client 2026-11-10: every number in the system in English digits): rewrites Arabic-Indic digits already
 * saved in the CRM collections and the website listings. Owner session; flagged in settings/migrations so it runs once.
 * Only the fields that contain such digits are updated.
 */
export async function englishDigitsOnce(d: CrmData) {
  if (!d.isAdmin) return;
  const flag = doc(db, "settings", "migrations");
  const f = await getDoc(flag);
  if (f.exists() && f.data().digits20261111) return;
  const counts: Record<string, number> = {};
  let failed = false;
  for (const col of ["clients", "requests", "properties", "proposals", "viewings", "tasks", "offers"]) {
    try {
      const snap = await getDocs(collection(db, col));
      const todo: [DocumentReference, Record<string, unknown>][] = [];
      snap.forEach((x) => {
        const patch: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(x.data())) if (hasArDigits(v)) patch[k] = toEnDeep(v);
        if (Object.keys(patch).length) todo.push([x.ref, patch]);
      });
      for (let k = 0; k < todo.length; k += 400) {
        const b = writeBatch(db);
        todo.slice(k, k + 400).forEach(([ref, patch]) => b.update(ref, patch));
        await b.commit();
      }
      counts[col] = todo.length;
    } catch { failed = true; }
  }
  // A collection that failed is retried on the next owner session.
  if (!failed) await setDoc(flag, { digits20261111: true, digitsFixed20261111: counts, at: nowStamp() }, { merge: true });
}

/**
 * Gives every property without a number the next one (#1, #2, … in the order they were added), using the
 * counters/props counter in a transaction so two open sessions never hand out the same number.
 */
export async function assignPropRefs(d: CrmData) {
  const todo = d.props.filter((p) => !p.ref).sort((x, y) => String(x.createdAt || "").localeCompare(String(y.createdAt || "")));
  for (const p of todo) {
    await runTransaction(db, async (tx) => {
      const cRef = doc(db, "counters", "props"), pRef = doc(db, "properties", p.id);
      const [c, cur] = await Promise.all([tx.get(cRef), tx.get(pRef)]);
      if (!cur.exists() || cur.data().ref) return;
      // Never below a number already in use, even if the counter fell behind (client 2026-12-06: «خله دقيق»).
      const n = Math.max(c.exists() ? Number(c.data().last) || 0 : 0, ...d.props.map((x) => x.ref || 0)) + 1;
      tx.set(cRef, { last: n }, { merge: true });
      tx.update(pRef, { ref: n });
    });
  }
}

/**
 * The owner renumbers a property (client 2026-11-08: «#13 خلها #12»). The counter follows the highest number in use,
 * so the next new property continues right after it.
 */
export async function setPropRef(d: CrmData, pid: string, n: number) {
  assertWritable();
  const top = Math.max(n, ...d.props.filter((p) => p.id !== pid).map((p) => p.ref || 0));
  await runTransaction(db, async (tx) => {
    tx.update(doc(db, "properties", pid), { ref: n, updatedAt: nowStamp(), updatedBy: d.uid || null });
    tx.set(doc(db, "counters", "props"), { last: top }, { merge: true });
  });
}

/** Same for requests (ط-1, ط-2, …): any request without a number gets the next one, oldest first (counters/requests). */
export async function assignRequestRefs(d: CrmData) {
  const todo = d.requests.filter((r) => !r.ref).sort((x, y) => String(x.createdAt || "").localeCompare(String(y.createdAt || "")));
  for (const r of todo) {
    await runTransaction(db, async (tx) => {
      const cRef = doc(db, "counters", "requests"), rRef = doc(db, "requests", r.id);
      const [c, cur] = await Promise.all([tx.get(cRef), tx.get(rRef)]);
      if (!cur.exists() || cur.data().ref) return;
      const n = Math.max(c.exists() ? Number(c.data().last) || 0 : 0, ...d.requests.map((x) => x.ref || 0)) + 1;
      tx.set(cRef, { last: n }, { merge: true });
      tx.update(rRef, { ref: n });
    });
  }
}

/**
 * Automatic feeding of numbers (client 2026-10-26): when an employee has called every number they were given
 * (none of their «للتواصل» numbers is still without a call), they get the next batch from the unassigned pool,
 * oldest first — no manager needed. Runs in the employee's own session; each number is claimed in a transaction so two
 * employees finishing at the same moment never get the same number. Returns how many were handed over.
 */
export async function feedNumbers(d: CrmData): Promise<number> {
  if (!d.feed?.on || !d.uid || d.isMgr) return 0;
  const mine = d.clients.filter((c) => c.assignee === d.uid && c.status === TO_CONTACT && !(c.log || []).some((l) => isCall(l)));
  if (mine.length) return 0;
  const pool = d.clients.filter((c) => !c.assignee && c.status === TO_CONTACT)
    .sort((x, y) => String(x.createdAt || "").localeCompare(String(y.createdAt || ""))).slice(0, d.feed.batch);
  let got = 0;
  for (const c of pool) {
    const ok = await runTransaction(db, async (tx) => {
      const ref = doc(db, "clients", c.id);
      const cur = await tx.get(ref);
      if (!cur.exists() || cur.data().assignee) return false; // someone else took it
      const at = nowStamp();
      tx.update(ref, {
        assignee: d.uid, assignedAt: at, assignedBy: null, unseen: true, updatedAt: at,
        log: [{ at, byId: null, type: "تحويل", text: "أُسند تلقائياً بعد إنجاز الأرقام السابقة", call: false }, ...((cur.data().log as unknown[]) || [])].slice(0, 80),
      });
      return true;
    }).catch(() => false);
    if (ok) got++;
  }
  return got;
}
