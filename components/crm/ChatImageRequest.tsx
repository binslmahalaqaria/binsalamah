"use client";

/**
 * Request from a chat. Two entries share one reader (/api/parse-request):
 *  - «📷 طلب من صورة»: the employee attaches (or pastes) a screenshot of the client's chat;
 *  - «✨ اقرأ الطلب من المحادثة»: inside the WhatsApp inbox the chat text is already in the system, so no image is needed.
 * Either way the normal request form opens pre-filled. Nothing is saved until the employee reviews the form and presses
 * save, and nothing is sent to the client.
 */
import { useEffect, useRef, useState } from "react";
import { useCrm } from "@/lib/crm/store";
import { auth } from "@/lib/firebase";
import { normPhone } from "@/lib/crm/util";
import { findDup } from "./forms";
import type { Client } from "@/lib/crm/types";

/** Shrinks a screenshot to at most 1600px on the long side as JPEG, so the upload stays small. */
async function shrink(file: File): Promise<{ data: string; mediaType: string }> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((ok, bad) => {
      const i = new Image();
      i.onload = () => ok(i);
      i.onerror = () => bad(new Error("bad image"));
      i.src = url;
    });
    const k = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
    const cv = document.createElement("canvas");
    cv.width = Math.round(img.naturalWidth * k);
    cv.height = Math.round(img.naturalHeight * k);
    cv.getContext("2d")!.drawImage(img, 0, 0, cv.width, cv.height);
    return { data: cv.toDataURL("image/jpeg", 0.85).split(",")[1], mediaType: "image/jpeg" };
  } finally {
    URL.revokeObjectURL(url);
  }
}

type Parsed = {
  purpose: string | null; propTypes: string[]; zones: string[]; districts: string[]; budget: number | null; areaMin: number | null;
  areaMax: number | null; bedroomsMin: number | null; payment: string | null; requirements: string | null;
  clientPhone: string | null; clientName: string | null; confidence: string; unclear: string | null;
};

/** What the caller already knows about the chat: when the phone/name come from the system they win over the image. */
type Known = { client?: Client | null; phone?: string | null; name?: string | null; assignee?: string | null; source?: string | null };

/** Reads the request out of the chat and opens the pre-filled request form. Returns once the form is open or a message was shown. */
function useParseRequest(known: Known) {
  const { data, openModal, toast, deptView } = useCrm();
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  async function run(body: Record<string, unknown>, from: "image" | "chat") {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      const res = await fetch("/api/parse-request", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + (await auth?.currentUser?.getIdToken()) },
        body: JSON.stringify({ ...body, deal: deptView }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.request) {
        toast(
          j.error === "no_key" ? "قراءة الطلب تحتاج مفتاح Claude API على الخادم — يرجى التواصل مع المالك"
          : j.error === "rate_limited" ? "طلبات كثيرة، حاول بعد قليل"
          : j.error === "unreadable" ? "ما قدرت أقرأ الطلب — جرّب مرة ثانية"
          : "تعذّر قراءة الطلب",
        );
        return;
      }
      const r = j.request as Parsed;
      const found = !!(r.propTypes.length || r.zones.length || r.districts.length || r.budget || r.purpose);
      if (!found) return toast(r.unclear ? "ما لقيت طلباً واضحاً: " + r.unclear : "ما لقيت طلباً واضحاً في " + (from === "image" ? "الصورة" : "المحادثة"));

      // The number: from the system when known (WhatsApp inbox), else from the chat header in the image. On a client
      // file it must be that client's; otherwise it finds the client, or opens the form for a new one with number and name.
      const phone = known.phone || r.clientPhone || null;
      const shown = phone ? normPhone(phone) : null;
      let target: Client | null = known.client || null;
      if (target && shown && target.phone && normPhone(target.phone) !== shown &&
        !window.confirm("الرقم في المحادثة (" + phone + ") غير رقم هذا العميل (" + target.phone + ").\nتسجّل الطلب على هذا العميل؟")) return;
      let newPhone: string | undefined;
      let newName: string | undefined;
      if (!target) {
        const dup = shown ? findDup(data, shown) : null;
        if (dup && (data.isMgr || dup.assignee === data.uid)) target = dup;
        else if (shown) { newPhone = phone || undefined; newName = known.name || r.clientName || undefined; }
        else { newName = known.name || r.clientName || undefined; toast("ما ظهر رقم العميل — اكتبه في النموذج"); }
      }
      openModal({
        kind: "request",
        preset: {
          clientId: target?.id,
          assignee: target?.assignee || known.assignee || data.uid,
          source: known.source || undefined,
          _newPhone: newPhone,
          _newName: newName,
          purpose: r.purpose || undefined,
          propTypes: r.propTypes,
          zones: r.zones,
          districts: r.districts.join("، ") || null,
          budget: r.budget,
          areaMin: r.areaMin,
          areaMax: r.areaMax,
          bedroomsMin: r.bedroomsMin,
          payment: r.payment,
          requirements: r.requirements,
        },
      });
      toast(
        (r.confidence === "high" ? "قرأت الطلب" : "قرأت الطلب — راجعه جيداً") +
          (r.unclear ? " · غير واضح: " + r.unclear : "") +
          (from === "image" && r.clientName ? " · الاسم في المحادثة: " + r.clientName : ""),
      );
    } catch {
      toast("تعذّر قراءة الطلب");
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  return { run, busy, toast, deptView };
}

export function ChatImageRequest({ client, primary }: { client?: Client; primary?: boolean }) {
  const { run, busy, toast, deptView } = useParseRequest({ client });
  const input = useRef<HTMLInputElement>(null);

  async function read(file: File) {
    if (!file.type.startsWith("image/")) return toast("اختر صورة المحادثة (لقطة شاشة)");
    let img;
    try { img = await shrink(file); } catch { return toast("تعذّر فتح الصورة"); }
    await run({ image: img.data, mediaType: img.mediaType }, "image");
  }

  // Ctrl+V of a screenshot anywhere on the open page; ignored when the clipboard holds no image (plain text pastes untouched).
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const f = Array.from(e.clipboardData?.files || []).find((x) => x.type.startsWith("image/"));
      if (f) { e.preventDefault(); void read(f); }
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client?.id, deptView]);

  return (
    <>
      <input
        ref={input}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void read(f);
        }}
      />
      <button type="button" className={"crm-btn sm" + (primary ? " primary" : "")} disabled={busy} onClick={() => input.current?.click()}>
        {busy ? "أقرأ الصورة…" : "📷 طلب من صورة"}
      </button>
    </>
  );
}

/** In the WhatsApp inbox: reads the open chat's messages (no image) and opens the pre-filled request form. */
export function ChatTextRequest({ messages, client, phone, name, assignee, source }: {
  messages: { fromMe: boolean; text: string }[]; client?: Client | null; phone?: string | null; name?: string | null; assignee?: string | null; source?: string | null;
}) {
  const { run, busy, toast } = useParseRequest({ client, phone, name, assignee, source });
  return (
    <button type="button" className="crm-btn sm" disabled={busy}
      onClick={() => {
        const m = messages.filter((x) => x.text && x.text.trim()).slice(-40).map((x) => ({ fromMe: x.fromMe, text: x.text }));
        if (!m.some((x) => !x.fromMe)) return toast("ما فيه رسائل من العميل في هذه المحادثة");
        void run({ messages: m }, "chat");
      }}>
      {busy ? "أقرأ المحادثة…" : "✨ اقرأ الطلب من المحادثة"}
    </button>
  );
}
