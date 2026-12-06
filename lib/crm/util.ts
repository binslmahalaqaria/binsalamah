/**
 * Formatting and date helpers for the sales CRM. All dates are local
 * calendar days (`YYYY-MM-DD`) so "today" matches the staff member's
 * clock, not UTC.
 */

const AR_DIGITS = "٠١٢٣٤٥٦٧٨٩";
const FA_DIGITS = "۰۱۲۳۴۵۶۷۸۹";
/** Arabic-Indic (and Persian) digits → English digits (client 2026-11-10: the system keeps English digits only). */
export const enDigits = (s: string) =>
  /[٠-٩۰-۹]/.test(s) ? s.replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d))).replace(/[۰-۹]/g, (d) => String(FA_DIGITS.indexOf(d))) : s;

/**
 * Reads a search box as a record number (client 2026-12-06: «ترقيم الطلبات والعقارات… في البحث يظهر»).
 * «ط-12» / «ط12» = request 12, «#12» = property 12, a bare «12» = either; up to 4 digits, so a mobile is never taken.
 */
export function refQuery(q: string): { req: number | null; prop: number | null } | null {
  const m = enDigits(q.trim()).match(/^(ط|#)?[-\s]*([1-9]\d{0,3})$/);
  if (!m) return null;
  const n = Number(m[2]);
  return { req: m[1] === "#" ? null : n, prop: m[1] === "ط" ? null : n };
}

/** Parses user-typed numbers, accepting Arabic-Indic digits and thousands separators. */
export function num(v: unknown): number | null {
  if (v == null || v === "") return null;
  if (typeof v === "number") return isNaN(v) ? null : v;
  const s = String(v)
    .replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d)))
    .replace(/[,،\s]/g, "");
  const n = parseFloat(s);
  return isNaN(n) ? null : n;
}

export const iso = (d: Date) =>
  d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
export const today = () => iso(new Date());
export const addDays = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return iso(d);
};
export const nowStamp = () => new Date().toISOString();
export const ym = (d?: string) => (d || today()).slice(0, 7);
export const localDay = (s: string | null | undefined) => {
  if (!s) return "";
  const d = new Date(s);
  return isNaN(d.getTime()) ? "" : iso(d);
};

export const money = (n: number | null | undefined) => {
  if (n == null || isNaN(+n)) return "—";
  n = +n;
  if (n >= 1e6) return (Math.round(n / 1e4) / 100).toLocaleString("en-US") + " مليون";
  return Math.round(n).toLocaleString("en-US") + " ر.س";
};
export const moneyFull = (n: number | null | undefined) =>
  n == null ? "—" : Math.round(+n).toLocaleString("en-US") + " ر.س";
export const fmtInt = (n: number) => Math.round(n).toLocaleString("en-US");

export function dayDiff(d: string | null | undefined): number | null {
  if (!d) return null;
  const a = new Date(d + "T00:00"),
    b = new Date(today() + "T00:00");
  return Math.round((a.getTime() - b.getTime()) / 864e5);
}

export function relDay(d: string | null | undefined) {
  const x = dayDiff(d);
  if (x == null) return "بدون موعد";
  if (x === 0) return "اليوم";
  if (x === 1) return "غداً";
  if (x === -1) return "أمس";
  if (x === -2) return "متأخر يومين";
  if (x < 0) return "متأخر " + -x + (-x <= 10 ? " أيام" : " يوماً");
  if (x === 2) return "بعد يومين";
  return "بعد " + x + (x <= 10 ? " أيام" : " يوماً");
}

export function lateTxt(d: string | null | undefined) {
  const x = dayDiff(d);
  if (x == null) return "";
  if (x === 0) return "اليوم";
  if (x < -30) return "متأخر أكثر من شهر";
  if (x === -1) return "متأخر يوماً واحداً";
  if (x === -2) return "متأخر يومين";
  if (x < 0) return "متأخر " + -x + (-x <= 10 ? " أيام" : " يوماً");
  if (x > 14) return d as string;
  return relDay(d);
}

export function ageDays(s: string | null | undefined) {
  if (!s) return "";
  const d = Math.floor((Date.now() - new Date(s).getTime()) / 864e5);
  return d <= 0 ? "اليوم" : d === 1 ? "أمس" : d === 2 ? "منذ يومين" : d <= 10 ? "منذ " + d + " أيام" : "منذ " + d + " يوماً";
}

export function fmtStamp(s: string | null | undefined) {
  if (!s) return "";
  const d = new Date(s);
  return iso(d) + " " + clock(d);
}
/** 12-hour clock with ص / م (client 2026-10-24), e.g. "4:26 م". */
export function clock(d: Date) {
  const h = d.getHours();
  return (h % 12 || 12) + ":" + String(d.getMinutes()).padStart(2, "0") + " " + (h < 12 ? "ص" : "م");
}

const AR_DATE = "ar-SA-u-ca-gregory-nu-latn";
export const weekdayLong = (d: Date) => d.toLocaleDateString(AR_DATE, { weekday: "long", day: "numeric", month: "long" });
export const monthName = (m: string) => new Date(m + "-15").toLocaleDateString(AR_DATE, { month: "long" });
export const hm = (s: string | null | undefined) =>
  s ? new Date(s).toLocaleTimeString("ar-SA-u-nu-latn", { hour: "numeric", minute: "2-digit" }) : "—";

export function fmtVisit(v: string | null | undefined) {
  if (!v) return "";
  const d = new Date(v);
  if (isNaN(d.getTime())) return v;
  const day = iso(d);
  const rel =
    day === today()
      ? "اليوم"
      : day === addDays(1)
        ? "غداً"
        : day === addDays(-1)
          ? "أمس"
          : d.toLocaleDateString(AR_DATE, { weekday: "long", day: "numeric", month: "numeric" });
  return rel + " " + d.toLocaleTimeString("ar-SA-u-nu-latn", { hour: "numeric", minute: "2-digit" });
}

/** Normalizes a Saudi phone number to international digits (9665XXXXXXXX). */
export function intl(p: string | null | undefined) {
  let d = String(p || "")
    .replace(/[٠-٩]/g, (x) => String(AR_DIGITS.indexOf(x)))
    .replace(/\D/g, "");
  if (!d) return null;
  if (d.startsWith("00")) d = d.slice(2);
  if (d.startsWith("9660")) d = "966" + d.slice(4); // "+966 05…" written with the leading zero
  if (d.startsWith("05")) d = "966" + d.slice(1);
  else if (d.length === 9 && d.startsWith("5")) d = "966" + d;
  return d;
}
export const normPhone = (p: string | null | undefined) => {
  const d = intl(p);
  return d && d.length >= 9 ? d : null;
};
/**
 * Why a typed number can't be saved, or null when it is fine (client 2026-11-30: a number missing a digit was saved as
 * a second client). A Saudi mobile must be exactly 05 + 8 digits (any common form); other countries 10–15 digits.
 */
export function phoneProblem(p: string | null | undefined) {
  const d = intl(p);
  if (!d) return "اكتب رقم الجوال";
  if (d.startsWith("9665")) return d.length === 12 ? null : "رقم الجوال " + (d.length < 12 ? "ناقص" : "زايد") + " — لازم يكون 10 أرقام مثل 05xxxxxxxx";
  if (d.startsWith("5") || d.startsWith("05")) return "رقم الجوال غير صحيح — لازم يكون 10 أرقام مثل 05xxxxxxxx";
  return d.length >= 10 && d.length <= 15 ? null : "رقم الجوال غير صحيح — اكتبه كامل (05xxxxxxxx أو برمز الدولة)";
}

export function waLink(p: string | null | undefined, text?: string) {
  const d = intl(p);
  if (!d) return null;
  return "https://wa.me/" + d + (text ? "?text=" + encodeURIComponent(text) : "");
}
export const telLink = (p: string | null | undefined) => {
  const d = intl(p);
  return d ? "tel:+" + d : null;
};

/** Normalizes Arabic letter variants for forgiving search. */
export const nz = (x: string) => x.replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي");

export const splitList = (s: string | null | undefined) =>
  String(s || "")
    .split(/[،,]/)
    .map((x) => x.trim())
    .filter(Boolean);

/** Downloads rows as a UTF-8 CSV (opens in Excel with Arabic intact). */
export function exportCsv(name: string, rows: Record<string, unknown>[]) {
  if (!rows.length) return false;
  const keys = Object.keys(rows[0]);
  const q = (v: unknown) => '"' + String(v ?? "").replace(/"/g, '""') + '"';
  const data = "﻿" + [keys.map(q).join(",")].concat(rows.map((r) => keys.map((k) => q(r[k])).join(","))).join("\r\n");
  const blob = new Blob([data], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name + "-" + today() + ".csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  return true;
}
