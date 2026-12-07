"use client";

/**
 * Asked right after a property is sent, from any place (client 2026-12-06: «اذا ارسلت اي عقار العميل… رسالة
 * الاستفسار… خلها توصل له، وايضا اول ماترسل يجيني خيار اوقف الارسال او اخليه»). The send code calls `askFollow`;
 * this card lists what will get the automatic message and offers «خلها» (nothing to do) or «أوقفها» (skipNewFollows).
 * Shown only while the automatic follow-up is switched on.
 */
import { useEffect, useRef, useState } from "react";
import { useCrm } from "@/lib/crm/store";
import { clientById } from "@/lib/crm/logic";
import { FOLLOW_ASK, newFollowTitles, skipNewFollows } from "@/lib/crm/auto-follow";

type Ask = { clientId: string; from: string; name: string; titles: string[] };

export function FollowAsk() {
  const { data, settings, toast } = useCrm();
  const [asks, setAsks] = useState<Ask[]>([]);
  const [busy, setBusy] = useState(false);
  // The listener reads the latest data/settings without re-subscribing.
  const live = useRef({ data, settings });
  useEffect(() => { live.current = { data, settings }; }, [data, settings]);

  useEffect(() => {
    const on = (e: Event) => {
      const { clientId, from } = (e as CustomEvent<{ clientId: string; from: string }>).detail;
      const { data: d, settings: s } = live.current;
      if (!s.autoFollow?.on) return;
      // The records are written just before the event; read them back from Firestore.
      setTimeout(() => {
        newFollowTitles(d, clientId, from).then((titles) => {
          if (!titles.length) return;
          const name = clientById(d, clientId)?.name || "العميل";
          setAsks((a) => [...a.filter((x) => x.clientId !== clientId), { clientId, from, name, titles }]);
        }).catch(() => {});
      }, 800);
    };
    window.addEventListener(FOLLOW_ASK, on);
    return () => window.removeEventListener(FOLLOW_ASK, on);
  }, []);

  const cur = asks[0];
  if (!cur) return null;
  const cfg = settings.autoFollow;
  const when = cfg?.minutes ? "بعد " + cfg.minutes + " دقيقة" : "بعد " + (cfg?.days || 3) + " أيام";
  const next = () => setAsks((a) => a.slice(1));
  const stop = async () => {
    setBusy(true);
    try {
      await skipNewFollows(cur.clientId, cur.from, data.uid);
      toast("تمام، ما راح تنرسل لـ" + cur.name + " رسالة الاستفسار");
      next();
    } catch { toast("تعذّر الإيقاف، حاول مرة ثانية"); }
    finally { setBusy(false); }
  };

  return (
    <div className="fixed inset-x-3 bottom-20 z-[60] mx-auto max-w-md rounded-2xl border border-navy/10 bg-white p-4 shadow-xl" dir="rtl" role="dialog">
      <div className="text-[14px] font-bold">📨 رسالة الاستفسار لـ{cur.name}</div>
      <div className="muted mt-1 text-[13px]">
        بتوصله {when} يسأله عن انطباعه عن: {cur.titles.join("، ")}
      </div>
      <div className="mt-3 flex gap-2">
        <button type="button" className="crm-btn sm primary flex-1" disabled={busy} onClick={next}>✅ خلها توصل له</button>
        <button type="button" className="crm-btn sm flex-1" disabled={busy} onClick={stop}>🚫 أوقف الإرسال</button>
      </div>
      {asks.length > 1 && <div className="muted mt-2 text-[12px]">وبعده {asks.length - 1} عميل ثاني</div>}
    </div>
  );
}
