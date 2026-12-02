"use client";

/** "العقارات" — inventory: properties and projects (with units), ready-made WhatsApp messages, and matching clients. */
import { useEffect, useState } from "react";
import { listOffers } from "@/lib/offers";
import { activateOnSite } from "@/lib/crm/offer-from-property";
import { useAuth } from "@/lib/auth-context";
import { downloadAllImages } from "@/components/crm/downloadImages";
import { SendZipToClient } from "@/components/crm/SendZipToClient";
import type { Offer } from "@/lib/types";
import { Link } from "@/i18n/navigation";
import { useCrm } from "@/lib/crm/store";
import { parseBudget } from "@/lib/budget";
import { OWNERK, OWNERK_TONE, PSTATUS, PSTATUS_TONE } from "@/lib/crm/constants";
import {
  activeClients, availUnits, clientMatchesProp, nameOf, propAreas, propPrice, unitsOf, unitView, can } from "@/lib/crm/logic";
import type { Property } from "@/lib/crm/types";
import { exportCsv, normPhone, num } from "@/lib/crm/util";
import { PropertyTabs } from "@/components/crm/PageTabs";
import { ContactIcons, Empty, PageHeader, Pill, Select } from "@/components/crm/ui";

export default function PropertiesPage() {
  const { data, loaded, openModal, toast, previewAs } = useCrm();
  const [q, setQ] = useState("");
  const [showF, setShowF] = useState(false);
  const [F, setF] = useState<Record<string, string>>({});
  const set = (k: string, v: string) => setF((x) => ({ ...x, [k]: v }));
  // Website listings made from a property (property_id), so the card shows it is already on the site.
  const [web, setWeb] = useState<Record<string, Offer>>({});
  const [activating, setActivating] = useState<string | null>(null);
  const [zipping, setZipping] = useState<string | null>(null);
  const [sendZip, setSendZip] = useState<Property | null>(null);
  const { user } = useAuth();
  useEffect(() => {
    if (!data.isMgr || previewAs) return;
    listOffers().then((os) => setWeb(Object.fromEntries(os.filter((o) => o.property_id).map((o) => [o.property_id as string, o])))).catch(() => {});
  }, [data.isMgr, previewAs]);

  if (!loaded) return <Empty>جارٍ تحميل البيانات…</Empty>;

  let list = data.props.slice();
  const qq = q.trim();
  // «#12» or «12» finds property number 12.
  // A property number («14», «#14», Arabic digits too) finds only that property (client 2026-12-02: «بحث رقم العقار»);
  // before, «12» also matched any title or note containing 12.
  const qd = qq.replace(/[٠-٩]/g, (x) => String("٠١٢٣٤٥٦٧٨٩".indexOf(x)));
  const refQ = /^#?[0-9]{1,4}$/.test(qd) ? Number(qd.replace("#", "")) : 0;
  if (qq) list = list.filter((p) => (refQ ? p.ref === refQ : [p.title, p.district, p.city, p.contactName, p.contactPhone, p.features, p.notes].join(" ").includes(qq)));
  if (F.status) list = list.filter((p) => (p.status || "متاح") === F.status);
  // A project can mix types by unit (e.g. townhouses + penthouses, client 2026-11-19): match the unit types too.
  if (F.type) list = list.filter((p) => p.type === F.type || (p.units || []).some((u) => u?.type === F.type));
  if (F.kind) list = list.filter((p) => p.ownerKind === F.kind);
  const advKey = (p: Property) => normPhone(p.contactPhone || "") || (p.contactName ? "n:" + p.contactName.trim() : "");
  const advs = new Map<string, { label: string; n: number }>();
  for (const p of data.props) { const k = advKey(p); if (!k) continue; const a = advs.get(k); if (a) a.n++; else advs.set(k, { label: p.contactName || p.contactPhone || "", n: 1 }); }
  if (F.adv) list = list.filter((p) => advKey(p) === F.adv);
  if (F.by) list = list.filter((p) => (F.by === "none" ? !p.createdBy : p.createdBy === F.by));
  if (F.purpose) list = list.filter((p) => (p.purpose || "بيع") === F.purpose);
  if (F.district) list = list.filter((p) => String(p.district || "").includes(F.district));
  // Prices typed like the request budget: «4 مليون», «850 ألف», «4» (= millions) (client 2026-11-15: «4 مليون» found nothing).
  const pmin = parseBudget(F.pmin), pmax = parseBudget(F.pmax), amin = num(F.amin), rmin = num(F.rmin);
  const variants = (p: Property) => (unitsOf(p).length ? unitsOf(p).map((u) => unitView(p, u)) : [p]);
  if (pmin != null || pmax != null || amin != null || rmin != null)
    list = list.filter((p) =>
      variants(p).some((v) =>
        (pmin == null || (num(v.price) ?? -1) >= pmin) && (pmax == null || (num(v.price) != null && num(v.price)! <= pmax)) &&
        (amin == null || (num(v.area) ?? -1) >= amin) && (rmin == null || (num(v.bedrooms) ?? -1) >= rmin)));
  list.sort((a, b) => PSTATUS.indexOf((a.status || "متاح") as never) - PSTATUS.indexOf((b.status || "متاح") as never) || (b.ref || 0) - (a.ref || 0) || String(b.createdAt || "").localeCompare(String(a.createdAt || ""))); // by property number, newest number first (client 2026-11-16)
  const nF = Object.values(F).filter(Boolean).length;

  const exportRows = () =>
    exportCsv("العقارات", list.flatMap((p) => (unitsOf(p).length ? unitsOf(p).map((u) => ({ ...unitView(p, u), unitName: u.name })) : [{ ...p, unitName: "" }])).map((p) => ({
      "رقم العقار": p.ref ? "#" + p.ref : "", "العقار": p.title, "الوحدة": p.unitName, "النوع": p.type || "", "للـ": p.purpose || "", "الحالة": p.status || "متاح", "السعر": p.price ?? "",
      "ملاحظة السعر": p.priceNote || "", "المدينة": p.city || "", "الحي": p.district || "", "المساحة": p.area ?? "", "مسطح البناء": p.buildArea ?? "",
      "غرف": p.bedrooms ?? "", "الدور": p.floor || "", "دورات مياه": p.bathrooms ?? "", "صالات": p.livingRooms ?? "", "أدوار": p.floors ?? "",
      "الواجهة": p.facing || "", "عرض الشارع": p.streetWidth ?? "", "العمر": p.age || "", "المميزات": p.features || "", "نوع المعلن": p.ownerKind || "",
      "المعلن": p.contactName || "", "جوال المعلن": p.contactPhone || "", "السعي": p.commissionNote || "", "الموقع": p.link || "",
      "المقطع": p.videoLink || "", "رسالة الواتساب": p.waMessage || "", "ملاحظات": p.notes || "", "أضافه": p.createdBy ? nameOf(data, p.createdBy) : "",
    }))) || toast("لا توجد بيانات للتصدير");


  const interested = (id: string) => data.clients.reduce((n, c) => n + (c.interests || []).filter((x) => x.propertyId === id && ["متابعة", "ممتاز"].includes(x.status)).length, 0);

  return (
    <>
      <PropertyTabs />
      <PageHeader eyebrow="المخزون" title="العقارات" sub="المخزون والمشاريع والوحدات"
        action={can(data, "manageProps") ? <button type="button" className="crm-btn primary" onClick={() => openModal({ kind: "property" })}>+ عقار جديد</button> : undefined} />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <input className="crm-input min-w-[200px] flex-1" placeholder="ابحث برقم العقار (مثال: 14) أو الاسم أو الحي أو المسؤول" value={q} onChange={(e) => setQ(e.target.value)} />
        <button type="button" className="crm-btn" aria-expanded={showF} onClick={() => setShowF((v) => !v)}>
          فلترة{nF > 0 && <span className="num rounded-full bg-[var(--crm-ink)] px-1.5 text-[11px] text-white">{nF}</span>}
        </button>
        {can(data, "export") && <button type="button" className="crm-btn" onClick={exportRows}>تصدير Excel</button>}
      </div>
      {showF && (
        <div className="crm-card mb-3 flex flex-wrap items-center gap-2 p-2.5">
          <Select value={F.status} onChange={(v) => set("status", v)} options={PSTATUS} blank="كل الحالات" />
          <Select value={F.type} onChange={(v) => set("type", v)} options={data.propTypes} blank="كل الأنواع" />
          <Select value={F.kind} onChange={(v) => set("kind", v)} options={OWNERK} blank="مالك / مطور / مسوق" />
          <Select value={F.adv} onChange={(v) => set("adv", v)} options={[...advs.entries()].sort((a, b) => a[1].label.localeCompare(b[1].label, "ar")).map(([k, a]) => [k, a.label + " (" + a.n + ")"] as [string, string])} blank="كل المعلنين / المطورين" />
          <Select value={F.by} onChange={(v) => set("by", v)} options={[...data.staff.filter((s) => data.props.some((p) => p.createdBy === s.id)).map((s) => [s.id, "أضافه: " + s.name] as [string, string]), ["none", "أضافه: غير مسجّل"]]} blank="أضافه: الكل" />
          <Select value={F.purpose} onChange={(v) => set("purpose", v)} options={["بيع", "إيجار"]} blank="بيع وإيجار" />
          <input className="w-[150px]" placeholder="الحي" value={F.district || ""} onChange={(e) => set("district", e.target.value)} />
          <input className="w-[160px]" placeholder="سعر من (مثال: 2 مليون)" value={F.pmin || ""} onChange={(e) => set("pmin", e.target.value)} />
          <input className="w-[160px]" placeholder="إلى (مثال: 4 مليون)" value={F.pmax || ""} onChange={(e) => set("pmax", e.target.value)} />
          <input className="w-[110px]" inputMode="decimal" placeholder="مساحة من" value={F.amin || ""} onChange={(e) => set("amin", e.target.value)} />
          <input className="w-[90px]" inputMode="decimal" placeholder="غرف من" value={F.rmin || ""} onChange={(e) => set("rmin", e.target.value)} />
          {nF > 0 && <button type="button" className="crm-btn ghost sm" onClick={() => setF({})}>مسح الفلاتر</button>}
        </div>
      )}
      <div className="muted mb-2 text-[13px]">{list.length} عقار</div>
      {!list.length ? (
        <Empty>{data.props.length ? "لا توجد نتائج." : <span className="grid justify-items-center gap-2.5">لا توجد عقارات بعد.{can(data, "manageProps") && <button type="button" className="crm-btn primary" onClick={() => openModal({ kind: "property" })}>+ عقار جديد</button>}</span>}</Empty>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-2.5">
          {list.map((p) => {
            const st = p.status || "متاح";
            const cm = st === "متاح" ? activeClients(data).filter((c) => clientMatchesProp(data, c, p)).length : 0;
            const us = unitsOf(p);
            const ar = propAreas(p);
            const specs = [
              us.length && us.length + " وحدات · " + availUnits(p).length + " متاحة", ar && ar + " م²", !us.length && p.floor && "الدور " + p.floor,
              !us.length && p.bedrooms && p.bedrooms + " غرف", p.bathrooms && p.bathrooms + " دورات", p.facing && "واجهة " + p.facing,
              p.streetWidth && "شارع " + p.streetWidth + "م",
            ].filter(Boolean) as string[];
            return (
              <article key={p.id} className={"crm-card cursor-pointer overflow-hidden hover:border-[var(--crm-ink-3)] " + (st === "مباع" ? "opacity-60" : "")}
                onClick={() => openModal({ kind: "property", id: p.id })}>
                {p.images?.length ? (
                  <div className="relative aspect-[16/10] bg-[var(--crm-surface-2)]">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={p.images[0]} alt={p.title} loading="lazy" className="h-full w-full object-cover" />
                    {p.images.length > 1 && <span className="num absolute bottom-2 start-2 rounded-md bg-black/60 px-2 text-xs text-white">{p.images.length} صور</span>}
                  </div>
                ) : (
                  <div className="grid aspect-[16/5] place-items-center bg-[var(--crm-surface-2)] text-[13px] text-[var(--crm-ink-3)]">بدون صور</div>
                )}
                <div className="grid gap-1.5 px-3.5 pt-3 pb-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex gap-1.5"><Pill tone={PSTATUS_TONE[st]}>{st}</Pill>{p.ownerKind && <Pill tone={OWNERK_TONE[p.ownerKind]}>{p.ownerKind}</Pill>}</span>
                    <span className="muted text-[12.5px]">{p.type || ""} · {p.purpose || "بيع"}</span>
                  </div>
                  <h3 className="text-[15px]">{p.ref ? <span className="num me-1.5 rounded-md bg-[var(--crm-surface-2)] px-1.5 py-0.5 text-[12.5px] text-[var(--crm-ink-2)]">#{p.ref}</span> : null}{p.title}</h3>
                  {p.createdBy && <span className="text-[12px] text-[var(--crm-ink-3)]">أضافه: {nameOf(data, p.createdBy)}</span>}
                  <div className="font-heading text-[19px] text-[var(--crm-gold-ink)]">{propPrice(p)} {p.priceNote && <small className="font-sans text-xs text-[var(--crm-ink-3)]">{p.priceNote}</small>}</div>
                  <div className="flex flex-wrap gap-1.5">
                    {p.district && <span className="crm-chip">{p.district}</span>}
                    {specs.map((s) => <span key={s} className="crm-chip">{s}</span>)}
                  </div>
                  <div className="flex flex-wrap items-center gap-2" onClick={(e) => e.stopPropagation()}>
                    {(p.images || []).length > 0 && (
                      <button type="button" className="crm-btn sm" disabled={zipping === p.id} onClick={async () => {
                        setZipping(p.id);
                        try {
                          const r = await downloadAllImages(p.images || [], (p.ref ? "#" + p.ref + " " : "") + p.title);
                          toast(r.ok ? "تم تنزيل " + r.ok + " صورة" + (r.failed ? " — تعذّر تنزيل " + r.failed : "") : "تعذّر تنزيل الصور");
                        } catch (e) { toast(e instanceof Error ? e.message : "تعذّر تنزيل الصور"); }
                        finally { setZipping(null); }
                      }}>{zipping === p.id ? "جارٍ التجهيز…" : "⬇ كل الصور (" + (p.images || []).length + ")"}</button>
                    )}
                    <button type="button" className="crm-btn sm" title="يرسل رسالة العقار أو الفيديوهات والصور أو ملف PDF على واتساب العميل مباشرة" onClick={() => setSendZip(p)}>📤 إرسال للعميل</button>
                    {/* One inventory: a property is put on the website from here, its details copied into the website form. */}
                    {data.isMgr && !previewAs && (web[p.id] ? (
                      <Link href={"/admin/offers/" + web[p.id].id + "/edit"} className="crm-btn sm">🌐 {web[p.id].status === "published" ? "معروض في الموقع" : "مسودة في الموقع"}</Link>
                    ) : st !== "مباع" && (
                      <button type="button" className="crm-btn sm primary" disabled={activating === p.id} onClick={async () => {
                        if (!user) return;
                        setActivating(p.id);
                        try {
                          const err = await activateOnSite(p, user.uid, await user.getIdToken());
                          if (err) toast(err);
                          else { toast("تم تفعيل «" + p.title + "» في الموقع — تقدر تعدّل إعلانه من «عقارات الموقع»"); const os = await listOffers(); setWeb(Object.fromEntries(os.filter((o) => o.property_id).map((o) => [o.property_id as string, o]))); }
                        } catch (e) { console.error("activateOnSite", e); toast("تعذّر التفعيل: " + (e instanceof Error ? e.message : String(e))); }
                        finally { setActivating(null); }
                      }}>{activating === p.id ? "جارٍ التفعيل…" : "🌐 تفعيل في الموقع"}</button>
                    ))}
                  </div>
                  {(p.contactName || p.contactPhone) && (
                    <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-[var(--crm-line)] pt-2 text-[13.5px]" onClick={(e) => e.stopPropagation()}>
                      <span>{p.contactName || "المعلن"}{p.contactPhone && <> · <span className="num">{p.contactPhone}</span></>}</span>
                      <div className="flex gap-1.5"><ContactIcons phone={p.contactPhone} text={"السلام عليكم، بخصوص " + p.title} /></div>
                    </div>
                  )}
                  <button type="button" className="crm-btn sm justify-self-start" onClick={(e) => { e.stopPropagation(); openModal({ kind: "interest", propertyId: p.id }); }}>
                    + عميل مهتم{interested(p.id) ? " (" + interested(p.id) + ")" : ""}
                  </button>
                  {cm > 0 && (
                    <button type="button" className="crm-btn sm justify-self-start" onClick={(e) => { e.stopPropagation(); openModal({ kind: "propReqs", propId: p.id }); }}>
                      {cm} عميل يناسبه هذا العقار
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
      {sendZip && <SendZipToClient p={sendZip} onClose={() => setSendZip(null)} />}
    </>
  );
}
