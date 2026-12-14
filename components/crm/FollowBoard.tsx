"use client";

/**
 * «متابعات اليوم» cards (client spec 2026-12-06): one card per action due — who, what to do, about which property or
 * request, when, and who is responsible — with the result of the contact recorded on the card itself. Each result is
 * saved in one transaction (lib/crm/follow-ops.ts); the card only changes when the saved data comes back from the
 * database, and nothing counts as done if the save failed or the form was closed.
 */
import { useRef, useState } from "react";
import { useCrm } from "@/lib/crm/store";
import { clientById, nameOf, OPEN_REQ, type CrmData } from "@/lib/crm/logic";
import type { Client } from "@/lib/crm/types";
import { addDays, relDay, today } from "@/lib/crm/util";
import { itemInterest, type FollowItem, type FollowKind, type NeedNext } from "@/lib/crm/followups";
import { altRequestPreset, FollowError, recordOutcome, type Outcome, type Runner } from "@/lib/crm/follow-ops";
import { fireRun } from "@/lib/crm/follow-run";
import { ContactIcons, PhoneTag, Pill } from "./ui";
import { TempPill } from "./bits";
import { interestMessage, offerMessage, staffMessage } from "./Interests";
import { hasVisited } from "@/lib/crm/auto-follow";

const KIND: Record<FollowKind, [string, "muted" | "warm" | "ok" | "hot" | "accent"]> = {
  offer: ["عرض مرسل", "accent"], interest: ["اهتمام", "warm"], viewConfirm: ["موعد معاينة", "ok"], viewResult: ["بعد المعاينة", "hot"], request: ["طلب", "muted"],
};
const FILTERS: [string, string, (k: FollowKind) => boolean][] = [
  ["all", "الكل", () => true],
  ["offer", "العروض", (k) => k === "offer"],
  ["interest", "الاهتمامات", (k) => k === "interest"],
  ["view", "المعاينات", (k) => k === "viewConfirm" || k === "viewResult"],
  ["request", "الطلبات", (k) => k === "request"],
];
const newOp = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
type Mode = Outcome["kind"] | null;

function waText(d: CrmData, c: Client, i: FollowItem) {
  const t = i.propertyTitle || "العقار";
  const x = itemInterest(d, i);
  if (i.kind === "offer") return offerMessage(d, c, [t], hasVisited(d, c, i.propertyId, i.propertyTitle));
  if (i.kind === "interest" && x) return interestMessage(d, c, [x]);
  if (i.kind === "viewConfirm") return staffMessage(d, c, "حبيت أأكد معك موعد معاينة " + t + (i.visitAt ? " (" + relDay(i.visitAt.slice(0, 10)) + " " + i.visitAt.slice(11, 16) + ")" : "") + ". نتشرف فيك، وإذا تحتاج تغيّر الموعد بلغنا.");
  if (i.kind === "viewResult") return staffMessage(d, c, "حبيت أتابع معك بعد زيارتك لـ" + t + "، وودنا نعرف انطباعك عنه: هل ناسبك ونكمل معك؟ أو حاب نشوف لك عقار آخر؟");
  return staffMessage(d, c, "حبيت أتابع معك بخصوص طلبك العقاري، وش آخر المستجدات عندك؟");
}

/** `runner`: the transaction runner (Firestore by default; the local demo page passes an in-memory one). */
export function FollowCards({ items, runner = fireRun }: { items: FollowItem[]; runner?: Runner }) {
  const [f, setF] = useState("all");
  const pred = FILTERS.find((x) => x[0] === f)![2];
  const shown = items.filter((i) => pred(i.kind));
  return (
    <>
      <div className="flex flex-wrap gap-1.5 border-b border-[var(--crm-line)] px-3.5 py-2" role="group" aria-label="نوع المتابعة">
        {FILTERS.map(([k, label, p]) => {
          const n = items.filter((i) => p(i.kind)).length;
          if (k !== "all" && !n) return null;
          return <button key={k} type="button" aria-pressed={f === k} className={"crm-btn sm" + (f === k ? " primary" : "")} onClick={() => setF(k)}>{label} <span className="num">{n}</span></button>;
        })}
      </div>
      {shown.map((i) => <FollowCard key={i.key} item={i} runner={runner} />)}
    </>
  );
}

function FollowCard({ item: i, runner }: { item: FollowItem; runner: Runner }) {
  const { data, openClient, openModal, toast } = useCrm();
  const c = clientById(data, i.clientId);
  const [mode, setMode] = useState<Mode>(null);
  const [at, setAt] = useState({ day: "", time: "" });
  const [day, setDay] = useState("");
  const [text, setText] = useState("");
  const [err, setErr] = useState("");
  const [saving, setSaving] = useState(false);
  // One id per opened form: a second click or a retry of the same save is not recorded twice.
  const op = useRef(newOp());
  const lock = useRef(false);
  if (!c) return null;
  const t = today();
  const r = i.requestId ? data.requests.find((x) => x.id === i.requestId) : undefined;
  const openReq = data.requests.find((x) => x.clientId === c.id && OPEN_REQ(x));

  const open = (m: Mode) => {
    if (saving) return;
    setMode(m === mode ? null : m);
    setErr(""); setText("");
    setAt({ day: "", time: "" });
    setDay(m === "noAnswer" ? addDays(1) : "");
    op.current = newOp();
  };

  async function save(o: Outcome) {
    if (lock.current) return; // a second click while the first is saving
    lock.current = true; setSaving(true); setErr("");
    try {
      const res = await recordOutcome(runner, data, i, o, op.current);
      toast(res === "dup" ? "محفوظة من قبل" : "تم الحفظ");
      setMode(null);
      op.current = newOp();
    } catch (e) {
      // Nothing was saved; the same id is kept so a retry can't save twice.
      setErr(e instanceof FollowError ? e.message : "تعذّر الحفظ — ما تسجّل شي، حاول مرة ثانية");
    } finally {
      lock.current = false; setSaving(false);
    }
  }

  // «ما ناسبه ويبي بديل» on an interest with no request for this need: the request form, filled with what we know.
  const altToRequest = () => {
    const x = itemInterest(data, i);
    if (!x) return;
    openModal({ kind: "request", preset: { ...altRequestPreset(data, c, x), _clientName: c.name, _interestId: x.id, _altReason: text.trim(), _opId: op.current } });
  };

  const late = i.overdue;
  const btn = (m: Mode, label: string, cls = "") => (
    <button type="button" className={"crm-btn sm " + cls + (mode === m ? " primary" : "")} disabled={saving} aria-expanded={mode === m} onClick={() => open(m)}>{label}</button>
  );
  const confirmBtn = (o: () => Outcome | null, label = "تأكيد الحفظ", cls = "primary") => (
    <button type="button" className={"crm-btn sm " + cls} disabled={saving} onClick={() => { const v = o(); if (v) save(v); }}>{saving ? "جارٍ الحفظ…" : label}</button>
  );

  return (
    <div className={"crm-row grid-cols-1 gap-2 " + (late ? "late" : "")} data-follow={i.key}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 cursor-pointer" onClick={() => openClient(c.id, i.requestId || undefined)}>
          <div className="flex flex-wrap items-center gap-1.5">
            <b className="font-heading">{c.name}</b><PhoneTag phone={c.phone} name={c.name} /><TempPill t={c.temp} />
            <Pill tone={KIND[i.kind][1]}>{KIND[i.kind][0]}</Pill>
          </div>
          <div className="mt-0.5 text-[13.5px]"><b>👉 {i.action}</b></div>
          <div className="text-[13px] text-[var(--crm-ink-2)]">
            {i.propertyTitle ? "🏠 " + i.propertyTitle : ""}{i.propertyTitle && r ? " · " : ""}{r ? "طلب" + (r.ref ? " " + r.ref : "") : ""}
          </div>
          <div className="text-xs text-[var(--crm-ink-3)]">
            الموعد: <span className={late ? "font-semibold text-[var(--crm-danger)]" : i.due === t ? "font-semibold text-[var(--crm-ink)]" : ""}>{relDay(i.due)}</span>
            {i.visitAt && <> · المعاينة: <b>{relDay(i.visitAt.slice(0, 10))} {i.visitAt.slice(11, 16)}</b></>}
            {" · "}المسؤول: {nameOf(data, i.assignee)}
          </div>
          {i.tasks.map((x) => <div key={x.id} className="mt-0.5 text-xs"><Pill tone="muted">📌 مهمة</Pill> {x.title}{x.due ? " · " + relDay(x.due) : ""}</div>)}
        </div>
        <ContactIcons phone={c.phone} text={waText(data, c, i)} />
      </div>

      {/* The result of the contact, recorded right here. */}
      <div className="flex flex-wrap gap-1.5">
        {(i.kind === "offer" || i.kind === "interest") && <>{btn("book", "✓ ناسبه العقار")}{btn("alt", "ما ناسبه ويبي بديل")}</>}
        {i.kind === "viewConfirm" && <button type="button" className="crm-btn sm primary" disabled={saving} onClick={() => { op.current = newOp(); save({ kind: "confirm" }); }}>✓ أكّد الموعد</button>}
        {i.kind === "viewConfirm" && i.viewingId && !i.viewingId.startsWith("legacy:") && (
          <button type="button" className="crm-btn sm" disabled={saving} onClick={() => i.requestId
            ? openModal({ kind: "visit", reqId: i.requestId, viewingId: i.viewingId })
            : i.interestId && openModal({ kind: "interestVisit", clientId: c.id, interestId: i.interestId, viewingId: i.viewingId })}>تأجيل / إلغاء الموعد</button>
        )}
        {i.kind === "viewResult" && (
          <button type="button" className="crm-btn sm primary" onClick={() => i.viewingId && !i.viewingId.startsWith("legacy:")
            ? openModal({ kind: "viewResult", viewingId: i.viewingId })
            : openModal({ kind: "update", clientId: c.id, type: "زار العقار", propertyId: i.propertyId || undefined })}>تسجيل نتيجة المعاينة</button>
        )}
        {i.kind === "request" && <button type="button" className="crm-btn sm primary" onClick={() => openModal({ kind: "update", clientId: c.id, reqId: i.requestId || undefined })}>تسجيل المتابعة</button>}
        {i.kind !== "viewResult" && btn("noAnswer", "لم يرد")}
        {i.kind !== "viewResult" && i.kind !== "viewConfirm" && btn("defer", "أجّل الشراء")}
        {btn("stop", "لم يعد يبحث", "danger")}
      </div>

      {mode && (
        <div className="grid gap-2 rounded-xl border border-[var(--crm-line)] bg-[var(--crm-surface-2)] p-3 text-[13px]">
          {mode === "book" && (
            <>
              <b>موعد معاينة {i.propertyTitle || "العقار"}</b>
              <div className="flex flex-wrap gap-2">
                <label className="grid gap-1">التاريخ<input type="date" min={t} value={at.day} onChange={(e) => setAt({ ...at, day: e.target.value })} /></label>
                <label className="grid gap-1">الوقت<input type="time" value={at.time} onChange={(e) => setAt({ ...at, time: e.target.value })} /></label>
              </div>
              <input placeholder="ملاحظة (اختياري)" value={text} onChange={(e) => setText(e.target.value)} />
              {confirmBtn(() => { if (!at.day || !at.time) { setErr("اختر التاريخ والوقت"); return null; } return { kind: "book", at: at.day + "T" + at.time, note: text }; }, "تأكيد حفظ الموعد")}
            </>
          )}
          {mode === "alt" && (
            <>
              <input placeholder="وش اللي ما ناسبه؟ (اختياري)" value={text} onChange={(e) => setText(e.target.value)} />
              {i.kind === "offer" && <>{confirmBtn(() => ({ kind: "alt", reason: text }), "سجّل: غير مناسب")}<span className="text-xs text-[var(--crm-ink-3)]">يُسجّل على طلبه{r?.ref ? " " + r.ref : ""} — وإذا كل عروضه ما ناسبت يرجع الطلب إلى «جاري البحث».</span></>}
              {i.kind === "interest" && (openReq
                ? <>{confirmBtn(() => ({ kind: "alt", reason: text }), "سجّل على طلبه القائم")}<span className="text-xs text-[var(--crm-ink-3)]">عنده طلب قائم{openReq.ref ? " " + openReq.ref : ""} — يُسجّل العقار فيه «غير مناسب» ويتسكّر الاهتمام.</span></>
                : <><button type="button" className="crm-btn sm primary" onClick={altToRequest}>افتح نموذج طلب جديد</button><span className="text-xs text-[var(--crm-ink-3)]">النموذج معبّأ بما نعرفه عنه — كمّل الناقص واحفظ. الاهتمام ما يتسكّر إلا إذا انحفظ الطلب، ويبقى مربوط فيه.</span></>)}
            </>
          )}
          {mode === "noAnswer" && (
            <>
              <b>المتابعة القادمة</b>
              <div className="flex flex-wrap items-center gap-1.5">
                {[[1, "غداً"], [2, "بعد يومين"], [3, "بعد 3 أيام"]].map(([n, l]) => (
                  <button key={n} type="button" className={"crm-btn sm" + (day === addDays(n as number) ? " primary" : "")} onClick={() => setDay(addDays(n as number))}>{l}</button>
                ))}
                <input type="date" min={t} className="!w-auto" value={day} onChange={(e) => setDay(e.target.value)} aria-label="تاريخ محدد" />
              </div>
              {confirmBtn(() => (day ? { kind: "noAnswer", next: day } : (setErr("حدّد موعد المتابعة القادمة"), null)))}
            </>
          )}
          {mode === "defer" && (
            <>
              <b>متى نرجع له؟</b>
              <div className="flex flex-wrap items-center gap-1.5">
                {[[30, "بعد شهر"], [60, "بعد شهرين"], [90, "بعد 3 أشهر"]].map(([n, l]) => (
                  <button key={n} type="button" className={"crm-btn sm" + (day === addDays(n as number) ? " primary" : "")} onClick={() => setDay(addDays(n as number))}>{l}</button>
                ))}
                <input type="date" min={addDays(1)} className="!w-auto" value={day} onChange={(e) => setDay(e.target.value)} aria-label="تاريخ الرجوع" />
              </div>
              <input placeholder="ملاحظة (اختياري)" value={text} onChange={(e) => setText(e.target.value)} />
              {confirmBtn(() => (day ? { kind: "defer", until: day, note: text } : (setErr("حدّد موعد الرجوع له"), null)))}
            </>
          )}
          {mode === "stop" && (
            <>
              <input placeholder="السبب (مطلوب)" value={text} onChange={(e) => setText(e.target.value)} />
              <span className="text-xs text-[var(--crm-ink-3)]">يتسكّر {openReq ? "طلبه" + (openReq.ref ? " " + openReq.ref : "") + " و" : ""}اهتماماته ومواعيده القائمة، والعميل يصير «غير مهتم».</span>
              {confirmBtn(() => (text.trim() ? { kind: "stop", reason: text } : (setErr("اكتب السبب"), null)), "تأكيد الإغلاق", "danger")}
            </>
          )}
          {err && <div role="alert" className="font-semibold text-[var(--crm-danger)]">{err}</div>}
          <button type="button" className="crm-btn sm justify-self-start" disabled={saving} onClick={() => open(null)}>إلغاء</button>
        </div>
      )}
      {!mode && err && <div role="alert" className="text-[13px] font-semibold text-[var(--crm-danger)]">{err}</div>}
    </div>
  );
}

/** Active requests and interests with nothing coming: set the next step. */
export function NeedNextList({ list }: { list: NeedNext[] }) {
  const { data, openClient, openModal } = useCrm();
  return (
    <>
      {list.map((n) => {
        const c = clientById(data, n.clientId);
        if (!c) return null;
        return (
          <div key={n.key} className="crm-row grid-cols-[minmax(0,1fr)_auto]">
            <div className="min-w-0 cursor-pointer" onClick={() => openClient(c.id, n.requestId)}>
              <div className="flex flex-wrap items-center gap-1.5"><b className="font-heading">{c.name}</b><PhoneTag phone={c.phone} name={c.name} /><TempPill t={c.temp} /></div>
              <div className="text-[13px] text-[var(--crm-ink-2)]">{n.title} — ما له موعد ولا خطوة قادمة</div>
              <div className="text-xs text-[var(--crm-ink-3)]">المسؤول: {nameOf(data, n.assignee)}</div>
            </div>
            <div className="flex items-center gap-1.5">
              <ContactIcons phone={c.phone} />
              <button type="button" className="crm-btn sm primary" onClick={() => n.kind === "request"
                ? openModal({ kind: "update", clientId: c.id, reqId: n.requestId })
                : openModal({ kind: "interestFollow", clientId: c.id, id: n.interestId! })}>حدّد الخطوة</button>
            </div>
          </div>
        );
      })}
    </>
  );
}
