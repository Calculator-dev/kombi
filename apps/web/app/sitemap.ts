import type { MetadataRoute } from "next";
import { CATEGORIES } from "@kombi/shared";
import { LANDINGS, SITE } from "@/lib/site";
import { getVan, getVans } from "@/lib/vans";

export const revalidate = 3600;

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const vans = await getVans();
  // A company page for each owner with a vehicle on the site; a van that fails to load only leaves its owner out.
  const details = await Promise.all(vans.map((v) => getVan(v.slug).catch(() => null)));
  const companies = new Set(details.map((v) => v?.ownerSlug).filter((s) => s != null));
  // Each page in Bosnian and in English, telling search engines they belong together.
  const both = (path: string, changeFrequency: "daily" | "weekly" | "yearly", priority: number): MetadataRoute.Sitemap => {
    const bs = `${SITE.url}${path === "/" ? "" : path}`;
    const en = `${SITE.url}/en${path === "/" ? "" : path}`;
    const alternates = { languages: { bs, en, "x-default": bs } };
    return [
      { url: bs, changeFrequency, priority, alternates },
      { url: en, changeFrequency, priority: Math.round(priority * 8) / 10, alternates },
    ];
  };
  return [
    ...both("/", "daily", 1),
    ...both("/kombiji", "daily", 0.9),
    // Only types with vehicles: an empty list page would look like a soft 404.
    ...CATEGORIES.filter((c) => vans.some((v) => v.category === c)).flatMap((c) => both(`/kombiji?type=${c}`, "daily", 0.8)),
    ...both("/privatnost", "yearly", 0.2),
    ...both("/kolacici", "yearly", 0.2),
    ...vans.flatMap((v) => both(`/kombi/${v.slug}`, "weekly", 0.9)),
    ...[...companies].flatMap((slug) => both(`/firma/${slug}`, "weekly", 0.6)),
    ...Object.keys(LANDINGS).map((slug) => ({
      url: `${SITE.url}/${slug}`,
      changeFrequency: "monthly" as const,
      priority: 0.8,
    })),
  ];
}
