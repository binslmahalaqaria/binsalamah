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
  activityFor, attToday, calledToday, fmtDur, goalOf, hoursOf, isActive, lateMin, members, missedStreak, nameOf, reqsOf,
  visibleTasks, wantLine, workClients,
} from "@/lib/crm/logic";
import { applyUpdate, checkIO, clearNextCall, markTasksSeen, postpone } from "@/lib/crm/actions";
import { PostponeButton } from "@/components/crm/Postpone";
import { fmtDist, locateForAttendance } from "@/lib/crm/geo";
import type { Client, Request, Task } from "@/lib/crm/types";
import { addDays, ageDays, hm, num, relDay, today, weekdayLong, ym } from "@/lib/crm/util";
import { ContactIcons, Empty, PageHeader, PhoneTag, Pill } from "@/components/crm/ui";
import { TaskRow } from "@/components/crm/TaskRow";
import { toggleTodo, usePrivateTodos } from "@/components/crm/PrivateTodos";
import { TempPill } from "@/components/crm/bits";
import { isOpenInterest } from "@/components/crm/Interests";
import { FollowCards, NeedNextList } from "@/components/crm/FollowBoard";
import { buildFollowups } from "@/lib/crm/followups";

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
  // 1) New customers to call: no open request yet — call due today/overdue, or a new number not tried today.
  // A client with an open interest that is due is followed up in «متابعة الاهتمامات» (or the ads page), not here
  // (client 2026-11-18). One whose interest is not due yet but whose call is still shows here (audit 2026-12-01:
  // before, such a call showed nowhere).
  const intDue = (c: Client) => (c.interests || []).some((x) => isOpenInterest(x) && !!x.followUp && x.followUp <= end);
  const newCalls = mine.filter((c) =>
    !open(c).length && !intDue(c) && ((isActive(c) && due(c)) || (c.status === TO_CONTACT && (!c.nextCall || due(c)) && !calledToday(c)))).sort(byPrio);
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
  // «متابعات اليوم» (client spec 2026-12-06): every follow-up action due — offers waiting for his opinion, interests,
  // viewings to confirm or to record, the call on a request (negotiation included) — one card per action
  // (lib/crm/followups.ts). It replaces the earlier separate sections (after the visit, interests, visits, negotiation,
  // follow-ups), so nothing shows twice. Active requests/interests with nothing coming are listed apart.
  const board = buildFollowups(data, { today: t, until: end });
  // Tasks due today or overdue (plus new undated ones until seen); overdue first, by priority within. A task linked to
  // a follow-up action shows on that card instead.
  const prioRank = (x: Task) => -PRIO.indexOf((x.priority || "عادية") as never);
  const tasks = visibleTasks(data).filter((x) => !x.done && !board.foldedTasks.has(x.id) && (x.due ? x.due <= end : x.seen === false))
    .sort((a, b) => Number(!!b.due && b.due < t) - Number(!!a.due && a.due < t) || prioRank(a) - prioRank(b) || String(a.due || "").localeCompare(String(b.due || "")));
  const privDue = mineOnly ? priv.filter((x) => !x.done && x.due && x.due <= end).sort((a, b) => ((a.due || "") + (a.time || "")).localeCompare((b.due || "") + (b.time || ""))) : [];
  const overdueTasks = tasks.filter((x) => x.due && x.due < t).length + privDue.filter((x) => x.due && x.due < t).length;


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

  // New / searching requests: a work queue, not a dated follow-up, so no «⏰ تأجيل» here.
  const reqRow = ({ c, r }: { c: Client; r: Request }, action: ReactNode) => (
    <div key={r.id} className="crm-row grid-cols-[minmax(0,1fr)_auto]">
      <div className="min-w-0 cursor-pointer" onClick={() => openClient(c.id, r.id)}>
        <div className="flex flex-wrap items-center gap-1.5"><b className="font-heading">{c.name}</b><PhoneTag phone={c.phone} name={c.name} /><TempPill t={c.temp} /><Pill tone={REQ_TONE[r.status || "جديد"]}>{lbl(r.status || "جديد")}</Pill></div>
        <div className="truncate text-[13px] text-[var(--crm-ink-2)]">{wantLine(data, c)}</div>
        <div className="text-xs text-[var(--crm-ink-3)]">
          {r.sent?.length ? "أُرسل له " + r.sent.length + " عرض · " : ""}آخر تحديث {ageDays(r.updatedAt)}
          {c.nextCall && <> · المتابعة: <span className={c.nextCall < t ? "font-semibold text-[var(--crm-danger)]" : c.nextCall === t ? "font-semibold" : ""}>{relDay(c.nextCall)}</span></>}
          {team && r.assignee ? " · " + nameOf(data, r.assignee) : ""}
        </div>
      </div>
      <div className="flex items-center gap-1.5"><ContactIcons phone={c.phone} />{action}</div>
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
          [1, "مكالمات جديدة", newCalls.length], [2, "طلبات جديدة", newReqs.length], [3, "جاري البحث", searchReqs.length],
          [4, "متابعات", board.items.length], [5, "تحتاج خطوة", board.needNext.length], [6, "مهام", tasks.length + privDue.length],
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

      <Section n={2} title="طلبات جديدة" count={newReqs.length} hint="ابحث لها عن عقار مناسب وأرسل الخيارات للعميل — الأقدم أولاً">
        {newReqs.map((c) => {
          const r = open(c)[0];
          return reqRow({ c, r }, <button type="button" className="crm-btn sm primary" onClick={() => openModal({ kind: "reqMatches", reqId: r.id })}>العقارات المناسبة</button>);
        })}
      </Section>

      <Section n={3} title="جاري البحث" count={searchReqs.length} hint="عروضهم السابقة ما ناسبت — دوّر لهم عقار أدق حسب رأيهم">
        {searchReqs.map((c) => {
          const r = open(c)[0];
          return reqRow({ c, r }, <button type="button" className="crm-btn sm primary" onClick={() => openModal({ kind: "reqMatches", reqId: r.id })}>العقارات المناسبة</button>);
        })}
      </Section>

      <Section n={4} title={range === "day" ? "متابعات اليوم" : "المتابعات"} count={board.items.length} hint="المتأخر أولاً ثم حسب الموعد — سجّل نتيجة التواصل من البطاقة نفسها">
        <FollowCards items={board.items} />
      </Section>

      <Section n={5} title="تحتاج تحديد الخطوة التالية" count={board.needNext.length} hint="طلبات واهتمامات نشطة ما لها موعد ولا خطوة قادمة">
        <NeedNextList list={board.needNext} />
      </Section>

      <Section n={6} title={"المهام" + (overdueTasks ? " — " + overdueTasks + " متأخرة" : "")} count={tasks.length + privDue.length} hint="المتأخرة أولاً ثم مهام اليوم">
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
