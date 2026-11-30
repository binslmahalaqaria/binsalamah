import type { Metadata } from "next";
import { getLocale } from "next-intl/server";
import { LegalPage } from "@/components/site/LegalPage";
import { TERMS } from "@/lib/legal";

export async function generateMetadata(): Promise<Metadata> {
  const l = (await getLocale()) === "ar" ? "ar" : "en";
  return { title: TERMS[l].title, alternates: { canonical: `/${l}/terms`, languages: { ar: "/ar/terms", en: "/en/terms" } } };
}

export default async function Page() {
  const ar = (await getLocale()) === "ar";
  return <LegalPage doc={TERMS[ar ? "ar" : "en"]} ar={ar} />;
}
