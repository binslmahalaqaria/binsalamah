"use client";

/**
 * CRM chrome: dark sidebar (desktop) / bottom nav + "more" sheet (phones),
 * section grouping and order from the original artifact CRM, plus the
 * single host for the client drawer, modals, and toasts so any screen can
 * open them. Also runs the overdue-client escalation for managers.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocale } from "next-intl";
import { Link, usePathname, useRouter } from "@/i18n/navigation";
import { signOut } from "firebase/auth";
import { auth } from "@/lib/firebase";
import { useCrm } from "@/lib/crm/store";
import { can, isActive, members, myTasksOpen, nameOf } from "@/lib/crm/logic";
import { addDays, today } from "@/lib/crm/util";
import { TO_CONTACT } from "@/lib/crm/constants";
import { migrateOfferLinks } from "@/lib/offers";
import { assignPropRefs, assignRequestRefs, cleanOldCallDates, englishDigitsOnce, feedNumbers, runEscalation, runNoResponse } from "@/lib/crm/actions";
import { TaskAlerts } from "./TaskAlerts";
import { ChatAlerts } from "./ChatAlerts";
import { Logo } from "@/components/Logo";
import { Icon } from "./ui";
import { ClientDrawer } from "./ClientDrawer";
import { ModalHost } from "./modals";
import { Assistant } from "./Assistant";
import { WaAlert } from "./WaAlert";
import { WebLeadDispatcher } from "./WebLeadDispatcher";
import { AutoFollowDispatcher } from "./AutoFollowDispatcher";
import { FollowAsk } from "./FollowAsk";
import { dueInterestClients } from "./Interests";

interface NavItem {
  href: string;
  k: string;
  label: string;
  badge?: number;
  /** Other screens shown as tabs of this item (highlight it there too). */
  also?: string[];
}

/** Screens whose content follows the manager's "عرض بيانات" choice. */
const VIEW_PAGES = ["/admin", "/admin/requests", "/admin/interests", "/admin/ad-interests", "/admin/clients", "/admin/sales"];

const ROLE_AR: Record<string, string> = { admin: "المالك", manager: "مدير قسم", sales: "موظف" };

export function CrmShell({ children }: { children: ReactNode }) {
  const { data, chat, dms, me, realMe, previewAs, stopPreview, settings, setViewAs, dept, deptView, setDeptView, toast, toastMsg, loaded } = useCrm();
  // Writes are blocked while previewing as an employee (lib/crm/preview.ts); say so instead of failing silently.
  useEffect(() => {
    const onBlocked = () => toast("وضع المعاينة للاطلاع فقط — ارجع إلى حسابك لتنفيذ أي تعديل");
    window.addEventListener("crm-preview-blocked", onBlocked);
    return () => window.removeEventListener("crm-preview-blocked", onBlocked);
  }, [toast]);
  const pathname = usePathname();
  const locale = useLocale();
  const [moreOpen, setMoreOpen] = useState(false);

  // Red badges = things waiting for ME that I have not dealt with: tasks I have not seen, new numbers/customers given to me,
  // new requests since I last opened «الطلبات», and today's visit appointments / confirmations.
  const newTasks = myTasksOpen(data).filter((t) => t.seen === false).length;
  const newNumbers = data.clients.filter((c) => c.unseen && c.assignee === data.uid).length;
  const t0 = today(), t1 = addDays(1);
  const mineActive = data.clients.filter((c) => c.assignee === data.uid && isActive(c) && c.visitAt);
  const visitsToday = mineActive.filter((c) => c.visitAt!.slice(0, 10) === t0).length;
  const toConfirm = mineActive.filter((c) => c.visitAt!.slice(0, 10) === t1 && !c.visitConfirmed).length;
  const noResult = mineActive.filter((c) => c.visitAt!.slice(0, 10) < t0).length;
  const [reqSeenAt, setReqSeenAt] = useState<string | null>(null);
  const seenKey = "crmReqSeen:" + (data.uid || "");
  useEffect(() => {
    if (!data.uid) return;
    try {
      let v = localStorage.getItem(seenKey);
      if (!v) { v = new Date().toISOString(); localStorage.setItem(seenKey, v); }
      setReqSeenAt(v);
    } catch { setReqSeenAt(new Date().toISOString()); }
  }, [seenKey, data.uid]);
  useEffect(() => {
    if (!data.uid || !pathname.startsWith("/admin/requests")) return;
    const now = new Date().toISOString();
    try { localStorage.setItem(seenKey, now); } catch { /* private mode */ }
    setReqSeenAt(now);
  }, [pathname, seenKey, data.uid, data.requests.length]);
  const newReq = reqSeenAt ? data.requests.filter((r) => r.assignee === data.uid && (r.status || "جديد") === "جديد" && String(r.createdAt || "") > reqSeenAt).length : 0;
  const homeBadge = newTasks + newNumbers + visitsToday + toConfirm + noResult;
  const myStaff = data.staff.find((s) => s.id === data.uid);
  const unread = chat.filter((m) => m.by !== data.uid && (!myStaff?.chatSeen || m.at > myStaff.chatSeen)).length
    + dms.filter((m) => m.to === data.uid && !m.read).length;

  // «الأرقام» (managers): numbers added and not contacted yet; employees work their own in «مكالمات العملاء الجدد».
  const toContact = data.clients.filter((c) => c.status === TO_CONTACT).length;
  const groups: [string, NavItem[]][] = [
    ["", [{ href: "/admin", k: "today", label: "الرئيسية", badge: homeBadge }]],
    ["المبيعات", [
      { href: "/admin/requests", k: "requests", label: "الطلبات", badge: newReq + dueInterestClients(data), also: ["/admin/leads", "/admin/proposals", "/admin/viewings", "/admin/interests", "/admin/ad-interests"] },
      { href: "/admin/clients", k: "clients", label: "العملاء" },
      ...(data.isMgr ? [{ href: "/admin/contact", k: "phone", label: "الأرقام", badge: toContact }] : []),
      ...(can(data, "viewSales") ? [{ href: "/admin/sales", k: "sales", label: "المبيعات" }] : []),
      ...(data.isMgr || can(data, "recordDeals") ? [{ href: "/admin/invoices", k: "leads", label: "الفواتير" }] : []),
    ]],
    // Website listings and website enquiries are tabs of العقارات and الطلبات (one place for each thing).
    ["المخزون", [{ href: "/admin/properties", k: "props", label: "العقارات", also: ["/admin/offers", "/admin/views"] }]],
    ["الفريق", [
      ...(data.isMgr ? [{ href: "/admin/manager", k: "sales", label: "لوحة المدير", also: ["/admin/report"] }] : []),
      ...(can(data, "whatsapp") ? [{ href: "/admin/whatsapp", k: "wa", label: "واتساب" }] : []),
      // Bulk WhatsApp sends from an Excel list (client 2026-11-26): managers only.
      ...(data.isMgr ? [{ href: "/admin/wa-campaigns", k: "wa", label: "حملات واتساب" }] : []),
      { href: "/admin/tasks", k: "tasks", label: "المهام", badge: newTasks },
      { href: "/admin/chat", k: "chat", label: "الدردشة", badge: pathname === "/admin/chat" ? 0 : unread },
      { href: "/admin/team", k: "team", label: "الفريق" },
      // Job applications from the website (client 2026-11-24): managers only.
      ...(data.isMgr ? [{ href: "/admin/careers", k: "careers", label: "طلبات التوظيف" }] : []),
      // Licensed marketers and developers (client 2026-12-02): accounts, property approval, commissions.
      ...(data.isMgr ? [{ href: "/admin/partners", k: "team", label: "الشركاء" }] : []),
      ...(data.isMgr ? [{ href: "/admin/setup", k: "settings", label: "الإعدادات" }] : []),
    ]],
  ];
  const all = groups.flatMap(([, xs]) => xs);
  const isOn = (h: string) => (h === "/admin" ? pathname === "/admin" : pathname.startsWith(h) || !!all.find((x) => x.href === h)?.also?.some((a) => pathname.startsWith(a)));
  const mainK = ["today", "requests", "clients", "props"];
  const moreItems = all.filter((x) => !mainK.includes(x.k));
  const moreBadge = moreItems.reduce((a, x) => a + (x.badge || 0), 0);

  // Escalate overdue clients back to the sales manager (managers' browsers only, once data is in).
  const escDone = useRef(new Set<string>());
  useEffect(() => {
    if (!loaded || !data.isMgr || settings.escalateOff) return;
    const mgr = settings.salesManager || data.staff.find((s) => s.role === "admin" && s.active)?.id;
    if (!mgr) return;
    const t = setTimeout(() => runEscalation(data, mgr, settings.escalateDays || 2, escDone.current).catch(() => {}), 5000);
    return () => clearTimeout(t);
  }, [loaded, data, settings]);

  // 48 h after the fourth-attempt WhatsApp with no reply → «لا يوجد رد» (each person's own clients; managers all).
  const noRespDone = useRef(new Set<string>());
  useEffect(() => {
    if (!loaded || previewAs) return;
    const t = setTimeout(() => runNoResponse(data, noRespDone.current).catch(() => {}), 6000);
    return () => clearTimeout(t);
  }, [loaded, data, previewAs]);
  // Request numbers (ط-1, ط-2, …), same idea.
  const numberingReq = useRef(false);
  useEffect(() => {
    if (!loaded || previewAs || numberingReq.current || !data.requests.some((r) => !r.ref)) return;
    numberingReq.current = true;
    assignRequestRefs(data).catch(() => {}).finally(() => { numberingReq.current = false; });
  }, [loaded, data, previewAs]);

  // Numbers feed themselves: an employee who finished their numbers gets the next batch automatically.
  const feeding = useRef(false);
  useEffect(() => {
    if (!loaded || previewAs || feeding.current || !data.feed.on || data.isMgr) return;
    feeding.current = true;
    feedNumbers(data).then((n) => { if (n) toast("أُضيف إليك " + n + " أرقام جديدة للاتصال بها — من «الرئيسية»"); }).catch(() => {}).finally(() => { feeding.current = false; });
  }, [loaded, data, previewAs, toast]);

  // One-time clean-up of call dates set under the old rule (owner only; flagged so it runs once).
  const cleaned = useRef(false);
  useEffect(() => {
    if (!loaded || previewAs || cleaned.current || !data.isAdmin) return;
    cleaned.current = true;
    cleanOldCallDates(data).catch(() => { cleaned.current = false; });
    englishDigitsOnce(data).catch(() => {});
  }, [loaded, data, previewAs]);

  // Listings saved before 2026-11-06 still hold their location and project file on the public doc: move them.
  const linksMoved = useRef(false);
  useEffect(() => {
    if (!loaded || previewAs || linksMoved.current || !data.isAdmin) return;
    linksMoved.current = true;
    migrateOfferLinks().catch(() => { linksMoved.current = false; });
  }, [loaded, data.isAdmin, previewAs]);

  // Property numbers (#1, #2, …): any property still without one gets the next number.
  const numbering = useRef(false);
  useEffect(() => {
    if (!loaded || previewAs || numbering.current || !data.props.some((p) => !p.ref)) return;
    numbering.current = true;
    assignPropRefs(data).catch(() => {}).finally(() => { numbering.current = false; });
  }, [loaded, data, previewAs]);

  useEffect(() => setMoreOpen(false), [pathname]);

  // «رجوع» (client 2026-11-18): back to the previous CRM screen without starting over. Keeps this tab's own trail of
  // screens; with no earlier screen (opened from a link) it goes up one level instead (/admin/properties/x → /admin/properties).
  const router = useRouter();
  const trail = useRef<string[]>([]);
  const [hasPrev, setHasPrev] = useState(false);
  useEffect(() => {
    const t = trail.current;
    if (t[t.length - 1] === pathname) return;
    if (t[t.length - 2] === pathname) t.pop(); else t.push(pathname);
    setHasPrev(t.length > 1);
  }, [pathname]);
  const goBack = () => {
    if (hasPrev) { router.back(); return; }
    const up = pathname.split("/").slice(0, -1).join("/");
    router.push(up.startsWith("/admin") ? up : "/admin");
  };

  const meBox = (dark: boolean) =>
    me && (
      <div className="grid gap-2">
        <div className="flex items-center gap-2.5">
          <div className={"grid h-9 w-9 shrink-0 place-items-center rounded-full font-semibold " + (dark ? "bg-gradient-to-b from-[#d2d2d2] to-[#9c9c9c] text-[#262626] ring-2 ring-white/10" : "bg-[var(--crm-surface-2)]")}>
            {(me.name || "؟").slice(0, 1)}
          </div>
          <div className="min-w-0">
            <b className="block truncate text-sm">{me.name}</b>
            <span className={"block text-xs " + (dark ? "text-white/50" : "text-[var(--crm-ink-3)]")}>{ROLE_AR[me.role]}</span>
          </div>
        </div>
        <button type="button" onClick={() => signOut(auth)}
          className={"flex items-center gap-2 rounded-lg px-1 py-1.5 text-sm " + (dark ? "text-white/60 hover:text-red-300" : "text-[var(--crm-ink-3)] hover:text-[var(--crm-danger)]")}>
          <Icon k="logout" size={18} /> تسجيل الخروج
        </button>
      </div>
    );

  return (
    <div className="crm min-h-screen" dir="rtl" lang="ar">
      <div className="md:grid md:grid-cols-[248px_minmax(0,1fr)]">
        <aside className="sticky top-0 isolate hidden h-screen flex-col gap-4 overflow-y-auto border-s border-[var(--crm-gold)]/25 bg-gradient-to-b from-[#333333] via-[#2a2a2a] to-[#1f1f1f] px-3.5 py-5 text-[#efeae3] md:flex">
          {/* faint brand-mark pattern, like the website footer */}
          <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 bg-[url(/brand/pattern-footer.png)] bg-[length:90px_90px] opacity-[.05]" />
          <div className="px-2 pt-1 pb-4">
            <Logo variant="light" locale={locale} />
            <div className="mt-4 h-px bg-gradient-to-l from-transparent via-[var(--crm-gold)]/60 to-transparent" />
          </div>
          <nav className="grid flex-1 content-start gap-0.5" aria-label="الأقسام">
            {groups.map(([g, xs]) => (
              <div key={g || "top"} className="grid gap-0.5">
                {g && <div className="flex items-center gap-2 px-3 pt-4 pb-1.5 text-[11px] tracking-wide text-[var(--crm-gold)]/70">{g}<span className="h-px flex-1 bg-white/[.07]" /></div>}
                {xs.map((x) => (
                  <Link key={x.href} href={x.href} aria-current={isOn(x.href) ? "page" : undefined}
                    className={"flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-[14.5px] font-medium transition-colors " +
                      (isOn(x.href) ? "bg-gradient-to-l from-[var(--crm-gold)]/25 to-[var(--crm-gold)]/[.06] text-white shadow-[inset_-3px_0_0_var(--crm-gold),0_6px_18px_-10px_rgb(0_0_0/.6)] [&_svg]:text-[var(--crm-gold)]" : "text-white/70 hover:bg-white/[.06] hover:text-white [&_svg]:text-white/45 hover:[&_svg]:text-[var(--crm-gold)]")}>
                    <Icon k={x.k} />
                    <span>{x.label}</span>
                    {!!x.badge && (
                      <span className="ms-auto min-w-[20px] rounded-full bg-[var(--crm-danger)] px-1.5 text-center text-[11px] font-bold leading-[20px] text-white num shadow-[0_0_0_2px_rgb(0_0_0/.15)]">{x.badge}</span>
                    )}
                  </Link>
                ))}
              </div>
            ))}
          </nav>
          <div className="rounded-2xl border border-white/[.08] bg-white/[.04] px-3 py-3">{meBox(true)}</div>
        </aside>

        <div className="mx-auto w-full min-w-0 max-w-[1280px] px-3.5 pt-3 pb-28 md:px-7 md:pt-6 md:pb-16">
          {previewAs && me && (
            <div className="sticky top-2 z-10 mb-4 flex flex-wrap items-center gap-2 rounded-xl border border-[var(--crm-gold)] bg-[var(--crm-ink)] px-3.5 py-2.5 text-sm text-white shadow-lg">
              <span className="flex-1">
                تتصفح النظام كما يراه <b>{me.name}</b> ({ROLE_AR[me.role]}) — <span className="text-white/70">للاطلاع فقط، ولا يُحفظ أي تعديل.</span>
              </span>
              <button type="button" className="crm-btn sm gold" onClick={stopPreview}>العودة إلى حسابي{realMe ? " (" + realMe.name + ")" : ""}</button>
            </div>
          )}
          {dept === "both" && (
            // Department switch (2026-12-08): the owner (and anyone set to both) works in sales, rental, or both together.
            <div className="mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-[var(--crm-line)] bg-[var(--crm-surface)] px-3.5 py-2 text-sm">
              <span className="text-[var(--crm-ink-2)]">القسم:</span>
              {([["all", "الكل"], ["sale", "البيع"], ["rent", "الإيجار"]] as const).map(([k, l]) => (
                <button key={k} type="button" onClick={() => setDeptView(k)}
                  className={"crm-btn sm " + (deptView === k ? "gold" : "ghost")}>{l}</button>
              ))}
              {deptView === "all" && <span className="text-xs text-[var(--crm-ink-2)]">ما تضيفه الآن يُسجَّل في البيع، اختر «الإيجار» لإضافة عميل أو عقار إيجار.</span>}
            </div>
          )}
          {data.isMgr && VIEW_PAGES.includes(pathname) && (
            // Managers pick whose work these screens show; highlighted while narrowed to one person.
            <div className={"mb-4 flex flex-wrap items-center gap-2 rounded-xl border px-3.5 py-2 text-sm " +
              (data.viewAs ? "border-[var(--crm-gold)]/50 bg-[var(--crm-gold-soft)]" : "border-[var(--crm-line)] bg-[var(--crm-surface)]")}>
              <label htmlFor="viewAs" className="text-[var(--crm-ink-2)]">عرض بيانات:</label>
              <select id="viewAs" className="crm-quiet !font-semibold" value={data.viewAs} onChange={(e) => setViewAs(e.target.value)}>
                <option value="">كل الفريق</option>
                {members(data).map((id) => <option key={id} value={id}>{nameOf(data, id)}</option>)}
                <option value="none">العملاء غير المسندين ({data.clients.filter((c) => !c.assignee).length})</option>
              </select>
              {data.viewAs && <button type="button" className="crm-btn ghost sm ms-auto" onClick={() => setViewAs("")}>عرض كل الفريق</button>}
            </div>
          )}
          {pathname !== "/admin" && (
            <button type="button" onClick={goBack}
              className="mb-3 inline-flex items-center gap-1 rounded-full border border-[var(--crm-line)] bg-[var(--crm-surface)] py-1.5 ps-2 pe-3.5 text-[13.5px] font-medium text-[var(--crm-ink-2)] hover:border-[var(--crm-gold)] hover:text-[var(--crm-ink)]">
              <Icon k="chevR" size={18} /> رجوع
            </button>
          )}
          {pathname !== "/admin/whatsapp" && <WaAlert />}
          <WebLeadDispatcher />
          <AutoFollowDispatcher />
          <FollowAsk />
          {children}
        </div>
      </div>

      {/* phones: bottom nav */}
      <nav className="fixed inset-x-0 bottom-0 z-20 grid grid-cols-5 border-t border-[var(--crm-line)] bg-white/90 px-1 shadow-[0_-8px_24px_-12px_rgb(0_0_0/.15)] backdrop-blur-md pt-1.5 pb-[calc(6px+env(safe-area-inset-bottom))] md:hidden" aria-label="التنقل">
        {all.filter((x) => mainK.includes(x.k)).map((x) => (
          <Link key={x.href} href={x.href} className={"relative grid justify-items-center gap-0.5 py-1 text-[11px] " + (isOn(x.href) ? "font-bold text-[var(--crm-ink)] [&_svg]:text-[var(--crm-gold)]" : "text-[var(--crm-ink-3)]")}>
            <Icon k={x.k} />
            <span>{x.label}</span>
            {!!x.badge && <i className="num absolute top-0 end-3 rounded-full bg-[var(--crm-danger)] px-1.5 text-[10.5px] not-italic font-bold leading-4 text-white">{x.badge}</i>}
          </Link>
        ))}
        <button type="button" onClick={() => setMoreOpen((v) => !v)} className={"relative grid justify-items-center gap-0.5 py-1 text-[11px] " + (moreItems.some((x) => isOn(x.href)) ? "font-bold" : "text-[var(--crm-ink-3)]")}>
          <Icon k="more" />
          <span>المزيد</span>
          {!!moreBadge && <i className="num absolute top-0 end-3 rounded-full bg-[var(--crm-danger)] px-1.5 text-[10.5px] not-italic font-bold leading-4 text-white">{moreBadge}</i>}
        </button>
      </nav>
      {moreOpen && (
        <>
          <div className="fixed inset-0 z-[18] bg-black/45 md:hidden" onClick={() => setMoreOpen(false)} />
          <div className="fixed inset-x-0 bottom-0 z-[19] grid gap-3.5 rounded-t-3xl bg-white p-4 pb-[calc(84px+env(safe-area-inset-bottom))] shadow-2xl md:hidden">
            {meBox(false)}
            <div className="grid grid-cols-3 gap-2">
              {moreItems.map((x) => (
                <Link key={x.href} href={x.href} className={"relative grid justify-items-center gap-1.5 rounded-2xl border px-1.5 py-3.5 text-[13px] font-medium " +
                  (isOn(x.href) ? "border-[var(--crm-ink)] bg-[var(--crm-ink)] text-white" : "border-[var(--crm-line)]")}>
                  <Icon k={x.k} />
                  <span>{x.label}</span>
                  {!!x.badge && <i className="num absolute top-1.5 end-2 rounded-full bg-[var(--crm-danger)] px-1.5 text-[10.5px] not-italic font-bold leading-4 text-white">{x.badge}</i>}
                </Link>
              ))}
            </div>
          </div>
        </>
      )}

      <ClientDrawer />
      {can(data, "assistant") && <Assistant />}
      <ModalHost />
      <TaskAlerts />
      <ChatAlerts />
      {toastMsg && <div className="crm-toast" role="status">{toastMsg}</div>}
    </div>
  );
}

/** Small loading gate so screens don't flash empty states before the first snapshot. */
export function useCrmReady() {
  const { loaded } = useCrm();
  return useMemo(() => loaded, [loaded]);
}
