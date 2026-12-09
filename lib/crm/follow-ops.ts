/**
 * Results recorded from a «متابعات اليوم» card (client spec 2026-12-06). Every result is one transaction: all the
 * records it touches (client, offer, interest, viewing, request, linked tasks) are saved together or not at all.
 * Each save carries an id made when the form opened (`opId`); it is kept on the client (`followOps`) and created
 * records get ids derived from it, so a double click or a retry of the same save is recognised («dup») and never
 * records twice.
 *
 * No Firebase import here: the transaction runner is passed in (lib/crm/follow-run.ts in the app, an in-memory one
 * in scripts/test-followups.ts).
 */
import type { CrmData } from "./logic";
import { missedStreak, OPEN_REQ, propById } from "./logic";
import { NO_RESP, SOLD_ST, TO_CONTACT } from "./constants";
import type { Client, Interest, LogEntry, Proposal, Request, Task, Viewing } from "./types";
import { fmtVisit, nowStamp, today } from "./util";
import { plusDays, type FollowItem } from "./followups";

/** A refusal with a message for the employee (nothing was saved). */
export class FollowError extends Error {}

type Doc = Record<string, unknown>;
export interface TxLike {
  get(col: string, id: string): Promise<Doc | null>;
  set(col: string, id: string, data: object): void;
  update(col: string, id: string, data: object): void;
}
export type Runner = <T>(fn: (tx: TxLike) => Promise<T>) => Promise<T>;

export type Outcome =
  | { kind: "book"; at: string; note?: string }
  | { kind: "alt"; reason?: string }
  | { kind: "noAnswer"; next: string }
  | { kind: "defer"; until: string; note?: string }
  | { kind: "stop"; reason: string }
  | { kind: "confirm" };
export type Saved = "ok" | "dup";

const LOG_MAX = 80;
const OPS_MAX = 30;
const OFFER_OPEN = ["أُرسل", "بانتظار الرد", "مهتم"];
const INT_OPEN = ["متابعة", "ممتاز"];
const VIEW_OPEN = ["مجدولة", "مؤجلة"];

const ev = (d: CrmData, status: string, note?: string | null) => ({ at: nowStamp(), by: d.uid || null, status, note: note || null });
const hist = (x: Interest, d: CrmData, result: string, note?: string | null) =>
  [...(x.history || []), { at: nowStamp(), by: d.uid || null, result, note: note || null }].slice(-10);
const entry = (d: CrmData, type: string, text: string, propertyId: string | null, call: boolean): LogEntry =>
  ({ at: nowStamp(), byId: d.uid || null, type, text, propertyId, call });
const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
/** Tasks this user may mark done (Firestore rules: managers, the creator, or the assignee). */
const canClose = (d: CrmData, t: Task) => d.isMgr || t.assignee === d.uid || t.createdBy === d.uid;

/** The client's fresh copy inside the transaction; a missing client stops the save. */
async function freshClient(tx: TxLike, id: string) {
  const c = (await tx.get("clients", id)) as Client | null;
  if (!c) throw new FollowError("العميل غير موجود — يمكن انحذف");
  return { ...c, id } as Client;
}

/** Checks done before the transaction, with the data on screen (the transaction re-checks what can change). */
function validate(d: CrmData, item: FollowItem, o: Outcome) {
  const t = today();
  switch (o.kind) {
    case "book": {
      if (!["offer", "interest"].includes(item.kind)) throw new FollowError("حجز المعاينة من بطاقة عرض أو اهتمام");
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(o.at)) throw new FollowError("اختر التاريخ والوقت");
      if (o.at.slice(0, 10) < t) throw new FollowError("الموعد قبل اليوم — اختر تاريخ قادم");
      const dup = d.viewings.find((v) => v.clientId === item.clientId && VIEW_OPEN.includes(v.status) &&
        (item.interestId && !item.requestId ? v.interestId === item.interestId
          : v.requestId === item.requestId && (item.propertyId ? v.propertyId === item.propertyId : !v.propertyId && v.propertyTitle === item.propertyTitle)));
      if (dup) throw new FollowError("عنده موعد معاينة قائم لهذا العقار (" + fmtVisit(dup.at) + ") — عدّله من المعاينات");
      return;
    }
    case "alt":
      if (!["offer", "interest"].includes(item.kind)) throw new FollowError("هذي النتيجة لبطاقة عرض أو اهتمام");
      return;
    case "noAnswer":
      if (!isDay(o.next) || o.next < t) throw new FollowError("حدّد موعد المتابعة القادمة");
      return;
    case "defer":
      if (!isDay(o.until) || o.until <= t) throw new FollowError("حدّد موعد الرجوع له (بعد اليوم)");
      return;
    case "stop":
      if (!o.reason.trim()) throw new FollowError("اكتب السبب");
      return;
    case "confirm":
      if (item.kind !== "viewConfirm") throw new FollowError("التأكيد لبطاقة موعد معاينة");
      return;
  }
}

/**
 * Saves one result for a card. Returns «dup» when this save (same `opId`) was already recorded — the caller treats
 * that as saved. Throws FollowError (message for the employee) or the database error; then nothing was saved.
 */
export async function recordOutcome(run: Runner, d: CrmData, item: FollowItem, o: Outcome, opId: string): Promise<Saved> {
  validate(d, item, o);
  const title = item.propertyTitle || "العقار";
  const pid = item.propertyId || null;
  return run(async (tx) => {
    /* ---------- reads (all before any write) ---------- */
    const c = await freshClient(tx, item.clientId);
    if ((c.followOps || []).includes(opId)) return "dup" as const;
    const p = item.proposalId ? ((await tx.get("proposals", item.proposalId)) as Proposal | null) : null;
    if (item.proposalId && (!p || !OFFER_OPEN.includes(p.status))) throw new FollowError("تغيّرت حالة هذا العرض — حدّث الصفحة");
    const x = item.interestId && item.kind === "interest" ? (c.interests || []).find((i) => i.id === item.interestId) : undefined;
    if (item.kind === "interest" && (!x || !INT_OPEN.includes(x.status))) throw new FollowError("هذا الاهتمام اتسكّر أو تغيّر — حدّث الصفحة");
    const openReqs = d.requests.filter((r) => r.clientId === c.id && OPEN_REQ(r));
    // «لم يعد يبحث» closes every open request and viewing: read them fresh.
    const freshReqs = o.kind === "stop" || (o.kind === "alt" && item.kind === "interest")
      ? (await Promise.all(openReqs.map(async (r) => ({ ...r, ...((await tx.get("requests", r.id)) || {}) }) as Request))).filter(OPEN_REQ)
      : [];
    const openViews = o.kind === "stop" ? d.viewings.filter((v) => v.clientId === c.id && VIEW_OPEN.includes(v.status)) : [];
    const freshViews = await Promise.all(openViews.map(async (v) => ({ ...v, ...((await tx.get("viewings", v.id)) || {}) }) as Viewing));
    const offerReq = o.kind === "alt" && p ? ((await tx.get("requests", p.requestId)) as Request | null) : null;
    // Third unanswered call in a row → the WhatsApp-message task, once (same rule as applyUpdate0).
    const wa4Id = "wa4_" + c.id + "_" + today();
    const wantWa4 = o.kind === "noAnswer" && missedStreak(c) + 1 >= 3 && !c.waSentAt && !d.tasks.some((t) => t.kind === "wa4" && t.clientId === c.id && !t.done);
    const wa4Exists = wantWa4 ? !!(await tx.get("tasks", wa4Id)) : true;

    /* ---------- decide ---------- */
    const now = nowStamp();
    const patch: Partial<Client> & Doc = { updatedAt: now, unseen: false, followOps: [opId, ...(c.followOps || [])].slice(0, OPS_MAX) };
    const logs: LogEntry[] = [];
    const answered = () => { if ([TO_CONTACT, NO_RESP].includes(c.status || "")) { patch.status = "نشط"; patch.waSentAt = null; } };
    const setInterest = (fn: (i: Interest) => Interest) => { patch.interests = (patch.interests || c.interests || []).map((i) => (i.id === item.interestId ? fn(i) : i)); };

    switch (o.kind) {
      case "book": {
        const day = o.at.slice(0, 10), note = (o.note || "").trim();
        tx.set("viewings", "fv_" + opId, {
          requestId: item.requestId, clientId: c.id, interestId: item.kind === "interest" ? item.interestId : null,
          propertyId: pid, propertyTitle: pid ? null : title, at: o.at, status: "مجدولة", feedback: null, followUp: null,
          assignee: item.assignee || c.assignee || d.uid || null, by: d.uid || null,
          history: [ev(d, "مجدولة", note || "من متابعات اليوم — ناسبه العقار")], createdAt: now, updatedAt: now,
        });
        const diff = Math.round((Date.parse(day + "T12:00:00") - Date.parse(today() + "T12:00:00")) / 864e5);
        Object.assign(patch, {
          visitAt: o.at, visitProperty: pid, visitConfirmed: false, lastUpdate: "حدد موعد زيارة", lastUpdateAt: now,
          nextCall: diff > 0 && !c.noCall ? plusDays(day, -1) : c.nextCall || null,
        });
        logs.push(entry(d, "حدد موعد زيارة", "ناسبه " + title + " — " + fmtVisit(o.at) + (note ? " — " + note : ""), pid, true));
        if (p) tx.update("proposals", p.id, { status: "مهتم", history: [...(p.history || []), ev(d, "مهتم", "ناسبه — حُدد موعد معاينة " + fmtVisit(o.at))], updatedAt: now });
        if (p && pid) patch.interestIn = pid;
        if (x) setInterest((i) => ({ ...i, status: "ممتاز", followUp: day, history: hist(i, d, "حدد زيارة", fmtVisit(o.at)) }));
        answered();
        break;
      }
      case "alt": {
        const reason = (o.reason || "").trim();
        if (p) {
          // The existing path: the offer «غير مناسب»; every offer unsuitable → the request back to «جاري البحث».
          tx.update("proposals", p.id, { status: "غير مناسب", feedback: reason || "ما ناسبه — يبي بديل", history: [...(p.history || []), ev(d, "غير مناسب", "ما ناسبه — يبي بديل" + (reason ? ": " + reason : ""))], updatedAt: now });
          logs.push(entry(d, "عرض غير مناسب", title + " — ما ناسبه ويبي بديل" + (reason ? ": " + reason : ""), pid, true));
          const others = d.proposals.filter((q) => q.requestId === p.requestId && q.id !== p.id);
          if (offerReq && offerReq.status === "أرسلنا خيارات" && others.every((q) => q.status === "غير مناسب")) {
            tx.update("requests", p.requestId, { status: "جاري البحث", updatedAt: now });
            logs.unshift(entry(d, "تغيير المرحلة", "كل العروض غير مناسبة ← جاري البحث", null, false));
            if (!c.visitAt) patch.nextCall = null;
          }
        } else if (x) {
          // An interest whose client already has a request for this need: the result goes on that request.
          const r = freshReqs[0];
          if (!r) throw new FollowError("ما عنده طلب قائم — افتح طلب جديد من الزر");
          tx.set("proposals", "fa_" + opId, {
            requestId: r.id, clientId: c.id, propertyId: pid || "", propertyTitle: pid ? null : title, note: x.note || null, unit: x.unit || null,
            price: propById(d, pid)?.price ?? null, sentAt: now, by: d.uid || null, assignee: r.assignee || c.assignee || d.uid || null,
            status: "غير مناسب", feedback: reason || "ما ناسبه — يبي بديل", history: [ev(d, "غير مناسب", "من اهتمام: ما ناسبه — يبي بديل")], updatedAt: now,
          });
          setInterest((i) => ({ ...i, status: "غير مهتم", followUp: null, requestId: r.id, history: hist(i, d, "ما ناسبه — يبي بديل", (r.ref ? "طلب " + r.ref : "على طلبه") + (reason ? " — " + reason : "")) }));
          logs.push(entry(d, "عرض غير مناسب", title + " — ما ناسبه ويبي بديل، سُجّل على طلبه" + (r.ref ? " " + r.ref : "") + (reason ? ": " + reason : ""), pid, true));
        }
        answered();
        break;
      }
      case "noAnswer": {
        logs.push(entry(d, "ما رد", "متابعة " + title + ": لم يرد — المحاولة القادمة " + o.next, pid, true));
        if (x) setInterest((i) => ({ ...i, followUp: o.next, history: hist(i, d, "لم يرد", "المحاولة القادمة " + o.next) }));
        else { patch.nextCall = o.next; patch.noCall = false; }
        if (p) tx.update("proposals", p.id, { followUp: o.next, history: [...(p.history || []), ev(d, p.status, "لم يرد — المحاولة القادمة " + o.next)], updatedAt: now });
        if (wantWa4 && !wa4Exists)
          tx.set("tasks", wa4Id, {
            kind: "wa4", title: "إرسال رسالة واتساب (المحاولة الرابعة) — لم يرد على 3 مكالمات", assignee: c.assignee || d.uid, due: today(), priority: "مهمة",
            clientId: c.id, propertyId: null, notes: null, done: false, seen: c.assignee === d.uid, createdBy: d.uid, createdAt: now, updatedAt: now,
          });
        break;
      }
      case "defer": {
        const note = (o.note || "").trim();
        logs.push(entry(d, "أجّل الشراء", "أجّل الشراء (" + title + ") — نرجع له " + o.until + (note ? " — " + note : ""), pid, true));
        if (x) setInterest((i) => ({ ...i, followUp: o.until, history: hist(i, d, "أجّل الشراء", "نرجع له " + o.until + (note ? " — " + note : "")) }));
        else { patch.nextCall = o.until; patch.noCall = false; }
        if (p) tx.update("proposals", p.id, { followUp: o.until, history: [...(p.history || []), ev(d, p.status, "أجّل الشراء — نرجع له " + o.until)], updatedAt: now });
        answered();
        break;
      }
      case "stop": {
        const reason = o.reason.trim();
        if (freshReqs.some((r) => SOLD_ST.includes(r.status || ""))) throw new FollowError("عنده عربون أو بيع مسجّل — ألغِ الصفقة من الطلب أولاً");
        for (const r of freshReqs) tx.update("requests", r.id, { status: "ملغي", closeNote: "لم يعد يبحث — " + reason, updatedAt: now });
        for (const v of freshViews) if (VIEW_OPEN.includes(v.status)) tx.update("viewings", v.id, { status: "ملغاة", history: [...(v.history || []), ev(d, "ملغاة", "لم يعد يبحث — " + reason)], updatedAt: now });
        patch.interests = (c.interests || []).map((i) => (INT_OPEN.includes(i.status) ? { ...i, status: "غير مهتم", followUp: null, history: hist(i, d, "لم يعد يبحث", reason) } : i));
        Object.assign(patch, { status: "غير مهتم", nextCall: null, visitAt: null, visitConfirmed: false, lastUpdate: "صرف النظر", lastUpdateAt: now });
        const closed = freshReqs.map((r) => (r.ref ? "طلب " + r.ref : "طلب")).join("، ");
        logs.push(entry(d, "صرف النظر", "لم يعد يبحث — " + reason + (closed ? " · أُلغي " + closed : ""), pid, true));
        break;
      }
      case "confirm": {
        patch.visitConfirmed = true;
        logs.push(entry(d, "تأكيد زيارة", "تم تأكيد موعد المعاينة " + fmtVisit(c.visitAt) + " (" + title + ")", pid, true));
        break;
      }
    }

    /* ---------- writes ---------- */
    if (logs.length) {
      patch.log = [...logs, ...(c.log || [])].slice(0, LOG_MAX);
      if (!patch.lastUpdate) { patch.lastUpdate = logs[logs.length - 1].type; patch.lastUpdateAt = now; }
    }
    tx.update("clients", c.id, patch);
    // The action is done: tasks linked to it are closed in the same save.
    for (const t of item.tasks) if (!t.done && canClose(d, t)) tx.update("tasks", t.id, { done: true, doneAt: now, doneBy: d.uid || null, updatedAt: now });
    return "ok" as const;
  });
}

/** Request fields the form fills (demand, owner, priority…). */
export type RequestDraft = Partial<Request> & { assignee: string | null };

/**
 * «ما ناسبه ويبي بديل» on an interest of a client with no request (client spec 2026-12-06): the request the employee
 * completed in the form, in one save with — the original interest closed and pointing to the request
 * (`requestId`, `Request.fromInterestId`), the property recorded on the new request as «غير مناسب» with the reason,
 * and the client's other open interests moved in as offers (the usual rule: one place per property).
 * The request id comes from the interest, so a second click or a retry never opens a second request.
 */
export async function createRequestFromInterest(run: Runner, d: CrmData, a: { clientId: string; interestId: string; reason: string; draft: RequestDraft; opId: string }) {
  const reqId = "fi_" + a.clientId + "_" + a.interestId;
  if (d.requests.some((r) => r.clientId === a.clientId && OPEN_REQ(r) && r.id !== reqId)) throw new FollowError("عنده طلب قائم — سجّل النتيجة على طلبه");
  const saved = await run(async (tx) => {
    const c = await freshClient(tx, a.clientId);
    if (await tx.get("requests", reqId)) return "dup" as const;
    if ((c.followOps || []).includes(a.opId)) return "dup" as const;
    const x = (c.interests || []).find((i) => i.id === a.interestId);
    if (!x || !INT_OPEN.includes(x.status)) throw new FollowError("هذا الاهتمام اتسكّر أو تغيّر — حدّث الصفحة");
    const now = nowStamp(), reason = a.reason.trim();
    const owner = a.draft.assignee || c.assignee || d.uid || null;
    const title = propById(d, x.propertyId)?.title || x.propertyTitle || "العقار";
    const offer = (id: string, i: Interest, status: string, feedback: string | null, note: string) =>
      tx.set("proposals", id, {
        requestId: reqId, clientId: c.id, propertyId: i.propertyId || "", propertyTitle: i.propertyId ? null : i.propertyTitle, note: i.note || null, unit: i.unit || null,
        price: propById(d, i.propertyId)?.price ?? null, sentAt: i.at || now, by: d.uid || null, assignee: owner, status, feedback,
        followUp: status === "غير مناسب" ? null : i.followUp || null, history: [ev(d, status, note)], updatedAt: now,
      });

    tx.set("requests", reqId, { ...a.draft, clientId: c.id, assignee: owner, status: "جديد", sent: [], fromInterestId: x.id, createdAt: now, updatedAt: now });
    offer(reqId + "_p", x, "غير مناسب", reason || "ما ناسبه — يبي بديل", "من اهتمام: ما ناسبه — يبي بديل");
    const others = (c.interests || []).filter((i) => i.id !== x.id && INT_OPEN.includes(i.status));
    for (const i of others) offer(reqId + "_" + i.id, i, i.status === "ممتاز" ? "مهتم" : "بانتظار الرد", null, "من اهتمام سابق");
    const moved = new Set(others.map((i) => i.id));
    const demand = Object.fromEntries(["purpose", "propTypes", "zones", "districts", "budget", "payment", "bank", "areaMin", "areaMax", "bedroomsMin", "floors", "requirements"]
      .map((k) => [k, (a.draft as Doc)[k] ?? null]));
    const asleep = [TO_CONTACT, NO_RESP, "غير مهتم"].includes(c.status || "");
    tx.update("clients", c.id, {
      ...demand,
      interests: (c.interests || []).map((i) =>
        i.id === x.id ? { ...i, status: "حُوّل لطلب", followUp: null, requestId: reqId, history: hist(i, d, "ما ناسبه — يبي بديل", "فُتح طلب جديد" + (reason ? " — " + reason : "")) }
        : moved.has(i.id) ? { ...i, status: "حُوّل لطلب", followUp: null, requestId: reqId } : i),
      ...(c.visitAt ? {} : { nextCall: null }), ...(asleep ? { status: "نشط" } : {}),
      unseen: false, updatedAt: now, lastUpdate: "طلب بديل", lastUpdateAt: now,
      followOps: [a.opId, ...(c.followOps || [])].slice(0, OPS_MAX),
      log: [entry(d, "طلب بديل", "ما ناسبه «" + title + "» ويبي بديل — فُتح له طلب جديد" + (reason ? ": " + reason : ""), x.propertyId || null, true), ...(c.log || [])].slice(0, LOG_MAX),
    });
    for (const t of d.tasks) if (!t.done && t.linkKind === "interest" && t.linkId === c.id + ":" + x.id && canClose(d, t)) tx.update("tasks", t.id, { done: true, doneAt: now, doneBy: d.uid || null, updatedAt: now });
    return "ok" as const;
  });
  return { id: reqId, saved };
}

/** The request form's starting values for an alternative to the property in an interest: what is known already. */
export function altRequestPreset(d: CrmData, c: Client, x: Interest) {
  const p = propById(d, x.propertyId);
  return {
    clientId: c.id,
    purpose: p?.purpose || c.purpose || "شراء",
    propTypes: c.propTypes?.length ? c.propTypes : p?.type ? [p.type] : [],
    zones: c.zones || [],
    districts: c.districts || p?.district || null,
    budget: c.budget ?? p?.price ?? null,
    payment: c.payment || null,
    bank: c.bank || null,
    areaMin: c.areaMin ?? null,
    areaMax: c.areaMax ?? null,
    bedroomsMin: c.bedroomsMin ?? p?.bedrooms ?? null,
    requirements: "بديل عن: " + (p?.title || x.propertyTitle || "العقار") + (x.note ? " — " + x.note : ""),
    assignee: c.assignee || null,
    source: c.source || null,
  } satisfies Partial<Request>;
}
