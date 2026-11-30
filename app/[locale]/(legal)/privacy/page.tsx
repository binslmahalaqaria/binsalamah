import type { Metadata } from "next";
import { getLocale } from "next-intl/server";
import { LegalPage } from "@/components/site/LegalPage";
import { PRIVACY } from "@/lib/legal";

export async function generateMetadata(): Promise<Metadata> {
  const l = (await getLocale()) === "ar" ? "ar" : "en";
  return { title: PRIVACY[l].title, alternates: { canonical: `/${l}/privacy`, languages: { ar: "/ar/privacy", en: "/en/privacy" } } };
}

export default async function Page() {
  const ar = (await getLocale()) === "ar";
  return <LegalPage doc={PRIVACY[ar ? "ar" : "en"]} ar={ar} />;
}
