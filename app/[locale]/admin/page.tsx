"use client";

/**
 * «لوحتي» — the CRM home (client spec, 2026-10-22; replaced «اليوم» the same day): greeting and
 * check-in/out, notices (newly assigned / returned / unassigned clients), the daily call target
 * (10), and six sections in the order of the work: calls to new customers, follow-ups on customers
 * with a request, offers awaiting a reply, viewings, negotiations, and tasks (overdue first); then
 * Today only (client 2026-10-22): each section lists what is due today or overdue — everything else (all offers,
 * all viewings, the full pipeline, history) lives in «الطلبات» and its tabs. Managers see the team (or one employee).
 */
import { useEffect, useState, type ReactNode } from "react";
import { useRouter } from "@/i18n/navigation";
import { useCrm } from "@/lib/crm/store";
import { CALL_TARGET, MISSED, PRIO, REQ_TONE, TEMPS, TO_CONTACT, lbl } from "@/lib/crm/constants";
import {
  activityFor, attToday, calledToday, fmtDur, goalOf, hoursOf, isActive, lateMin, members, missedStreak, nameOf, propById, reqsOf,
  visibleTasks, wantLine, workClients,
} from "@/lib/crm/logic";
import { applyUpdate, checkIO, clearNextCall, markTasksSeen, postpone } from "@/lib/crm/actions";
import { PostponeButton } from "@/components/crm/Postpone";
import { fmtDist, locateForAttendance } from "@/lib/crm/geo";
import type { Client, Request, Task } from "@/lib/crm/types";
import { addDays, ageDays, fmtVisit, hm, num, relDay, today, weekdayLong, ym } from "@/lib/crm/util";
import { ContactIcons, Empty, PageHeader, PhoneTag, Pill } from "@/components/crm/ui";
import { TaskRow } from "@/components/crm/TaskRow";
import { toggleTodo, usePrivateTodos } from "@/components/crm/PrivateTodos";
import { TempPill } from "@/components/crm/bits";
import { ProposalRow, ViewingRow } from "@/components/crm/Journey";
import { InterestList, ReqInterestList, dueInterests, dueReqInterests, isOpenInterest, offerMessage, staffMessage } from "@/components/crm/Interests";

const tempRank = (c?: Client | null) => { const i = TEMPS.indexOf((c?.temp || "") as never); return i < 0 ? TEMPS.length : i; };
const lastCall = (c: Client) => (c.log || []).find((l) => l.type !== "طلب من الموقع");

/** How far ahead the home page looks (client 2026-12-01: «فقط اللي احتاج اسويه اليوم» + a choice for the week, the
 *  month or everything). Always opens on today. */
type Range = "day" | "week" | "month" | "all";
const RANGES: [Range, string][] = [["day", "اليوم"], ["week", "الأسبوع"], ["month", "الشهر"], ["all", "الكل"]];
const RANGE_WORD: Record<Range, string> = { day: "اليوم", week: "هذا الأسبوع", month: "هذا الشهر", all: "كلها" };

/**
 * One section of the home page. Closed by default so a long day stays short (client 2026-11-07): the title and count
 * show, and the button under them opens the details. Each person's choice is remembered on their device.
 */
function Section({ n, title, count, hint, children }: { n: number; title: string; count: number; hint?: string; children: ReactNode }) {
  const key = "crmHomeOpen:" + n;
  const [open, setOpen] = useState(() => { try { return localStorage.getItem(key) === "1"; } catch { return false; } });
  const toggle = () => {
    setOpen(!open);
    try { localStorage.setItem(key, open ? "0" : "1"); } catch { /* private mode */ }
  };
  // Opened from the count bar at the top (client 2026-11-15).
  useEffect(() => {
    const on = (e: Event) => { if ((e as CustomEvent<number>).detail === n) setOpen(true); };
    window.addEventListener("crm-open-sec", on);
    return () => window.removeEventListener("crm-open-sec", on);
  }, [n]);
  // Nothing in it today: not shown at all (the count bar says what is empty).
  if (!count) return null;
  return (
    <section id={"home-sec-" + n} className="crm-card mb-3 scroll-mt-20 overflow-hidden">
      <div className="flex items-center gap-3 px-4 py-3">
        <span className="num grid h-7 w-7 shrink-0 place-items-center rounded-full bg-[var(--crm-ink)] text-[13px] font-bold text-white">{n}</span>
        <b className="font-heading text-[15.5px]">{title}</b>
        <span className="num rounded-full bg-[var(--crm-surface-2)] px-2.5 text-[13px] font-semibold">{count}</span>
        {hint && count > 0 && <span className="hidden text-[12.5px] text-[var(--crm-ink-3)] md:inline">{hint}</span>}
      </div>
      {count > 0 && (
        <button type="button" onClick={toggle} aria-expanded={open}
          className="w-full border-t border-[var(--crm-line)] bg-[var(--crm-surface-2)] px-4 py-2 text-[13px] font-semibold text-[var(--crm-ink-2)]">
          {open ? "إخفاء التفاصيل ▴" : "عرض التفاصيل ▾"}
        </button>
      )}
      {open && count > 0 && <div className="border-t border-[var(--crm-line)]">{children}</div>}
    </section>
  );
}

export default function HomeDashboard() {
  const { data, me, loaded, openClient, openModal, setViewAs, toast, settings, previewAs } = useCrm();
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [locating, setLocating] = useState(false);
  const [range, setRange] = useState<Range>("day");
  // My private reminders (visible to me only): shown when this page is my own work, not while looking at someone else.
  const mineOnly = !previewAs && (!data.viewAs || data.viewAs === data.uid);
  const priv = usePrivateTodos(mineOnly).list;
  // Opening the home page marks newly given tasks as seen (they are listed below; the sidebar badge clears).
  const unseenTasks = data.tasks.some((x) => x.seen === false && x.assignee === data.uid);
  useEffect(() => {
    if (!loaded || !unseenTasks) return;
    const tm = setTimeout(() => markTasksSeen(data).catch(() => {}), 4000);
    return () => clearTimeout(tm);
  }, [loaded, unseenTasks, data]);
  if (!loaded || !me) return <Empty>جارٍ تحميل البيانات…</Empty>;

  const t = today();
  const team = data.isMgr && (!data.viewAs || data.viewAs === "none");
  const who = data.isMgr && data.viewAs && data.viewAs !== "none" ? data.viewAs : data.uid;
  const mine = workClients(data);
  const open = (c: Client) => reqsOf(data, c);
  const byPrio = (a: Client, b: Client) => tempRank(a) - tempRank(b) || String(a.nextCall || "").localeCompare(String(b.nextCall || ""));

  // Last day shown: today, a week, a month, or everything.
  const end = range === "day" ? t : range === "week" ? addDays(7) : range === "month" ? addDays(30) : "9999-12-31";
  const due = (c: Client) => !!c.nextCall && c.nextCall <= end;
  // Visits: tomorrow's are confirmed today, so they stay in the day view.
  const tomorrow = range === "day" ? addDays(1) : end;
  // 1) New customers to call: no open request yet — call due today/overdue, or a new number not tried today.
  // A client with an open interest is followed up in «متابعة الاهتمامات», not here (client 2026-11-18).
  const newCalls = mine.filter((c) =>
    !open(c).length && !(c.interests || []).some(isOpenInterest) && ((isActive(c) && due(c)) || (c.status === TO_CONTACT && (!c.nextCall || due(c)) && !calledToday(c)))).sort(byPrio);
  // 2) Follow-ups: customers with a request whose follow-up is due (negotiations have their own section).
  const negSt = ["تفاوض", "عربون"];
  // Each customer in one section only: offers, viewings and negotiations have their own sections below.
  // New requests have no call date (client 2026-10-24): they show here until options are sent; the follow-up
  // call is set when options go out.
  // A searching request with a call date that has come (something was sent or viewed before) is a follow-up instead.
  const needsOptions = (c: Client) => ["جديد", "جاري البحث"].includes(open(c)[0].status || "جديد") && !due(c);
  // New requests (no options sent yet) and due follow-ups are two different jobs, so two sections (client 2026-10-25).
  // A visit today or tomorrow has its own section; a visit further away doesn't hide a call that is due (client 2026-11-09).
  const visitSoon = (c: Client) => !!c.visitAt && c.visitAt.slice(0, 10) <= addDays(1);
  const base = mine.filter((c) => isActive(c) && open(c).length && !visitSoon(c) && !negSt.includes(open(c)[0].status || ""));
  // «طلبات جديدة» (nothing sent yet) and «جاري البحث» (back to the search after its offers were unsuitable) are two
  // sections (client 2026-11-15): the new ones need speed, the others a closer search.
  const needAll = base.filter((c) => needsOptions(c)).sort((a, b) => String(open(a)[0].createdAt).localeCompare(String(open(b)[0].createdAt)));
  const newReqs = needAll.filter((c) => (open(c)[0].status || "جديد") === "جديد");
  const searchReqs = needAll.filter((c) => open(c)[0].status === "جاري البحث");
  // 3) Offers waiting for the customer's answer whose follow-up is due today (or, with no date set, sent before today).
  const reqsMine = (st: string[]) => mine.flatMap((c) => open(c).filter((r) => st.includes(r.status || "جديد")).map((r) => ({ c, r })));
  // Offers record (proposals) still waiting on the customer; plus older requests sent before the record existed.
  const mineIds = new Set(mine.map((c) => c.id));
  const clientById = new Map(mine.map((c) => [c.id, c]));
  // Every offer sent and still waiting for the customer's answer, from the moment it is sent until the answer is
  // recorded (client 2026-11-15: «دايم» — it used to show only once the call date came). Ones whose call is due first.
  const offerDue = (p: { clientId: string; sentAt: string }) => { const c = clientById.get(p.clientId); return !!c && (c.nextCall ? c.nextCall <= t : p.sentAt.slice(0, 10) < t); };
  // Only the ones due in the chosen range (client 2026-12-01: an offer whose call is in 3 days isn't today's work);
  // «الكل» lists every offer still waiting.
  const offerIn = (p: { clientId: string; sentAt: string }) => { const c = clientById.get(p.clientId); return range === "all" || (!!c && (c.nextCall ? c.nextCall <= end : p.sentAt.slice(0, 10) < t)); };
  // A client with a visit today or tomorrow shows only under «مواعيد الزيارات» (client 2026-12-01: same client twice).
  const d1 = addDays(1), inNext2 = (at?: string | null) => !!at && at.slice(0, 10) >= t && at.slice(0, 10) <= d1;
  const visitNext = (cid: string) => inNext2(clientById.get(cid)?.visitAt) ||
    data.viewings.some((v) => v.clientId === cid && ["مجدولة", "مؤجلة"].includes(v.status) && inNext2(v.at));
  const props = data.proposals.filter((p) => clientById.has(p.clientId) && ["أُرسل", "بانتظار الرد"].includes(p.status) && offerIn(p) && !visitNext(p.clientId))
    .sort((a, b) => Number(offerDue(b)) - Number(offerDue(a)) || a.sentAt.localeCompare(b.sentAt));
  // Older sends without an offer record are due follow-ups now, so they show under «متابعات اليوم».
  const offers: { c: Client; r: Request }[] = [];
  // 2b) Follow-ups due today: everyone with a request whose call date has come and who isn't already listed under
  // offers waiting for an answer — e.g. after a viewing (client 2026-11-08: a call set for today after a visit was
  // in no section, because «أرسلنا خيارات» was only ever shown as offers waiting).
  // Client 2026-11-08: a call date that has come always shows here, whatever the request's stage (negotiation and
  // booked viewings keep their own sections).
  // (`follow` itself is worked out below, once the other sections are known, so nobody shows twice.)
  // 4) Viewings today, overdue (result to record) and tomorrow (to confirm); plus visits booked before the record existed.
  const soon = (at: string | null | undefined) => !!at && at.slice(0, 10) <= tomorrow;
  const allViews = data.viewings.filter((v) => mineIds.has(v.clientId) && ["مجدولة", "مؤجلة"].includes(v.status));
  // Today and tomorrow: confirm the appointment. Once the visit day has passed it moves to «اتصال بعد الزيارة».
  const views = allViews.filter((v) => soon(v.at) && v.at.slice(0, 10) >= t);
  const afterViews = allViews.filter((v) => v.at.slice(0, 10) < t);
  const legacy = mine.filter((c) => soon(c.visitAt) && !allViews.some((v) => v.clientId === c.id)).sort((a, b) => a.visitAt!.localeCompare(b.visitAt!));
  const viewings = legacy.filter((c) => c.visitAt!.slice(0, 10) >= t);
  const afterLegacy = legacy.filter((c) => c.visitAt!.slice(0, 10) < t);
  // 5) Negotiation / deposit: follow-up due today.
  const neg = reqsMine(negSt).filter((x) => due(x.c));
  // 6) Tasks due today or overdue (plus new undated ones until seen); overdue first, by priority within.
  const prioRank = (x: Task) => -PRIO.indexOf((x.priority || "عادية") as never);
  const tasks = visibleTasks(data).filter((x) => !x.done && (x.due ? x.due <= end : x.seen === false))
    .sort((a, b) => Number(!!b.due && b.due < t) - Number(!!a.due && a.due < t) || prioRank(a) - prioRank(b) || String(a.due || "").localeCompare(String(b.due || "")));
  const privDue = mineOnly ? priv.filter((x) => !x.done && x.due && x.due <= end).sort((a, b) => ((a.due || "") + (a.time || "")).localeCompare((b.due || "") + (b.time || ""))) : [];
  const overdueTasks = tasks.filter((x) => x.due && x.due < t).length + privDue.filter((x) => x.due && x.due < t).length;

  // Ad interests are followed up only in «اهتمامات الإعلان» (client 2026-11-15), not on the home call list.
  const interests = dueInterests(data, true, "site", end);
  const reqInterests = dueReqInterests(data, end); // interests on a request whose check-back date has come
  const interestCount = new Set([...interests.map(({ c }) => c.id), ...reqInterests.map((p) => p.clientId)]).size;

  // «متابعات اليوم»: a due call that no other section already covers (client 2026-11-19: «قسمين نفس الشيء بتخلط»).
  // Offers waiting for an answer → «عروض بانتظار رد العميل»; a visit that has passed → «اتصال بعد الزيارة»;
  // an interest on the request that is due → «متابعة الاهتمامات».
  const elsewhere = new Set([...props.map((p) => p.clientId), ...afterViews.map((v) => v.clientId), ...reqInterests.map((p) => p.clientId)]);
  const follow = base.filter((c) => due(c) && !elsewhere.has(c.id)).sort(byPrio);

  /* ---- attendance (checks the office location first when that rule is on) ---- */
  async function doCheck(kind: "in" | "out") {
    if (locating) return;
    setLocating(true);
    try {
      const r = await locateForAttendance(settings, !!data.staff.find((x) => x.id === data.uid)?.anyLocation);
      if (!r.ok) return toast(r.msg);
      await checkIO(data.uid, kind, r.loc);
      const where = r.loc?.dist != null && settings.geoOn ? " — على بُعد " + fmtDist(r.loc.dist) + " من المكتب" : "";
      toast((kind === "in" ? "تم تسجيل حضورك" : "تم تسجيل انصرافك، شكراً لجهودك") + where);
    } catch {
      toast("تعذّر التسجيل، حاول مجدداً");
    } finally {
      setLocating(false);
    }
  }
  const myAtt = attToday(data, data.uid);
  const lateBy = lateMin(data, myAtt, data.uid);
  const attBar = !myAtt ? (
    <button type="button" className="crm-btn gold" disabled={locating} onClick={() => doCheck("in")}>{locating ? "جارٍ تحديد موقعك…" : "تسجيل حضور"}</button>
  ) : !myAtt.out ? (
    <div className="flex items-center gap-2">
      <span className="text-[13px] text-[var(--crm-ink-2)]">حضرت {hm(myAtt.in)} {lateBy > 0 && <Pill tone="warm">متأخر {fmtDur(lateBy)}</Pill>}</span>
      <button type="button" className="crm-btn" disabled={locating} onClick={() => doCheck("out")}>{locating ? "جارٍ تحديد موقعك…" : "تسجيل انصراف"}</button>
    </div>
  ) : (
    <span className="text-[13px] text-[var(--crm-ink-2)]">{hm(myAtt.in)} – {hm(myAtt.out)} · {hoursOf(myAtt).toFixed(1)} س</span>
  );

  /* ---- notices ---- */
  const fresh = data.clients.filter((c) => c.unseen && c.assignee === data.uid && !c.escalatedFrom);
  const escL = data.clients.filter((c) => c.escalatedFrom && c.assignee === data.uid && c.unseen);
  const unassigned = data.isMgr && !data.viewAs ? data.clients.filter((c) => !c.assignee && (c.status || "نشط") === "نشط").length : 0;

  // Daily call target: calls logged today (WhatsApp messages excluded).
  const ids = team ? members(data) : [who];
  const doneBy = (id: string) => activityFor(data, id, t, t).calls;

  async function quick(c: Client, type: string) {
    setBusy(c.id);
    try {
      const nx = type === "رقم خاطئ" ? null : addDays(1);
      await applyUpdate(data, c.id, type, nx, "", null);
      toast(type === "رقم خاطئ" ? "نُقل إلى الأرشيف (رقم خاطئ)" : "سُجّلت المحاولة — الاتصال القادم غداً" + (missedStreak(c) + 1 >= 3 ? " · أُنشئت مهمة رسالة واتساب" : ""));
    } catch {
      toast("تعذّر الحفظ");
    } finally {
      setBusy(null);
    }
  }

  // «Call him about what?» — the reason for the call, worked out from where this customer's request stands.
  const callReason = (c: Client, r: Request) => {
    const tm = addDays(1);
    const va = c.visitAt ? c.visitAt.slice(0, 10) : "";
    const vp = c.visitProperty ? " (" + c.visitProperty + ")" : "";
    let why = "";
    if (va && va < t) why = "الاتصال بعد الزيارة وتسجيل انطباعه" + vp;
    else if (va === tm) why = "تأكيد زيارة الغد" + vp;
    else if (va === t) why = "زيارة اليوم" + vp;
    else if (data.proposals.some((p) => p.clientId === c.id && p.requestId === r.id && ["أُرسل", "بانتظار الرد"].includes(p.status))) why = "متابعة رأيه في العروض المرسلة";
    else {
      const st = r.status || "جديد";
      why = st === "جديد" ? "أول تواصل بعد تسجيل الطلب" : st === "جاري البحث" ? "متابعة البحث عن عقار مناسب" : st === "أرسلنا خيارات" ? "متابعة رأيه في الخيارات المرسلة" : st === "تفاوض" ? "متابعة التفاوض" : st === "عربون" ? "متابعة إجراءات العربون" : "متابعة الطلب";
    }
    // The topic of the last call: the employee's own note (what was discussed), else the kind of update.
    const lastCall = (c.log || []).find((l) => l.text && String(l.text).trim());
    const last = (c.log || [])[0];
    const lastTxt = lastCall ? String(lastCall.text).trim().slice(0, 160) : last ? lbl(last.type) : "";
    return { why, lastTxt };
  };

  // «متابعات اليوم» (client 2026-11-18): WhatsApp opens with a message that fits the call reason above, ready to send.
  const followMessage = (c: Client, r: Request) => {
    const tm = addDays(1);
    const va = c.visitAt ? c.visitAt.slice(0, 10) : "";
    const vt = (propById(data, c.visitProperty)?.title || c.visitProperty || "العقار");
    const sentNow = data.proposals.filter((p) => p.clientId === c.id && p.requestId === r.id && ["أُرسل", "بانتظار الرد"].includes(p.status));
    if (va && va < t) return staffMessage(data, c, "حبيت أتابع معك بعد زيارتك لـ" + vt + "، وودنا نعرف انطباعك عنه: هل ناسبك ونكمل معك؟ أو حاب نشوف لك عقار آخر؟");
    if (va === tm) return staffMessage(data, c, "حبيت أأكد معك موعد زيارة " + vt + " بكرة (" + fmtVisit(c.visitAt) + "). نتشرف فيك، وإذا تحتاج تغيّر الموعد بلغنا.");
    if (va === t) return staffMessage(data, c, "نذكّرك بموعد زيارة " + vt + " اليوم (" + fmtVisit(c.visitAt) + "). نتشرف فيك، وإذا تحتاج تغيّر الموعد بلغنا.");
    if (sentNow.length) return offerMessage(data, c, sentNow.map((p) => propById(data, p.propertyId)?.title || p.propertyTitle || "العقار"));
    const st = r.status || "جديد";
    if (st === "أرسلنا خيارات") return offerMessage(data, c, (r.sent || []).map((id) => propById(data, id)?.title).filter(Boolean) as string[]);
    return staffMessage(data, c,
      st === "جديد" ? "استلمنا طلبك العقاري، وحبيت أتواصل معك عشان نفهم احتياجك بالتفصيل ونرشّح لك الأنسب. متى يناسبك نتكلم؟"
      : st === "جاري البحث" ? "حبيت أطمّنك إننا مستمرين في البحث لك عن عقار يناسب طلبك، وبنرسل لك أول ما يتوفر الأنسب. ودك تضيف أو تعدّل شي في طلبك؟"
      : st === "تفاوض" ? "حبيت أتابع معك بخصوص التفاوض على العقار، وش آخر المستجدات عندك؟"
      : st === "عربون" ? "حبيت أتابع معك إجراءات العربون، وإذا تحتاج أي شي حنا حاضرين."
      : "حبيت أتابع معك بخصوص طلبك العقاري، وش آخر المستجدات عندك؟");
  };

  // `noPostpone`: new / searching requests are a work queue, not a dated follow-up, so no «⏰ تأجيل» there.
  // `waText`: the WhatsApp button opens with this message ready (e.g. the sent-offer follow-up).
  const reqRow = ({ c, r }: { c: Client; r: Request }, action: ReactNode, withWhy = false, noPostpone = false, waText?: string) => (
    <div key={r.id} className="crm-row grid-cols-[minmax(0,1fr)_auto]">
      <div className="min-w-0 cursor-pointer" onClick={() => openClient(c.id, r.id)}>
        <div className="flex flex-wrap items-center gap-1.5"><b className="font-heading">{c.name}</b><PhoneTag phone={c.phone} name={c.name} /><TempPill t={c.temp} /><Pill tone={REQ_TONE[r.status || "جديد"]}>{lbl(r.status || "جديد")}</Pill></div>
        <div className="truncate text-[13px] text-[var(--crm-ink-2)]">{wantLine(data, c)}</div>
        {withWhy && (() => { const x = callReason(c, r); return (
          <>
            <div className="mt-0.5 text-[13px]"><b className="text-[var(--crm-ink)]">📞 اتصل بخصوص:</b> {x.why}</div>
            {x.lastTxt ? <div className="text-[13px] text-[var(--crm-ink-2)]"><b>📝 موضوع آخر اتصال:</b> {x.lastTxt}</div> : null}
          </>
        ); })()}
        <div className="text-xs text-[var(--crm-ink-3)]">
          {r.sent?.length ? "أُرسل له " + r.sent.length + " عرض · " : ""}آخر تحديث {ageDays(r.updatedAt)}
          {c.nextCall && <> · المتابعة: <span className={c.nextCall < t ? "font-semibold text-[var(--crm-danger)]" : c.nextCall === t ? "font-semibold" : ""}>{relDay(c.nextCall)}</span></>}
          {team && r.assignee ? " · " + nameOf(data, r.assignee) : ""}
        </div>
      </div>
      <div className="flex items-center gap-1.5"><ContactIcons phone={c.phone} text={waText} />{action}{!noPostpone && <PostponeButton onPick={(day) => (day ? postpone(data, c.id, day) : clearNextCall(data, c))} />}</div>
    </div>
  );

  return (
    <>
      <PageHeader title={(new Date().getHours() < 12 ? "☀️ صباح الخير" : "🌙 مساء الخير") + (me.name ? "، " + me.name.trim().split(/\s+/)[0] : "")}
        sub={weekdayLong(new Date()) + " — كل ما عليك " + RANGE_WORD[range] + " بالترتيب"} action={attBar} />

      {fresh.length > 0 && (
        <div className="mb-2 rounded-xl bg-[var(--crm-gold-soft)] px-3.5 py-2.5 text-sm">
          <b>{fresh.length}</b> عميل جديد انسند لك:{" "}
          {fresh.slice(0, 3).map((c, i) => <span key={c.id}>{i > 0 && "، "}<span className="link" onClick={() => openClient(c.id)}>{c.name}</span></span>)}
        </div>
      )}
      {escL.length > 0 && (
        <div className="mb-2 rounded-xl bg-[var(--crm-warn-soft)] px-3.5 py-2.5 text-sm text-[var(--crm-warn)]">
          أُعيد إليك <b>{escL.length}</b> عميل لم يتواصل معهم الموظف المسؤول:{" "}
          {escL.slice(0, 3).map((c, i) => <span key={c.id}>{i > 0 && "، "}<span className="link" onClick={() => openClient(c.id)}>{c.name}</span> (من {nameOf(data, c.escalatedFrom)})</span>)}
        </div>
      )}
      {unassigned > 0 && (
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2.5 rounded-xl bg-[var(--crm-warn-soft)] px-3.5 py-2.5 text-sm text-[var(--crm-warn)]">
          <span>يوجد <b>{unassigned}</b> عميل غير مسند لأي موظف.</span>
          <button type="button" className="crm-btn sm" onClick={() => { setViewAs("none"); router.push("/admin/clients"); }}>توزيعهم</button>
        </div>
      )}

      {/* Call target */}
      <div className="crm-card mb-3 grid gap-2.5 px-4 py-3.5">
        {ids.map((id) => {
          // The daily call target is the «مكالمات في اليوم» goal set for this person in الفريق ← الأهداف (10 when none is set).
          const target = num(goalOf(data, id, ym())?.calls) || CALL_TARGET;
          const n = doneBy(id), pct = Math.min(100, Math.round((n / target) * 100));
          return (
            <div key={id} className="grid gap-1.5">
              <div className="flex items-baseline gap-2 text-sm">
                {team && <b className="min-w-[90px]">{nameOf(data, id)}</b>}
                <span><b className="num font-heading text-lg">{n}</b> من <b className="num font-heading text-lg">{target}</b> مكالمات اليوم</span>
                {n >= target ? <Pill tone="ok">تم تحقيق الهدف</Pill> : <span className="text-[12.5px] text-[var(--crm-ink-3)]">باقي {target - n}</span>}
              </div>
              <div className={"crm-bar " + (n >= target ? "ok" : "")}><i style={{ width: pct + "%" }} /></div>
            </div>
          );
        })}
        <span className="text-[12px] text-[var(--crm-ink-3)]">تُحسب المكالمات المسجّلة فقط (رد، لم يرد، مشغول…)، ولا تُحسب رسائل الواتساب.</span>
      </div>

      {/* Range: today (default), week, month, everything. */}
      <div className="mb-3 flex flex-wrap items-center gap-1.5" role="group" aria-label="المدة">
        {RANGES.map(([k, label]) => (
          <button key={k} type="button" aria-pressed={range === k} className={"crm-btn sm" + (range === k ? " primary" : "")} onClick={() => setRange(k)}>{label}</button>
        ))}
        {range !== "day" && <span className="text-[12.5px] text-[var(--crm-ink-3)]">يعرض المتأخر وكل شي موعده {range === "all" ? "قدام" : "إلى " + relDay(end)}</span>}
      </div>

      {/* Today at a glance (client 2026-11-15): one chip per section with work in it; a tap opens that section. */}
      {(() => {
        const secs: [number, string, number][] = [
          [1, "مكالمات جديدة", newCalls.length], [2, "بعد الزيارة", afterViews.length + afterLegacy.length], [3, "طلبات جديدة", newReqs.length],
          [4, "جاري البحث", searchReqs.length], [5, "متابعات اليوم", follow.length], [6, "اهتمامات", interestCount], [7, "عروض بانتظار الرد", props.length + offers.length],
          [8, "زيارات", views.length + viewings.length], [9, "تفاوض", neg.length], [10, "مهام", tasks.length + privDue.length],
        ];
        const busy = secs.filter(([, , c]) => c > 0);
        return (
          <div className="crm-card mb-3 flex flex-wrap items-center gap-2 px-4 py-3">
            {busy.length ? busy.map(([n, label, c]) => (
              <button key={n} type="button" className="crm-btn sm" onClick={() => {
                window.dispatchEvent(new CustomEvent("crm-open-sec", { detail: n }));
                setTimeout(() => document.getElementById("home-sec-" + n)?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
              }}>
                <b className="num">{c}</b> {label}
              </button>
            )) : <span className="text-sm text-[var(--crm-ink-2)]">✅ ما عندك شي {range === "day" ? "متأخر اليوم" : RANGE_WORD[range]}.</span>}
          </div>
        );
      })()}

      <Section n={1} title="مكالمات العملاء الجدد" count={newCalls.length} hint="عملاء بدون طلب بعد، وأرقام جديدة وزّعها المدير — سجّل نتيجة كل مكالمة">
        {newCalls.map((c) => {
          const miss = missedStreak(c), l = lastCall(c);
          return (
            <div key={c.id} className="crm-row grid-cols-1 gap-2 md:grid-cols-[minmax(0,1fr)_auto]">
              <div className="min-w-0 cursor-pointer" onClick={() => openClient(c.id)}>
                <div className="flex flex-wrap items-center gap-1.5">
                  <b className="font-heading">{c.name}</b><TempPill t={c.temp} />
                  {c.status === TO_CONTACT && <Pill tone="muted">للتواصل</Pill>}
                  {miss > 0 && <Pill tone={miss >= 3 ? "hot" : "warm"}>لم يرد {miss} {miss === 1 ? "مرة" : "مرات"}</Pill>}
                </div>
                <div className="text-xs text-[var(--crm-ink-3)]">
                  <span className="num">{c.phone}</span> · {c.source || "—"} · سُجّل {ageDays(c.createdAt)}
                  {l ? <> · آخر محاولة: {lbl(l.type)} {ageDays(l.at)}</> : " · لم يُتصل به بعد"}
                  {c.nextCall && <> · الموعد: <span className={c.nextCall < t ? "text-[var(--crm-danger)]" : ""}>{relDay(c.nextCall)}</span></>}
                  {team && c.assignee ? " · " + nameOf(data, c.assignee) : ""}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <ContactIcons phone={c.phone} />
                <button type="button" className="crm-btn sm primary" disabled={busy === c.id} onClick={() => openModal({ kind: "update", clientId: c.id, type: "اتصلت عليه" })}>رد</button>
                {MISSED.map((x) => (
                  <button key={x} type="button" className="crm-btn sm" disabled={busy === c.id} onClick={() => quick(c, x)}>{lbl(x)}</button>
                ))}
                <button type="button" className="crm-btn sm danger" disabled={busy === c.id} onClick={() => quick(c, "رقم خاطئ")}>رقم خاطئ</button>
                <button type="button" className="crm-btn sm" onClick={() => openModal({ kind: "request", preset: { clientId: c.id } })}>+ طلب</button>
                <PostponeButton onPick={(day) => (day ? postpone(data, c.id, day) : clearNextCall(data, c))} />
              </div>
            </div>
          );
        })}
      </Section>

      <Section n={2} title="اتصال بعد الزيارة" count={afterViews.length + afterLegacy.length} hint="زار العقار — اتصل عليه وسجّل انطباعه: مناسب نكمل معه، غير مناسب يعود إلى «جاري البحث»">
        {afterViews.map((v) => <ViewingRow key={v.id} v={v} />)}
        {afterLegacy.map((c) => {
          const p = propById(data, c.visitProperty);
          return (
            <div key={c.id} className="crm-row late grid-cols-[minmax(0,1fr)_auto]">
              <div className="min-w-0 cursor-pointer" onClick={() => openClient(c.id)}>
                <b className="font-heading">{c.name}</b> <PhoneTag phone={c.phone} name={c.name} />
                <div className="text-xs text-[var(--crm-ink-3)]">زار {fmtVisit(c.visitAt)}{p ? " · " + p.title : ""}{team && c.assignee ? " · " + nameOf(data, c.assignee) : ""}</div>
              </div>
              <div className="flex items-center gap-1.5">
                <ContactIcons phone={c.phone} />
                <button type="button" className="crm-btn sm primary" onClick={() => openModal({ kind: "update", clientId: c.id, type: "زار العقار", propertyId: c.visitProperty || undefined })}>سجّل الانطباع</button>
              </div>
            </div>
          );
        })}
      </Section>

      <Section n={3} title="طلبات جديدة" count={newReqs.length} hint="ابحث لها عن عقار مناسب وأرسل الخيارات للعميل — الأقدم أولاً">
        {newReqs.map((c) => {
          const r = open(c)[0];
          return reqRow({ c, r }, <button type="button" className="crm-btn sm primary" onClick={() => openModal({ kind: "reqMatches", reqId: r.id })}>العقارات المناسبة</button>, false, true);
        })}
      </Section>

      <Section n={4} title="جاري البحث" count={searchReqs.length} hint="عروضهم السابقة ما ناسبت — دوّر لهم عقار أدق حسب رأيهم">
        {searchReqs.map((c) => {
          const r = open(c)[0];
          return reqRow({ c, r }, <button type="button" className="crm-btn sm primary" onClick={() => openModal({ kind: "reqMatches", reqId: r.id })}>العقارات المناسبة</button>, false, true);
        })}
      </Section>

      <Section n={5} title={range === "day" ? "متابعات اليوم" : "المتابعات"} count={follow.length} hint="عملاء حان موعد الاتصال بهم — سجّل نتيجة الاتصال">
        {follow.map((c) => {
          const r = open(c)[0];
          return reqRow({ c, r }, <button type="button" className="crm-btn sm primary" onClick={() => openModal({ kind: "update", clientId: c.id, reqId: r.id })}>تسجيل المتابعة</button>, true, false, followMessage(c, r));
        })}
      </Section>

      <Section n={6} title="متابعة الاهتمامات" count={interestCount} hint="عملاء استفسروا عن عقار معيّن وحان موعد الرجوع لهم">
        <InterestList items={interests} />
        <ReqInterestList items={reqInterests} />
      </Section>

      <Section n={7} title="عروض بانتظار رد العميل" count={props.length + offers.length} hint="كل عقار أرسلته وما سجّلت رأي العميل فيه — اللي حان موعد متابعتهم أولاً. سجّل: مهتم، غير مناسب، أو حدد زيارة">
        {props.map((p) => <ProposalRow key={p.id} p={p} postpone />)}
        {offers.map((x) => reqRow(x, <button type="button" className="crm-btn sm primary" onClick={() => openModal({ kind: "update", clientId: x.c.id, reqId: x.r.id })}>تسجيل رد العميل</button>, false, false,
          offerMessage(data, x.c, (x.r.sent || []).map((id) => propById(data, id)?.title).filter(Boolean) as string[])))}
      </Section>

      <Section n={8} title="مواعيد الزيارات" count={views.length + viewings.length} hint="زيارات اليوم وغداً — أكّد الموعد مع العميل">
        {views.map((v) => <ViewingRow key={v.id} v={v} />)}
        {viewings.map((c) => {
          const past = c.visitAt!.slice(0, 10) < t, p = propById(data, c.visitProperty);
          return (
            <div key={c.id} className={"crm-row grid-cols-[minmax(0,1fr)_auto] " + (past ? "late" : "")}>
              <div className="min-w-0 cursor-pointer" onClick={() => openClient(c.id)}>
                <div className="flex flex-wrap items-center gap-1.5"><b className="font-heading">{c.name}</b><PhoneTag phone={c.phone} name={c.name} />
                  {past ? <Pill tone="hot">فات موعدها — سجّل النتيجة</Pill> : c.visitConfirmed ? <Pill tone="ok">مؤكدة</Pill> : <Pill tone="warm">بحاجة إلى تأكيد</Pill>}</div>
                <div className="text-xs text-[var(--crm-ink-3)]">{fmtVisit(c.visitAt)}{p ? " · " + p.title : ""}{team && c.assignee ? " · " + nameOf(data, c.assignee) : ""}</div>
              </div>
              <div className="flex items-center gap-1.5">
                <ContactIcons phone={c.phone} />
                {past && <button type="button" className="crm-btn sm primary" onClick={() => openModal({ kind: "update", clientId: c.id, type: "زار العقار", propertyId: c.visitProperty || undefined })}>تسجيل النتيجة</button>}
              </div>
            </div>
          );
        })}
      </Section>

      <Section n={9} title="عملاء في التفاوض" count={neg.length} hint="جادون حان موعد متابعتهم">
        {neg.map((x) => reqRow(x, <button type="button" className="crm-btn sm primary" onClick={() => openModal({ kind: "update", clientId: x.c.id, reqId: x.r.id })}>تحديث</button>))}
      </Section>

      <Section n={10} title={"المهام" + (overdueTasks ? " — " + overdueTasks + " متأخرة" : "")} count={tasks.length + privDue.length} hint="المتأخرة أولاً ثم مهام اليوم">
        {tasks.map((x) => <TaskRow key={x.id} t={x} />)}
        {privDue.map((x) => (
          <div key={x.id} className="flex items-start gap-2.5 border-b border-[var(--crm-line)] px-3.5 py-2.5 last:border-0">
            <input type="checkbox" className="mt-1 h-5 w-5 shrink-0 cursor-pointer accent-[var(--crm-gold)]" checked={x.done} aria-label="تم إنجاز التذكير"
              onChange={() => toggleTodo(x).catch(() => toast("تعذّر الحفظ"))} />
            <div className="min-w-0 flex-1">
              <div className="font-medium">{x.text}</div>
              <div className="mt-1 flex flex-wrap gap-1.5 text-xs text-[var(--crm-ink-3)]">
                <Pill tone="muted">🔒 خاصة</Pill>
                <span className={x.due && x.due < t ? "text-[var(--crm-danger)]" : ""}>{x.due === t ? "اليوم" : x.due}{x.time ? " · " + x.time : ""}</span>
              </div>
            </div>
          </div>
        ))}
      </Section>

      <p className="crm-hint mt-2">العملاء الذين لم يردوا على 3 مكالمات تُنشأ لهم مهمة «رسالة واتساب»، وإن لم يردوا خلال 48 ساعة يُنقلون إلى «العملاء ← لا يوجد رد».</p>
    </>
  );
}
