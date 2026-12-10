"use client";

/**
 * The automatic follow-up on an offer or interest row: «📨 متابعة تلقائية <day>» once sent, «🚫 بدون متابعة تلقائية»
 * when skipped (tap to undo), or, while it is still waiting, «🚫 لا ترسل له» (client 2026-11-30: «ابي خيار جمب العميل
 * اضغطه انه ما يرسل له الرسالة عشان يمكن قد كلمته»).
 */
import { useState } from "react";
import { useCrm } from "@/lib/crm/store";
import { skipFollow } from "@/lib/crm/auto-follow";
import { write } from "@/lib/crm/actions";
import type { Client } from "@/lib/crm/types";
import { relDay } from "@/lib/crm/util";
import { Pill } from "./ui";

/** «لا ترسل له متابعة تلقائية» tick for the forms; hidden while the feature is off. */
export function NoFollowCheck({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  const { settings } = useCrm();
  if (!settings.autoFollow?.on) return null;
  return (
    <label className="crm-check mt-2">
      <input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} />
      <span>🚫 لا ترسل له رسالة المتابعة التلقائية (مثلاً كلمته وما يحتاج)</span>
    </label>
  );
}

/**
 * The per-client switch in the client file: stops every automatic message to this client (waiting and future ones)
 * until switched back on. Always there while the feature is on, even when every earlier message was already sent.
 */
export function ClientAutoFollow({ c }: { c: Client }) {
  const { settings, toast } = useCrm();
  const [busy, setBusy] = useState(false);
  if (!settings.autoFollow?.on) return null;
  const off = !!c.noAutoFollow;
  const toggle = async () => {
    setBusy(true);
    try {
      await write("clients", c.id, { noAutoFollow: !off }, "update");
      toast(off ? "رجعت الرسائل التلقائية لهذا العميل" : "تمام، ما راح تنرسل له رسائل تلقائية");
    } catch { toast("تعذّر الحفظ، حاول مرة ثانية"); }
    finally { setBusy(false); }
  };
  return (
    <div className="crm-card flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
      <span className="text-[13.5px] font-semibold">{off ? "🚫 الرسائل التلقائية موقفة لهذا العميل" : "📨 الرسائل التلقائية مفعّلة لهذا العميل"}</span>
      <button type="button" disabled={busy} className={"crm-btn sm " + (off ? "primary" : "")} onClick={toggle}>
        {off ? "✅ تفعيل الرسائل" : "🚫 إيقاف الرسائل"}
      </button>
    </div>
  );
}

type Target = { kind: "offer"; id: string } |{ kind: "interest"; clientId: string; id: string };

/** `sentAt`: when the offer was sent / the interest recorded. Before the feature was switched on nothing is sent, so no button. */
/** `part`: "pill" = only the sent/skipped tag (beside the title), "button" = only «لا ترسل له», on its own line above
 *  the row's actions (client 2026-11-30). Omitted = both. */
/** `why`: when the row is still open but no message will go, the reason, shown in place of the button (client
 *  2026-12-07: «ليش… مافيه الخيار لبعض العملاء»). */
export function AutoFollowTag({ target, at, skip, waiting, sentAt, part, why }: { target: Target; at?: string | null; skip?: boolean | null; waiting: boolean; sentAt: string; part?: "pill" | "button"; why?: string | null }) {
  const { data, settings, toast } = useCrm();
  const [busy, setBusy] = useState(false);
  const run = async (undo: boolean) => {
    setBusy(true);
    try {
      await skipFollow(target, data.uid, undo);
      toast(undo ? "رجعت رسالة العقار، بتنرسل له في موعدها" : "تمام، أُلغي إرسال رسالة العقار");
    } catch { toast("تعذّر الحفظ، حاول مرة ثانية"); }
    finally { setBusy(false); }
  };
  // Cancelled: the tag beside the title, and «✅ تفعيل إرسال رسالة العقار» on the button line (client 2026-12-07:
  // «ابي اقدر افعل الارسال لو ابي وهو ملغي»).
  if (at && skip) {
    if (part === "pill") return <Pill tone="muted">🚫 أُلغيت رسالة العقار</Pill>;
    const on = (
      <button type="button" disabled={busy} className="crm-btn sm"
        onClick={(e) => { e.stopPropagation(); run(true); }}>
        ✅ تفعيل إرسال رسالة العقار
      </button>
    );
    return part === "button" ? on : <><Pill tone="muted">🚫 أُلغيت رسالة العقار</Pill>{on}</>;
  }
  if (at && part === "button") return null;
  if (!at && part === "pill") return null;
  if (at) return <Pill tone="muted">{"📨 متابعة تلقائية " + relDay(at.slice(0, 10))}</Pill>;
  const since = settings.autoFollow?.since;
  if (!settings.autoFollow?.on || !since) return null;
  if (!waiting || sentAt < since) {
    const reason = why || (waiting ? "انرسل قبل تفعيل الرسالة التلقائية" : null);
    return reason && part !== "pill" ? <span className="text-[12px] text-[var(--crm-ink-3)]">ما تنرسل له رسالة العقار: {reason}</span> : null;
  }
  return (
    <button type="button" disabled={busy} className="crm-btn sm"
      onClick={(e) => { e.stopPropagation(); run(false); }}>
      🚫 إلغاء إرسال رسالة العقار
    </button>
  );
}
