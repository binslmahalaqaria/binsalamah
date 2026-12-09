"use client";

/** Action modals for the sales CRM, plus the host that renders whichever one is open. */
import { useMemo, useState } from "react";
import { clock } from "@/lib/crm/util";
import { useCrm } from "@/lib/crm/store";
import { useRouter } from "@/i18n/navigation";
import { CALL_AFTER, CONTRACT, GOALK, REQ_TONE, SENT_T, SOLD_ST, UPD, lbl } from "@/lib/crm/constants";
import {
  clientById, comm, goalOf, match, matchesForReq, members, nameOf, OPEN_REQ, propById, propMsg, propSummary,
  unitsOf, visibleRequests, can, mustCall } from "@/lib/crm/logic";
import {
  addInterests, applyUpdate, interestOnRequest, quickInterestVisit, setProposalStatus, quickOfferVisit, scheduleInterestViewing, recordSends, recordUnlisted, advanceOnSend, setReqStage, cancelSale, cancelViewing, deleteAttendance, postponeViewing, reqSent, saveAttendance, saveClose, scheduleViewing, transferRequest, viewingResult, write,
} from "@/lib/crm/actions";
import type { Client, CustomGoal, HrFile, Property } from "@/lib/crm/types";
import { NoFollowCheck } from "./AutoFollowTag";
import { askFollow, skipNewFollows } from "@/lib/crm/auto-follow";
import { addDays, fmtVisit, localDay, monthName, money, moneyFull, nowStamp, num, relDay, today, waLink } from "@/lib/crm/util";
import { ConfirmButton, Field, ModalFrame, PhoneTag, Pill, PropPicker, RadioChips, Select } from "./ui";
import { DemandChips } from "./bits";
import { ClientForm, PropertyForm, RequestForm, TaskForm } from "./forms";
import { SendZipToClient } from "./SendZipToClient";
import { SentMarks, okToResend } from "./SentBadge";
import { ClientInterests, InterestFollow, InterestForm } from "./Interests";

export function ModalHost() {
  const { modal } = useCrm();
  if (!modal) return null;
  switch (modal.kind) {
    case "client": return <ClientForm key={modal.id || "new"} id={modal.id} />;
    case "request": return <RequestForm key={(modal.id || "new") + (modal.preset?.clientId || "")} id={modal.id} preset={modal.preset} />;
    case "property": return <PropertyForm key={modal.id || "new"} id={modal.id} />;
    case "task": return <TaskForm key={modal.id || "new"} id={modal.id} preset={modal.preset} />;
    case "update": return <UpdateModal key={modal.clientId} clientId={modal.clientId} type={modal.type} propertyId={modal.propertyId} reqId={modal.reqId} />;
    case "visit": return <VisitModal reqId={modal.reqId} propertyId={modal.propertyId} propertyTitle={modal.propertyTitle} viewingId={modal.viewingId} />;
    case "interestVisit": return <InterestVisitModal clientId={modal.clientId} interestId={modal.interestId} viewingId={modal.viewingId} />;
    case "viewResult": return <ViewResultModal viewingId={modal.viewingId} />;
    case "close": return <CloseModal reqId={modal.reqId} to={modal.to} />;
    case "cancel": return <CancelModal reqId={modal.reqId} to={modal.to} />;
    case "reqMatches": return <ReqMatchesModal reqId={modal.reqId} />;
    case "propReqs": return <PropReqsModal propId={modal.propId} />;
    case "offersSent": return <OffersSentModal reqId={modal.reqId} />;
    case "transfer": return <TransferModal reqId={modal.reqId} />;
    case "interest": return <InterestForm key={(modal.clientId || "") + (modal.propertyId || "") + (modal.newPhone || "")} clientId={modal.clientId} propertyId={modal.propertyId} newName={modal.newName} newPhone={modal.newPhone} />;
    case "interestFollow": return <InterestFollow key={modal.id} clientId={modal.clientId} id={modal.id} />;
    case "interestClient": return <ClientInterests clientId={modal.clientId} />;
    case "goal": return <GoalModal key={modal.uid + modal.month} uid={modal.uid} month={modal.month} />;
    case "hr": return <HrModal uid={modal.uid} />;
    case "attEdit": return <AttEditModal uid={modal.uid} date={modal.date} />;
  }
}

/* ---------- log a client update ---------- */
/** Deposit and sale go through their own form (amount, unit, reservation) — never straight from an update. */
const DEAL_UPD: Record<string, string> = { "دفع عربون": "عربون", "تم الإغلاق": "تم البيع" };

function UpdateModal({ clientId, type: t0, propertyId: p0, reqId }: { clientId: string; type?: string; propertyId?: string; reqId?: string }) {
  const { data, closeModal, toast, openModal } = useCrm();
  const c = clientById(data, clientId);
  const [type, setType] = useState(t0 || "");
  // A customer with a request gets a call date only after options are sent or a visit; a new number keeps the usual retry.
  const hasReq = !!c && data.requests.some((r) => r.clientId === c.id && !["تم البيع", "ملغي"].includes(r.status || "جديد"));
  // A client who was sent something must keep a call date (client 2026-12-01): no «بدون موعد», 3 days by default.
  const sentBefore = !!c && mustCall(data, c.id);
  const noDateOk = (k: string) => !sentBefore && !SENT_T.includes(k);
  const defNext = (k: string) => (hasReq && noDateOk(k) && !CALL_AFTER.includes(k) ? "none" : String(UPD.find((u) => u.k === k)?.n ?? (hasReq && noDateOk(k) ? "none" : 3)));
  const [next, setNext] = useState(t0 ? defNext(t0) : hasReq && !sentBefore ? "none" : "3");
  // Once the employee picks a date option it stays; changing the result no longer resets it.
  const [picked, setPicked] = useState(false);
  const [date, setDate] = useState("");
  const [note, setNote] = useState("");
  // One update can name several properties (client 2026-11-08), e.g. details of three properties sent together.
  const [props, setProps] = useState<string[]>(() => [p0 || c?.interestIn || ""].filter(Boolean));
  // Properties not in the system: a name and short details (client 2026-11-08).
  const [extras, setExtras] = useState<{ title: string; details: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [noFollow, setNoFollow] = useState(false);
  // His answer on each offer still waiting (client 2026-12-02), applied when the update is saved.
  const [ops, setOps] = useState<Record<string, string>>({});
  const waitingOffers = data.proposals.filter((p) => p.clientId === clientId && ["أُرسل", "بانتظار الرد"].includes(p.status) && (!reqId || p.requestId === reqId));
  if (!c) return null;
  const u = UPD.find((x) => x.k === type);
  const followable = ["تم إرسال الموقع", "تم إرسال التفاصيل", "سجّل اهتمام", "استفسر"].includes(type);
  async function save() {
    if (busy) return; // a second tap must not save twice
    if (!type) return toast("يرجى اختيار نتيجة التواصل أولاً");
    setBusy(true);
    try { await saveNow(); } finally { setBusy(false); }
  }
  async function saveNow() {
    if (DEAL_UPD[type]) {
      const r = (reqId && data.requests.find((x) => x.id === reqId && OPEN_REQ(x))) || data.requests.filter((x) => x.clientId === clientId && OPEN_REQ(x)).sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))[0];
      if (!r) return toast("سجّل طلباً للعميل أولاً، ثم سجّل " + (type === "دفع عربون" ? "العربون" : "البيع") + " عليه");
      openModal({ kind: "close", reqId: r.id, to: DEAL_UPD[type] });
      return;
    }
    // «تمت الزيارة» here goes to the visit result (client 2026-12-02: one way to record a visit), so the booked visit
    // closes, the offer gets the client's opinion and the request moves, as from «✓ تمت الزيارة» on the offer. The
    // property chosen in the form picks which one; with no visit, offer or interest to attach it to, it is just logged.
    if (type === "زار العقار") {
      const openV = data.viewings.filter((v) => v.clientId === clientId && ["مجدولة", "مؤجلة"].includes(v.status)).sort((a, b) => a.at.localeCompare(b.at));
      const v = openV.find((x) => props[0] && x.propertyId === props[0]) || openV.find((x) => reqId && x.requestId === reqId) || (openV.length === 1 ? openV[0] : undefined);
      if (v) return openModal({ kind: "viewResult", viewingId: v.id });
      const offers = data.proposals.filter((p) => p.clientId === clientId && ["أُرسل", "بانتظار الرد", "مهتم", "تم تحديد معاينة"].includes(p.status) && (!reqId || p.requestId === reqId));
      const po = offers.find((p) => props[0] && p.propertyId === props[0]) || (offers.length === 1 ? offers[0] : undefined);
      if (po) { const id = await quickOfferVisit(data, po); if (id) return openModal({ kind: "viewResult", viewingId: id }); }
      const ints = (c?.interests || []).filter((x) => ["متابعة", "ممتاز"].includes(x.status));
      const xi = ints.find((x) => props[0] && x.propertyId === props[0]) || (ints.length === 1 && !offers.length ? ints[0] : undefined);
      if (xi && c) { const id = await quickInterestVisit(data, c, xi); if (id) return openModal({ kind: "viewResult", viewingId: id }); }
      if (openV.length > 1 || offers.length > 1 || ints.length > 1) return toast("اختر العقار اللي زاره من خانة «العقار» فوق");
    }
    const from = nowStamp();
    let nx: string | null = null;
    if (next === "date") {
      if (!date) return toast("اختر التاريخ");
      nx = date;
    } else if (next !== "none") nx = addDays(+next);
    // Sending a property that already went to this client: say so first (client 2026-11-10).
    if (["تم إرسال الموقع", "تم إرسال التفاصيل"].includes(type) &&
      !okToResend(data, clientId, [...props.map((pid) => ({ pid })), ...extras.filter((x) => x.title.trim()).map((x) => ({ title: x.title.trim() }))])) return;
    // Closing the client («ما يبي أي عقار» / «رقم خاطئ», client 2026-12-02): ask whether his open requests close too, so
    // they don't stay open in الطلبات. A property that didn't suit is «غير مناسب» on the offer instead and never gets here.
    const openReqs = ["صرف النظر", "رقم خاطئ"].includes(type) ? data.requests.filter((r) => r.clientId === clientId && OPEN_REQ(r)) : [];
    const cancelReqs = openReqs.length && window.confirm("العميل عنده " + (openReqs.length === 1 ? "طلب مفتوح" : openReqs.length + " طلبات مفتوحة") + " (" + openReqs.map((r) => (r.ref ? "طلب " + r.ref : "طلب")).join("، ") + ").\nتلغيها مع قفل العميل؟\n\n(«إلغاء» = يبقى الطلب مفتوح)") ? openReqs : [];
    try {
      const titles = [...props.map((id) => data.props.find((p) => p.id === id)?.title), ...extras.map((x) => x.title.trim())].filter(Boolean);
      const text = [note.trim(), titles.length > 1 ? "العقارات: " + titles.join("، ") : "", cancelReqs.length ? "أُلغي " + cancelReqs.map((r) => (r.ref ? "طلب " + r.ref : "طلبه")).join("، ") : ""].filter(Boolean).join(" — ");
      await applyUpdate(data, clientId, type, nx, text, props[0] || null, { reqId, noCall: picked && next === "none" });
      // Only the request's stage: the log entry above already says so (writing the client again would overwrite it).
      for (const r of cancelReqs) await write("requests", r.id, { status: "ملغي", updatedAt: nowStamp() }, "update");
      // His answer on the offers (no log of their own: the update above is the client's log entry).
      for (const p of waitingOffers) if (ops[p.id]) await setProposalStatus(data, p, ops[p.id], undefined, { log: false });
    } catch {
      return toast("تعذّر حفظ التحديث، حاول مرة ثانية");
    }
    // Location/details sent → the next step is the visit: open the booking straight away (client 2026-10-25).
    const openR = (reqId && data.requests.find((x) => x.id === reqId && OPEN_REQ(x))) || data.requests.find((x) => x.clientId === clientId && OPEN_REQ(x));
    // One place per property: with a request they are its offers; without one they go to الاهتمامات.
    const sendT = ["تم إرسال الموقع", "تم إرسال التفاصيل"].includes(type);
    // Properties count as «asked about / sent» only for these results; on a plain call the field is just a note.
    const aboutProps = sendT || ["استفسر", "سجّل اهتمام"].includes(type);
    const typed = extras.filter((x) => x.title.trim());
    try {
      if (openR) {
        if (sendT) {
          if (props.length) await recordSends(data, openR.id, props);
          for (const x of typed) await recordUnlisted(data, openR, x.title.trim(), x.details.trim() || null, "أُرسل");
          if (!props.length && typed.length) await advanceOnSend(openR);
        } else {
          // Asked about / interested (client 2026-11-10: this is where a client with a request gets an interest):
          // offers «مهتم» on the request with the check-back date, shown in الاهتمامات.
          await interestOnRequest(data, openR, [
            ...(aboutProps ? props : []).map((id) => ({ propertyId: id, title: data.props.find((p) => p.id === id)?.title || "عقار", unit: null, note: null })),
            ...typed.map((x) => ({ propertyId: null, title: x.title.trim(), unit: null, note: x.details.trim() || null })),
          ], nx);
        }
      } else if (c && !u?.status && ((aboutProps && props.length) || typed.length)) {
        // (Not when the result itself archives the client, e.g. «غير مهتم».)
        await addInterests(data, c, [
          ...(aboutProps ? props : []).map((id) => ({ propertyId: id, title: data.props.find((p) => p.id === id)?.title || "عقار", unit: null, note: null })),
          ...typed.map((x) => ({ propertyId: null, title: x.title.trim(), unit: null, note: x.details.trim() || null })),
        ], nx || addDays(3), { log: false });
      }
      if (noFollow && followable) await skipNewFollows(clientId, from, data.uid);
      else if (followable) askFollow(clientId, from);
    } catch {
      toast("سُجّل التحديث، لكن تعذّر حفظ العقارات — جرّب مرة ثانية");
    }
    if (["تم إرسال الموقع", "تم إرسال التفاصيل"].includes(type) && openR) {
      toast("سُجّل الإرسال — حدّد موعد الزيارة، أو أغلق النافذة إن لم يُتفق بعد");
      return openModal({ kind: "visit", reqId: openR.id, propertyId: props[0] || undefined, propertyTitle: props[0] ? undefined : typed[0]?.title.trim() || undefined });
    }
    toast("تم — " + (nx ? "الاتصال القادم " + relDay(nx) + " (" + nx + ")" : "بدون موعد اتصال"));
    closeModal();
  }
  return (
    <ModalFrame title={"تحديث: " + c.name} onClose={closeModal} width={560}
      footer={<div className="flex gap-2"><button type="button" className="crm-btn primary" disabled={busy} onClick={save}>{busy ? "جارٍ الحفظ…" : "حفظ التحديث"}</button><button type="button" className="crm-btn" onClick={closeModal}>إلغاء</button></div>}>
      <div className="crm-sec !mt-0 mb-2">نتيجة التواصل</div>
      {/* «أبدى اهتمامه» is not offered for a client with a request (client 2026-11-11): use «استفسر» or a send. */}
      <RadioChips options={UPD.filter((x) => (!DEAL_UPD[x.k] || can(data, "recordDeals")) && !(hasReq && x.k === "سجّل اهتمام")).map((x) => [x.k, lbl(x.k)] as [string, string])} value={type} onChange={(v) => { setType(v); if (!picked) setNext(defNext(v)); }} />
      {/* The offers still waiting for his answer, right here (client 2026-12-02: «احس الموقع يصدع»): one tap each, saved
          with the update, so the call and his opinion on each property are recorded in one place. */}
      {waitingOffers.length > 0 && (
        <div className="mt-3 grid gap-2 rounded-xl border border-[var(--crm-line)] bg-[var(--crm-surface-2)] p-3">
          <b className="text-[14px]">رأيه في العقارات المرسلة</b>
          {waitingOffers.map((p) => {
            const t = (data.props.find((x) => x.id === p.propertyId)?.title || p.propertyTitle || "عقار") + (p.unit ? " — " + p.unit : "");
            return (
              <div key={p.id} className="grid gap-1">
                <span className="text-[13.5px]">🏠 {t}</span>
                <RadioChips options={[["", "ما قرر"], ["مهتم", "مهتم"], ["غير مناسب", "غير مناسب"]]} value={ops[p.id] || ""} onChange={(v) => setOps((o) => ({ ...o, [p.id]: v }))} />
              </div>
            );
          })}
        </div>
      )}
      <div className="mt-3 grid gap-3">
        <Field label="العقارات (اختياري)" hint="تقدر تختار أكثر من عقار.">
          <PropPicker props={data.props} value="" exclude={props} blank="+ أضف عقار"
            onChange={(v) => v && setProps((xs) => (xs.includes(v) ? xs : [...xs, v]))} />
          {props.length > 0 && (
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {props.map((id) => <button key={id} type="button" className="crm-btn sm" title="إزالة" onClick={() => setProps((xs) => xs.filter((x) => x !== id))}>{data.props.find((p) => p.id === id)?.title || "عقار"} ✕</button>)}
            </div>
          )}
        </Field>
        {extras.map((x, i) => (
          <div key={i} className="grid gap-2 rounded-xl border border-[var(--crm-line)] p-2.5">
            <div className="flex items-center justify-between text-[13px]"><b>عقار غير مضاف في النظام</b><button type="button" className="crm-btn ghost sm" onClick={() => setExtras((xs) => xs.filter((_, n) => n !== i))}>إزالة</button></div>
            <input value={x.title} placeholder="اسم العقار أو وصفه، مثال: فيلا حي الملقا" aria-label="اسم العقار" onChange={(e) => setExtras((xs) => xs.map((y, n) => (n === i ? { ...y, title: e.target.value } : y)))} />
            <input value={x.details} placeholder="تفاصيل بسيطة: السعر، المساحة" aria-label="تفاصيل العقار" onChange={(e) => setExtras((xs) => xs.map((y, n) => (n === i ? { ...y, details: e.target.value } : y)))} />
          </div>
        ))}
        <button type="button" className="crm-btn sm justify-self-start" onClick={() => setExtras((xs) => [...xs, { title: "", details: "" }])}>+ عقار غير مضاف في النظام</button>
        <Field label="ملاحظة"><textarea rows={2} value={note} placeholder="مثال: أعجبته الفيلا ويرغب في زيارتها مع زوجته" onChange={(e) => setNote(e.target.value)} /></Field>
      </div>
      {(
        <>
          <div className="crm-sec mb-2">الاتصال القادم</div>
          {/* «بدون موعد» only while nothing was sent (or the result closes the client). */}
          {(() => { const noneOk = noDateOk(type) || !!u?.status; const v0 = !noneOk && next === "none" ? "3" : next; return (
            <>
              <RadioChips options={[["1", "غداً"], ["3", "بعد 3 أيام"], ["7", "بعد أسبوع"], ["date", "تاريخ محدد"], ...(noneOk ? [["none", "بدون موعد"] as [string, string]] : [])]} value={v0} onChange={(v) => { setNext(v); setPicked(true); }} />
              {!noneOk && <p className="crm-hint mt-1">انرسل له عرض — لازم تحدد موعد متابعة.</p>}
            </>
          ); })()}
          {next === "date" && <input type="date" className="mt-2" min={today()} value={date} onChange={(e) => setDate(e.target.value)} />}
        </>
      )}
      {followable && <NoFollowCheck value={noFollow} onChange={setNoFollow} />}
      {u?.status && !DEAL_UPD[type] && <p className="crm-hint mt-2">ستتغير حالة العميل إلى: {u.status}</p>}
      {DEAL_UPD[type] && <p className="crm-hint mt-2">عند الحفظ يُفتح نموذج {type === "دفع عربون" ? "العربون" : "البيع"} لتسجيل المبلغ والعقار والوحدة.</p>}
    </ModalFrame>
  );
}

/* ---------- visit appointment ---------- */
function VisitModal({ reqId, propertyId, propertyTitle, viewingId }: { reqId: string; propertyId?: string; propertyTitle?: string; viewingId?: string }) {
  const { data, closeModal, toast } = useCrm();
  const r = data.requests.find((x) => x.id === reqId);
  const c = r && clientById(data, r.clientId);
  // Postponing an existing viewing (trial 2026-10-22) or booking a new one.
  const v = viewingId ? data.viewings.find((x) => x.id === viewingId) : undefined;
  const ms = useMemo(() => (r ? data.props.filter((p) => match(r, p)) : []), [data.props, r]);
  // Properties not in the system on this request (its offers), chosen by name — «t:<name>» in the list (client 2026-11-10).
  const unlisted = useMemo(() => [...new Set([propertyTitle || "", ...data.proposals.filter((x) => x.requestId === reqId && !x.propertyId).map((x) => (x.propertyTitle || "").trim())].filter(Boolean))], [data.proposals, reqId, propertyTitle]);
  const sentProp = r?.sent?.length ? r.sent[r.sent.length - 1] : "";
  const [at, setAt] = useState(v?.at || c?.visitAt || "");
  const [pid, setPid] = useState(propertyTitle ? "t:" + propertyTitle : v?.propertyId || propertyId || c?.visitProperty || sentProp || ms[0]?.id || "");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  if (!r || !c) return null;
  return (
    <ModalFrame title={(v ? "تأجيل الزيارة: " : "موعد زيارة: ") + c.name} onClose={closeModal} width={480}
      footer={
        <>
          <div className="flex gap-2">
            <button type="button" className="crm-btn primary" disabled={saving} onClick={async () => {
              if (!at) return toast("حدد التاريخ والوقت");
              if (saving) return;
              setSaving(true);
              if (v) await postponeViewing(data, v, at, note.trim());
              else if (pid.startsWith("t:")) await scheduleViewing(data, r.id, at, null, note.trim(), pid.slice(2));
              else await scheduleViewing(data, r.id, at, pid || null, note.trim());
              toast((v ? "أُجّلت الزيارة إلى " : "تم حفظ موعد الزيارة ") + fmtVisit(at));
              closeModal();
            }}>{v ? "حفظ الموعد الجديد" : "حفظ الموعد"}</button>
            <button type="button" className="crm-btn" onClick={closeModal}>إلغاء</button>
          </div>
          {v && (
            <button type="button" className="crm-btn danger" onClick={async () => { await cancelViewing(data, v, note.trim()); toast("أُلغيت الزيارة"); closeModal(); }}>إلغاء الزيارة</button>
          )}
        </>
      }>
      <div className="grid gap-3">
        <Field label="التاريخ والوقت"><input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} /></Field>
        {!v && (
          <Field label="العقار">
            <PropPicker props={data.props} value={pid} onChange={setPid}
              extra={unlisted.map((t) => ["t:" + t, t + " (غير مضاف)"] as [string, string])}
              mark={(id) => (ms.some((p) => p.id === id) ? " ✓" : "")} />
          </Field>
        )}
        <Field label={v ? "سبب التأجيل أو الإلغاء (اختياري)" : "ملاحظة (اختياري)"}><input value={note} placeholder={v ? "مثال: العميل مسافر" : "مثال: سيحضر مع زوجته"} onChange={(e) => setNote(e.target.value)} /></Field>
      </div>
      <p className="crm-hint mt-2">تُحفظ في سجل الزيارات، وقبل الموعد بيوم تظهر في لوحتك لتأكيدها مع العميل.</p>
    </ModalFrame>
  );
}

/* ---------- visit on an interest (client without a request; client 2026-11-10) ---------- */
function InterestVisitModal({ clientId, interestId, viewingId }: { clientId: string; interestId: string; viewingId?: string }) {
  const { data, closeModal, toast } = useCrm();
  const c = clientById(data, clientId);
  const x = c?.interests?.find((i) => i.id === interestId);
  const v = viewingId ? data.viewings.find((w) => w.id === viewingId) : undefined;
  const [at, setAt] = useState(v?.at || "");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  if (!c || !x) return null;
  const title = propById(data, x.propertyId)?.title || x.propertyTitle;
  return (
    <ModalFrame title={(v ? "تأجيل الزيارة: " : "موعد زيارة: ") + c.name} onClose={closeModal} width={480}
      footer={
        <>
          <div className="flex gap-2">
            <button type="button" className="crm-btn primary" disabled={saving} onClick={async () => {
              if (!at) return toast("حدد التاريخ والوقت");
              if (saving) return;
              setSaving(true);
              try {
                if (v) await postponeViewing(data, v, at, note.trim());
                else await scheduleInterestViewing(data, c, x, at, note.trim());
                toast((v ? "أُجّلت الزيارة إلى " : "تم حفظ موعد الزيارة ") + fmtVisit(at));
                closeModal();
              } finally { setSaving(false); }
            }}>{v ? "حفظ الموعد الجديد" : "حفظ الموعد"}</button>
            <button type="button" className="crm-btn" onClick={closeModal}>إلغاء</button>
          </div>
          {v && <button type="button" className="crm-btn danger" onClick={async () => { await cancelViewing(data, v, note.trim()); toast("أُلغيت الزيارة"); closeModal(); }}>إلغاء الزيارة</button>}
        </>
      }>
      <div className="grid gap-3">
        <Field label="العقار"><input value={title + (x.propertyId ? "" : " (غير مضاف)")} disabled aria-label="العقار" /></Field>
        <Field label="التاريخ والوقت"><input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} /></Field>
        <Field label={v ? "سبب التأجيل أو الإلغاء (اختياري)" : "ملاحظة (اختياري)"}><input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      </div>
      <p className="crm-hint mt-2">تظهر في «الزيارات»، وقبلها بيوم يذكّرك النظام تأكدها. إذا زار بدون موعد، استخدم «تمت الزيارة (بدون موعد)» من قائمة ⋮.</p>
    </ModalFrame>
  );
}

/* ---------- viewing result (trial 2026-10-22) ---------- */
function ViewResultModal({ viewingId }: { viewingId: string }) {
  const { data, closeModal, toast, openModal } = useCrm();
  const v = data.viewings.find((x) => x.id === viewingId);
  const [res, setRes] = useState<"interested" | "unsuitable" | "thinking" | "">("");
  const [fb, setFb] = useState("");
  const [next, setNext] = useState("1");
  const [day, setDay] = useState("");
  if (!v) return null;
  const c = clientById(data, v.clientId), p = propById(data, v.propertyId);
  return (
    <ModalFrame title={"نتيجة الزيارة: " + (c?.name || "")} onClose={closeModal} width={520}
      footer={<div className="flex gap-2">
        <button type="button" className="crm-btn primary" onClick={async () => {
          if (!res) return toast("اختر رأي العميل");
          if (next === "date" && !day) return toast("اختر تاريخ المتابعة");
          await viewingResult(data, v, res, fb.trim(), next === "none" && (res === "unsuitable" || !mustCall(data, v.clientId)) ? null : next === "date" ? day : next === "none" ? addDays(3) : addDays(+next));
          if (!v.requestId) {
            toast(res === "unsuitable" ? "سُجّل الانطباع وانقفل الاهتمام" : "سُجّل الانطباع في اهتمامه");
            // Suitable after visiting an interest: the next step is a request, so offer it (client 2026-11-10).
            if (res === "interested" && v.interestId && window.confirm("العميل مناسب له العقار — تحوّله طلب الحين؟"))
              return openModal({ kind: "request", preset: {
                clientId: v.clientId, assignee: c?.assignee || data.uid, _clientName: c?.name, _interestId: v.interestId,
                purpose: p?.purpose || undefined, propTypes: p?.type ? [p.type] : undefined, districts: p?.district || undefined, budget: p?.price ?? undefined,
                requirements: "زار وأعجبه: " + (p?.title || v.propertyTitle || "العقار") + (fb.trim() ? " — " + fb.trim() : ""),
              } });
            return closeModal();
          }
          toast(res === "interested" ? "سُجّل الانطباع — غيّر مرحلة الطلب بنفسك إذا لزم" : res === "unsuitable" ? "سُجّل الانطباع — غيّر مرحلة الطلب بنفسك إذا لزم" : "سُجّلت النتيجة وموعد المتابعة");
          closeModal();
        }}>حفظ</button>
        <button type="button" className="crm-btn" onClick={closeModal}>إلغاء</button>
      </div>}>
      <p className="m-0 mb-2 text-[13.5px]">{p?.title || v.propertyTitle || "—"} · {fmtVisit(v.at)}</p>
      <div className="crm-sec !mt-0 mb-2">انطباع العميل بعد الزيارة</div>
      <RadioChips options={[["interested", "مناسب — نكمل معه"], ["thinking", "يفكر — متابعة لاحقاً"], ["unsuitable", "غير مناسب"]]} value={res} onChange={(x) => setRes(x as typeof res)} />
      <Field label="ملاحظات العميل"><textarea rows={2} value={fb} placeholder="مثال: أعجبته المساحة لكن السعر مرتفع" onChange={(e) => setFb(e.target.value)} /></Field>
      <div className="crm-sec mb-2">متابعة بعد الزيارة</div>
      {/* After a visit the client was sent something: a follow-up date is required unless the property was unsuitable. */}
      {(() => { const noneOk = res === "unsuitable" || !mustCall(data, v.clientId); return (
        <RadioChips options={[["1", "غداً"], ["3", "بعد 3 أيام"], ["7", "بعد أسبوع"], ["date", "تاريخ محدد"], ...(noneOk ? [["none", "بدون موعد"] as [string, string]] : [])]} value={!noneOk && next === "none" ? "3" : next} onChange={setNext} />
      ); })()}
      {next === "date" && <input type="date" className="mt-2" min={today()} value={day} onChange={(e) => setDay(e.target.value)} />}
    </ModalFrame>
  );
}

/* ---------- deposit / sale ---------- */
function CloseModal({ reqId, to }: { reqId: string; to: string }) {
  const { data, closeModal, toast } = useCrm();
  const router = useRouter();
  // A new deposit goes straight to its receipt (سند قبض) unless unticked.
  const [withReceipt, setWithReceipt] = useState(true);
  const r = data.requests.find((x) => x.id === reqId);
  const c = r && clientById(data, r.clientId);
  const order = useMemo(() => {
    if (!r) return [];
    const ms = matchesForReq(data, r).map((x) => x.p);
    const sentP = (r.sent || []).map((id) => propById(data, id)).filter(Boolean);
    return [...new Set([propById(data, r.propertyId), ...sentP, ...ms, ...data.props].filter(Boolean))] as typeof data.props;
  }, [data, r]);
  const [pid, setPid] = useState(r?.propertyId || order[0]?.id || "");
  const [unit, setUnit] = useState(r?.unit || "");
  const [price, setPrice] = useState(String(r?.price ?? (r?.propertyId ? "" : order[0]?.price ?? "")));
  const [pct, setPct] = useState(String(r?.commissionPct ?? 2.5));
  const sale = to === "تم البيع";
  const [extra, setExtra] = useState(sale ? (r?.closedAt ? localDay(r.closedAt) : today()) : String(r?.deposit ?? ""));
  const [depDay, setDepDay] = useState(r?.depositAt ? localDay(r.depositAt) : today());
  if (!r) return null;
  const p = propById(data, pid);
  const us = p ? unitsOf(p) : [];
  const commPreview = comm({ price: num(price), commissionPct: num(pct) ?? 2.5 });
  return (
    <ModalFrame title={(to === "تم البيع" ? "تم البيع" : "عربون") + ": " + (c?.name || "")} onClose={closeModal} width={520}
      footer={<div className="flex gap-2">
        <button type="button" className="crm-btn primary" onClick={async () => {
          const pr = num(price);
          if (!pid || !pr) return toast("يرجى اختيار العقار وإدخال قيمة البيع");
          if (!can(data, "recordDeals")) return toast("لا تملك صلاحية تسجيل العربون أو البيع");
          if (us.length && !unit) return toast("يرجى اختيار الوحدة");
          // Never let two open deals hold the same property/unit.
          const taken = data.requests.find((x) => x.id !== r.id && SOLD_ST.includes(x.status) && x.propertyId === pid && (x.unit || "") === (unit || ""));
          if (taken) return toast("هذا العقار " + (taken.status === "تم البيع" ? "مباع" : "محجوز") + " للعميل " + (clientById(data, taken.clientId)?.name || "") + " — يرجى إلغاء عربونه أولاً أو اختيار عقار آخر");
          if (!sale && !num(extra)) return toast("يرجى إدخال مبلغ العربون");
          await saveClose(data, r.id, to, { propertyId: pid, unit: unit || null, price: pr, pct: num(pct) ?? 2.5, extra, depositDay: sale ? null : depDay });
          toast(to === "تم البيع" ? "مبروك! تم تسجيل البيع" : "تم تسجيل العربون");
          closeModal();
          if (!sale && withReceipt) router.push("/admin/receipt/" + r.id);
        }}>حفظ</button>
        {to !== "تم البيع" && (
          <label className="flex items-center gap-1.5 text-[13px]">
            <input type="checkbox" className="h-4 w-4 accent-[var(--crm-gold)]" checked={withReceipt} onChange={(e) => setWithReceipt(e.target.checked)} />
            إصدار سند قبض بعد الحفظ
          </label>
        )}
        <button type="button" className="crm-btn" onClick={closeModal}>إلغاء</button>
      </div>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="العقار" full>
          <Select value={pid} onChange={(v) => { setPid(v); setUnit(""); const np = propById(data, v); if (np && !unitsOf(np).length && np.price && !price) setPrice(String(np.price)); }}
            options={order.map((x) => [x.id, x.title + (!unitsOf(x).length && x.status && x.status !== "متاح" && x.id !== r.propertyId ? " — " + x.status : "")] as [string, string])} />
        </Field>
        <Field label="الوحدة (للمشاريع)">
          <select value={unit} onChange={(e) => { setUnit(e.target.value); const u = us.find((x) => x.name === e.target.value); if (u?.price) setPrice(String(u.price)); }}>
            <option value="">{us.length ? "يرجى اختيار الوحدة" : "لا توجد وحدات"}</option>
            {us.map((u) => <option key={u.name} value={u.name}>{u.name} — {u.status || "متاح"}</option>)}
          </select>
        </Field>
        <Field label="قيمة البيع (ريال)"><input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} /></Field>
        <Field label="السعي %"><input inputMode="decimal" value={pct} onChange={(e) => setPct(e.target.value)} /></Field>
        {sale ? (
          <Field label="تاريخ الإفراغ"><input type="date" value={extra} onChange={(e) => setExtra(e.target.value)} /></Field>
        ) : (
          <>
            <Field label="مبلغ العربون (ريال)"><input inputMode="decimal" value={extra} placeholder="مثال: 50000" onChange={(e) => setExtra(e.target.value)} /></Field>
            <Field label="تاريخ العربون"><input type="date" max={today()} value={depDay} onChange={(e) => setDepDay(e.target.value || today())} /></Field>
          </>
        )}
      </div>
      {num(price) ? (
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 rounded-lg bg-[var(--crm-surface-2)] px-3 py-2 text-[13px]">
          <span>قيمة البيع <b className="num">{moneyFull(num(price))}</b></span>
          <span>السعي <b className="num text-[var(--crm-gold-ink)]">{moneyFull(commPreview)}</b></span>
          {!sale && num(extra) ? <span>العربون <b className="num">{moneyFull(num(extra))}</b></span> : null}
        </div>
      ) : null}
      <p className="crm-hint mt-2">{sale ? 'تتحول حالة الوحدة أو العقار إلى "مباع"، ويُحتسب السعي في المبيعات وعمولة الموظف.' : 'تتحول حالة الوحدة أو العقار إلى "محجوز"، ويظهر العربون في ملف العميل والمبيعات وملخص اليوم.'}</p>
    </ModalFrame>
  );
}

function CancelModal({ reqId, to }: { reqId: string; to?: string }) {
  const { data, closeModal, toast } = useCrm();
  const r = data.requests.find((x) => x.id === reqId);
  const [note, setNote] = useState("");
  if (!r) return null;
  const c = clientById(data, r.clientId),
    p = propById(data, r.propertyId);
  const what = r.status === "تم البيع" ? "البيع" : "العربون";
  const dest = to || "تفاوض";
  return (
    <ModalFrame title={"إلغاء " + what + ": " + (c?.name || "")} onClose={closeModal} width={460}
      footer={<div className="flex gap-2">
        <button type="button" className="crm-btn danger" onClick={async () => { await cancelSale(data, r.id, dest, note.trim()); toast("تم الإلغاء، وعاد العقار متاحاً"); closeModal(); }}>إلغاء {what}</button>
        <button type="button" className="crm-btn" onClick={closeModal}>رجوع</button>
      </div>}>
      <p>
        {p && <>يعود العقار <b>{p.title}{r.unit ? " — " + r.unit : ""}</b> إلى حالة <b>متاح</b>، و</>}
        يعود الطلب إلى مرحلة <b>{dest}</b>، ويُستبعد من المبيعات والعمولات.
      </p>
      <Field label="السبب (اختياري)"><input value={note} placeholder="مثال: تراجع العميل" onChange={(e) => setNote(e.target.value)} /></Field>
    </ModalFrame>
  );
}

/* ---------- which offers were sent (manual «تم إرسال عروض») ---------- */
function OffersSentModal({ reqId }: { reqId: string }) {
  const { data, closeModal, toast } = useCrm();
  const r = data.requests.find((x) => x.id === reqId);
  const [q, setQ] = useState("");
  const [pick, setPick] = useState<string[]>([]);
  // Properties not in the system, same block as «تحديث» (client 2026-11-18).
  const [extras, setExtras] = useState<{ title: string; details: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [noFollow, setNoFollow] = useState(false);
  const matched = useMemo(() => (r ? matchesForReq(data, r).map((x) => x.p.id) : []), [data, r]);
  if (!r) return null;
  const c = clientById(data, r.clientId);
  const s = q.trim().replace(/^#/, "");
  const avail = data.props.filter((p) => (p.status || "متاح") !== "مباع");
  const all = [...avail.filter((p) => matched.includes(p.id)), ...avail.filter((p) => !matched.includes(p.id))];
  const list = !s ? all : /^[0-9]+$/.test(s) ? all.filter((p) => p.ref === Number(s)) : all.filter((p) => [p.title, p.district, p.type].filter(Boolean).join(" ").includes(s));
  const done = new Set(r.sent || []);
  return (
    <ModalFrame title={"عروض أُرسلت إلى " + (c?.name || "")} onClose={closeModal} width={520}
      footer={<div className="flex gap-2">
        <button type="button" className="crm-btn primary" disabled={busy} onClick={async () => {
          setBusy(true);
          try {
            const typed = extras.filter((x) => x.title.trim());
            const from = nowStamp();
            for (const id of pick) await reqSent(data, r.id, id);
            for (const x of typed) await recordUnlisted(data, r, x.title.trim(), x.details.trim() || null, "أُرسل");
            if (!pick.length && typed.length && r.clientId) {
              // Only unlisted properties: log the send and set the call in 3 days, as a listed one does (client 2026-11-30:
              // «ارسلت له عرض ولا انكتب… ما تحدد له موعد متابعة»). advanceOnSend does not rewrite the client, so the log stays.
              await advanceOnSend(r);
              await applyUpdate(data, r.clientId, "تم إرسال التفاصيل", c?.noCall ? null : addDays(3), "أُرسل «" + typed.map((x) => x.title.trim()).join("»، «") + "»", null, { call: false, reqId: r.id });
            } else if (!pick.length && ["جديد", "جاري البحث"].includes(r.status || "جديد")) await setReqStage(r.id, "أرسلنا خيارات", data);
            if (noFollow && r.clientId) await skipNewFollows(r.clientId, from, data.uid);
            else askFollow(r.clientId, from);
            const n = pick.length + typed.length;
            toast(["جديد", "جاري البحث"].includes(r.status || "جديد") ? "انتقل الطلب إلى: تم إرسال عروض" + (n ? " (" + n + " عرض)" : "") : n ? "سُجّل " + n + " عرض مرسل" : "ما اخترت عقار");
            closeModal();
          } catch { toast("تعذّر الحفظ، يرجى المحاولة مجدداً"); setBusy(false); }
        }}>حفظ</button>
        <button type="button" className="crm-btn" onClick={closeModal}>رجوع</button>
      </div>}>
      <p className="crm-hint m-0">اختر العقارات اللي أرسلتها للعميل (يُسجَّل كل واحد كعرض). إذا ما كان مناسباً رجّع الطلب إلى «جاري البحث».</p>
      <input placeholder="ابحث بالاسم أو الحي أو رقم العقار…" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="grid max-h-[46vh] gap-1 overflow-y-auto">
        {list.map((p) => (
          <label key={p.id} className="flex items-center gap-2 rounded-lg border border-[var(--crm-line)] p-2 text-[13.5px]">
            <input type="checkbox" checked={pick.includes(p.id)} onChange={(e) => setPick(e.target.checked ? [...pick, p.id] : pick.filter((x) => x !== p.id))} />
            <span className="min-w-0 flex-1 truncate">{p.ref ? "#" + p.ref + " " : ""}{p.title}{p.district ? " · " + p.district : ""}</span>
            {matched.includes(p.id) && <span className="text-[11px] text-[#008069]">مطابق</span>}
            {done.has(p.id) && <span className="text-[11px] text-[var(--crm-ink-3)]">أُرسل سابقاً</span>}
          </label>
        ))}
        {!list.length && <p className="m-0 py-4 text-center text-[var(--crm-ink-3)]">لا توجد عقارات.</p>}
      </div>
      {extras.map((x, i) => (
        <div key={i} className="grid gap-2 rounded-xl border border-[var(--crm-line)] p-2.5">
          <div className="flex items-center justify-between text-[13px]"><b>عقار غير مضاف في النظام</b><button type="button" className="crm-btn ghost sm" onClick={() => setExtras((xs) => xs.filter((_, n) => n !== i))}>إزالة</button></div>
          <input value={x.title} placeholder="اسم العقار أو وصفه، مثال: فيلا حي الملقا" aria-label="اسم العقار" onChange={(e) => setExtras((xs) => xs.map((y, n) => (n === i ? { ...y, title: e.target.value } : y)))} />
          <input value={x.details} placeholder="تفاصيل بسيطة: السعر، المساحة" aria-label="تفاصيل العقار" onChange={(e) => setExtras((xs) => xs.map((y, n) => (n === i ? { ...y, details: e.target.value } : y)))} />
        </div>
      ))}
      <button type="button" className="crm-btn sm justify-self-start" onClick={() => setExtras((xs) => [...xs, { title: "", details: "" }])}>+ عقار غير مضاف في النظام</button>
      <NoFollowCheck value={noFollow} onChange={setNoFollow} />
    </ModalFrame>
  );
}

/* ---------- transfer a request ---------- */
function TransferModal({ reqId }: { reqId: string }) {
  const { data, closeModal, toast } = useCrm();
  const r = data.requests.find((x) => x.id === reqId);
  const [to, setTo] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  if (!r) return null;
  const c = clientById(data, r.clientId);
  const cur = r.assignee || c?.assignee || null;
  const others = (c ? data.requests.filter((x) => x.clientId === c.id && x.id !== r.id && OPEN_REQ(x)) : []).length;
  return (
    <ModalFrame title={"تحويل طلب " + (c?.name || "")} onClose={closeModal} width={460}
      footer={<div className="flex gap-2">
        <button type="button" className="crm-btn primary" disabled={!to || busy} onClick={async () => {
          setBusy(true);
          try { await transferRequest(data, r, to, note.trim()); toast("تم تحويل الطلب إلى " + nameOf(data, to)); closeModal(); }
          catch { toast("تعذّر التحويل، يرجى المحاولة مجدداً"); setBusy(false); }
        }}>تحويل</button>
        <button type="button" className="crm-btn" onClick={closeModal}>رجوع</button>
      </div>}>
      <p className="m-0">المسؤول الحالي: <b>{cur ? nameOf(data, cur) : "غير مسند"}</b></p>
      <Field label="حوّله إلى">
        <select value={to} onChange={(e) => setTo(e.target.value)}>
          <option value="">اختر الموظف</option>
          {members(data).filter((id) => id !== cur).map((id) => <option key={id} value={id}>{nameOf(data, id)}</option>)}
        </select>
      </Field>
      <Field label="السبب (اختياري)"><input value={note} placeholder="مثال: الموظف في إجازة" onChange={(e) => setNote(e.target.value)} /></Field>
      <p className="crm-hint m-0">ينتقل العميل معه{others ? " ومعه " + others + " طلب مفتوح آخر" : ""}، ويُسجَّل التحويل في ملف العميل، ويظهر للموظف الجديد كعميل جديد.</p>
    </ModalFrame>
  );
}

/* ---------- matching ---------- */
function ReqMatchesModal({ reqId }: { reqId: string }) {
  const { data, closeModal, toast, openModal } = useCrm();
  const [sendP, setSendP] = useState<Property | null>(null);
  const r = data.requests.find((x) => x.id === reqId);
  if (!r) return null;
  const c = clientById(data, r.clientId);
  const ms = matchesForReq(data, r);
  return (
    <ModalFrame title={"العقارات المناسبة لطلب " + (c?.name || "")} onClose={closeModal}>
      <div className="mb-2.5 flex flex-wrap gap-1.5"><DemandChips r={r} /></div>
      {ms.length ? (
        <div className="grid gap-2.5">
          {ms.map(({ p, m }) => {
            const wa = c?.phone ? waLink(c.phone, p.waMessage ? propMsg(p) : "السلام عليكم " + (c.name || "") + "،\n" + propSummary(p, m.units)) : null;
            return (
              <div key={p.id} className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl bg-[var(--crm-surface-2)] px-2.5 py-2">
                <div className="flex flex-wrap items-center gap-2.5">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {p.images?.[0] && <img className="h-[42px] w-14 rounded-md object-cover" src={p.images[0]} alt="" />}
                  <span className="num min-w-[42px] font-heading text-[var(--crm-gold-ink)]">{m.score}%</span>
                  <span><b>{p.title}</b>{m.unit && <span className="muted"> ({m.unit.name})</span>} · <span className="text-[var(--crm-gold-ink)]">{money(m.unit ? m.unit.price ?? p.price : p.price)}</span></span>
                  <span className="muted text-[12.5px]">{m.why.join(" · ")}</span>
                  <SentMarks c={c} p={p} />
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {c?.phone && <button type="button" className="crm-btn sm wa" onClick={() => { if (okToResend(data, c?.id, [{ pid: p.id }])) setSendP(p); }}>📤 إرسال للعميل</button>}
                  {wa && <a className="crm-btn sm" href={wa} target="_blank" rel="noopener" title="يفتح واتساب جوالك بالرسالة" onClick={(e) => { if (!okToResend(data, c?.id, [{ pid: p.id }])) { e.preventDefault(); return; } reqSent(data, r.id, p.id).then(() => { toast("تم التسجيل: إرسال " + p.title + " — حدّد موعد الزيارة"); openModal({ kind: "visit", reqId: r.id, propertyId: p.id }); }); }}>من جوالي</a>}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="crm-empty">لا يوجد عقار متاح يطابق هذا الطلب حالياً.</div>
      )}
      {sendP && c && <SendZipToClient p={sendP} client={c} reqId={r.id} onClose={() => setSendP(null)} onSent={() => openModal({ kind: "visit", reqId: r.id, propertyId: sendP.id })} />}
    </ModalFrame>
  );
}

function PropReqsModal({ propId }: { propId: string }) {
  const { data, closeModal, openModal, toast } = useCrm();
  const p = propById(data, propId);
  const [sendTo, setSendTo] = useState<{ c: Client; reqId: string } | null>(null);
  if (!p) return null;
  const rs = visibleRequests(data)
    .filter(OPEN_REQ)
    .map((r) => ({ r, m: match(r, p) }))
    .filter((x) => x.m)
    .sort((a, b) => b.m!.score - a.m!.score);
  return (
    <ModalFrame title={"عملاء يناسبهم " + p.title} onClose={closeModal}>
      {rs.length ? (
        <div className="grid gap-2.5">
          {rs.map(({ r, m }) => {
            const c = clientById(data, r.clientId);
            const wa = c?.phone ? waLink(c.phone, p.waMessage ? propMsg(p) : "السلام عليكم " + (c.name || "") + "،\n" + propSummary(p, m!.units)) : null;
            return (
              <div key={r.id} className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl bg-[var(--crm-surface-2)] px-2.5 py-2">
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="num min-w-[42px] font-heading text-[var(--crm-gold-ink)]">{m!.score}%</span>
                  <span><b className="link" onClick={() => openModal({ kind: "request", id: r.id })}>{c?.name || ""}</b> <PhoneTag phone={c?.phone} name={c?.name} /> <Pill tone={REQ_TONE[r.status || "جديد"]}>{r.status || "جديد"}</Pill></span>
                  <span className="muted text-[12.5px]">{m!.why.join(" · ")}</span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <SentMarks c={c} p={p} />
                  {c?.phone && <button type="button" className="crm-btn sm wa" onClick={() => { if (okToResend(data, c.id, [{ pid: p.id }])) setSendTo({ c, reqId: r.id }); }}>📤 إرسال للعميل</button>}
                  {wa && <a className="crm-btn sm" href={wa} target="_blank" rel="noopener" title="يفتح واتساب جوالك بالرسالة" onClick={(e) => { if (!okToResend(data, c?.id, [{ pid: p.id }])) { e.preventDefault(); return; } reqSent(data, r.id, p.id).then(() => { toast("تم التسجيل: إرسال " + p.title + " — حدّد موعد الزيارة"); openModal({ kind: "visit", reqId: r.id, propertyId: p.id }); }); }}>من جوالي</a>}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="crm-empty">لا توجد طلبات مفتوحة تناسب هذا العقار.</div>
      )}
      {sendTo && <SendZipToClient p={p} client={sendTo.c} reqId={sendTo.reqId} onClose={() => setSendTo(null)} onSent={() => openModal({ kind: "visit", reqId: sendTo.reqId, propertyId: p.id })} />}
    </ModalFrame>
  );
}

/* ---------- monthly goals ---------- */
function GoalModal({ uid, month }: { uid: string; month: string }) {
  const { data, closeModal, openModal, toast } = useCrm();
  const g = goalOf(data, uid, month);
  const prev = (() => { const d = new Date(month + "-15"); d.setMonth(d.getMonth() - 1); return d.toISOString().slice(0, 7); })();
  const pg = goalOf(data, uid, prev);
  const [v, setV] = useState<Record<string, string>>(() => Object.fromEntries(GOALK.map(([k]) => [k, g?.[k] != null ? String(g[k]) : ""])));
  const [note, setNote] = useState(g?.note || "");
  const [custom, setCustom] = useState<CustomGoal[]>(() => (g?.custom || []).map((x) => ({ ...x })));
  const setC = (i: number, patch: Partial<CustomGoal>) => setCustom(custom.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  async function save(all: boolean) {
    const clean = custom.filter((x) => x.title.trim()).map((x) => ({ id: x.id, title: x.title.trim(), target: x.target || null, done: x.done || 0, unit: (x.unit || "").trim() }));
    const body = { ...Object.fromEntries(GOALK.map(([k]) => [k, num(v[k])])), custom: clean };
    const ids = all ? members(data) : [uid];
    for (const id of ids) await write("goals", month + "_" + id, { uid: id, month, ...body, ...(id !== uid ? { custom: clean.map((x) => ({ ...x, done: 0 })) } : {}), note: note.trim(), updatedAt: nowStamp(), by: data.uid });
    toast(all ? "تم تحديد الأهداف لجميع أعضاء الفريق" : "تم حفظ أهداف " + nameOf(data, uid));
    closeModal();
  }
  return (
    <ModalFrame title={"أهداف " + monthName(month)} onClose={closeModal} width={620}
      footer={<div className="flex flex-wrap gap-2">
        <button type="button" className="crm-btn primary" onClick={() => save(false)}>حفظ</button>
        <button type="button" className="crm-btn" onClick={() => save(true)}>تطبيق الأهداف نفسها على الجميع</button>
        {pg && <button type="button" className="crm-btn ghost" onClick={() => { setV(Object.fromEntries(GOALK.map(([k]) => [k, pg[k] != null ? String(pg[k]) : ""]))); setNote(pg.note || ""); toast("تم نسخ أهداف الشهر الماضي، يرجى مراجعتها وحفظها"); }}>نسخ أهداف الشهر الماضي</button>}
      </div>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="الموظف" full>
          <Select value={uid} onChange={(x) => openModal({ kind: "goal", uid: x, month })} options={members(data).map((id) => [id, nameOf(data, id)] as [string, string])} />
        </Field>
        {GOALK.map(([k, l]) => (
          <Field key={k} label={l}><input inputMode="numeric" placeholder="—" value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} /></Field>
        ))}
        <Field label="ملاحظة للموظف (تظهر أعلى أهدافه)" full><input value={note} placeholder="مثال: التركيز على النرجس والملقا" onChange={(e) => setNote(e.target.value)} /></Field>
      </div>
      <div className="mt-3 grid gap-2 border-t border-[var(--crm-line)] pt-3">
        <b className="text-[14px]">أهداف إضافية (تكتبها أنت)</b>
        {custom.map((x, i) => (
          <div key={x.id} className="grid grid-cols-[minmax(0,1fr)_72px_72px_auto] items-center gap-1.5 max-sm:grid-cols-2">
            <input className="max-sm:col-span-2" placeholder="الهدف، مثال: زيارة 5 مشاريع جديدة" value={x.title} onChange={(e) => setC(i, { title: e.target.value })} />
            <input inputMode="numeric" placeholder="المطلوب" value={x.target ?? ""} onChange={(e) => setC(i, { target: num(e.target.value) })} />
            <input inputMode="numeric" placeholder="المنجز" value={x.done || ""} onChange={(e) => setC(i, { done: num(e.target.value) || 0 })} />
            <button type="button" className="crm-btn ghost sm" onClick={() => setCustom(custom.filter((_, j) => j !== i))}>حذف</button>
          </div>
        ))}
        <div><button type="button" className="crm-btn sm" onClick={() => setCustom([...custom, { id: Math.random().toString(36).slice(2, 8), title: "", target: null, done: 0 }])}>+ إضافة هدف</button></div>
        <span className="crm-hint">اكتب الهدف بكلماتك، وحدّد العدد المطلوب (أو اتركه فارغاً لهدف بدون رقم) وحدّث «المنجز» متى ما تقدّم الموظف.</span>
      </div>
      <p className="crm-hint mt-2">اترك الحقل فارغاً إذا لم ترغب في تحديد هدف له.</p>
    </ModalFrame>
  );
}

/* ---------- HR file ---------- */
function HrModal({ uid }: { uid: string }) {
  const { data, closeModal, toast } = useCrm();
  const x: Partial<HrFile> = data.hr.find((h) => h.id === uid) || {};
  const s = (k: keyof HrFile) => (x[k] == null ? "" : String(x[k]));
  const [f, setF] = useState<Record<string, string>>({
    jobTitle: s("jobTitle"), contractType: x.contractType || "دوام كامل", hireDate: s("hireDate"), contractEnd: s("contractEnd"),
    workStart: x.workStart || "09:00", workEnd: x.workEnd || "17:00", salary: s("salary"), housing: s("housing"), transport: s("transport"),
    otherAllow: s("otherAllow"), commissionPct: s("commissionPct"), iban: s("iban"), notes: s("notes"),
  });
  const [docs, setDocs] = useState(x.docs || []);
  const [dn, setDn] = useState({ name: "", url: "" });
  const set = (k: string, v: string) => setF({ ...f, [k]: v });
  async function save() {
    await write("hr", uid, {
      jobTitle: f.jobTitle.trim() || null, contractType: f.contractType || null, hireDate: f.hireDate || null, contractEnd: f.contractEnd || null,
      workStart: f.workStart || null, workEnd: f.workEnd || null, salary: num(f.salary), housing: num(f.housing), transport: num(f.transport),
      otherAllow: num(f.otherAllow), commissionPct: num(f.commissionPct), iban: f.iban.trim() || null, docs, notes: f.notes.trim() || null,
    });
    toast("تم الحفظ");
    closeModal();
  }
  return (
    <ModalFrame title={"ملف " + nameOf(data, uid)} onClose={closeModal}
      footer={<div className="flex gap-2"><button type="button" className="crm-btn primary" onClick={save}>حفظ</button><button type="button" className="crm-btn" onClick={closeModal}>إلغاء</button></div>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="crm-sec sm:col-span-2">الوظيفة</div>
        <Field label="المسمى الوظيفي"><input value={f.jobTitle} placeholder="مسوق عقاري" onChange={(e) => set("jobTitle", e.target.value)} /></Field>
        <Field label="نوع العقد"><Select value={f.contractType} onChange={(v) => set("contractType", v)} options={CONTRACT} /></Field>
        <Field label="تاريخ المباشرة"><input type="date" value={f.hireDate} onChange={(e) => set("hireDate", e.target.value)} /></Field>
        <Field label="تاريخ نهاية العقد"><input type="date" value={f.contractEnd} onChange={(e) => set("contractEnd", e.target.value)} /></Field>
        <Field label="بداية الدوام"><input type="time" value={f.workStart} onChange={(e) => set("workStart", e.target.value)} /></Field>
        <Field label="نهاية الدوام"><input type="time" value={f.workEnd} onChange={(e) => set("workEnd", e.target.value)} /></Field>
        <div className="crm-sec sm:col-span-2">الراتب والعمولة</div>
        <Field label="الراتب الأساسي"><input inputMode="decimal" value={f.salary} onChange={(e) => set("salary", e.target.value)} /></Field>
        <Field label="بدل السكن"><input inputMode="decimal" value={f.housing} onChange={(e) => set("housing", e.target.value)} /></Field>
        <Field label="بدل النقل"><input inputMode="decimal" value={f.transport} onChange={(e) => set("transport", e.target.value)} /></Field>
        <Field label="بدلات أخرى"><input inputMode="decimal" value={f.otherAllow} onChange={(e) => set("otherAllow", e.target.value)} /></Field>
        <Field label="نسبته من السعي %" hint="مثال: 20 تعني أنه يحصل على 20% من السعي الذي يحققه"><input inputMode="decimal" value={f.commissionPct} onChange={(e) => set("commissionPct", e.target.value)} /></Field>
        <Field label="الآيبان"><input dir="ltr" value={f.iban} placeholder="SA…" onChange={(e) => set("iban", e.target.value)} /></Field>
        <div className="crm-sec sm:col-span-2">المستندات</div>
        <div className="grid gap-1.5 sm:col-span-2">
          {docs.length ? docs.map((d, i) => (
            <div key={i} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--crm-line)] px-2.5 py-1.5 text-[13.5px]">
              <a href={d.url} target="_blank" rel="noopener" className="text-[var(--crm-gold-ink)] underline">{d.name || "مستند " + (i + 1)}</a>
              <button type="button" className="crm-btn ghost sm" onClick={() => setDocs(docs.filter((_, j) => j !== i))}>حذف</button>
            </div>
          )) : <span className="crm-hint">لا توجد مستندات.</span>}
          <div className="flex flex-wrap gap-2">
            <input className="crm-input flex-1" value={dn.name} placeholder="اسم المستند (عقد، هوية…)" onChange={(e) => setDn({ ...dn, name: e.target.value })} />
            <input className="crm-input flex-[2]" dir="ltr" value={dn.url} placeholder="https://… رابط الملف (Google Drive مثلاً)" onChange={(e) => setDn({ ...dn, url: e.target.value })} />
            <button type="button" className="crm-btn" onClick={() => { if (dn.url.trim()) { setDocs([...docs, { name: dn.name.trim(), url: dn.url.trim() }]); setDn({ name: "", url: "" }); } }}>+ إضافة</button>
          </div>
        </div>
        <Field label="ملاحظات" full><textarea rows={2} value={f.notes} onChange={(e) => set("notes", e.target.value)} /></Field>
      </div>
    </ModalFrame>
  );
}

/* ---------- attendance edit (admin) ---------- */
function AttEditModal({ uid, date }: { uid: string; date: string }) {
  const { data, closeModal, toast } = useCrm();
  const r = date ? (data.att[uid] || []).find((x) => x.id === date) : undefined;
  const t = (v: string | null | undefined) => (v ? clock(new Date(v)) : "");
  const [d, setD] = useState(date || today());
  const [i, setI] = useState(t(r?.in));
  const [o, setO] = useState(t(r?.out));
  return (
    <ModalFrame title={"حضور " + nameOf(data, uid)} onClose={closeModal} width={440}
      footer={
        <>
          <div className="flex gap-2">
            <button type="button" className="crm-btn primary" onClick={async () => {
              if (!d || !i) return toast("التاريخ ووقت الحضور مطلوبان");
              await saveAttendance(uid, d, i, o, data.uid);
              toast("تم الحفظ");
              closeModal();
            }}>حفظ</button>
            <button type="button" className="crm-btn" onClick={closeModal}>إلغاء</button>
          </div>
          {date && <ConfirmButton onConfirm={async () => { await deleteAttendance(uid, date); toast("تم الحذف"); closeModal(); }}>حذف اليوم</ConfirmButton>}
        </>
      }>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="التاريخ" full><input type="date" value={d} disabled={!!date} onChange={(e) => setD(e.target.value)} /></Field>
        <Field label="الحضور"><input type="time" value={i} onChange={(e) => setI(e.target.value)} /></Field>
        <Field label="الانصراف"><input type="time" value={o} onChange={(e) => setO(e.target.value)} /></Field>
      </div>
    </ModalFrame>
  );
}

