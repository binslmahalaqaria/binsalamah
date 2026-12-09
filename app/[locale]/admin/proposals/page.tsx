"use client";

/** «العروض» (trial 2026-10-22): every property sent to a customer, with its status and the customer's feedback. */
import { useState } from "react";
import { Link } from "@/i18n/navigation";
import { useCrm } from "@/lib/crm/store";
import { PROP_OPEN, PROP_ST } from "@/lib/crm/constants";
import { members, nameOf } from "@/lib/crm/logic";
import { refQuery, today } from "@/lib/crm/util";
import { Empty, PageHeader, Select } from "@/components/crm/ui";
import { ProposalRow } from "@/components/crm/Journey";
import { RequestTabs } from "@/components/crm/PageTabs";

export default function ProposalsPage() {
  const { data, loaded } = useCrm();
  const [st, setSt] = useState("open");
  const [who, setWho] = useState("");
  const [q, setQ] = useState("");
  if (!loaded) return <Empty>جارٍ تحميل البيانات…</Empty>;
  // An employee's offers: the ones they sent, and the ones on their clients (client 2026-11-15: the owner sent
  // properties to a client of another employee and found nothing under his own name).
  const of = (p: { assignee?: string | null; by?: string | null }, id: string) => p.assignee === id || p.by === id;
  let list = data.proposals.filter((p) => (data.isMgr ? !data.viewAs || of(p, data.viewAs) : of(p, data.uid)));
  // The employee filter: that employee's clients (client 2026-11-15: «بيان لفيصل»). Who sent each offer is shown on
  // the row when it is someone else.
  if (who) list = list.filter((p) => p.assignee === who);
  // Search by client name or number, or the property.
  const needle = q.trim();
  // A number is matched exactly (client 2026-12-06): «#14» = property 14 (it used to match #140 too), «ط-3» = request 3,
  // a bare «14» = either.
  const rq = refQuery(needle);
  if (rq) list = list.filter((p) => {
    const pr = data.props.find((x) => x.id === p.propertyId), r = data.requests.find((x) => x.id === p.requestId);
    return (rq.prop !== null && pr?.ref === rq.prop) || (rq.req !== null && r?.ref === rq.req);
  });
  else if (needle) list = list.filter((p) => {
    const c = data.clients.find((x) => x.id === p.clientId), pr = data.props.find((x) => x.id === p.propertyId);
    return [c?.name, c?.phone, pr?.title, p.propertyTitle, pr?.ref ? "#" + pr.ref : ""].some((v) => String(v || "").includes(needle));
  });
  const t = today();
  // An offer «مهتم» whose check-back date has come (client 2026-11-10: these left الاهتمامات for here).
  const isDue = (p: (typeof list)[number]) => p.status === "مهتم" && !!p.followUp && p.followUp <= t;
  if (st === "open") list = list.filter((p) => PROP_OPEN.includes(p.status));
  else if (st === "due") list = list.filter(isDue);
  else if (st) list = list.filter((p) => p.status === st);
  list = [...list.filter(isDue).sort((a, b) => String(a.followUp).localeCompare(String(b.followUp))), ...list.filter((p) => !isDue(p))];
  const dueN = data.proposals.filter((p) => (data.isMgr ? !data.viewAs || of(p, data.viewAs) : of(p, data.uid)) && isDue(p)).length;
  return (
    <>
      <RequestTabs />
      <PageHeader title="عقارات أرسلناها" sub="العقارات المرسلة لعملاء عندهم طلب، وحالتها ورأيهم. إذا صارت كل عروض الطلب غير مناسبة يرجع إلى «جاري البحث»" />
      <div className="crm-card mb-3 flex flex-wrap items-center gap-2 p-2.5">
        <Select value={st} onChange={setSt} options={[["open", "القائمة"], ["due", "حان موعد متابعتها (" + dueN + ")"], ...PROP_ST.map((x) => [x, x] as [string, string])]} blank="كل الحالات" />
        {data.isMgr && <Select value={who} onChange={setWho} options={members(data).map((id) => [id, "عملاء " + nameOf(data, id)] as [string, string])} blank="كل الموظفين" />}
        <input className="min-w-[180px] flex-1" value={q} placeholder="بحث باسم العميل أو الجوال أو العقار أو رقم العقار أو الطلب" onChange={(e) => setQ(e.target.value)} />
        <span className="muted ms-auto text-[13px]">{list.length} عرض</span>
      </div>
      {!list.length ? <Empty><span className="grid justify-items-center gap-2.5">لا توجد عروض بهذا الفلتر. تُسجَّل العروض تلقائياً عند إرسال عقار لعميل من صفحة الطلبات.<Link href="/admin/requests" className="crm-btn primary">اذهب إلى الطلبات</Link></span></Empty>
        : <div className="crm-card overflow-hidden">{list.map((p) => <ProposalRow key={p.id} p={p} />)}</div>}
    </>
  );
}
