"use client";

/**
 * Sends the automatic offer follow-up (lib/crm/auto-follow.ts) from staff browsers: one message per session every
 * 75 s, 10:00–21:00. An employee's session sends for their own clients from their own linked number; a manager's
 * session sends for everyone, from the employee's number when it is linked and open, else the chosen company number.
 * Each offer is claimed in a transaction first; if the send fails the claim is released so it is tried again.
 */
import { useEffect, useRef } from "react";
import { useCrm } from "@/lib/crm/store";
import { write } from "@/lib/crm/actions";
import { propById } from "@/lib/crm/logic";
import { isPreview } from "@/lib/crm/preview";
import { waApi, type WaSource } from "@/lib/crm/wa";
import { AUTO_FOLLOW_DEFAULT, claimFollow, dueFollows, fillFollow, followLogPatch, inSendingHours } from "@/lib/crm/auto-follow";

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
      const due = dueFollows(d, cfg, (p) => d.isMgr || d.clients.find((c) => c.id === p.clientId)?.assignee === d.uid);
      if (!due.length) return;
      busy = true;
      try {
        const { sources } = await waApi<{ sources: WaSource[] }>("/api/sources");
        const open = sources.filter((s) => s.status === "open");
        for (const p of due.slice(0, 5)) {
          const c = d.clients.find((x) => x.id === p.clientId);
          const jid = c?.phone ? toJid(c.phone) : null;
          if (!c || !jid) continue;
          const own = open.find((s) => s.ownerUid && s.ownerUid === c.assignee);
          const src = own || (d.isMgr && cfg.source ? open.find((s) => s.id === cfg.source) : undefined);
          if (!src) continue; // no usable number from this session; another session (or later) will send it
          if (!(await claimFollow(p, d.uid))) continue;
          const title = propById(d, p.propertyId)?.title || p.propertyTitle || "العقار";
          try {
            await waApi("/api/send", { source: src.id, jid, text: fillFollow(cfg.text, d, c, title, c.assignee || d.uid) });
          } catch {
            await write("proposals", p.id, { autoFollowAt: null, autoFollowBy: null }, "update").catch(() => {});
            continue;
          }
          await write("clients", c.id, followLogPatch(c, title, d.uid), "update").catch(() => {});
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
