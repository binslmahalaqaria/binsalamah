"use client";

/**
 * «مين شاف العقارات» (client 2026-12-02: «تخليها في قسم لحال… ودي تصير العقارات»): by property, which clients opened
 * the photos link we sent them (each client's own /f/<code> link, see lib/track-links.ts), how many times and when.
 * Properties with the latest open first; inside each, clients by last open. «🔥» = opened more than once. Filters:
 * all / opened more than once / today, and a search. Employees see their own clients; managers everyone or the
 * employee they picked.
 */
import { useMemo, useState } from "react";
import { useCrm } from "@/lib/crm/store";
import { nameOf, propById, workClients } from "@/lib/crm/logic";
import { localDay, relDay, today } from "@/lib/crm/util";
import { ContactIcons, Empty, PageHeader, PhoneTag } from "@/components/crm/ui";
import { PropertyTabs } from "@/components/crm/PageTabs";
import type { Client, Property } from "@/lib/crm/types";

type Row = { c: Client; n: number; first: string; last: string };
type Group = { pid: string; p: Property | undefined; rows: Row[]; last: string };
const when = (at: string) => relDay(localDay(at)) + " · " + new Date(at).toLocaleTimeString("ar-SA-u-nu-latn", { hour: "numeric", minute: "2-digit" });
const times = (n: number) => (n === 1 ? "مرة" : n === 2 ? "مرتين" : n + " مرات");

export default function ViewsPage() {
  const { data, openClient } = useCrm();
  const [tab, setTab] = useState<"all" | "hot" | "today">("all");
  const [q, setQ] = useState("");
  const team = data.isMgr && !data.viewAs;
  const t = today();

  const groups = useMemo(() => {
    const m = new Map<string, Row[]>();
    for (const c of workClients(data))
      for (const [pid, v] of Object.entries(c.fileOpens || {})) {
        const xs = Object.values(v || {}).filter(Boolean) as { n: number; first: string; last: string }[];
        const n = xs.reduce((s, x) => s + (x.n || 0), 0);
        if (n) m.set(pid, [...(m.get(pid) || []), { c, n, first: xs.map((x) => x.first).sort()[0], last: xs.map((x) => x.last).sort().pop()! }]);
      }
    return [...m.entries()]
      .map(([pid, rows]): Group => ({ pid, p: propById(data, pid), rows: rows.sort((a, b) => b.last.localeCompare(a.last)), last: rows.map((r) => r.last).sort().pop()! }))
      .sort((a, b) => b.last.localeCompare(a.last));
  }, [data]);

  const keep = (r: Row) => (tab === "hot" ? r.n >= 2 : tab === "today" ? localDay(r.last) === t : true);
  const s = q.trim();
  const list = groups
    .map((g) => {
      const propHit = !s || [g.p?.title, g.p?.district, g.p?.ref ? "#" + g.p.ref : ""].join(" ").includes(s);
      return { ...g, rows: g.rows.filter((r) => keep(r) && (propHit || [r.c.name, r.c.phone].join(" ").includes(s))) };
    })
    .filter((g) => g.rows.length);
  const allRows = groups.flatMap((g) => g.rows);
  const count = (f: (r: Row) => boolean) => allRows.filter(f).length;

  return (
    <>
      <PropertyTabs />
      <PageHeader title="مين شاف العقارات" sub="لكل عقار: العملاء اللي فتحوا رابط صوره اللي أرسلناه لهم، وكم مرة. 🔥 = فتحه أكثر من مرة، غالباً مهتم." />
      <div className="mb-3 flex flex-wrap gap-1.5" role="group" aria-label="الفرز">
        {([["all", "الكل", allRows.length], ["hot", "🔥 فتح أكثر من مرة", count((r) => r.n >= 2)], ["today", "اليوم", count((r) => localDay(r.last) === t)]] as const).map(([k, l, n]) => (
          <button key={k} type="button" aria-pressed={tab === k} className={"crm-btn sm" + (tab === k ? " primary" : "")} onClick={() => setTab(k)}>{l} <span className="num">({n})</span></button>
        ))}
      </div>
      <input className="mb-3 w-full max-w-sm" placeholder="ابحث بالعقار أو رقمه أو اسم العميل…" value={q} onChange={(e) => setQ(e.target.value)} />
      {!list.length ? (
        <Empty>{groups.length ? "ما فيه نتائج." : "للحين ما فتح أي عميل رابط صور أرسلناه. الروابط تنحسب لما ترسل العقار من «📤 إرسال للعميل» لعميل مسجّل."}</Empty>
      ) : (
        <div className="grid gap-3">
          {list.map((g) => {
            const hot = g.rows.filter((r) => r.n >= 2).length;
            return (
              <section key={g.pid} className="crm-card overflow-hidden">
                <div className="flex flex-wrap items-center gap-3 border-b border-[var(--crm-line)] bg-[var(--crm-surface-2)] px-4 py-3">
                  {g.p?.images?.[0]
                    // eslint-disable-next-line @next/next/no-img-element
                    ? <img src={g.p.images[0]} alt="" className="h-12 w-16 shrink-0 rounded-lg object-cover" />
                    : <span className="grid h-12 w-16 shrink-0 place-items-center rounded-lg bg-[var(--crm-surface)] text-xl">🏠</span>}
                  <div className="min-w-0 flex-1">
                    <b className="font-heading text-[15px]">{g.p ? (g.p.ref ? "#" + g.p.ref + " " : "") + g.p.title : "عقار محذوف"}</b>
                    <div className="text-[12.5px] text-[var(--crm-ink-3)]">{g.p?.district ? "حي " + g.p.district + " · " : ""}آخر فتح {when(g.last)}</div>
                  </div>
                  <span className="rounded-full bg-[var(--crm-ink)] px-3 py-1 text-[13px] font-semibold text-white">👁 {g.rows.length} {g.rows.length === 1 ? "عميل" : "عملاء"}</span>
                  {hot > 0 && <span className="rounded-full bg-[#fdecea] px-3 py-1 text-[13px] font-semibold text-[#b42318]">🔥 {hot}</span>}
                </div>
                {g.rows.map((r) => (
                  <div key={r.c.id} className="crm-row grid-cols-1 gap-2 md:grid-cols-[minmax(0,1fr)_auto]">
                    <div className="min-w-0 cursor-pointer" onClick={() => openClient(r.c.id)}>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <b className="font-heading">{r.c.name}</b>
                        <PhoneTag phone={r.c.phone} name={r.c.name} />
                        <span className={"rounded-full px-2.5 py-0.5 text-[12.5px] font-bold " + (r.n >= 2 ? "bg-[#fdecea] text-[#b42318]" : "bg-[var(--crm-surface-2)] text-[var(--crm-ink-2)]")}>
                          {r.n >= 2 ? "🔥 " : "👁 "}فتحه {times(r.n)}
                        </span>
                      </div>
                      <div className="text-xs text-[var(--crm-ink-3)]">
                        آخر مرة: <b className={localDay(r.last) === t ? "text-[var(--crm-ink)]" : ""}>{when(r.last)}</b>
                        {r.n > 1 ? " · أول مرة: " + when(r.first) : ""}
                        {team && r.c.assignee ? " · " + nameOf(data, r.c.assignee) : ""}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <ContactIcons phone={r.c.phone} />
                      <button type="button" className="crm-btn sm" onClick={() => openClient(r.c.id)}>ملف العميل</button>
                    </div>
                  </div>
                ))}
              </section>
            );
          })}
        </div>
      )}
    </>
  );
}
