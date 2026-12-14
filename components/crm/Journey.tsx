"use client";

/**
 * Offer and viewing rows (trial 2026-10-22), shared by «لوحتي», the offers/viewings lists and the client file.
 * Each row shows where things stand and the next action in one tap.
 */
import { useState } from "react";
import { useCrm } from "@/lib/crm/store";
import { PROP_TONE, VIEW_TONE } from "@/lib/crm/constants";
import { clientById, mustCall, nameOf, propById } from "@/lib/crm/logic";
import { clearNextCall, confirmVisit, postpone, quickOfferVisit, remove, setProposalStatus } from "@/lib/crm/actions";
import type { Proposal, Viewing } from "@/lib/crm/types";
import { ageDays, fmtVisit, money, relDay, today } from "@/lib/crm/util";
import { ContactIcons, Kebab, PhoneTag, Pill } from "./ui";
import { PostponeButton } from "./Postpone";
import { AutoFollowTag } from "./AutoFollowTag";
import { offerMessage } from "./Interests";
import { hasVisited } from "@/lib/crm/auto-follow";

/** `postpone` (home «عروض بانتظار رد العميل», client 2026-11-15): shows the client's follow-up date and «⏰ تأجيل». */
export function ProposalRow({ p, showClient = true, postpone: withPostpone = false }: { p: Proposal; showClient?: boolean; postpone?: boolean }) {
  const { data, openClient, openModal, toast } = useCrm();
  const [busy, setBusy] = useState(false);
  const c = clientById(data, p.clientId), pr = propById(data, p.propertyId);
  const waiting = ["أُرسل", "بانتظار الرد"].includes(p.status);
  // The customer or the request was deleted after the offer was sent: nothing can be done with it except removing it.
  const orphan = !c || !data.requests.some((r) => r.id === p.requestId);
  const set = async (st: string, fb?: string) => {
    setBusy(true);
    try {
      await setProposalStatus(data, p, st, fb);
      toast(st === "غير مناسب" ? "سُجّل العرض غير مناسب" : "حالة العرض: " + st);
    } finally { setBusy(false); }
  };
  // «تمت الزيارة» (client 2026-11-30): opens the visit result on the booked viewing, or records a visit now when
  // the client went without an appointment. Not once the visit is already recorded.
  const visitDone = async () => {
    setBusy(true);
    try { const id = await quickOfferVisit(data, p); if (id) openModal({ kind: "viewResult", viewingId: id }); }
    finally { setBusy(false); }
  };
  const canVisit = ["أُرسل", "بانتظار الرد", "مهتم", "تم تحديد معاينة"].includes(p.status);
  const booked = data.viewings.some((v) => v.requestId === p.requestId && (v.propertyId || "") === (p.propertyId || "") && ["مجدولة", "مؤجلة"].includes(v.status));
  const followProps = {
    target: { kind: "offer" as const, id: p.id }, at: p.autoFollowAt, skip: p.autoFollowSkip, sentAt: p.sentAt,
    waiting: waiting && !!c?.phone && c.status !== "غير مهتم" && !c.noAutoFollow && !booked,
    // Why no message, for an offer still open (client 2026-12-07).
    why: !canVisit ? null : c?.noAutoFollow ? "موقفة لهذا العميل" : booked || p.status === "تم تحديد معاينة" ? "محجوز له زيارة" : !waiting ? "سُجّل رأيه في العقار" : !c?.phone ? "ما له رقم" : c.status === "غير مهتم" ? "العميل غير مهتم" : null,
  };
  return (
    <div className="crm-row grid-cols-1 gap-2 md:grid-cols-[minmax(0,1fr)_auto]">
      <div className="min-w-0 cursor-pointer" onClick={() => c && openClient(c.id, p.requestId)}>
        <div className="flex flex-wrap items-center gap-1.5">
          {showClient && <b className="font-heading">{c?.name || "عميل محذوف"}</b>}
          {showClient && <PhoneTag phone={c?.phone} name={c?.name} />}
          <span className="text-[13.5px]">{pr?.ref ? "#" + pr.ref + " " : ""}{pr?.title || p.propertyTitle || "عقار محذوف"}{p.unit ? " — " + p.unit : ""}</span>
          {!p.propertyId && <Pill tone="muted">غير مضاف</Pill>}
          {!orphan && <AutoFollowTag part="pill" {...followProps} />}
          <Pill tone={PROP_TONE[p.status]}>{p.status}</Pill>
          {orphan && <Pill tone="hot">{c ? "الطلب محذوف" : "العميل محذوف"}</Pill>}
        </div>
        <div className="text-xs text-[var(--crm-ink-3)]">
          أُرسل {ageDays(p.sentAt)}{p.price ? " · " + money(p.price) : ""}{p.note ? " · " + p.note : ""}{p.feedback ? " · رأيه: " + p.feedback : ""}
          {p.status === "مهتم" && p.followUp ? <> · المتابعة: <span className={p.followUp < today() ? "font-semibold text-[var(--crm-danger)]" : ""}>{relDay(p.followUp)}</span></> : null}
          {withPostpone && waiting && c?.nextCall ? <> · المتابعة: <span className={c.nextCall < today() ? "font-semibold text-[var(--crm-danger)]" : c.nextCall === today() ? "font-semibold" : ""}>{relDay(c.nextCall)}</span></> : null}
          {data.isMgr && p.assignee ? " · العميل عند " + nameOf(data, p.assignee) : ""}
          {/* Who sent it, when that is someone other than the client's employee (client 2026-11-15). */}
          {data.isMgr && p.by && p.by !== p.assignee ? " · أرسله " + nameOf(data, p.by) : ""}
        </div>
      </div>
      {orphan ? (
        <div className="flex items-center gap-1.5">
          <button type="button" className="crm-btn sm danger" onClick={async () => { if (window.confirm("حذف هذا العرض؟ بياناته (العميل أو الطلب) محذوفة أصلاً.")) { await remove("proposals", p.id); toast("تم حذف العرض"); } }}>حذف العرض</button>
        </div>
      ) : (
      <div className="grid justify-items-end gap-1.5">
      {/* «لا ترسل متابعة» on its own line above the actions (client 2026-11-30: «زر فوق تم الزيارة عشان ما يصير فوضوي»). */}
      <AutoFollowTag part="button" {...followProps} />
      <div className="flex flex-wrap items-center gap-1.5">
        {/* WhatsApp opens with the offer follow-up message ready (client 2026-11-18). */}
        {showClient && <ContactIcons phone={c?.phone} text={c && ["أُرسل", "بانتظار الرد", "مهتم"].includes(p.status) ? offerMessage(data, c, [pr?.title || p.propertyTitle || "العقار"], hasVisited(data, c, p.propertyId, p.propertyTitle)) : undefined} />}
        {waiting && <>
          <button type="button" className="crm-btn sm primary" disabled={busy} onClick={() => set("مهتم")}>مهتم</button>
          <button type="button" className="crm-btn sm danger" disabled={busy} onClick={() => { const fb = window.prompt("سبب عدم مناسبته (اختياري)") ?? undefined; if (fb !== undefined) set("غير مناسب", fb); }}>غير مناسب</button>
        </>}
        {withPostpone && c && waiting && <PostponeButton noNone={mustCall(data, c.id)} onPick={(day) => (day ? postpone(data, c.id, day) : clearNextCall(data, c))} />}
        {["أُرسل", "بانتظار الرد", "مهتم"].includes(p.status) && (
          <button type="button" className="crm-btn sm" onClick={() => openModal({ kind: "visit", reqId: p.requestId, propertyId: p.propertyId || undefined, propertyTitle: p.propertyId ? undefined : p.propertyTitle || undefined })}>حدد زيارة</button>
        )}
        {canVisit && <button type="button" className="crm-btn sm" disabled={busy} onClick={visitDone}>✓ تمت الزيارة</button>}
        <Kebab items={[
          p.status === "أُرسل" ? { label: "شاهد العرض — بانتظار رده", onClick: () => set("بانتظار الرد") } : null,
          { label: "تسجيل رأي العميل", onClick: () => { const fb = window.prompt("رأي العميل في العرض", p.feedback || ""); if (fb != null) set(p.status, fb); } },
          p.status !== "غير مناسب" ? { label: "غير مناسب", onClick: () => set("غير مناسب") } : { label: "إعادة كمهتم", onClick: () => set("مهتم") },
          // For an offer or interest recorded by mistake (client 2026-11-09).
          { label: "🗑 حذف", onClick: async () => { if (window.confirm("حذف «" + (pr?.title || p.propertyTitle || "العرض") + "» من عروض العميل؟ ما يرجع بعد الحذف.")) { await remove("proposals", p.id); toast("تم الحذف"); } } },
        ]} />
      </div>
      </div>
      )}
    </div>
  );
}

export function ViewingRow({ v, showClient = true }: { v: Viewing; showClient?: boolean }) {
  const { data, openClient, openModal, toast } = useCrm();
  const c = clientById(data, v.clientId), pr = propById(data, v.propertyId);
  const open = ["مجدولة", "مؤجلة"].includes(v.status);
  const past = open && v.at.slice(0, 10) < today();
  const confirmed = open && !!c?.visitConfirmed && c.visitAt === v.at;
  const orphan = !c;
  return (
    <div className={"crm-row grid-cols-1 gap-2 md:grid-cols-[minmax(0,1fr)_auto] " + (past ? "late" : "")}>
      <div className="min-w-0 cursor-pointer" onClick={() => c && openClient(c.id, v.requestId || undefined)}>
        <div className="flex flex-wrap items-center gap-1.5">
          {showClient && <b className="font-heading">{c?.name || "عميل محذوف"}</b>}
          {showClient && <PhoneTag phone={c?.phone} name={c?.name} />}
          <Pill tone={VIEW_TONE[v.status]}>{v.status}</Pill>
          {orphan && <Pill tone="hot">العميل محذوف</Pill>}
          {past ? <Pill tone="hot">تمت الزيارة — اتصل وسجّل انطباعه</Pill> : open && (confirmed ? <Pill tone="ok">مؤكدة</Pill> : <Pill tone="warm">بحاجة إلى تأكيد</Pill>)}
        </div>
        <div className="text-xs text-[var(--crm-ink-3)]">
          {fmtVisit(v.at)}{pr ? " · " + (pr.ref ? "#" + pr.ref + " " : "") + pr.title : v.propertyTitle ? " · " + v.propertyTitle + " (غير مضاف)" : ""}{v.feedback ? " · " + v.feedback : ""}{v.followUp ? " · المتابعة " + v.followUp : ""}
          {data.isMgr && v.assignee ? " · " + nameOf(data, v.assignee) : ""}
        </div>
      </div>
      {orphan ? (
        <div className="flex items-center gap-1.5">
          <button type="button" className="crm-btn sm danger" onClick={async () => { if (window.confirm("حذف هذه الزيارة؟ عميلها محذوف أصلاً.")) { await remove("viewings", v.id); toast("تم حذف الزيارة"); } }}>حذف الزيارة</button>
        </div>
      ) : open && (
        <div className="flex flex-wrap items-center gap-1.5">
          {showClient && <ContactIcons phone={c?.phone} />}
          {!past && !confirmed && c && <button type="button" className="crm-btn sm" onClick={async () => { await confirmVisit(data, c.id); toast("تم تأكيد الموعد"); }}>تأكيد الموعد</button>}
          <button type="button" className="crm-btn sm primary" onClick={() => openModal({ kind: "viewResult", viewingId: v.id })}>{past ? "سجّل الانطباع" : "تمت الزيارة"}</button>
          {v.requestId && <button type="button" className="crm-btn sm" onClick={() => openModal({ kind: "visit", reqId: v.requestId!, viewingId: v.id })}>تأجيل / إلغاء</button>}
          {!v.requestId && v.interestId && <button type="button" className="crm-btn sm" onClick={() => openModal({ kind: "interestVisit", clientId: v.clientId, interestId: v.interestId!, viewingId: v.id })}>تأجيل / إلغاء</button>}
        </div>
      )}
    </div>
  );
}
