"use client";

/**
 * Who opened the files we sent (client 2026-12-01): «FileOpens» lists, in the client file, each property whose
 * project file or photos link this client opened, how many times and when last; «PropOpens» counts, for a property,
 * how many of the clients it was sent to opened it. Opens come from the tracked links (/f/<code>, lib/track-links.ts).
 */
import { useCrm } from "@/lib/crm/store";
import { propById } from "@/lib/crm/logic";
import type { Client, Property } from "@/lib/crm/types";
import { localDay, relDay } from "@/lib/crm/util";

const KIND: [("pdf" | "drive"), string][] = [["pdf", "ملف المشروع"], ["drive", "الصور والفيديو"]];
const when = (at: string) => relDay(localDay(at)) + " " + new Date(at).toLocaleTimeString("ar-SA-u-nu-latn", { hour: "numeric", minute: "2-digit" });

export function FileOpens({ c }: { c: Client }) {
  const { data } = useCrm();
  const rows = Object.entries(c.fileOpens || {})
    .map(([pid, v]) => ({ p: propById(data, pid), v, last: Object.values(v || {}).map((x) => x?.last || "").sort().pop() || "" }))
    .filter((x) => x.last)
    .sort((a, b) => b.last.localeCompare(a.last));
  if (!rows.length) return null;
  return (
    <div className="grid gap-1.5 rounded-xl border border-[var(--crm-line)] p-3">
      <b className="text-[14px]">👁 فتح الملفات اللي أرسلناها</b>
      {rows.map(({ p, v }, i) => (
        <div key={i} className="text-[13px]">
          <span className="font-semibold">{p ? (p.ref ? "#" + p.ref + " " : "") + p.title : "عقار محذوف"}</span>
          {KIND.filter(([k]) => v?.[k]).map(([k, l]) => (
            <span key={k} className="block text-[var(--crm-ink-2)]">{l}: فتحه {v![k]!.n} {v![k]!.n === 1 ? "مرة" : "مرات"} · آخرها {when(v![k]!.last)}</span>
          ))}
        </div>
      ))}
    </div>
  );
}

/** How many times the client opened what we sent (all properties, or one), and when last. */
export function opensOf(c: Client | null | undefined, pid?: string) {
  const vs = Object.entries(c?.fileOpens || {}).filter(([k]) => !pid || k === pid).flatMap(([, v]) => Object.values(v || {}));
  return { n: vs.reduce((s, x) => s + (x?.n || 0), 0), last: vs.map((x) => x?.last || "").sort().pop() || "" };
}

/**
 * Beside the client's name (client 2026-12-01: «حط كم مرة فتح وحط العلامة»): «👁 فتح الملف N مرات», with «🔥» when he
 * opened more than once (likely interested). `pid`: only that property's files.
 */
export function OpensPill({ c, pid }: { c: Client | null | undefined; pid?: string }) {
  const o = opensOf(c, pid);
  if (!o.n) return null;
  const hot = o.n >= 2;
  return (
    <span title={"آخر مرة " + when(o.last)}
      className={"rounded-full px-2 py-0.5 text-[11.5px] font-semibold " + (hot ? "bg-[#fdecea] text-[#b42318]" : "bg-[var(--crm-surface-2)] text-[var(--crm-ink-2)]")}>
      {hot ? "🔥 " : "👁 "}فتح الملف {o.n === 1 ? "مرة" : o.n === 2 ? "مرتين" : o.n + " مرات"}
    </span>
  );
}

/** «فتحه N من M» for a property: M = clients it was sent to (msg/photos/file), N = of them who opened a link. */
export function PropOpens({ p }: { p: Property }) {
  const { data } = useCrm();
  const sent = data.clients.filter((c) => c.sentProps?.[p.id]);
  const opened = data.clients.filter((c) => Object.values(c.fileOpens?.[p.id] || {}).some((x) => x && x.n > 0));
  if (!sent.length && !opened.length) return null;
  return (
    <span className="rounded-full bg-[var(--crm-surface-2)] px-2 py-0.5 text-[12px] text-[var(--crm-ink-2)]" title={opened.map((c) => c.name).join("، ")}>
      👁 فتح الملف {opened.length} من {Math.max(sent.length, opened.length)} عميل
    </span>
  );
}
