/**
 * Pure business logic for the sales CRM, ported from the original artifact
 * CRM: property↔request matching, the request "journey", visibility rules,
 * the auto-built daily routine, monthly goal pacing, and payroll. Every
 * function takes the loaded data (`CrmData`) explicitly so it stays easy to
 * test and reason about — no Firestore access here (see actions.ts).
 */
import {
  FLOOR_TYPES, isCall, MISSED, OPEN_STAGES, PSTATUS, REQ, SENT_T, SOLD_ST, TEMPS, PRIO,
} from "./constants";
import type {
  AttendanceDay, Client, Demand, Goal, HrFile, PayrollRow, Property, Proposal, Request, Task, Unit, Viewing,
} from "./types";
import { addDays, dayDiff, iso, localDay, moneyFull, num, splitList, today, ym } from "./util";
import type { Staff } from "@/lib/types";
import { zoneOf } from "@/lib/districts";

export interface CrmData {
  /** Offers sent (trial) and viewings (trial). */
  proposals: Proposal[];
  viewings: Viewing[];
  clients: Client[];
  props: Property[];
  requests: Request[];
  tasks: Task[];
  staff: Staff[];
  goals: Goal[];
  att: Record<string, AttendanceDay[]>;
  hr: HrFile[];
  payroll: PayrollRow[];
  uid: string;
  isMgr: boolean;
  isAdmin: boolean;
  /** Manager filter: "" = whole team, "none" = unassigned, otherwise a staff uid. */
  viewAs: string;
  /** Property types offered in forms and filters — editable by managers (crm/lists), defaults to PTYPES. */
  propTypes: string[];
  /** Client sources offered in forms (crm/lists.sources), defaults to SOURCES. */
  sources: string[];
  /** Round-robin assignment of requests added by managers (crm/lists.rr). */
  rr: RoundRobin;
  /** Automatic feeding of new numbers to employees (crm/lists.feed). */
  feed: NumberFeed;
}

export interface NumberFeed {
  on: boolean;
  /** How many numbers an employee gets each time (default 10). */
  batch: number;
}

export interface RoundRobin {
  on: boolean;
  /** Staff uids in turn order. */
  order: string[];
  /** Who received the last auto-assigned request. */
  last: string | null;
}

/* ---------- permissions (sales staff only; owner and managers can do everything) ---------- */
export const PERMS = [
  ["viewAll", "الاطلاع على جميع العملاء والطلبات", "وليس عملاءه فقط"],
  ["recordDeals", "تسجيل العربون والبيع", "وإلغاؤهما"],
  ["manageProps", "إضافة العقارات وتعديلها", ""],
  ["viewSales", "صفحة المبيعات", "عرض مبيعاته وعربوناته وسعيه"],
  ["export", "تصدير البيانات إلى Excel", ""],
  ["assistant", "استخدام المساعد الذكي", ""],
  ["whatsapp", "واتساب الشركة", "محادثات عملائه فقط"],
] as const;
export type PermKey = (typeof PERMS)[number][0];
export const PERM_DEFAULT: Record<PermKey, boolean> = {
  viewAll: false, recordDeals: true, manageProps: true, viewSales: true, export: true, assistant: true, whatsapp: true,
};
export function can(d: CrmData, k: PermKey, uid: string = d.uid) {
  const s = d.staff.find((x) => x.id === uid);
  if (!s) return false;
  if (s.role === "admin" || s.role === "manager") return true;
  return s.perms?.[k] ?? PERM_DEFAULT[k];
}

/* ---------- people ---------- */
export const staffById = (d: CrmData, id: string | null | undefined) => (id ? d.staff.find((s) => s.id === id) : undefined);
export function nameOf(d: CrmData, id: string | null | undefined) {
  if (!id) return "غير مسند";
  const s = staffById(d, id);
  return s?.name || (id === d.uid ? "أنا" : "عضو في الفريق");
}
export const isMgrId = (d: CrmData, id: string | null | undefined) => {
  const s = staffById(d, id);
  return !!s && (s.role === "admin" || s.role === "manager");
};
export const members = (d: CrmData) =>
  d.staff.filter((s) => s.active).map((s) => s.id).sort((a, b) => nameOf(d, a).localeCompare(nameOf(d, b), "ar"));

/* ---------- lookups ---------- */
export const clientById = (d: CrmData, id: string | null | undefined) => (id ? d.clients.find((c) => c.id === id) : undefined);
export const propById = (d: CrmData, id: string | null | undefined) => (id ? d.props.find((p) => p.id === id) : undefined);
export const typesOf = (c: Demand) => (Array.isArray(c.propTypes) ? c.propTypes : []);
export const isActive = (c: Client) => (c.status || "نشط") === "نشط";
/** Unanswered calls in a row, newest first (stops at the first answered call; non-call entries are skipped). */
export function missedStreak(c: Client) {
  let n = 0;
  for (const l of c.log || []) {
    if (!isCall(l)) continue;
    if (MISSED.includes(l.type)) n++;
    else break;
  }
  return n;
}
/** An answered call after `at`? */
export const answeredSince = (c: Client, at: string) => (c.log || []).some((l) => l.at > at && isCall(l) && !MISSED.includes(l.type));
export const OPEN_REQ = (r: Request) => !["تم البيع", "ملغي"].includes(r.status || "جديد");
export const comm = (r: { price?: number | null; commissionPct?: number | null }) =>
  ((num(r.price) || 0) * (num(r.commissionPct) ?? 2.5)) / 100;

/* ---------- visibility (employees see their own; managers see all or filter by viewAs) ---------- */
export function visibleClients(d: CrmData) {
  if (d.isMgr)
    return d.viewAs === "none"
      ? d.clients.filter((c) => !c.assignee)
      : d.viewAs
        ? d.clients.filter((c) => c.assignee === d.viewAs)
        : d.clients;
  return can(d, "viewAll") ? d.clients : d.clients.filter((c) => c.assignee === d.uid);
}
export function visibleRequests(d: CrmData) {
  if (d.isMgr)
    return d.viewAs === "none"
      ? d.requests.filter((r) => !r.assignee)
      : d.viewAs
        ? d.requests.filter((r) => r.assignee === d.viewAs)
        : d.requests;
  return can(d, "viewAll") ? d.requests : d.requests.filter((r) => r.assignee === d.uid);
}
export function visibleTasks(d: CrmData) {
  if (d.isMgr && !d.viewAs) return d.tasks;
  const who = d.isMgr ? d.viewAs : d.uid;
  return d.tasks.filter((t) => t.assignee === who || (!d.isMgr && t.createdBy === d.uid));
}
export const myTasksOpen = (d: CrmData) => d.tasks.filter((t) => !t.done && t.assignee === d.uid);
/** Clients whose calls/visits are this person's work: managers follow the view filter; employees only their own
 *  (the «viewAll» permission lets them browse everyone, not take over colleagues' call queues). */
export const workClients = (d: CrmData) => (d.isMgr ? visibleClients(d) : d.clients.filter((c) => c.assignee === d.uid));
export const activeClients = (d: CrmData) => workClients(d).filter(isActive);

export function dueCalls(d: CrmData) {
  const t = today();
  return activeClients(d)
    .filter((c) => c.nextCall && c.nextCall <= t)
    .sort(
      (a, b) =>
        (a.nextCall as string).localeCompare(b.nextCall as string) ||
        (TEMPS.indexOf(a.temp as never) < 0 ? 9 : TEMPS.indexOf(a.temp as never)) - (TEMPS.indexOf(b.temp as never) < 0 ? 9 : TEMPS.indexOf(b.temp as never))
    );
}
/* ---------- requests ---------- */
/**
 * A client who has been sent something must always have a call date (client 2026-12-01: «فقط العملاء اللي طلب جديد
 * وما انرسل له اي شيء اللي بدون موعد»): an offer still open (sent, waiting, interested, visit set) on an open request,
 * or an open request at «أرسلنا خيارات» / «تفاوض» / «عربون».
 */
export function mustCall(d: CrmData, clientId: string) {
  const open = d.requests.filter((r) => r.clientId === clientId && OPEN_REQ(r));
  if (open.some((r) => ["أرسلنا خيارات", "تفاوض", "عربون"].includes(r.status || ""))) return true;
  return d.proposals.some((p) => p.clientId === clientId && ["أُرسل", "بانتظار الرد", "مهتم", "تم تحديد معاينة"].includes(p.status) && open.some((r) => r.id === p.requestId));
}

export function reqsOf(d: CrmData, c: Client) {
  return d.requests
    .filter((r) => r.clientId === c.id && OPEN_REQ(r))
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
}
/**
 * Their newest open request is «جديد» or «جاري البحث» and nothing was ever sent on it, so no call date applies
 * (client 2026-11-07). Once something was sent or viewed (offers, sent list), a call date is allowed again even if the
 * request went back to «جاري البحث» (client 2026-11-08: a call after a visit must show).
 */
export const inSearch = (d: CrmData, c: Client) => {
  const r = reqsOf(d, c)[0];
  return !!r && ["جديد", "جاري البحث"].includes(r.status || "جديد") && !(r.sent || []).length && !d.proposals.some((p) => p.requestId === r.id);
};
/** The client's current demand: their newest open request, falling back to legacy fields on the client. */
export const demandOf = (d: CrmData, c: Client): Demand => reqsOf(d, c)[0] || c;

export function wantLine(d: CrmData, c: Client) {
  const x = demandOf(d, c);
  const ts = typesOf(x);
  return [
    x.purpose && x.purpose !== "شراء" ? x.purpose : "",
    ts.join(" / "),
    x.districts ? splitList(x.districts).slice(0, 2).join("، ") : (x.zones || []).join("، "),
    x.budget ? money0(x.budget) : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
const money0 = (n: number) => (n >= 1e6 ? Math.round(n / 1e4) / 100 + " مليون" : Math.round(n).toLocaleString("en-US") + " ر.س");

/* ---------- units & matching ---------- */
export const unitsOf = (p: Property): Unit[] =>
  Array.isArray(p.units) ? p.units.filter((u) => u && (u.name || u.price || u.area)) : [];
export const availUnits = (p: Property) => unitsOf(p).filter((u) => (u.status || "متاح") === "متاح");
export function unitView(p: Property, u: Unit): Property & { unit: string } {
  return {
    ...p,
    type: u.type || p.type,
    area: u.area ?? p.area,
    price: u.price ?? p.price,
    bedrooms: u.bedrooms ?? p.bedrooms,
    floor: u.floor || p.floor,
    status: u.status || "متاح",
    units: [],
    unit: u.name || "",
  };
}

export interface Match {
  score: number;
  why: string[];
  unit?: Unit;
  units?: Unit[];
}

export function match(c: Demand, p: Property): Match | null {
  const us = unitsOf(p);
  if (us.length) {
    if ((p.status || "متاح") === "مباع") return null;
    const hits = us
      .map((u) => ({ u, m: match1(c, unitView(p, u)) }))
      .filter((x): x is { u: Unit; m: Match } => !!x.m)
      .sort((a, b) => b.m.score - a.m.score);
    if (!hits.length) return null;
    const best = hits[0];
    return {
      score: best.m.score,
      why: best.m.why.concat(hits.length > 1 ? [hits.length + " وحدات مناسبة"] : ["وحدة " + (best.u.name || "")]),
      unit: best.u,
      units: hits.map((h) => h.u),
    };
  }
  return match1(c, p);
}

function match1(c: Demand, p: Property): Match | null {
  if ((p.status || "متاح") !== "متاح") return null;
  const want = c.purpose === "إيجار" ? "إيجار" : "بيع";
  if (p.purpose && p.purpose !== want) return null;
  let score = 0;
  const why: string[] = [];
  const budget = num(c.budget),
    price = num(p.price);
  if (budget && price) {
    // Near the budget counts too (client 2026-11-15, widened 2026-11-16: a 6M client and a 7.5M villa of the same
    // size and area must show): up to 30% over, scored lower the further over, with the percentage shown.
    const over = Math.round((price / budget - 1) * 100);
    if (price <= budget) {
      score += 40;
      why.push("ضمن الميزانية");
    } else if (over <= 10) {
      score += 25;
      why.push("أعلى من الميزانية بـ " + over + "%");
    } else if (over <= 20) {
      score += 12;
      why.push("أعلى من الميزانية بـ " + over + "%");
    } else if (over <= 30) {
      score += 5;
      why.push("أعلى من الميزانية بـ " + over + "%");
    } else return null;
  } else score += 10;
  const ds = splitList(c.districts);
  const pz = zoneOf(String(p.district || "").split(" - ")[0]);
  const wantZones = new Set([...(c.zones || []), ...ds.map((x) => zoneOf(x)?.ar).filter(Boolean)] as string[]);
  const sameZone = !!pz && (wantZones.has(pz.ar) || wantZones.has(pz.id));
  // Wrong part of Riyadh = not suitable at all (client 2026-11-17: a client after the north never gets east/west
  // villas). Only when both sides are known: the request names a zone/district and the property's district is mapped.
  if (wantZones.size && pz && !sameZone) return null;
  if (ds.length) {
    if (ds.some((x) => String(p.district || "").includes(x) || String(p.title || "").includes(x))) {
      score += 30;
      why.push("الحي مطابق");
    } else if (sameZone) {
      // Not one of the client's districts but in the same part of Riyadh (client 2026-11-16).
      score += 15;
      why.push("نفس الجهة (" + pz!.ar + ")");
    }
  } else if (sameZone) {
    score += 25;
    why.push("نفس الجهة (" + pz!.ar + ")");
  } else score += 10;
  const ts = typesOf(c);
  if (ts.length) {
    // A «فيلا مع شقة» is still a villa: it suits a request for «فيلا» too (client 2026-12-01).
    if (p.type && (ts.includes(p.type) || (p.type === "فيلا مع شقة" && ts.includes("فيلا")))) {
      score += 15;
      why.push(p.type);
    } else if (p.type) return null;
  }
  const am = num(c.areaMin),
    ax = num(c.areaMax),
    pa = num(p.area);
  if ((am || ax) && pa) {
    if ((!am || pa >= am * 0.95) && (!ax || pa <= ax * 1.05)) {
      score += 10;
      why.push(pa + " م²");
    } else score -= 10;
  }
  const fl = Array.isArray(c.floors) ? c.floors : [];
  if (fl.length && p.type && FLOOR_TYPES.includes(p.type) && p.floor) {
    if (fl.includes(p.floor)) {
      score += 5;
      why.push("الدور " + p.floor);
    } else return null;
  }
  const bm = num(c.bedroomsMin),
    pb = num(p.bedrooms);
  if (bm && pb) {
    if (pb >= bm) {
      score += 5;
      why.push(pb + " غرف");
    } else score -= 10;
  }
  return score >= 40 ? { score: Math.min(score, 100), why } : null;
}

export function matchesForReq(d: CrmData, r: Demand) {
  return d.props
    .map((p) => ({ p, m: match(r, p) }))
    .filter((x): x is { p: Property; m: Match } => !!x.m)
    .sort((a, b) => b.m.score - a.m.score);
}
export function matchesFor(d: CrmData, c: Client) {
  const rs = reqsOf(d, c);
  if (!rs.length) return matchesForReq(d, c);
  const best: Record<string, { p: Property; m: Match }> = {};
  rs.forEach((r) =>
    matchesForReq(d, r).forEach((x) => {
      if (!best[x.p.id] || best[x.p.id].m.score < x.m.score) best[x.p.id] = x;
    })
  );
  return Object.values(best).sort((a, b) => b.m.score - a.m.score);
}
export function clientMatchesProp(d: CrmData, c: Client, p: Property) {
  const rs = reqsOf(d, c);
  return rs.length ? rs.some((r) => match(r, p)) : !!match(c, p);
}

/* ---------- property text ---------- */
export function propPrice(p: Property) {
  const us = unitsOf(p);
  if (us.length) {
    const av = availUnits(p);
    const r = range((av.length ? av : us).map((u) => u.price ?? p.price), money0);
    return r ? "من " + r : p.price ? money0(p.price) : "—";
  }
  return p.price ? money0(p.price) : "—";
}
export function propAreas(p: Property) {
  const us = unitsOf(p);
  if (us.length) return range(us.map((u) => u.area ?? p.area), (x) => String(x));
  return p.area ? String(p.area) : "";
}
function range(vals: (number | null | undefined)[], fmt: (n: number) => string) {
  const v = vals.map(num).filter((x): x is number => x != null);
  if (!v.length) return "";
  const a = Math.min(...v),
    b = Math.max(...v);
  return a === b ? fmt(a) : fmt(a) + " – " + fmt(b);
}

export function propSummary(p: Partial<Property>, unitsList?: Unit[] | null) {
  const L: string[] = [];
  if (p.title) L.push(p.title);
  if (unitsList && unitsList.length)
    L.push(
      unitsList
        .map(
          (u) =>
            "• " +
            (u.name || "وحدة") +
            ": " +
            [u.area && u.area + " م²", u.bedrooms && u.bedrooms + " غرف", u.price && moneyFull(num(u.price))]
              .filter(Boolean)
              .join(" · ")
        )
        .join("\n")
    );
  if (p.price) L.push("السعر: " + moneyFull(num(p.price)) + (p.priceNote ? " (" + p.priceNote + ")" : ""));
  const bits = [
    p.district && "حي " + p.district,
    p.area && p.area + " م²",
    p.bedrooms && p.bedrooms + " غرف",
    p.bathrooms && p.bathrooms + " دورات مياه",
    p.facing && "واجهة " + p.facing,
    p.streetWidth && "شارع " + p.streetWidth + "م",
  ].filter(Boolean);
  if (bits.length) L.push(bits.join(" · "));
  if (p.features) L.push(p.features);
  if (p.link) L.push("الموقع: " + p.link);
  if (p.videoLink) L.push(p.videoLink);
  return L.join("\n");
}
export const propMsg = (p: Property, unitsList?: Unit[] | null) =>
  p.waMessage && String(p.waMessage).trim() ? String(p.waMessage).trim() : propSummary(p, unitsList);

/* ---------- request journey ---------- */
export interface Journey {
  c: Client | undefined;
  sent: { at: string; prop?: Property; type?: string } | null;
  visit: { at: string; ok: boolean; prop?: Property; title?: string | null; past: boolean } | null;
  visited: { at: string } | null;
}
export function journey(d: CrmData, r: Request): Journey {
  const c = clientById(d, r.clientId);
  const log = c?.log || [];
  const since = String(r.createdAt || "").slice(0, 10);
  const sentLog = log.find((l) => SENT_T.includes(l.type) && String(l.at) >= since);
  const sent = sentLog
    ? { at: sentLog.at, prop: propById(d, sentLog.propertyId), type: sentLog.type }
    : (r.sent || []).length
      ? { at: r.updatedAt, prop: propById(d, r.sent![r.sent!.length - 1]) }
      : null;
  // The visit belongs to THIS request: its open viewing. The client-level date (old data, before viewings existed)
  // counts only when the client has no viewing records and this is their only open request.
  const vw = d.viewings.filter((v) => v.requestId === r.id && ["مجدولة", "مؤجلة"].includes(v.status)).sort((x, y) => x.at.localeCompare(y.at))[0];
  const legacy = !vw && c?.visitAt && !d.viewings.some((v) => v.clientId === r.clientId) && d.requests.filter((x) => x.clientId === r.clientId && OPEN_REQ(x)).length === 1;
  const vat = vw ? vw.at : legacy ? c!.visitAt : null;
  const visit = vat
    ? { at: vat, ok: !!c?.visitConfirmed && c?.visitAt === vat, prop: propById(d, vw ? vw.propertyId : c!.visitProperty), title: vw?.propertyTitle || null, past: vat.slice(0, 10) < today() }
    : null;
  const vl = log.find((l) => l.type === "زار العقار" && String(l.at) >= since);
  return { c, sent, visit, visited: vl ? { at: vl.at } : null };
}
export function followState(d: CrmData, r: Request): "visit" | "sent" | "none" {
  const j = journey(d, r);
  return j.visit || j.visited ? "visit" : j.sent ? "sent" : "none";
}
export const needsSaleInfo = (r: Request) => SOLD_ST.includes(r.status) && (!r.propertyId || !num(r.price));

/** «300 – 400 م²», «من 300 م²», «حتى 400 م²» — empty when the request has no area. */
export function areaRange(r: { areaMin?: number | null; areaMax?: number | null }) {
  const a = num(r.areaMin), b = num(r.areaMax);
  if (a && b) return a + " – " + b + " م²";
  if (a) return "من " + a + " م²";
  if (b) return "حتى " + b + " م²";
  return "";
}
export function sortRequests(d: CrmData, rs: Request[]) {
  return rs.sort((a, b) => {
    const ca = clientById(d, a.clientId)?.nextCall || "9",
      cb = clientById(d, b.clientId)?.nextCall || "9";
    return (
      PRIO.indexOf(b.priority as never) - PRIO.indexOf(a.priority as never) ||
      ca.localeCompare(cb) ||
      String(a.createdAt).localeCompare(String(b.createdAt))
    );
  });
}
export const stageIndex = (s: string) => REQ.indexOf(s as never);
export { OPEN_STAGES };

/* ---------- today ---------- */
export function calledToday(c: Client) {
  const t = today();
  return (c.log || []).find((l) => localDay(l.at) === t && isCall(l));
}
export function allDistricts(d: CrmData, base: readonly string[]) {
  const s = new Set(base);
  d.props.forEach((p) => p.district && s.add(p.district.trim()));
  d.clients.forEach((c) => splitList(c.districts).forEach((x) => s.add(x)));
  d.requests.forEach((r) => splitList(r.districts).forEach((x) => s.add(x)));
  return [...s];
}

/* ---------- HR / attendance ---------- */
export const hrOf = (d: CrmData, id: string): Partial<HrFile> => d.hr.find((x) => x.id === id) || {};
const mins = (t: string | null | undefined) => {
  const m = /^(\d{1,2}):(\d{2})/.exec(t || "");
  return m ? +m[1] * 60 + +m[2] : null;
};
/** Working weekdays (0 = Sunday); Sunday–Thursday unless set on the HR file. */
export const workDaysOf = (d: CrmData, id: string) => {
  const w = hrOf(d, id).workDays;
  return Array.isArray(w) && w.length ? w : [0, 1, 2, 3, 4];
};
export const isWorkDay = (d: CrmData, id: string, day: string) => workDaysOf(d, id).includes(new Date(day + "T12:00:00").getDay());
/** Required hours per working day: set on the HR file, otherwise the shift length. */
export function dailyHoursOf(d: CrmData, id: string) {
  const h = hrOf(d, id);
  if (h.dailyHours && h.dailyHours > 0) return h.dailyHours;
  const len = ((mins(h.workEnd || "17:00") ?? 1020) - (mins(h.workStart || "09:00") ?? 540)) / 60;
  return len > 0 ? len : 8;
}
/** Overtime minutes for a day: time worked beyond the required hours, or all of it on a day off. */
export function overtimeMin(d: CrmData, rec: AttendanceDay | undefined, id: string) {
  if (!rec || !rec.in || !rec.out) return 0;
  const worked = Math.round(hoursOf(rec) * 60);
  const need = isWorkDay(d, id, rec.id) ? Math.round(dailyHoursOf(d, id) * 60) : 0;
  return Math.max(0, worked - need);
}
/** Working days in [from, to] (to capped at today) with no check-in. */
/** The owner (admin role) keeps no working hours: never late, early or absent (client 2026-10-21). */
const noShift = (d: CrmData, id: string) => d.staff.find((s) => s.id === id)?.role === "admin";
export function absentDays(d: CrmData, id: string, from: string, to: string) {
  if (noShift(d, id)) return 0;
  const t = today(), end = to < t ? to : t;
  // Nobody is absent before they started.
  const hired = hrOf(d, id).hireDate;
  if (hired && hired > from) from = hired;
  const have = new Set((d.att[id] || []).filter((x) => x.in).map((x) => x.id));
  let n = 0;
  for (let x = new Date(from + "T12:00:00"); iso(x) <= end; x.setDate(x.getDate() + 1)) {
    const k = iso(x);
    if (workDaysOf(d, id).includes(x.getDay()) && !have.has(k)) n++;
  }
  return n;
}
/** Minutes late (counted only past a 15-minute grace period after the shift start; never on a day off). */
export function lateMin(d: CrmData, rec: AttendanceDay | undefined, id: string) {
  if (!rec || !rec.in || !isWorkDay(d, id, rec.id) || noShift(d, id)) return 0;
  const st = mins(hrOf(d, id).workStart || "09:00") ?? 540;
  const t = new Date(rec.in);
  const v = t.getHours() * 60 + t.getMinutes() - st - 15;
  return v > 0 ? v + 15 : 0;
}
/** Minutes left before the shift end (no grace); 0 when there is no check-out or it is on time. */
export function earlyMin(d: CrmData, rec: AttendanceDay | undefined, id: string) {
  if (!rec || !rec.out || !isWorkDay(d, id, rec.id) || noShift(d, id)) return 0;
  const end = mins(hrOf(d, id).workEnd || "17:00") ?? 1020;
  const t = new Date(rec.out);
  const v = end - (t.getHours() * 60 + t.getMinutes());
  return v > 0 ? v : 0;
}
/** Minutes as "2 س 15 د" / "40 د" / "3 س" — how lateness and early leave are shown. */
export function fmtDur(m: number) {
  const h = Math.floor(m / 60), r = Math.round(m % 60);
  return h ? h + " س" + (r ? " " + r + " د" : "") : r + " د";
}
export const shiftOf = (d: CrmData, id: string) => ({ start: hrOf(d, id).workStart || "09:00", end: hrOf(d, id).workEnd || "17:00" });
export const hoursOf = (rec: AttendanceDay | undefined) =>
  !rec || !rec.in || !rec.out ? 0 : Math.max(0, (new Date(rec.out).getTime() - new Date(rec.in).getTime()) / 36e5);
export const attToday = (d: CrmData, uid: string) => (d.att[uid] || []).find((x) => x.id === today());

/* ---------- sales ---------- */
export const salesOf = (d: CrmData, uid: string, month: string) =>
  d.requests.filter((r) => r.assignee === uid && r.status === "تم البيع" && String(r.closedAt || "").slice(0, 7) === month);

export function payFor(d: CrmData, id: string, month: string) {
  const h = hrOf(d, id),
    pr: Partial<PayrollRow> = d.payroll.find((x) => x.id === month + "_" + id) || {};
  const basic = num(h.salary) || 0,
    allow = (num(h.housing) || 0) + (num(h.transport) || 0) + (num(h.otherAllow) || 0);
  const ds = salesOf(d, id, month);
  const sa3y = ds.reduce((s, r) => s + comm(r), 0);
  const cpct = num(h.commissionPct) || 0;
  const commission = Math.round((sa3y * cpct) / 100);
  const bonus = num(pr.bonus) || 0,
    deduction = num(pr.deduction) || 0;
  return {
    basic, allow, deals: ds.length, sa3y, cpct, commission, bonus, deduction,
    net: basic + allow + commission + bonus - deduction, paid: !!pr.paid, note: pr.note || "",
  };
}

/* ---------- team stats ---------- */
export function statsFor(d: CrmData, id: string) {
  const cs = d.clients.filter((c) => c.assignee === id && isActive(c));
  const t = today();
  const mine = d.requests.filter((r) => r.assignee === id);
  return {
    active: cs.length,
    due: cs.filter((c) => c.nextCall && c.nextCall <= t).length,
    late: cs.filter((c) => c.nextCall && c.nextCall < t).length,
    tasks: d.tasks.filter((x) => !x.done && x.assignee === id).length,
    tlate: d.tasks.filter((x) => !x.done && x.assignee === id && x.due && x.due < t).length,
    deals: mine.filter((r) => ["تفاوض", "عربون"].includes(r.status)).length,
    closed: mine.filter((r) => r.status === "تم البيع").reduce((s, r) => s + comm(r), 0),
  };
}

/** What one staff member did between two local days (inclusive): used by the Today summary and the manager dashboard. */
export function activityFor(d: CrmData, id: string, from: string, to: string) {
  const inR = (s: string | null | undefined) => {
    const x = localDay(s);
    return !!x && x >= from && x <= to;
  };
  let calls = 0, answered = 0, visits = 0, sent = 0;
  for (const c of d.clients)
    for (const l of c.log || []) {
      if (l.byId !== id || !inR(l.at)) continue;
      if (isCall(l)) {
        calls++;
        // A successful call is any logged contact except "no answer".
        if (l.type !== "ما رد") answered++;
      }
      if (l.type === "زار العقار") visits++;
      if (SENT_T.includes(l.type)) sent++;
    }
  const mine = d.requests.filter((r) => r.assignee === id);
  const deposits = mine.filter((r) => inR(r.depositAt) && SOLD_ST.includes(r.status));
  const sales = mine.filter((r) => r.status === "تم البيع" && inR(r.closedAt));
  return {
    calls, answered, visits, sent,
    reqs: mine.filter((r) => inR(r.createdAt)).length,
    deposits,
    depositSum: deposits.reduce((s, r) => s + (num(r.deposit) || 0), 0),
    sales,
    commission: sales.reduce((s, r) => s + comm(r), 0),
  };
}

/* ---------- goals ---------- */
export const goalOf = (d: CrmData, uid: string, month: string) => d.goals.find((g) => g.id === month + "_" + uid) || null;
export function monthInfo(month: string) {
  const [y, m] = month.split("-").map(Number);
  const days = new Date(y, m, 0).getDate();
  const cur = month === ym(),
    past = month < ym();
  const elapsed = cur ? new Date().getDate() : past ? days : 0;
  return { days, elapsed, left: cur ? days - elapsed : 0, cur };
}
export function actualsFor(d: CrmData, uid: string, month: string) {
  const inM = (s: string | null | undefined) => String(s || "").slice(0, 7) === month;
  const t = today();
  let calls = 0,
    callsToday = 0,
    visits = 0;
  for (const c of d.clients)
    for (const l of c.log || []) {
      if (l.byId !== uid || !l.at) continue;
      const day = localDay(l.at);
      if (day.slice(0, 7) !== month) continue;
      if (isCall(l)) {
        calls++;
        if (day === t) callsToday++;
      }
      if (l.type === "زار العقار") visits++;
    }
  const mine = d.requests.filter((r) => r.assignee === uid);
  const reqs = mine.filter((r) => inM(r.createdAt)).length;
  const deals = mine.filter((r) => SOLD_ST.includes(r.status) && (inM(r.depositAt) || inM(r.closedAt))).length;
  const commission = mine.filter((r) => r.status === "تم البيع" && inM(r.closedAt)).reduce((s, r) => s + comm(r), 0);
  const mi = monthInfo(month);
  return {
    calls, callsToday, reqs, visits, deals, commission,
    callsAvg: mi.elapsed ? Math.round((calls / mi.elapsed) * 10) / 10 : 0,
  };
}
export type Pace = "ok" | "warn" | "bad";
export function pace(actual: number, target: number | null, month: string): Pace | null {
  if (!target) return null;
  const mi = monthInfo(month);
  const expect = target * (mi.elapsed / mi.days);
  if (actual >= target || !expect) return "ok";
  const r = actual / expect;
  return r >= 0.9 ? "ok" : r >= 0.6 ? "warn" : "bad";
}
export const PACE_TXT: Record<Pace, string> = { ok: "على المسار الصحيح", warn: "يحتاج إلى تسريع", bad: "متأخر" };
export const fmtK = (k: string, v: number) =>
  k === "commission" ? (v >= 1000 ? Math.round(v / 1000) + " ألف" : String(Math.round(v))) : String(v);
export const goalVals = (a: ReturnType<typeof actualsFor>) => ({
  calls: a.callsAvg, reqs: a.reqs, visits: a.visits, deals: a.deals, commission: a.commission,
});

/* ---------- daily routine (auto-built from the employee's own data) ---------- */
export interface PlanItem {
  sec: "الصباح" | "خلال اليوم" | "آخر اليوم";
  k: string;
  label: string;
  left: number;
  total: number;
  done: boolean;
  hint: string;
}
export function planFor(d: CrmData, uid: string, hmFmt: (s: string | null) => string): PlanItem[] {
  const t = today(),
    tm = addDays(1);
  const mine = d.clients.filter((c) => c.assignee === uid && isActive(c));
  const touched = (c: Client) => (c.log || []).some((l) => l.byId === uid && localDay(l.at) === t && isCall(l));
  const att = (d.att[uid] || []).find((x) => x.id === t);
  const dueNow = mine.filter((c) => c.nextCall && c.nextCall <= t);
  const lateN = dueNow.filter((c) => (c.nextCall as string) < t).length;
  // Same count as the Today list's «تمت اليوم»: also clients called today who then left the active list
  // (e.g. «غير مهتم»), which used to drop out of the routine's figure.
  const calledN = d.clients.filter((c) => c.assignee === uid && touched(c) && !(isActive(c) && c.nextCall && c.nextCall <= t)).length;
  const tmV = mine.filter((c) => c.visitAt && c.visitAt.slice(0, 10) === tm);
  const tmLeft = tmV.filter((c) => !c.visitConfirmed).length;
  const pastV = mine.filter((c) => c.visitAt && c.visitAt.slice(0, 10) < t).length;
  const visitedToday = d.clients.reduce(
    (n, c) => n + (c.log || []).filter((l) => l.byId === uid && l.type === "زار العقار" && localDay(l.at) === t).length,
    0
  );
  const myReq = d.requests.filter((r) => r.assignee === uid && OPEN_REQ(r));
  const fresh = myReq.filter((r) => (r.status || "جديد") === "جديد");
  const freshLeft = fresh.filter((r) => {
    const c = clientById(d, r.clientId);
    return !c || !(c.log || []).some((l) => String(l.at) >= String(r.createdAt || ""));
  }).length;
  const toSend = myReq.filter((r) => followState(d, r) === "none" && d.props.some((p) => match(r, p))).length;
  const sentToday = d.clients.reduce(
    (n, c) =>
      n + (c.assignee === uid ? (c.log || []).filter((l) => l.byId === uid && SENT_T.includes(l.type) && localDay(l.at) === t).length : 0),
    0
  );
  const tasks = d.tasks.filter((x) => x.assignee === uid && x.due && x.due <= t);
  const tasksLeft = tasks.filter((x) => !x.done).length;
  const I: PlanItem[] = [];
  const add = (sec: PlanItem["sec"], k: string, label: string, left: number, total: number, hint: string) => {
    if (total > 0) I.push({ sec, k, label, left, total, done: left === 0, hint });
  };
  add("الصباح", "checkin", "تسجيل الحضور", att ? 0 : 1, 1, att ? "الحضور " + hmFmt(att.in) : "");
  add("الصباح", "late", "الاتصال بالعملاء المتأخرين", lateN, lateN + (lateN ? 0 : calledN ? 1 : 0), lateN ? lateN + " عميل" : "تم إنجازها");
  add("الصباح", "confirm", "تأكيد زيارات الغد", tmLeft, tmV.length, tmV.length - tmLeft + " من " + tmV.length + " مؤكدة");
  add("الصباح", "fresh", "التواصل مع الطلبات الجديدة", freshLeft, fresh.length && freshLeft ? freshLeft : 0, freshLeft + " طلب لم يُتواصل معه");
  add("خلال اليوم", "calls", "مكالمات اليوم", dueNow.length, dueNow.length + calledN, calledN + " من " + (dueNow.length + calledN) + " تمت");
  add("خلال اليوم", "send", "إرسال عقارات مناسبة لعملاء لم يُرسل إليهم أي عرض", toSend, toSend + sentToday, toSend ? toSend + " طلب له عقار مناسب" : "تم إرسال " + sentToday);
  add("خلال اليوم", "tasks", "المهام المطلوبة", tasksLeft, tasks.length, tasks.length - tasksLeft + " من " + tasks.length);
  add("آخر اليوم", "outcome", "تسجيل نتائج الزيارات", pastV, pastV + visitedToday, pastV ? pastV + " زيارة بدون نتيجة" : "تمت");
  add("آخر اليوم", "checkout", "تسجيل الانصراف", att && att.out ? 0 : 1, att ? 1 : 0, att && att.out ? "الانصراف " + hmFmt(att.out) : "");
  return I;
}

/* ---------- misc ---------- */
export const findByPhone = (d: CrmData, norm: (p: string | null | undefined) => string | null, p: string, exceptId?: string | null) => {
  const n = norm(p);
  if (!n) return null;
  return d.clients.find((c) => c.id !== exceptId && norm(c.phone) === n) || null;
};
export const isLate = (date: string | null | undefined) => (dayDiff(date) ?? 0) < 0;
export { PSTATUS };

/* ---------- what was sent to a client (client 2026-11-03) ---------- */
export const SENT_KINDS = [["msg", "الرسالة"], ["drive", "الفيديوهات والصور"], ["pdf", "الملف"]] as const;
/** The kinds a property can send: the message always; the Drive link and the PDF only when the property has them. */
export const sendableKinds = (p: Property | undefined | null) =>
  SENT_KINDS.map(([k]) => k).filter((k) => k === "msg" || (k === "drive" ? !!p?.driveLink : !!p?.pdfUrl));
/** Summary for badges: which kinds went out to this client (any property) and whether some property got everything it has. */
export function sentSummary(d: CrmData, c: Client | undefined | null) {
  const sp = c?.sentProps;
  if (!sp) return null;
  const kinds = new Set<string>();
  let all = false;
  for (const [pid, v] of Object.entries(sp)) {
    const got = SENT_KINDS.map(([k]) => k).filter((k) => !!v?.[k]);
    got.forEach((k) => kinds.add(k));
    const can = sendableKinds(propById(d, pid));
    if (got.length >= 2 && can.every((k) => got.includes(k))) all = true;
  }
  if (!kinds.size) return null;
  return { kinds: SENT_KINDS.filter(([k]) => kinds.has(k)).map(([, l]) => l), all };
}

/**
 * When a property (from the system by id, or not added by its name) was last sent to this client, else null
 * (client 2026-11-10: warn before sending the same property twice). Looks at the CRM's send marks, the client's
 * send log entries and the offers on any of their requests (an offer recorded only as an interest does not count).
 */
export function sentBefore(d: CrmData, clientId: string | null | undefined, pid?: string | null, title?: string | null): string | null {
  const c = clientById(d, clientId);
  if (!c || (!pid && !title?.trim())) return null;
  const t = (title || "").trim();
  const ats: string[] = [];
  if (pid) {
    const v = c.sentProps?.[pid];
    if (v) ats.push(...[v.msg, v.drive, v.pdf].filter((x): x is string => !!x));
  }
  for (const e of c.log || [])
    if (["تم إرسال التفاصيل", "تم إرسال الموقع"].includes(e.type) && ((pid && e.propertyId === pid) || (t && (e.text || "").includes(t)))) ats.push(e.at);
  for (const p of d.proposals) {
    if (p.clientId !== c.id || !p.sentAt) continue;
    if (pid ? p.propertyId !== pid : p.propertyId || (p.propertyTitle || "").trim() !== t) continue;
    if (p.status !== "مهتم" || (p.history || []).length > 1) ats.push(p.sentAt);
  }
  return ats.sort().pop() || null;
}
