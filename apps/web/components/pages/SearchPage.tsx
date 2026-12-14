import type { Metadata } from "next";
import { Suspense } from "react";
import { CATEGORIES, searchToQuery, vanSearchSchema } from "@kombi/shared";
import { dict, type Locale } from "@/lib/i18n";
import { pageMeta } from "@/lib/seo";
import { searchVans } from "@/lib/vans";
import { Footer } from "../Footer";
import { Header } from "../Header";
import { KombijiSearch } from "../KombijiSearch";

export type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/**
 * Each vehicle type (?type=cargo …) is its own page with its own title. Other
 * filters (dates, seats, search) point search engines back to that page.
 */
export async function searchMetadata(locale: Locale, searchParams: SearchParams): Promise<Metadata> {
  const { type } = await searchParams;
  const category = CATEGORIES.find((c) => c === type);
  const [title, description] = dict(locale).results.meta[category ?? "all"];
  return {
    title,
    description,
    ...pageMeta(locale, category ? `/kombiji?type=${category}` : "/kombiji", { openGraph: { title, description } }),
  };
}

/** /kombiji: every van, with filters. */
export async function SearchPage({ searchParams, locale }: { searchParams: SearchParams; locale: Locale }) {
  const raw = Object.fromEntries(Object.entries(await searchParams).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]));
  const q = vanSearchSchema.parse(raw);
  const initial = await searchVans(searchToQuery({ ...q, page: undefined }));
  return (
    <>
      <Header locale={locale} />
      <main id="sadrzaj" className="search-page">
        <Suspense>
          <KombijiSearch initial={initial} />
        </Suspense>
      </main>
      <Footer locale={locale} />
    </>
  );
}
