"use client";

/**
 * The automatic follow-up on an offer or interest row: «📨 متابعة تلقائية <day>» once sent, «🚫 بدون متابعة تلقائية»
 * when skipped (tap to undo), or, while it is still waiting, «🚫 لا ترسل له» (client 2026-11-30: «ابي خيار جمب العميل
 * اضغطه انه ما يرسل له الرسالة عشان يمكن قد كلمته»).
 */
import { useState } from "react";
import { useCrm } from "@/lib/crm/store";
import { skipFollow } from "@/lib/crm/auto-follow";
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

type Target = { kind: "offer"; id: string } | { kind: "interest"; clientId: string; id: string };

/** `sentAt`: when the offer was sent / the interest recorded. Before the feature was switched on nothing is sent, so no button. */
/** `part`: "pill" = only the sent/skipped tag (beside the title), "button" = only «لا ترسل له», a text link at the end
 *  of the row's grey info line (client 2026-11-30: as a button it wrapped onto its own line). Omitted = both. */
export function AutoFollowTag({ target, at, skip, waiting, sentAt, part }: { target: Target; at?: string | null; skip?: boolean | null; waiting: boolean; sentAt: string; part?: "pill" | "button" }) {
  const { data, settings, toast } = useCrm();
  const [busy, setBusy] = useState(false);
  const run = async (undo: boolean) => {
    setBusy(true);
    try {
      await skipFollow(target, data.uid, undo);
      toast(undo ? "رجعت المتابعة التلقائية لهذا العرض" : "تمام، ما راح تنرسل له رسالة المتابعة");
    } catch { toast("تعذّر الحفظ، حاول مرة ثانية"); }
    finally { setBusy(false); }
  };
  if (at && part === "button") return null;
  if (!at && part === "pill") return null;
  if (at && skip)
    return (
      <button type="button" disabled={busy} title="اضغط لإرجاع المتابعة التلقائية"
        onClick={(e) => { e.stopPropagation(); if (confirm("ترجّع المتابعة التلقائية لهذا العرض؟")) run(true); }}>
        <Pill tone="muted">🚫 بدون متابعة تلقائية</Pill>
      </button>
    );
  if (at) return <Pill tone="muted">{"📨 متابعة تلقائية " + relDay(at.slice(0, 10))}</Pill>;
  const since = settings.autoFollow?.since;
  if (!waiting || !settings.autoFollow?.on || !since || sentAt < since) return null;
  return (
    <>
      {" · "}
      <button type="button" disabled={busy} className="font-semibold text-[var(--crm-danger)] underline underline-offset-2"
        onClick={(e) => { e.stopPropagation(); run(false); }}>
        🚫 لا ترسل متابعة تلقائية
      </button>
    </>
  );
}
