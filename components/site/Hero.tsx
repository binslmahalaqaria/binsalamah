"use client";

/**
 * Home hero: full-width photos of Riyadh (no branding; Unsplash licence,
 * self-hosted in /public/hero) rotating on their own every 7s
 * under a dark gradient, with the slogan and two calls to action. Featured
 * offers take turns in a small glass card linking to them.
 */
import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import type { Offer } from "@/lib/types";

/**
 * Background photos, all of Riyadh (Unsplash licence, self-hosted): villa
 * neighbourhoods from above, Al Faisaliah and the city centre, KAFD on the
 * skyline, Kingdom Centre at sunset, and the skyline at night. `pos` keeps the
 * important part in frame when the photo is cropped.
 */
// Photos chosen by the client 2026-12-01 (Unsplash licence): the skyline at night, Kingdom Centre at dusk, KAFD metro
// station at night, Kingdom Centre and the boulevard at night, Diriyah.
const BACKGROUNDS = [
  { src: "/hero/riyadh-night-skyline.jpg", pos: "center 45%" },
  { src: "/hero/riyadh-kingdom-dusk.jpg", pos: "center 40%" },
  { src: "/hero/riyadh-kafd-metro-night.jpg", pos: "center 55%" },
  { src: "/hero/riyadh-kingdom-night.jpg", pos: "center 40%" },
  { src: "/hero/riyadh-diriyah.jpg", pos: "center 55%" },
];

export function Hero({ slides }: { slides: Offer[] }) {
  const t = useTranslations("Site");
  const ar = useLocale() === "ar";
  const [i, setI] = useState(0);
  const n = BACKGROUNDS.length;
  useEffect(() => {
    if (n < 2) return;
    const id = setInterval(() => setI((x) => (x + 1) % n), 7000);
    return () => clearInterval(id);
  }, [n]);
  const cur = slides.length ? slides[i % slides.length] : null;

  return (
    <section className="relative isolate flex min-h-[100svh] overflow-hidden bg-navy text-cream">
      {BACKGROUNDS.map(({ src, pos }, k) => (
        // No arrows or dots (client 2026-12-01: «ابيها تتحرك هي من نفسها»): each photo cross-fades in and slowly zooms
        // for its whole turn, a calm Ken Burns motion.
        // eslint-disable-next-line @next/next/no-img-element
        <img key={src} src={src} alt="" aria-hidden fetchPriority={k ? "low" : "high"} loading={k ? "lazy" : "eager"} style={{ objectPosition: pos }}
          className={"absolute inset-0 -z-20 h-full w-full object-cover motion-safe:transition-[opacity,transform] motion-safe:ease-out " + (k === i ? "scale-[1.12] opacity-100 [transition-duration:1800ms,8000ms]" : "scale-100 opacity-0 [transition-duration:1800ms,1800ms]")} />
      ))}
      <div className="absolute inset-0 -z-10 bg-gradient-to-b from-black/75 via-black/35 to-black/85" />

      <div className="mx-auto flex w-full max-w-7xl flex-col justify-center gap-6 px-6 pb-44 pt-48 md:pt-64">
        <h1 className="max-w-3xl font-heading text-[2.6rem] leading-[1.2] font-medium sm:text-6xl">{t("heroTitle")}</h1>
        <p className="max-w-xl text-lg text-cream/80">{t("heroSubtitle")}</p>
        <div className="mt-2 flex flex-wrap gap-3">
          <Link href="/offers" className="rounded-full border border-cream/30 bg-cream/10 px-8 py-3 text-[15px] text-cream backdrop-blur-md transition-colors hover:bg-cream hover:text-navy">{t("browse")}</Link>
          <a href="#request" className="rounded-full border border-cream/30 bg-cream/10 px-8 py-3 text-[15px] text-cream backdrop-blur-md transition-colors hover:bg-cream hover:text-navy">{t("request")}</a>
        </div>
      </div>

      {cur && (
        <Link href={`/offers/${cur.slug}`}
          className="absolute bottom-28 hidden w-80 rounded-2xl border border-cream/15 bg-black/35 p-5 backdrop-blur-md transition-colors hover:bg-black/50 xl:block ltr:right-8 rtl:left-8">
          <span className="text-xs text-gold">{ar ? cur.district_ar : cur.district_en || cur.district_ar}</span>
          <h3 className="mt-1 font-heading text-xl font-bold">{ar ? cur.title_ar : cur.title_en || cur.title_ar}</h3>
          <p className="mt-2 line-clamp-2 text-sm text-cream/75">{ar ? cur.description_ar : cur.description_en || cur.description_ar}</p>
          <span className="mt-3 inline-block text-sm font-medium text-gold">{t("details")} ←</span>
        </Link>
      )}
    </section>
  );
}
