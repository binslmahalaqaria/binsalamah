"use client";

/**
 * Sends the automatic offer follow-up (lib/crm/auto-follow.ts) from staff browsers: one message per session every
 * 75 s, 10:00–21:00. An employee's session sends for their own clients from their own linked number; a manager's
 * session sends for everyone, always from the client's employee's own number (never a company number).
 * Each offer is claimed in a transaction first; if the send fails the claim is released so it is tried again.
 */
import { useEffect, useRef } from "react";
import { useCrm } from "@/lib/crm/store";

import { isPreview } from "@/lib/crm/preview";
import { waApi, type WaSource } from "@/lib/crm/wa";
import { AUTO_FOLLOW_DEFAULT, claimFollow, dueFollows, fillFollow, finishFollow, hasVisited, inSendingHours, VISITED_FOLLOW_TEXT } from "@/lib/crm/auto-follow";

const toJid = (phone: string) => {
  let d = phone.replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (d.length === 10 && d.startsWith("05")) d = "966" + d.slice(1);
  else if (d.length === 9 && d.startsWith("5")) d = "966" + d;
  return /^\d{10,15}$/.test(d) ? d + "@s.whatsapp.net" : null;
};

export function AutoFollowDispatcher() {
  const { data, settings } = useCrm();
  const ref = useRef({ data, settings });
  useEffect(() => { ref.current = { data, settings }; }, [data, settings]);

  useEffect(() => {
    let busy = false;
    const tick = async () => {
      const { data: d, settings: st } = ref.current;
      const cfg = { ...AUTO_FOLLOW_DEFAULT, ...(st.autoFollow || {}) };
      if (busy || !cfg.on || !d.uid || isPreview() || !inSendingHours()) return;
      const due = dueFollows(d, cfg, (c) => d.isMgr || c.assignee === d.uid);
      if (!due.length) return;
      busy = true;
      try {
        const { sources } = await waApi<{ sources: WaSource[] }>("/api/sources");
        const open = sources.filter((s) => s.status === "open");
        for (const it of due.slice(0, 5)) {
          const c = it.c, title = it.title;
          const jid = c.phone ? toJid(c.phone) : null;
          if (!jid) continue;
          // Only the client's own employee's number (client 2026-11-30: «لا يرسل الشركة، كل موظف يرسل لعميله فقط»).
          // Not linked or not open: nothing is sent, and it is tried again later.
          const pick = c.assignee ? cfg.numbers?.[c.assignee] : undefined;
          const src = (pick ? open.find((s) => s.id === pick) : undefined) || open.find((s) => s.ownerUid && s.ownerUid === c.assignee);
          if (!src) continue;
          if (!(await claimFollow(it, d.uid))) continue;
          try {
            // The message carries the name of the client's employee, and goes from that employee's number when linked.
            await waApi("/api/send", { source: src.id, jid, text: fillFollow(it.kind === "offer" && hasVisited(d, c, it.p.propertyId, it.p.propertyTitle) ? VISITED_FOLLOW_TEXT : cfg.text, d, c, title, c.assignee || d.uid) });
          } catch {
            await claimFollow(it, d.uid, true).catch(() => {});
            continue;
          }
          await finishFollow(it, d.uid).catch(() => {});
          break; // one message per tick
        }
      } catch { /* WhatsApp server unreachable: try next tick */ }
      finally { busy = false; }
    };
    const first = setTimeout(tick, 20_000);
    const t = setInterval(tick, 75_000);
    return () => { clearTimeout(first); clearInterval(t); };
  }, []);

  return null;
}
