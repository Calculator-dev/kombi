import type { Metadata } from "next";
import { FinderPage } from "@/components/FinderPage";
import { dict } from "@/lib/i18n";
import { pageMeta } from "@/lib/seo";
import { getVans } from "@/lib/vans";

export const revalidate = 60;

export const metadata: Metadata = {
  title: { absolute: "Car and van rental in Bosnia and Herzegovina, self-drive | kombi.ba" },
  description:
    "Rent a car or a van, self-drive. Pick your dates and instantly see available cars and vans and, where the owner lists a price, the exact total. Pay at pickup.",
  ...pageMeta("en", "/"),
};

export default async function HomePage() {
  const t = dict("en").home;
  return (
    <div lang="en">
      <FinderPage
        locale="en"
        path="/en"
        vans={await getVans()}
        title={
          <>
            {t.title[0]}
            <br />
            {t.title[1]}
            <span className="dot">.</span>
          </>
        }
        intro={t.intro}
      />
    </div>
  );
}
