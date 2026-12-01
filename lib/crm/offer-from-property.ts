/**
 * A CRM property → a website listing (offer). Used by the pre-filled form (components/admin/OfferFromProperty.tsx)
 * and by the one-click «تفعيل في الموقع» on the property card. The listing is a COPY: editing it afterwards
 * (description, photos, price shown…) never changes the CRM property.
 */
import { unitsOf } from "./logic";
import type { Property } from "./types";
import type { Offer, OfferType, UnitStatus } from "@/lib/types";
import { createOffer } from "@/lib/offers";
import { fillEnglish } from "@/lib/translate-offer";
import { canPublishOffer, deriveFromUnits, offerFormSchema, unitNeedsPrice } from "@/lib/validators";

const TYPE: Record<string, OfferType> = { "فيلا": "villa", "فلل": "villa", "فيلا مع شقة": "villa", "شقة": "apartment", "شقق": "apartment", "دور": "floor", "تاون هاوس": "townhouse", "بنتهاوس": "penthouse", "أرض": "land", "قصر": "palace", "مزرعة": "farm", "استراحة": "resthouse", "عمارة": "building" };
const UNIT_STATUS: Record<string, UnitStatus> = { "محجوز": "reserved", "مباع": "sold" };

/**
 * Warranties written in the property's notes (client 2026-11-15): a line starting «الضمانات» — with the items on
 * the same line and/or one «البند: N سنة» per following line — becomes the listing's `warranties_text`
 * (one tile per item on the site) and is left out of the description.
 */
export function splitWarranties(notes: string | null | undefined): { rest: string; warranties: string } {
  const lines = String(notes || "").split("\n");
  const years = /[0-9٠-٩]+\s*(?:سنة|سنه|سنوات|سنين)/;
  const out: string[] = [], keep: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^\s*الضمانات\s*[:：]?\s*(.*)$/);
    if (!m) { keep.push(lines[i]); continue; }
    // «الضمانات: الهيكل 10 سنوات، العزل 10 سنوات. الموقع: …» — the items end at the first full stop.
    const head = m[1].trim();
    if (head) {
      const cut = head.search(/\.\s/);
      const items = cut >= 0 ? head.slice(0, cut) : head.replace(/\.$/, "");
      out.push(...items.split(/[،,؛;]\s*/).map((x) => x.trim()).filter(Boolean));
      if (cut >= 0) keep.push(head.slice(cut + 1).trim());
    }
    while (i + 1 < lines.length && years.test(lines[i + 1])) out.push(lines[++i].trim().replace(/[.،]$/, ""));
  }
  return { rest: keep.join("\n").trim(), warranties: out.join("\n") };
}

export function toOffer(p: Property): Offer {
  const w = splitWarranties(p.notes);
  const units = unitsOf(p).map((u) => ({
    name: u.name, area: u.area || 0, price: u.price || 0, rooms: u.bedrooms ?? null, living_rooms: u.livingRooms ?? null, bathrooms: u.bathrooms ?? null,
    status: UNIT_STATUS[u.status || ""] || ("available" as UnitStatus),
  }));
  const prices = units.map((u) => u.price).filter(Boolean);
  const areas = units.map((u) => u.area).filter(Boolean);
  return {
    id: "", property_id: p.id, slug: "", status: "draft", created_at: 0, updated_at: 0, created_by: "", updated_by: "",
    title_ar: p.title, title_en: "", type: TYPE[p.type || ""] || "other",
    city_ar: p.city || "الرياض", city_en: "", district_ar: (p.district || "").replace(/^حي\s+/, ""), district_en: "",
    price_from: prices.length ? Math.min(...prices) : p.price || 0, price_to: prices.length > 1 ? Math.max(...prices) : null,
    area_from: areas.length ? Math.min(...areas) : p.area || 0, area_to: areas.length > 1 ? Math.max(...areas) : null,
    rooms: p.bedrooms ?? null, bathrooms: p.bathrooms ?? null, living_rooms: p.livingRooms ?? null,
    description_ar: [p.features, w.rest].filter(Boolean).join("\n"), description_en: "",
    warranties_text: w.warranties || null,
    images: (p.images || []).map((url, order) => ({ url, order })), cover_image: p.images?.[0] || "",
    sold_percentage: null, featured: false, units,
    features: String(p.features || "").split(/[،,\n]/).map((x) => x.trim()).filter(Boolean),
    map_url: p.link || "", video_url: p.videoLink || "", brochure_url: p.pdfUrl || "",
  } as Offer;
}


/** One-click: creates the website listing from the property and publishes it. Returns an error message, or null when done. */
export async function activateOnSite(p: Property, uid: string, idToken: string): Promise<string | null> {
  const o = toOffer(p);
  const images = (p.images || []).filter(Boolean).map((url, order) => ({ url, order }));
  if (!images.length) return "أضف صورة واحدة على الأقل للعقار قبل التفعيل في الموقع";
  // Units: blank rows are dropped; a half-filled one is named so it can be fixed in the property.
  o.units = (o.units || []).filter((u) => u.name?.trim() || u.area || u.price);
  const badUnit = o.units.map((u, i) => ({ u, i })).filter(({ u }) => !u.name?.trim() || !(u.area > 0) || unitNeedsPrice(u));
  if (badUnit.length) {
    return "أكمل بيانات الوحدات في العقار: " + badUnit.slice(0, 6).map(({ u, i }) => "«" + (u.name?.trim() || "وحدة " + (i + 1)) + "» ينقصها " + [!(u.area > 0) && "المساحة", unitNeedsPrice(u) && "السعر", !u.name?.trim() && "الاسم"].filter(Boolean).join(" و")).join("، ") + (badUnit.length > 6 ? " …" : "");
  }
  const parsed = offerFormSchema.safeParse(deriveFromUnits({ ...o, description_ar: o.description_ar || p.title } as never));
  if (!parsed.success) {
    const miss = parsed.error.issues.map((i) => String(i.path[0])).filter(Boolean);
    const AR: Record<string, string> = { price_from: "السعر", area_from: "المساحة", district_ar: "الحي", title_ar: "الاسم", city_ar: "المدينة", type: "النوع", units: "الوحدات", map_url: "رابط الموقع", video_url: "رابط الفيديو" };
    return "أكمل بيانات العقار أولاً: " + Array.from(new Set(miss.map((m) => AR[m] || m))).join("، ");
  }
  if (!canPublishOffer({ ...parsed.data, images })) return "أضف صورة واحدة على الأقل";
  const data = await fillEnglish(parsed.data, idToken);
  // Firestore refuses `undefined` (e.g. an English field the translation left out): drop those keys, deeply.
  const clean = <T,>(v: T): T => Array.isArray(v) ? (v.map(clean) as unknown as T)
    : v && typeof v === "object" ? (Object.fromEntries(Object.entries(v as object).filter(([, x]) => x !== undefined).map(([k, x]) => [k, clean(x)])) as T) : v;
  await createOffer(clean({ ...data, images, property_id: p.id }), "published", uid);
  return null;
}
