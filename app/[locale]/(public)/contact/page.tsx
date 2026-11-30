import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { WhatsAppLink } from "@/components/WhatsAppButton";
import { getPublicContactInfo } from "@/lib/settings";

// Its own title and canonical (SEO 2026-11-30): it inherited the home page's, which told Google it was a copy of /ar.
export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params;
  const ar = locale === "ar";
  return {
    title: ar ? "تواصل معنا" : "Contact us",
    description: ar
      ? "تواصل مع بن سلمه العقارية في الرياض — واتساب واتصال مباشر مع مستشار عقاري لشراء فيلا أو شقة أو دور أو تاون هاوس. مقرنا حي النرجس، طريق عثمان بن عفان."
      : "Contact Bin Slmah Real Estate in Riyadh — WhatsApp or call a property advisor to buy a villa, apartment, floor or townhouse.",
    alternates: { canonical: `/${locale}/contact`, languages: { ar: "/ar/contact", en: "/en/contact" } },
  };
}

export default async function ContactPage() {
  const t = await getTranslations("Contact");
  const { whatsappNumber, contactEmail, contactPhone } = await getPublicContactInfo();

  return (
    <section className="mx-auto max-w-2xl px-6 py-16">
      <h1 className="mb-8 font-heading text-3xl font-bold text-navy">{t("title")}</h1>
      <div className="flex flex-col gap-4">
        <WhatsAppLink
          whatsappNumber={whatsappNumber}
          className="flex items-center justify-between rounded-2xl bg-navy/5 p-4 font-medium text-navy transition-colors hover:bg-navy/10"
        >
          <span>{t("whatsapp")}</span>
          <span className="text-gold">{whatsappNumber}</span>
        </WhatsAppLink>

        {contactEmail && (
          <a
            href={`mailto:${contactEmail}`}
            className="flex items-center justify-between rounded-2xl bg-navy/5 p-4 font-medium text-navy transition-colors hover:bg-navy/10"
          >
            <span>{t("email")}</span>
            <span className="text-gold">{contactEmail}</span>
          </a>
        )}

        {contactPhone && (
          <a
            href={`tel:${contactPhone}`}
            className="flex items-center justify-between rounded-2xl bg-navy/5 p-4 font-medium text-navy transition-colors hover:bg-navy/10"
          >
            <span>{t("phone")}</span>
            <span className="text-gold">{contactPhone}</span>
          </a>
        )}
      </div>
    </section>
  );
}
