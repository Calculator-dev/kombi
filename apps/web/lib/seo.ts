import type { Metadata } from "next";
import { localePath, type Locale } from "./i18n";
import { SITE } from "./site";

type OpenGraph = NonNullable<Metadata["openGraph"]>;

/** The picture shared for a page without its own photo: the logo and one line (public/og*.png, 1200×630). */
export const SHARE_IMAGE = {
  bs: { url: "/og.png", width: 1200, height: 630, alt: "kombi.ba — najam auta, kombija i motora u Bosni i Hercegovini" },
  en: { url: "/og-en.png", width: 1200, height: 630, alt: "kombi.ba — car, van and motorbike rental in Bosnia and Herzegovina" },
};

/**
 * Canonical, hreflang (with x-default) and Open Graph for a page that exists in
 * both languages, or only in Bosnian with `bilingual: false`. A page's
 * `openGraph` replaces the layout's whole, so the shared fields are set here.
 */
export function pageMeta(
  locale: Locale,
  path: string,
  { bilingual = true, openGraph }: { bilingual?: boolean; openGraph?: OpenGraph } = {},
): Pick<Metadata, "alternates" | "openGraph"> {
  const canonical = localePath(locale, path);
  return {
    alternates: {
      canonical,
      languages: bilingual ? { bs: path, en: localePath("en", path), "x-default": path } : undefined,
    },
    openGraph: {
      type: "website",
      siteName: SITE.name,
      locale: locale === "en" ? "en_US" : "bs_BA",
      url: canonical,
      images: [SHARE_IMAGE[locale]],
      ...openGraph,
    },
  };
}
