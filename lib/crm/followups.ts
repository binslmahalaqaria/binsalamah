/**
 * «متابعات اليوم» (client spec 2026-12-06): one list of what each employee has to do next, built from the records
 * that already exist — offers (`proposals`), interests (`Client.interests`), viewings, the client's call date on a
 * request — plus tasks linked to one of them. Pure (no Firebase), so it can be tested on sample data
 * (scripts/test-followups.ts).
 *
 * Identity: each action is `<kind>:<record id>`. Two actions are the same only when that key is the same; a task is
 * folded into an action only through its own link (`Task.linkKind`/`linkId`), never because the phone or client
 * matches. An offer's feedback and a viewing's confirmation are two keys, so both show.
 */
import type { CrmData } from "./logic";
import { OPEN_REQ, propById, visibleTasks, workClients } from "./logic";
import type { Client, Interest, Proposal, Request, Task, Viewing } from "./types";
import { iso } from "./util";

export type FollowKind = "offer" | "interest" | "viewConfirm" | "viewResult" | "request";

export interface FollowItem {
  /** `<kind>:<record id>` — the identity used to keep one card per action. */
  key: string;
  kind: FollowKind;
  clientId: string;
  requestId: string | null;
  proposalId?: string;
  interestId?: string;
  /** A viewing record, or `legacy:<clientId>` for a visit saved only on the client (before viewings existed). */
  viewingId?: string;
  propertyId: string | null;
  propertyTitle: string | null;
  /** What to do, in the employee's words. */
  action: string;
  /** YYYY-MM-DD the action is due. */
  due: string;
  /** HH:MM when the action has a time (viewings). */
  time: string | null;
  /** The viewing's own date and time (a confirmation is due the day before it). */
  visitAt?: string;
  assignee: string | null;
  overdue: boolean;
  /** Where the date came from: the record's own date or the client's call date (used to avoid a second card). */
  src: "own" | "client" | "sent";
  /** Tasks linked to this action, shown on the card instead of the task list. */
  tasks: Task[];
}

export interface NeedNext {
  key: string;
  kind: "request" | "interest";
  clientId: string;
  requestId?: string;
  interestId?: string;
  title: string;
  assignee: string | null;
}

export interface FollowBoard {
  /** Due up to `until`: overdue first (oldest first), then by date and time. */
  items: FollowItem[];
  /** Active requests and interests with no action coming at all. */
  needNext: NeedNext[];
  /** Tasks shown on a card (left out of the task list). */
  foldedTasks: Set<string>;
}

const OFFER_OPEN = ["أُرسل", "بانتظار الرد", "مهتم"];
const VIEW_OPEN = ["مجدولة", "مؤجلة"];
const INT_OPEN = ["متابعة", "ممتاز"];
/** Request stages where something was sent and a next action is expected (new / searching are work queues). */
const WORK_STAGES = ["أرسلنا خيارات", "تفاوض", "عربون"];

export const plusDays = (day: string | null | undefined, n: number) => {
  // Older records may lack a date: count from today rather than fail.
  const x = new Date((typeof day === "string" && /^\d{4}-\d{2}-\d{2}/.test(day) ? day.slice(0, 10) : iso(new Date())) + "T12:00:00");
  x.setDate(x.getDate() + n);
  return iso(x);
};

const titleOf = (d: CrmData, pid: string | null | undefined, fallback?: string | null) => propById(d, pid)?.title || fallback || null;

/** The key a task points to, if it is linked to a follow-up record. */
export const taskKey = (t: Task) => (t.linkKind && t.linkId ? t.linkKind + ":" + t.linkId : null);

/** Every follow-up action of the clients this person works on, with no date limit. */
function candidates(d: CrmData, today: string) {
  const out: FollowItem[] = [];
  const clients = workClients(d);
  const ids = new Set(clients.map((c) => c.id));
  const reqOpen = new Map(d.requests.filter((r) => ids.has(r.clientId) && OPEN_REQ(r)).map((r) => [r.id, r]));
  const views = d.viewings.filter((v) => typeof v.at === "string" && ids.has(v.clientId) && VIEW_OPEN.includes(v.status) && (!v.requestId || reqOpen.has(v.requestId)));
  const base = (c: Client, r: Request | null | undefined) => ({ clientId: c.id, requestId: r?.id || null, assignee: r?.assignee || c.assignee || null, tasks: [] as Task[] });

  for (const c of clients) {
    const myViews = views.filter((v) => v.clientId === c.id);
    // 1) Viewings: confirm the day before (or the same day), record the result once the day has passed.
    for (const v of myViews) {
      if (typeof v.at !== "string" || v.at.length < 10) continue;
      const day = v.at.slice(0, 10), time = v.at.slice(11, 16) || null, r = v.requestId ? reqOpen.get(v.requestId) : null;
      const prop = { propertyId: v.propertyId || null, propertyTitle: titleOf(d, v.propertyId, v.propertyTitle) };
      if (day < today) out.push({ ...base(c, r), ...prop, key: "viewResult:" + v.id, kind: "viewResult", viewingId: v.id, visitAt: v.at, interestId: v.interestId || undefined, action: "تسجيل نتيجة المعاينة", due: day, time, overdue: true, src: "own" });
      else if (!(c.visitConfirmed && c.visitAt === v.at))
        out.push({ ...base(c, r), ...prop, key: "viewConfirm:" + v.id, kind: "viewConfirm", viewingId: v.id, visitAt: v.at, interestId: v.interestId || undefined, action: "تأكيد موعد المعاينة", due: day > today ? plusDays(day, -1) : day, time, overdue: false, src: "own" });
    }
    // A visit saved only on the client (older data): same two actions, by the client's record.
    if (c.visitAt && !myViews.length) {
      const day = c.visitAt.slice(0, 10), time = c.visitAt.slice(11, 16) || null, r = d.requests.find((x) => x.clientId === c.id && OPEN_REQ(x));
      const prop = { propertyId: c.visitProperty || null, propertyTitle: titleOf(d, c.visitProperty) };
      if (day < today) out.push({ ...base(c, r), ...prop, key: "viewResult:legacy:" + c.id, kind: "viewResult", viewingId: "legacy:" + c.id, visitAt: c.visitAt, action: "تسجيل نتيجة المعاينة", due: day, time, overdue: true, src: "own" });
      else if (!c.visitConfirmed) out.push({ ...base(c, r), ...prop, key: "viewConfirm:legacy:" + c.id, kind: "viewConfirm", viewingId: "legacy:" + c.id, visitAt: c.visitAt, action: "تأكيد موعد المعاينة", due: day > today ? plusDays(day, -1) : day, time, overdue: false, src: "own" });
    }

    // 2) Offers still open on an open request; an offer with a viewing booked is followed by the viewing.
    const offers = d.proposals.filter((p) => p.clientId === c.id && OFFER_OPEN.includes(p.status) && reqOpen.has(p.requestId));
    for (const p of offers) {
      const r = reqOpen.get(p.requestId)!;
      const viewed = myViews.some((v) => v.requestId === p.requestId && (p.propertyId ? v.propertyId === p.propertyId : !v.propertyId && !!p.propertyTitle && v.propertyTitle === p.propertyTitle));
      if (viewed) continue;
      const waiting = p.status !== "مهتم";
      const due = p.followUp || c.nextCall || (waiting ? plusDays(p.sentAt || p.updatedAt, 3) : null);
      if (!due) continue;
      const src: FollowItem["src"] = p.followUp ? "own" : c.nextCall ? "client" : "sent";
      out.push({
        ...base(c, r), key: "offer:" + p.id, kind: "offer", proposalId: p.id,
        propertyId: p.propertyId || null, propertyTitle: titleOf(d, p.propertyId, p.propertyTitle),
        action: waiting ? "متابعة رأيه في العرض" : "مهتم بالعرض — حدّد موعد معاينة", due, time: null, overdue: due < today, src,
      });
    }

    // 3) Interests of a client without a request (staff-recorded; ad interests have their own page).
    for (const x of c.interests || []) {
      if (!INT_OPEN.includes(x.status) || x.origin || !x.followUp) continue;
      if (myViews.some((v) => v.interestId === x.id)) continue;
      out.push({
        ...base(c, null), key: "interest:" + c.id + ":" + x.id, kind: "interest", interestId: x.id,
        propertyId: x.propertyId || null, propertyTitle: titleOf(d, x.propertyId, x.propertyTitle),
        action: "متابعة اهتمامه بالعقار", due: x.followUp, time: null, overdue: x.followUp < today, src: "own",
      });
    }

    // 4) The client's call on a request, when no card above already stands for that call: an offer dated by the
    //    client's call is that call; a viewing coming up (or just passed) is what the call is about.
    if (c.nextCall) {
      for (const r of [...reqOpen.values()].filter((x) => x.clientId === c.id)) {
        const byOffer = out.some((i) => i.kind === "offer" && i.requestId === r.id && i.src === "client");
        const byView = myViews.some((v) => c.nextCall! <= v.at.slice(0, 10)) || myViews.some((v) => v.at.slice(0, 10) < today) || (!!c.visitAt && !myViews.length);
        if (byOffer || byView) continue;
        const st = r.status || "جديد";
        const action = st === "جديد" ? "أول تواصل بعد تسجيل الطلب" : st === "جاري البحث" ? "متابعة البحث عن عقار مناسب" : st === "أرسلنا خيارات" ? "متابعة رأيه في الخيارات المرسلة" : st === "تفاوض" ? "متابعة التفاوض" : st === "عربون" ? "متابعة إجراءات العربون" : "متابعة الطلب";
        out.push({ ...base(c, r), key: "request:" + r.id, kind: "request", propertyId: r.propertyId || null, propertyTitle: titleOf(d, r.propertyId), action, due: c.nextCall, time: null, overdue: c.nextCall < today, src: "client" });
        break; // one call per client: their newest request carries it
      }
    }
  }
  return out;
}

/** Builds the board for `until` (today, or a later day for the week/month view). */
export function buildFollowups(d: CrmData, opts: { today: string; until: string }): FollowBoard {
  const all = candidates(d, opts.today);
  const byKey = new Map<string, FollowItem>();
  // Same key twice (shouldn't happen, but a request and its legacy visit could): keep the earliest.
  for (const i of all) { const o = byKey.get(i.key); if (!o || i.due < o.due) byKey.set(i.key, i); }

  // Tasks linked to an action: shown on that card (once), and the card is due as soon as the task is.
  const foldedTasks = new Set<string>();
  for (const t of visibleTasks(d)) {
    const k = taskKey(t);
    const it = k ? byKey.get(k) : undefined;
    if (!it || t.done) continue;
    it.tasks.push(t);
    foldedTasks.add(t.id);
    if (t.due && t.due < it.due) { it.due = t.due; it.overdue = t.due < opts.today; }
  }

  const items = [...byKey.values()]
    .filter((i) => i.due <= opts.until)
    .sort((a, b) => Number(b.overdue) - Number(a.overdue) || a.due.localeCompare(b.due) || (a.time || "99:99").localeCompare(b.time || "99:99"));

  // Active records with nothing coming at all (no date, no viewing, no linked task).
  const needNext: NeedNext[] = [];
  const hasAny = (pred: (i: FollowItem) => boolean) => all.some(pred);
  for (const c of workClients(d)) {
    for (const r of d.requests.filter((x) => x.clientId === c.id && OPEN_REQ(x) && WORK_STAGES.includes(x.status || ""))) {
      if (hasAny((i) => i.requestId === r.id || (i.kind === "request" && i.clientId === c.id))) continue;
      if (d.tasks.some((t) => !t.done && t.linkKind === "request" && t.linkId === r.id)) continue;
      needNext.push({ key: "request:" + r.id, kind: "request", clientId: c.id, requestId: r.id, title: "طلب" + (r.ref ? " ط-" + r.ref : "") + " — " + (r.status === "أرسلنا خيارات" ? "تم إرسال عروض" : r.status), assignee: r.assignee || c.assignee || null });
    }
    for (const x of c.interests || []) {
      if (!INT_OPEN.includes(x.status) || x.origin) continue;
      if (hasAny((i) => i.interestId === x.id && i.clientId === c.id)) continue;
      needNext.push({ key: "interest:" + c.id + ":" + x.id, kind: "interest", clientId: c.id, interestId: x.id, title: "اهتمام: " + (titleOf(d, x.propertyId, x.propertyTitle) || "عقار"), assignee: c.assignee || null });
    }
  }
  return { items, needNext, foldedTasks };
}

/* ---- small lookups the card and the writes share ---- */
export const itemOffer = (d: CrmData, i: FollowItem): Proposal | undefined => (i.proposalId ? d.proposals.find((p) => p.id === i.proposalId) : undefined);
export const itemInterest = (d: CrmData, i: FollowItem): Interest | undefined =>
  i.interestId ? d.clients.find((c) => c.id === i.clientId)?.interests?.find((x) => x.id === i.interestId) : undefined;
export const itemViewing = (d: CrmData, i: FollowItem): Viewing | undefined => (i.viewingId ? d.viewings.find((v) => v.id === i.viewingId) : undefined);
